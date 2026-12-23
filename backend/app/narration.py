"""Narration (M5 UI-A): the engine's ``narration-state`` snapshot, kept current, and scene audio
read by scene and expected content hash.

The engine is authoritative. This module never writes a project file. It keeps the latest
``narration-state`` result per project and, before that result authorises anything (an audio
read, a write's recovery and revision pre-checks), checks again every file the snapshot
judged:

- ``inputs`` and ``image_inputs`` by SHA-256 (through the visuals stat cache);
- every published scene WAV the engine judged intact, by its recorded SHA-256;
- every other audio file it judged (cached candidates, missing or changed files) by its
  filesystem identity, captured right after the engine run.

Any difference runs ``narration-state`` again, one run per project at a time. Audio is served
only as the exact bytes verified against the published record of such a current snapshot.

The kept snapshot does not see the voice model's weights (outside the project). It may decide
reads (audio), never writes: every mutation's pre-check runs ``narration-state`` afresh, so it
compares the reviewer's revision with the engine's own, voice identity included.
"""

from __future__ import annotations

import asyncio
import hashlib
import os
import re
import stat
import threading
import weakref
from collections.abc import Iterator
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from app.visuals import _UNREADABLE, SHA_RE, _StatCache, open_nofollow, stat_key

MAX_AUDIO_BYTES = 512 * 1024 * 1024  # a scene WAV: 48 kHz stereo 16-bit is ~11.5 MB a minute
AUDIO_CHUNK = 1 << 20  # the most audio held in memory per request
AUDIO_VERIFICATIONS = 2  # audio-route verifications (whole-WAV hashes) running at once
# The engine's content-addressed scene audio (``tts_cache.audio_file_name``):
# assets/audio/<scene id>-<first 12 hex of its SHA-256>.wav
AUDIO_PATH = re.compile(r"^assets/audio/([A-Za-z0-9][A-Za-z0-9_.-]{0,79})-([0-9a-f]{12})\.wav$")
# Single-scene previews (D-126): exactly ``render/tts/preview/<its sha256>.wav``.
PREVIEW_ROOT = "render/tts/preview"

__all__ = [
    "SHA_RE",
    "MediaError",
    "NarrationError",
    "NarrationSnapshots",
    "VerifiedAudio",
    "VerifiedFile",
    "open_verified",
    "open_audio",
    "scene_record",
]


class MediaError(Exception):
    """A refused media read (audio here; video and captions in ``app.production``)."""

    def __init__(self, status: int, code: str, message: str, details: dict | None = None):
        super().__init__(message)
        self.status, self.code, self.message, self.details = status, code, message, details or {}


NarrationError = MediaError  # the M5 name


def _identity(root: Path, rel: str) -> tuple | None:
    """(dev, inode, size, mtime, ctime) of ``root/rel`` opened without following a symlink;
    None when absent; ``"unreadable"`` when it cannot be opened as a file."""
    try:
        fd = open_nofollow(root, rel)
    except OSError:
        return (_UNREADABLE,)
    if fd is None:
        return None
    try:
        st = os.fstat(fd)
        return (st.st_dev, st.st_ino, st.st_size, st.st_mtime_ns, st.st_ctime_ns, st.st_mode)
    finally:
        os.close(fd)


@dataclass
class _Entry:
    root: Path
    data: dict[str, Any]
    identities: dict[str, tuple | None] = field(default_factory=dict)


def _hashed_audio(data: dict[str, Any]) -> dict[str, str]:
    """Published scene WAVs the engine judged intact, with the hash they must still have."""
    states = data.get("audio_inputs") or {}
    out: dict[str, str] = {}
    for sc in data.get("scenes") or []:
        rec = sc.get("published") if isinstance(sc, dict) else None
        if not isinstance(rec, dict):
            continue
        path, sha = rec.get("audio_path"), rec.get("audio_sha256")
        if isinstance(path, str) and isinstance(sha, str) and states.get(path) == "ok":
            out[path] = sha
    return out


