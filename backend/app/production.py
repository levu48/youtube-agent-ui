"""Production (M6 UI-A, UI-B): the engine's ``production-state`` snapshot, kept current, and
each mode's video and its captions read by mode and expected content hash: the preview from
the preview composite's record, the release candidate from the engine's candidate manifest
(which binds the video and its captions together, so they always belong to each other).

The engine is authoritative. This module never writes a project file. It keeps the latest
``production-state`` result per project and, before that result authorises a media read,
checks again:

- every media file the snapshot reports with a SHA-256 and judges intact (the mode's video
  and its captions files), by that SHA-256 (through the stat cache, so an
  unchanged file is hashed once);
- the records the engine's verdicts come from (``state.json``, the package manifest, the
  package journal, the run record, the candidate manifest, the final review, the narration
  settings), by filesystem identity, captured right after the engine run.

Any difference runs ``production-state`` again, one run per project at a time. Writes never
use the kept snapshot: every build or plan pre-check runs ``production-state`` afresh, and
the engine checks its own revision again (``--expect-revision``).
"""

from __future__ import annotations

import asyncio
from collections.abc import Iterator
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from app import narration as N
from app.visuals import _StatCache

# The engine's fixed production paths (engine production/models.py). A record naming any
# other path is never served.
VIDEO_PATHS = {
    "preview": "render/production/preview/preview.mp4",
    "release": "render/production/release/final-candidate.mp4",
}
CAPTIONS_PATHS = {
    "preview": "render/production/preview/captions.vtt",
    "release": "render/production/release/captions.vtt",
}
MAX_CAPTIONS_BYTES = 16 * 1024 * 1024
MEDIA_VERIFICATIONS = 2  # whole-file hashes of new videos/captions running at once
# Records whose identity a kept snapshot depends on (any change: run production-state again).
ANCHORS = (
    "state.json",
    "input.json",
    "narration-settings.json",
    "review.json",
    "output/package.json",
    "render/production/manifest.json",
    "render/production/run.json",
    "render/production/release/candidate-manifest.json",
    "production-review.json",
    "production-review-history.json",
    "production-review.pending.json",
    "voice-clearance.json",
)

__all__ = ["CAPTIONS_PATHS", "VIDEO_PATHS", "ProductionSnapshots", "candidate_record",
           "captions_record", "open_captions", "open_video", "video_record"]  # fmt: skip


@dataclass
class _Entry:
    root: Path
    data: dict[str, Any]
    identities: dict[str, tuple | None] = field(default_factory=dict)


def _files(rec: object) -> Iterator[tuple[str, str]]:
    """``(path, sha256)`` of a file record the engine judged intact."""
    if (
        isinstance(rec, dict)
        and rec.get("intact") is True
        and isinstance(rec.get("path"), str)
        and isinstance(rec.get("sha256"), str)
        and N.SHA_RE.fullmatch(rec["sha256"])
    ):
        yield rec["path"], rec["sha256"]


def hashed_files(data: dict[str, Any]) -> dict[str, str]:
    """Every media file the snapshot reports as intact, with the hash it must still have."""
    out: dict[str, str] = {}
    for mode in (data.get("modes") or {}).values():
        if not isinstance(mode, dict):
            continue
        out.update(_files(mode.get("video")))
        caps = mode.get("captions") if isinstance(mode.get("captions"), dict) else {}
        for rec in (caps.get("files") or {}).values():
            out.update(_files(rec))
    cand = candidate_record(data)
    if cand is not None:
        out.update(_files(cand.get("video")))
        out.update(_files((cand.get("files") or {}).get(CAPTIONS_PATHS["release"])))
    # Not the package outputs: nothing is served from them, and output/ holds a full copy of
    # the video (hashing it would double the cost of every first media read).
    return out


class ProductionSnapshots:
    """The latest engine ``production-state`` per project, re-validated before each use."""

    def __init__(self, engine, *, max_video_bytes: int) -> None:
        self.engine = engine
        self.max_video_bytes = max_video_bytes
        self._entries: dict[str, _Entry] = {}
        self._locks: dict[str, asyncio.Lock] = {}
        self.stats = _StatCache()  # shared with media serving: a verified file is not re-hashed
        self.verify_slots = asyncio.Semaphore(MEDIA_VERIFICATIONS)
        self.runs = 0  # engine production-state runs (tests)

    def _lock(self, project_id: str) -> asyncio.Lock:
        return self._locks.setdefault(project_id, asyncio.Lock())

    def invalidate(self, project_id: str) -> None:
        self._entries.pop(project_id, None)

    def _current(self, entry: _Entry) -> bool:
        root = entry.root
        for rel, want in hashed_files(entry.data).items():
            if self.stats.sha(root, rel, limit=self.max_video_bytes) != want:
                return False
        return all(N._identity(root, rel) == ident for rel, ident in entry.identities.items())

    async def _run(self, project_id: str, root: Path) -> dict[str, Any]:
        self.runs += 1
        ids = lambda: {r: N._identity(root, r) for r in ANCHORS}  # noqa: E731
        before = await asyncio.to_thread(ids)
        data = await self.engine.production_state(root)
        after = await asyncio.to_thread(ids)
        if before == after:
            self._entries[project_id] = _Entry(root, data, after)
        else:  # a record changed while the engine read: use the result, never keep it
            self._entries.pop(project_id, None)
        return data

    async def fresh(self, project_id: str, root: Path) -> dict[str, Any]:
        """Run ``production-state`` now (loading the studio, and before every write)."""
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


