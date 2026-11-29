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
"""

from __future__ import annotations

import asyncio
import hashlib
import os
import re
import stat
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from app.visuals import _UNREADABLE, SHA_RE, _StatCache, open_nofollow

MAX_AUDIO_BYTES = 512 * 1024 * 1024  # a scene WAV: 48 kHz stereo 16-bit is ~11.5 MB a minute
# The engine's content-addressed scene audio (``tts_cache.audio_file_name``):
# assets/audio/<scene id>-<first 12 hex of its SHA-256>.wav
AUDIO_PATH = re.compile(r"^assets/audio/([A-Za-z0-9][A-Za-z0-9_.-]{0,79})-([0-9a-f]{12})\.wav$")

__all__ = ["SHA_RE", "NarrationError", "NarrationSnapshots", "read_audio", "scene_record"]


class NarrationError(Exception):
    def __init__(self, status: int, code: str, message: str, details: dict | None = None):
        super().__init__(message)
        self.status, self.code, self.message, self.details = status, code, message, details or {}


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
        self._stats = _StatCache()
        self.runs = 0  # engine narration-state runs (tests)

    def _lock(self, project_id: str) -> asyncio.Lock:
        return self._locks.setdefault(project_id, asyncio.Lock())

    def invalidate(self, project_id: str) -> None:
        """Drop the kept snapshot (the lock is kept on purpose, as for visuals)."""
        self._entries.pop(project_id, None)

    def _current(self, entry: _Entry) -> bool:
        data, root = entry.data, entry.root
        for rel, want in (data.get("inputs") or {}).items():
            if self._stats.sha(root, rel) != want:
                return False
        for rel, want in (data.get("image_inputs") or {}).items():
            if self._stats.sha(root, rel) != want:
                return False
        hashed = _hashed_audio(data)
        for rel, want in hashed.items():
            if self._stats.sha(root, rel, limit=MAX_AUDIO_BYTES) != want:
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


def read_audio(root: Path, rel: str, expected: str, scene_id: str) -> bytes:
    """The exact bytes of a published scene WAV, verified:
    - the path has the engine's content-addressed shape and names ``expected``;
    - every component is opened without following a symlink;
    - the file is regular and at most ``MAX_AUDIO_BYTES``;
    - its bytes hash to ``expected`` and start with a RIFF/WAVE header."""
    m = AUDIO_PATH.fullmatch(rel or "")
    if m is None or m.group(1) != scene_id or not expected.startswith(m.group(2)):
        raise NarrationError(409, "audio_integrity", "The audio record does not name its file.")
    try:
        fd = open_nofollow(root, rel)
    except OSError:
        fd = -1
    if fd is None:
        raise NarrationError(409, "audio_integrity", "The audio file is missing.", {"path": rel})
    if fd < 0:
        raise NarrationError(
            409, "audio_integrity", "The audio file is not a regular file.", {"path": rel}
        )
    try:
        st = os.fstat(fd)
        if not stat.S_ISREG(st.st_mode) or st.st_size > MAX_AUDIO_BYTES:
            raise NarrationError(409, "audio_integrity", "The audio file is too large.")
        chunks, total = [], 0
        while chunk := os.read(fd, 1 << 20):
            total += len(chunk)
            if total > MAX_AUDIO_BYTES:
                raise NarrationError(409, "audio_integrity", "The audio file is too large.")
            chunks.append(chunk)
    except OSError:
        raise NarrationError(409, "audio_integrity", "The audio file cannot be read.") from None
    finally:
        os.close(fd)
    data = b"".join(chunks)
    if hashlib.sha256(data).hexdigest() != expected:
        raise NarrationError(
            409,
            "audio_integrity",
            "The audio file's bytes do not match its recorded hash.",
            {"path": rel},
        )
    if not _wav_ok(data[:12]):
        raise NarrationError(409, "audio_integrity", "The audio file is not a WAV file.")
    return data


_RANGE = re.compile(r"^bytes=(\d*)-(\d*)$")


def byte_range(header: str | None, size: int) -> tuple[int, int] | None:
    """One ``Range: bytes=a-b`` (inclusive) within ``size``; None for no/ignored range.
    Raises ``NarrationError(416)`` for an unsatisfiable or malformed one."""
    if header is None:
        return None
    m = _RANGE.fullmatch(header.strip())
    if m is None or (not m.group(1) and not m.group(2)):
        raise NarrationError(416, "range_not_satisfiable", "Unsupported range.")
    if m.group(1):
        start = int(m.group(1))
        end = int(m.group(2)) if m.group(2) else size - 1
    else:  # suffix: the last N bytes
        n = int(m.group(2))
        start, end = max(0, size - n), size - 1
    end = min(end, size - 1)
    if start > end or start >= size:
        raise NarrationError(416, "range_not_satisfiable", "Unsupported range.")
    return start, end