class NarrationSnapshots:
    """The latest engine ``narration-state`` per project, re-validated before each use."""

    def __init__(self, engine, voices_dir: Path | None = None) -> None:
        self.engine = engine
        self.voices_dir = voices_dir
        self._entries: dict[str, _Entry] = {}
        self._locks: dict[str, asyncio.Lock] = {}
        self.stats = _StatCache()  # shared with audio serving: a verified WAV is not re-hashed
        # Audio-route verifications (open_audio) running at once, held by each verification until
        # its thread ends, even when its request was cancelled. Snapshot validation (_current)
        # is not under it: it is single-flight per project (the project lock), not bounded across
        # projects, and its WAV hashes are skipped while a file's identity is unchanged.
        self.verify_slots = asyncio.Semaphore(AUDIO_VERIFICATIONS)
        self.runs = 0  # engine narration-state runs (tests)

    def _lock(self, project_id: str) -> asyncio.Lock:
        return self._locks.setdefault(project_id, asyncio.Lock())

    def invalidate(self, project_id: str) -> None:
        """Drop the kept snapshot (the lock is kept on purpose, as for visuals)."""
        self._entries.pop(project_id, None)

    def _current(self, entry: _Entry) -> bool:
        data, root = entry.data, entry.root
        for rel, want in (data.get("inputs") or {}).items():
            if self.stats.sha(root, rel) != want:
                return False
        for rel, want in (data.get("image_inputs") or {}).items():
            if self.stats.sha(root, rel) != want:
                return False
        hashed = _hashed_audio(data)
        for rel, want in hashed.items():
            if self.stats.sha(root, rel, limit=MAX_AUDIO_BYTES) != want:
                return False
        return all(_identity(root, rel) == ident for rel, ident in entry.identities.items())

    def _capture(self, root: Path, data: dict[str, Any]) -> dict[str, tuple | None]:
        hashed = _hashed_audio(data)
        return {
            rel: _identity(root, rel)
            for rel in (data.get("audio_inputs") or {})
            if isinstance(rel, str) and rel not in hashed
        }

    async def _run(self, project_id: str, root: Path) -> dict[str, Any]:
        self.runs += 1
        data = await self.engine.narration_state(root, voices_dir=self.voices_dir)
        identities = await asyncio.to_thread(self._capture, root, data)
        self._entries[project_id] = _Entry(root, data, identities)
        return data

    async def fresh(self, project_id: str, root: Path) -> dict[str, Any]:
        """Run ``narration-state`` now (loading the studio, and after every write)."""
        async with self._lock(project_id):
            return await self._run(project_id, root)

    async def current(self, project_id: str, root: Path) -> dict[str, Any]:
        """The kept snapshot if every file it judged is unchanged; otherwise a new one.
        Single-flight: concurrent callers for one project wait for the same run."""
        async with self._lock(project_id):
            entry = self._entries.get(project_id)
            if (
                entry is not None
                and entry.root == root
                and await asyncio.to_thread(self._current, entry)
            ):
                return entry.data
            return await self._run(project_id, root)


def scene_record(snapshot: dict, scene_id: str) -> dict | None:
    for sc in snapshot.get("scenes") or []:
        if isinstance(sc, dict) and sc.get("scene_id") == scene_id:
            return sc
    return None


def _wav_ok(head: bytes) -> bool:
    """A RIFF/WAVE file (the engine publishes 48 kHz stereo 16-bit PCM)."""
    return len(head) >= 12 and head[:4] == b"RIFF" and head[8:12] == b"WAVE"


class VerifiedFile:
    """An open, verified media file (a scene WAV here; a video or captions file in
    ``app.production``): its descriptor (opened without following a symlink), size and stat
    identity at verification. ``code`` and ``noun`` name it in a refusal.

    Ownership: whoever holds it must call ``close()`` on every path (the audio response does,
    in ``finally``). ``close()`` is idempotent and thread-safe; a read after it fails instead
    of touching a reused descriptor number."""

    def __init__(
        self, fd: int, size: int, key: tuple, *, code: str = "audio_integrity", noun: str = "audio"
    ) -> None:
        self.fd, self.size, self.key = fd, size, key
        self.code, self.noun = code, noun
        self._lock = threading.Lock()
        # Last resort for an object dropped unclosed (a response never called): closes the
        # descriptor when collected. Detached by close(), so it never closes a reused number.
        self._finalizer = weakref.finalize(self, os.close, fd)

    def close(self) -> None:
        with self._lock:
            fd, self.fd = self.fd, -1
            if fd >= 0:
                self._finalizer.detach()
        if fd >= 0:
            os.close(fd)

    def _pread(self, n: int, pos: int) -> bytes:
        with self._lock:  # never pread a descriptor number already closed (and maybe reused)
            if self.fd < 0:
                raise MediaError(409, self.code, f"The {self.noun} stream was closed.")
            chunk = os.pread(self.fd, n, pos)
            same = stat_key(os.fstat(self.fd)) == self.key
        if len(chunk) != n or not same:
            raise MediaError(409, self.code, f"The {self.noun} file changed.")
        return chunk

    def chunks(self, start: int, end: int) -> Iterator[bytes]:
        """Bytes ``start..end`` (inclusive) in ``AUDIO_CHUNK`` pieces, read with ``pread`` from
        the verified descriptor. After each piece the file's identity is checked again; if the
        file was written meanwhile the stream stops (the client sees a truncated response,
        never other bytes under the verified hash). Closes the descriptor at the end."""
        try:
            pos = start
            while pos <= end:
                n = min(AUDIO_CHUNK, end - pos + 1)
                yield self._pread(n, pos)
                pos += n
        finally:
            self.close()


VerifiedAudio = VerifiedFile  # the M5 name