def _mode_record(snapshot: dict, mode: str, key: str) -> dict | None:
    modes = snapshot.get("modes") if isinstance(snapshot.get("modes"), dict) else {}
    m = modes.get(mode) if isinstance(modes.get(mode), dict) else {}
    rec = m.get(key)
    return rec if isinstance(rec, dict) else None


def candidate_record(snapshot: dict) -> dict | None:
    """The release candidate as the engine reports it, if its manifest is valid (a
    ``problem`` means it is not)."""
    cand = snapshot.get("candidate")
    if not isinstance(cand, dict) or "problem" in cand or not isinstance(cand.get("files"), dict):
        return None
    return cand


def video_record(snapshot: dict, mode: str) -> dict | None:
    """The mode's video as the engine reports it: the preview composite's video
    (``modes.preview.video``), or the release candidate's (``candidate.video``), the exact
    file a final review is bound to."""
    if mode == "release":
        cand = candidate_record(snapshot)
        rec = cand.get("video") if cand else None
        return rec if isinstance(rec, dict) else None
    return _mode_record(snapshot, mode, "video")


def captions_record(snapshot: dict, mode: str) -> dict | None:
    """The mode's WebVTT captions file as the engine reports it (for the release, the file the
    candidate manifest binds to its video)."""
    if mode == "release":
        cand = candidate_record(snapshot)
        rec = (cand.get("files") or {}).get(CAPTIONS_PATHS["release"]) if cand else None
        return rec if isinstance(rec, dict) else None
    caps = _mode_record(snapshot, mode, "captions") or {}
    files = caps.get("files") if isinstance(caps.get("files"), dict) else {}
    rec = files.get("vtt")
    return rec if isinstance(rec, dict) else None


def _mp4_ok(head: bytes) -> bool:
    """An ISO base media file: its first box is ``ftyp`` (the engine writes H.264 MP4)."""
    return len(head) >= 12 and head[4:8] == b"ftyp"


def _vtt_ok(head: bytes) -> bool:
    """A WebVTT file: ``WEBVTT`` (after an optional BOM), then a space, tab or line break."""
    head = head.removeprefix(b"\xef\xbb\xbf")
    if not head.startswith(b"WEBVTT"):
        return False
    return len(head) == 6 or head[6:7] in (b" ", b"\t", b"\n", b"\r")


def open_video(
    root: Path, mode: str, rel: str, expected: str, cache: _StatCache, *, limit: int
) -> N.VerifiedFile:
    """Open a mode's video for serving: its path must be the engine's fixed path for that mode;
    then every component opened without following a symlink, a regular file of at most
    ``limit`` bytes (``YTA_MAX_VIDEO_BYTES``), its bytes hashing to ``expected`` and an
    ``ftyp`` box first."""
    if not N.SHA_RE.fullmatch(expected or "") or rel != VIDEO_PATHS.get(mode):
        raise N.MediaError(409, "video_integrity", "The video record does not name its file.")
    return N.open_verified(
        root, rel, expected, cache, limit=limit, head_ok=_mp4_ok, head_size=12,
        code="video_integrity", noun="video", kind="an MP4 video",
    )  # fmt: skip


def open_captions(
    root: Path, mode: str, rel: str, expected: str, cache: _StatCache
) -> N.VerifiedFile:
    """Open a mode's WebVTT captions for serving, verified as ``open_video`` (at most 16 MB,
    starting with ``WEBVTT``)."""
    if not N.SHA_RE.fullmatch(expected or "") or rel != CAPTIONS_PATHS.get(mode):
        raise N.MediaError(409, "captions_integrity", "The captions record does not name its file.")
    return N.open_verified(
        root, rel, expected, cache, limit=MAX_CAPTIONS_BYTES, head_ok=_vtt_ok, head_size=10,
        code="captions_integrity", noun="captions", kind="a WebVTT file",
    )  # fmt: skip