def open_audio(
    root: Path, rel: str, expected: str, scene_id: str, cache: _StatCache
) -> VerifiedAudio:
    """Open a published scene WAV for serving, verified:
    - the path has the engine's content-addressed shape and names ``expected``;
    - every component is opened without following a symlink;
    - the file is regular and at most ``MAX_AUDIO_BYTES``;
    - its bytes hash to ``expected`` and start with a RIFF/WAVE header.

    The hash is computed on this descriptor (streaming, ``AUDIO_CHUNK`` at a time) unless the
    stat cache already holds ``expected`` for exactly this identity (dev, inode, size, mtime,
    ctime), as it does after the snapshot re-validation. So repeated range requests for an
    unchanged file hash nothing, and memory stays bounded by one chunk."""
    m = AUDIO_PATH.fullmatch(rel or "")
    if m is None or m.group(1) != scene_id or not expected.startswith(m.group(2)):
        raise NarrationError(409, "audio_integrity", "The audio record does not name its file.")
    return _open_verified(root, rel, expected, cache)


def open_preview_audio(root: Path, rel: str, expected: str, cache: _StatCache) -> VerifiedAudio:
    """Open a preview WAV for serving: its path must be exactly the engine's content address
    (``render/tts/preview/<expected>.wav``); then the same checks as ``open_audio``. The
    preview index is informative only (D-126): the bytes, not the index, are trusted."""
    if not SHA_RE.fullmatch(expected or "") or rel != f"{PREVIEW_ROOT}/{expected}.wav":
        raise NarrationError(409, "audio_integrity", "The preview record does not name its file.")
    return _open_verified(root, rel, expected, cache)


def preview_record(snapshot: dict, sha256: str) -> dict | None:
    """The kept preview whose audio is ``sha256``, as the snapshot lists it (newest wins)."""
    for rec in reversed(snapshot.get("previews") or []):
        if isinstance(rec, dict) and rec.get("audio_sha256") == sha256:
            return rec
    return None


def _open_verified(root: Path, rel: str, expected: str, cache: _StatCache) -> VerifiedAudio:
    return open_verified(
        root, rel, expected, cache, limit=MAX_AUDIO_BYTES, head_ok=_wav_ok, head_size=12,
        code="audio_integrity", noun="audio", kind="a WAV file",
    )  # fmt: skip


def open_verified(  # noqa: PLR0913
    root: Path,
    rel: str,
    expected: str,
    cache: _StatCache,
    *,
    limit: int,
    head_ok,
    head_size: int,
    code: str,
    noun: str,
    kind: str,
) -> VerifiedFile:
    """Open ``root/rel`` for serving, verified: every component opened without following a
    symlink; a regular file of at most ``limit`` bytes; its bytes hash to ``expected``; its
    first ``head_size`` bytes pass ``head_ok`` (the file's format). The hash is computed on
    this descriptor, ``AUDIO_CHUNK`` at a time, unless the stat cache already holds
    ``expected`` for exactly this identity. Any refusal is ``MediaError(409, code)``."""
    try:
        fd = open_nofollow(root, rel)
    except OSError:
        fd = -1
    if fd is None:
        raise MediaError(409, code, f"The {noun} file is missing.", {"path": rel})
    if fd < 0:
        raise MediaError(409, code, f"The {noun} file is not a regular file.", {"path": rel})
    media = VerifiedFile(fd, 0, (), code=code, noun=noun)
    try:
        st = os.fstat(fd)
        if not stat.S_ISREG(st.st_mode) or st.st_size > limit:
            raise MediaError(409, code, f"The {noun} file is too large.")
        key = stat_key(st)
        if cache.known(root, rel, key) != expected:
            h, total = hashlib.sha256(), 0
            while chunk := os.pread(fd, AUDIO_CHUNK, total):
                total += len(chunk)
                if total > limit:
                    raise MediaError(409, code, f"The {noun} file is too large.")
                h.update(chunk)
            if stat_key(os.fstat(fd)) != key:
                raise MediaError(409, code, f"The {noun} file changed.")
            if h.hexdigest() != expected:
                raise MediaError(
                    409,
                    code,
                    f"The {noun} file's bytes do not match its recorded hash.",
                    {"path": rel},
                )
            cache.remember(root, rel, key, expected)
        if not head_ok(os.pread(fd, head_size, 0)):
            raise MediaError(409, code, f"The {noun} file is not {kind}.")
    except OSError:
        media.close()
        raise MediaError(409, code, f"The {noun} file cannot be read.") from None
    except MediaError:
        media.close()
        raise
    media.size, media.key = st.st_size, key
    return media


_RANGE = re.compile(r"^bytes=(\d*)-(\d*)$")


def byte_range(header: str | None, size: int) -> tuple[int, int] | None:
    """One ``Range: bytes=a-b`` (inclusive) within ``size``; None for no/ignored range.
    Raises ``MediaError(416)`` for an unsatisfiable or malformed one."""
    if header is None:
        return None
    m = _RANGE.fullmatch(header.strip())
    if m is None or (not m.group(1) and not m.group(2)):
        raise MediaError(416, "range_not_satisfiable", "Unsupported range.")
    if m.group(1):
        start = int(m.group(1))
        end = int(m.group(2)) if m.group(2) else size - 1
    else:  # suffix: the last N bytes
        n = int(m.group(2))
        start, end = max(0, size - n), size - 1
    end = min(end, size - 1)
    if start > end or start >= size:
        raise MediaError(416, "range_not_satisfiable", "Unsupported range.")
    return start, end
