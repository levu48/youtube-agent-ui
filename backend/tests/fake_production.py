"""Production commands of the fake engine (mirrors engine P1, D-127 at bf795b5, simplified).

``production-state --json`` prints the snapshot shape of the real engine
(``p1-production-state-1``): run (the lease), recovery, per-mode stages, voice, video,
captions, timeline and gates, the package, the candidate, G4, last_failure and revision.
``resume --through package --mode M --expect-revision R --json [--dry-run] [--chapters]``
plans or builds the preview: progress lines on stderr (logger
``youtube_agent.production.progress``), a small MP4 (an ``ftyp`` box first) and WebVTT/SRT
captions at the engine's fixed preview paths, a package and a metrics record. SIGINT records
the running stage ``interrupted`` and the later ones ``stale`` (exit 130), as the engine does.
``production-check`` and ``production-metrics`` print the QA report and the run metrics.

G1 is "approved" when ``review.json`` exists. The fake keeps its stage records in
``render/production/manifest.json`` (an anchor of the UI's kept snapshot). Release mode is
always blocked (G2, G3, G4), as on a fixture project.

Modes (FAKE_MODE): ``production_slow`` (each scene takes 0.3 s), ``production_fail`` (render
fails, exit 1 ``internal_error``), ``production_busy`` (another run holds the lease),
``production_recovery`` (an interrupted publication is pending), ``production_cli_captions``
(a CLI ``resume --through captions`` that re-runs render and captions and stops before
composite), ``production_captions_rebuilt`` (captions rebuilt, render and composite reused:
a genuine pair), ``production_composite_fail`` (a composite rebuild fails; the record keeps
the old video's hashes), ``production_terminated``
(resume exits 143, as on SIGTERM), ``production_blocked_long`` (an indented exit-16 refusal
longer than the job's stdout tail), ``production_state_fail``
(production-state exits 1), ``production_no_check`` (production-check exits 1). Every argv is
appended to ``production-calls.jsonl``.
"""

from __future__ import annotations

import hashlib
import json
import os
import struct
import sys
import time
from datetime import UTC, datetime
from pathlib import Path

MANIFEST = "render/production/manifest.json"
RUN = "render/production/run.json"
PREVIEW = "render/production/preview"
VIDEO = f"{PREVIEW}/preview.mp4"
VTT = f"{PREVIEW}/captions.vtt"
SRT = f"{PREVIEW}/captions.srt"
PACKAGE = "output/package.json"
METRICS = "render/production/metrics.json"
MEDIA = ("narration", "render", "captions", "composite", "package")
EARLY = ("intake", "draft", "research", "visuals", "reconcile")
REVISION_INPUTS = ("input.json", "review.json", "narration-settings.json", "storyboard.draft.json",
                   MANIFEST, RUN, PACKAGE)  # fmt: skip
CHECKLIST = [
    "Watched and listened to the whole candidate video (exact file and digest below).",
    "Vietnamese pronunciation of names, dates and quotations is acceptable.",
    "Narration keeps the factual nuance of the approved research; disputes are framed as such.",
    "Each image fits its scene's context; reconstructions/illustrations are labelled.",
    "Captions match the speech in order and timing; no cue is truncated.",
    "Citation and dispute labels are legible and attached to the right scenes.",
    "Credits, licences, voice and font attributions are complete.",
]
PROGRESS = "youtube_agent.production.progress"


def _now() -> str:
    return datetime.now(UTC).isoformat()


def _sha(p: Path) -> str | None:
    return hashlib.sha256(p.read_bytes()).hexdigest() if p.is_file() else None


def _load(root: Path, rel: str) -> dict | None:
    p = root / rel
    try:
        return json.loads(p.read_text("utf-8")) if p.is_file() else None
    except ValueError:
        return None


def _write(root: Path, rel: str, data: bytes | str | dict) -> str:
    p = root / rel
    p.parent.mkdir(parents=True, exist_ok=True)
    if isinstance(data, dict):
        data = json.dumps(data, indent=2, ensure_ascii=False)
    raw = data.encode() if isinstance(data, str) else data
    tmp = p.with_name(p.name + ".tmp")
    tmp.write_bytes(raw)
    tmp.replace(p)
    return hashlib.sha256(raw).hexdigest()


def _out(obj: dict, code: int = 0) -> int:
    print(json.dumps({"ok": True, **obj}, ensure_ascii=False, indent=2))
    return code


def _error(code: str, exit_code: int, message: str, **extra) -> int:
    print(json.dumps({"ok": False, "error": {"code": code, "exit_code": exit_code,
                      "message": message, **extra}}, ensure_ascii=False))  # fmt: skip
    print(f"error: {message}", file=sys.stderr)
    return exit_code


def _log(msg: str) -> None:
    ts = datetime.now().strftime("%Y-%m-%d %H:%M:%S,%f")[:-3]
    print(f"{ts} INFO {PROGRESS}: {msg}", file=sys.stderr, flush=True)


def _revision(root: Path) -> str:
    files = {n: _sha(root / n) for n in REVISION_INPUTS}
    blob = json.dumps({"files": files, "scheme": "fake-production-1"}, sort_keys=True)
    return hashlib.sha256(blob.encode()).hexdigest()


def _scenes(root: Path) -> list[str]:
    doc = _load(root, "storyboard.draft.json") or {}
    ids = [str(s.get("id")) for s in doc.get("scenes") or [] if isinstance(s, dict)]
    return ids or ["scene-001", "scene-002", "scene-003"]


def _settings_key(root: Path) -> str:
    return _sha(root / "narration-settings.json") or "default"


def _voice(root: Path) -> dict:
    s = _load(root, "narration-settings.json") or {}
    provider = s.get("provider") or "local"
    fixture = provider == "fixture"
    return {
        "provider": provider,
        "voice_id": "fixture-vi-low" if fixture else str(s.get("voice") or "vi_VN-test-medium"),
        "model_id": "fixture-tones-v1" if fixture else "piper",
        "model_weights_sha256": None if fixture else "a" * 64,
        "rights": "not_applicable" if fixture else "unknown",
        "licence": "test placeholder, not speech" if fixture else "CC-BY-4.0",
        "attribution": None,
        "synthetic_placeholder": fixture,
        "speed": float(s.get("speed") or 1.0),
        "language": "vi",
    }


def _gates(root: Path, mode: str) -> dict:
    return {
        "G1 editorial": "approved" if (root / "review.json").is_file() else "pending",
        "G2 research": "needs_review",
        "G3 visuals": "needs_review",
        "voice": "not_cleared (not_applicable)",
        "G4 final cut": "not applicable (preview)" if mode == "preview" else "candidate_missing",
    }


def _file(root: Path, rel: str, want: str | None) -> dict | None:
    if want is None:
        return None
    p = root / rel
    size = p.stat().st_size if p.is_file() else 0
    return {"path": rel, "sha256": want, "size": size, "intact": _sha(p) == want}


def _mp4(seconds: float, seed: str) -> bytes:
    """A tiny ISO-BMFF-looking file: an ``ftyp`` box, then filler (never decoded in tests)."""
    ftyp = struct.pack(">I4s4sI4s4s", 24, b"ftyp", b"isom", 0x200, b"isom", b"mp41")
    body = hashlib.sha256(f"{seed}:{seconds}".encode()).digest() * 64
    return ftyp + struct.pack(">I4s", 8 + len(body), b"free") + body


def _vtt(scenes: list[str]) -> str:
    cues = [f"{i + 1}\n00:00:{i * 4:02d}.000 --> 00:00:{i * 4 + 4:02d}.000\nCâu {s}.\n"
            for i, s in enumerate(scenes)]  # fmt: skip
    return "WEBVTT\n\n" + "\n".join(cues)


def _srt(scenes: list[str]) -> str:
    return "\n".join(f"{i + 1}\n00:00:{i * 4:02d},000 --> 00:00:{i * 4 + 4:02d},000\nCâu {s}.\n"
                     for i, s in enumerate(scenes))  # fmt: skip


# ---------------------------------------------------------------------- state


def _settings_changed(root: Path, stage: str) -> bool:
    """Whether a resume would narrate again (the engine's fingerprints, simplified). Like
    the engine, ``production-state`` never judges this: the stage stays ``completed``."""
    man = _load(root, MANIFEST) or {}
    return stage == "narration" and man.get("settings_key") != _settings_key(root)


def _stage_rows(root: Path, man: dict, mode: str) -> list[dict]:
    recs = ((man.get("modes") or {}).get(mode) or {}).get("stages") or {}
    rows: list[dict] = []
    upstream_bad: str | None = None
    for name in MEDIA:
        rec = recs.get(name)
        if rec is None:
            if upstream_bad is None:
                upstream_bad = name  # as the engine: "the earlier X stage is not run"
            continue
        status, why = rec["status"], None
        # As the engine (`outputs_intact`): a record with no output hashes is not intact, so
        # a stage that failed or was stopped on its first run reports false.
        outputs = rec.get("outputs") or {}
        intact = bool(outputs) and all(_sha(root / p) == h for p, h in outputs.items())
        if status == "completed" and not intact:
            status, why = "stale", "its output files changed"
        elif upstream_bad and status == "completed":
            earlier = recs.get(upstream_bad, {}).get("status", "not run")
            status, why = "stale", f"the earlier {upstream_bad} stage is {earlier}"
        if status != "completed" and upstream_bad is None:
            upstream_bad = name
        rows.append({
            "stage": name, "status": status, "recorded_status": rec["status"], "why": why,
            "outputs_intact": intact, "error_code": rec.get("error_code"), "blockers": [],
            "next_action": None, "started_at": rec.get("started_at"),
            "finished_at": rec.get("finished_at"), "attempts": rec.get("attempts", 1),
            "outputs": rec.get("outputs") or {},
        })  # fmt: skip
    return rows


def _mode_view(root: Path, man: dict, mode: str) -> dict:
    m = (man.get("modes") or {}).get(mode) or {}
    rows = _stage_rows(root, man, mode)
    out = {"stages": rows, "voice": None, "video": None, "captions": None, "timeline": None,
           "gates": _gates(root, mode)}  # fmt: skip
    if not rows:
        return out
    out["voice"] = m.get("voice")
    if m.get("video_sha256"):
        out["video"] = _file(root, VIDEO, m["video_sha256"])
    if m.get("vtt_sha256"):
        out["captions"] = {
            "files": {"srt": _file(root, SRT, m.get("srt_sha256")),
                      "vtt": _file(root, VTT, m["vtt_sha256"])},
            "report": {"timing_method": "narration_segment_aligned",
                       "timing_note": "Sentence starts follow the measured narration.",
                       "cues": len(m.get("scenes") or []), "coverage_ok": True, "problems": [],
                       "warnings": []},
            "status": "completed",
        }  # fmt: skip
    scenes = m.get("scenes") or []
    if scenes:
        out["timeline"] = {
            "total_frames": 120 * len(scenes), "duration_seconds": 4.0 * len(scenes), "fps": 30,
            "scenes": [{"id": s, "start_seconds": 4.0 * i, "frames": 120,
                        "narration_seconds": 3.9, "clip_seconds": 4.0}
                       for i, s in enumerate(scenes)],
            "black_segments": 0, "silence_segments": 0,
            "warnings": ["assets without verified rights (render is a draft, not publishable)"],
        }  # fmt: skip
    return out


def _package(root: Path, man: dict) -> dict | None:
    pkg = _load(root, PACKAGE)
    if not pkg:
        return None
    outputs = {rel: _file(root, rel, h) for rel, h in (pkg.get("outputs") or {}).items()}
    return {
        "mode": pkg["mode"], "built_at": pkg["built_at"], "title": pkg.get("title"),
        "measured_duration_seconds": pkg.get("measured_duration_seconds"), "outputs": outputs,
        "intact": all(o and o["intact"] for o in outputs.values()),
        "video": outputs.get("output/preview.mp4"),
        "qa": {"technical_pass": True, "release_ready": False,
               "blockers": ["research_review_needed", "visuals_selection_needed"]},
        "voice": pkg.get("voice"), "notice": "REVIEW PREVIEW - NOT FOR PUBLICATION",
        "candidate_manifest_sha256": None, "final_review_sha256": None, "final_reviewer": None,
    }  # fmt: skip


def _run_record(root: Path) -> dict | None:
    if os.environ.get("FAKE_MODE") == "production_busy":
        return {"command": "narrate", "pid": 4242, "started_at": _now()}
    run = _load(root, RUN)
    if not run:
        return None
    try:
        os.kill(int(run["pid"]), 0)
    except (OSError, ValueError, KeyError):
        return None  # the holder has gone: the lease is free
    return {k: run.get(k) for k in ("command", "pid", "started_at")}


def _recovery() -> bool:
    return os.environ.get("FAKE_MODE") == "production_recovery"


def _state(root: Path) -> dict:
    man = _load(root, MANIFEST) or {}
    recovery = _recovery()
    return {
        "schema_version": "p1-production-state-1",
        "project_id": "prj-fake",
        "language": "vi",
        "target_duration_seconds": 60,
        "run": _run_record(root),
        "recovery_required": recovery,
        "recovery": [{"kind": "package", "detail": "an interrupted package publication"}]
        if recovery
        else [],  # fmt: skip
        "modes": {m: _mode_view(root, man, m) for m in ("preview", "release")},
        "package": _package(root, man),
        "package_problem": None,
        "candidate": None,
        "final_review": {
            "status": "candidate_missing",
            "findings": [
                {
                    "severity": "blocker",
                    "stage": "package",
                    "code": "candidate_missing",
                    "artifact": None,
                    "detail": "no release candidate exists",
                    "next_action": "resume --through package --mode release",
                }
            ],
            "review": None,
            "checklist": CHECKLIST,
            "meaning": "G4 is a human final-cut review of one exact candidate.",
        },  # fmt: skip
        "media_stages": list(MEDIA),
        "last_failure": man.get("last_failure"),
        "revision": _revision(root),
    }


# ---------------------------------------------------------------------- resume


def _refusal(root: Path, o: dict) -> int | None:
    if _recovery():
        return _error("recovery_required", 9, "an interrupted publication must be recovered "
                      "first: run `ytagent resume --project-root <project>`")  # fmt: skip
    if _run_record(root):
        return _error("concurrency", 9, "another resume, production-review, narrate or "
                      "narration-settings is running for this project")  # fmt: skip
    want = o.get("expect-revision")
    if want is not None and want != _revision(root):
        return _error("revision_mismatch", 9, "the production state changed",
                      current_revision=_revision(root))  # fmt: skip
    return None


def _preflight(root: Path, mode: str) -> list[dict]:
    out = []
    if not (root / "review.json").is_file():
        out.append({"severity": "blocker", "stage": "draft", "code": "g1_not_current",
                    "artifact": "review.json", "detail": "G1: the draft is not approved",
                    "next_action": "ytagent draft-approve"})  # fmt: skip
    if mode == "release":
        out += [
            {"severity": "blocker", "stage": "research", "code": "research_review_needed",
             "artifact": None, "detail": "G2: research approval is not_approved",
             "next_action": "ytagent research-check"},
            {"severity": "blocker", "stage": "visuals", "code": "visuals_selection_needed",
             "artifact": None, "detail": "G3: 3 scene(s) have no selected, applied image",
             "next_action": "ytagent visuals-apply"},
        ]  # fmt: skip
    return out


def _plan(root: Path, mode: str, chapters: bool) -> int:
    state = _state(root)
    pre = _preflight(root, mode)
    if _recovery():
        pre = [{"severity": "blocker", "stage": "recovery", "code": "recovery_required",
                "artifact": None, "detail": "an interrupted package publication is pending",
                "next_action": "ytagent resume --project-root <project>"}]  # fmt: skip
    rows = {r["stage"]: r for r in state["modes"][mode]["stages"]}
    stages: list[dict] = []
    # As the engine at bf795b5 (`_plan_resume`): a blocker stops the plan (narration is
    # `blocked` only when the stop is narration itself; this fake has no narration blocker);
    # narration, render and captions are `reuse`, `run` (the first one needing work) or
    # `after_upstream`; composite is `run` when it has no intact video and otherwise
    # `checked_at_run_time`, and package is always `checked_at_run_time` unless upstream runs.
    upstream: str | None = None
    for name in MEDIA:
        r = rows.get(name)
        current = r is not None and r["status"] == "completed"
        if pre:
            stages.append({"stage": name, "action": "not_reached", "reasons": []})
        elif upstream:
            stages.append({"stage": name, "action": "after_upstream",
                           "reasons": [f"decided after {upstream} runs"]})  # fmt: skip
        elif name == "composite":
            # As the engine: judged by an intact video, not by the record's status (a failed
            # or stopped rebuild keeps the old, still intact video's hashes).
            if r is not None and r["outputs"] and r["outputs_intact"]:
                why = "the overlay plan is rebuilt and compared; an unchanged video is reused"
                stages.append({"stage": name, "action": "checked_at_run_time", "reasons": [why]})
            else:
                stages.append({"stage": name, "action": "run",
                               "reasons": [f"no intact composited {mode} video"]})  # fmt: skip
                upstream = name
        elif name == "package":
            why = "the package files are rebuilt in memory and published only if they differ"
            stages.append({"stage": name, "action": "checked_at_run_time", "reasons": [why]})
        elif current and not _settings_changed(root, name):
            stages.append({"stage": name, "action": "reuse", "reasons": []})
        else:
            why = (
                f"never run in {mode} mode"
                if r is None
                else f"stage is {r['status']}"
                if not current
                else "the voice changed"
            )
            stages.append({"stage": name, "action": "run", "reasons": [why]})
            upstream = name
    rebuild = not pre and any(s["action"] in ("run", "after_upstream") for s in stages)
    return _out({
        "status": "dry_run", "dry_run": True, "revision": state["revision"], "run": state["run"],
        "mode": mode, "through": "package", "chapters": chapters,
        "stops_at": pre[0]["stage"] if pre else None, "preflight": pre, "stages": stages,
        "voice": _voice(root), "would_rebuild": rebuild,
    })  # fmt: skip


class _Build:
    def __init__(self, root: Path, mode: str, chapters: bool) -> None:
        self.root, self.mode, self.chapters = root, mode, chapters
        self.man = _load(root, MANIFEST) or {}
        self.m = self.man.setdefault("modes", {}).setdefault(mode, {})
        self.recs = self.m.setdefault("stages", {})
        self.scenes = _scenes(root)
        self.slow = os.environ.get("FAKE_MODE") == "production_slow"
        self.run_id = datetime.now(UTC).strftime("%Y%m%dT%H%M%SZ") + "-" + os.urandom(4).hex()
        self.started = _now()
        self.t0 = time.monotonic()
        self.reused: list[str] = []
        self.current: str | None = None
        self.ran = False  # a stage ran in this build: every later one runs too
        # As `ytagent resume --through captions` after a full build, with render changed:
        # render and captions get new records, composite keeps its old one (the engine never
        # invalidates a later stage's record when an earlier one runs again).
        self.cli_through_captions = os.environ.get("FAKE_MODE") == "production_cli_captions"
        # Captions rebuilt (their files were deleted, or their fingerprint changed) while
        # render and composite are reused: a genuine pair, whose composite keeps its old times.
        self.captions_rebuilt = os.environ.get("FAKE_MODE") == "production_captions_rebuilt"
        # A composite rebuild that fails after a completed build: the record keeps the old,
        # still intact video's hashes, as the engine updates it in place.
        self.composite_fail = os.environ.get("FAKE_MODE") == "production_composite_fail"

    def save(self) -> None:
        _write(self.root, MANIFEST, self.man)

    def stage(self, name: str, fn) -> None:
        rows = {r["stage"]: r for r in _stage_rows(self.root, self.man, self.mode)}
        tag = f"{name} ({self.mode})"
        _log(f"stage {tag}: started")
        current = rows.get(name, {}).get("status") == "completed"
        forced = (
            (self.cli_through_captions and name == "render")
            or (self.captions_rebuilt and name == "captions")
            or (self.composite_fail and name == "composite")
        )
        # Composite's reuse key covers render's outputs, not the captions (engine _composite_fp).
        after = self.ran and not (self.captions_rebuilt and name in ("composite", "package"))
        if current and not forced and not after and not _settings_changed(self.root, name):
            self.reused.append(name)
            _log(f"stage {tag}: completed (reused)")
            return
        self.current = name
        self.ran = True
        # As engine bf795b5: the captions and package stages record no started_at.
        started = None if name in ("captions", "package") else _now()
        # As the engine: the record is updated in place, so a stage that fails or is stopped
        # keeps the output hashes of its last completed run (its files may still be intact).
        old = (self.recs.get(name) or {}).get("outputs") or {}
        rec = {"status": "running", "started_at": started, "attempts": 1, "outputs": old}
        self.recs[name] = rec
        outputs = fn(tag)
        rec.update(status="completed", finished_at=_now(), outputs=outputs, why=None,
                   error_code=None)  # fmt: skip
        self.save()
        self.current = None
        _log(f"stage {tag}: completed")

    def narration(self, tag: str) -> dict:
        self.man["settings_key"] = _settings_key(self.root)
        self.m["voice"] = _voice(self.root)
        self.m["scenes"] = self.scenes
        out = {}
        for i, s in enumerate(self.scenes, 1):
            if self.slow:
                time.sleep(0.3)
            rel = f"assets/audio/{s}-fake.wav"
            out[rel] = _write(self.root, rel, f"RIFF{s}{self.man['settings_key']}")
            _log(f"{tag}: scene {i}/{len(self.scenes)} {s}: generated (3.9s)")
        return out

    def render(self, tag: str) -> dict:
        if os.environ.get("FAKE_MODE") == "production_fail":
            raise RuntimeError("render failed: ffmpeg exited 1")
        for i, s in enumerate(self.scenes, 1):
            if self.slow:
                time.sleep(0.3)
            _log(f"{tag}: scene {i}/{len(self.scenes)} {s}: rendered")
        # As the engine: render records its base video (`render/production/<mode>/base-video.mp4`).
        rel = f"render/production/{self.mode}/base-video.mp4"
        seed = f"base:{self.man['settings_key']}"
        return {rel: _write(self.root, rel, _mp4(4.0 * len(self.scenes), seed))}

    def captions(self, tag: str) -> dict:
        self.m["vtt_sha256"] = _write(self.root, VTT, _vtt(self.scenes))
        self.m["srt_sha256"] = _write(self.root, SRT, _srt(self.scenes))
        return {VTT: self.m["vtt_sha256"], SRT: self.m["srt_sha256"]}

    def composite(self, tag: str) -> dict:
        if self.composite_fail:
            raise RuntimeError("composite failed: ffmpeg exited 1")
        seed = f"{self.man['settings_key']}:{self.chapters}"
        self.m["video_sha256"] = _write(self.root, VIDEO, _mp4(4.0 * len(self.scenes), seed))
        return {VIDEO: self.m["video_sha256"]}

    def package(self, tag: str) -> dict:
        outputs = {
            "output/preview.mp4": _write(self.root, "output/preview.mp4",
                                         (self.root / VIDEO).read_bytes()),
            "output/captions.vtt": _write(self.root, "output/captions.vtt",
                                          (self.root / VTT).read_bytes()),
            "output/report.md": _write(self.root, "output/report.md", "# Report\n"),
        }  # fmt: skip
        _write(self.root, PACKAGE, {
            "mode": self.mode, "built_at": _now(), "title": "Bản nháp",
            "measured_duration_seconds": 4.0 * len(self.scenes), "outputs": outputs,
            "voice": self.m.get("voice"),
        })  # fmt: skip
        return outputs

    def metrics(self, outcome: str, error_code: str | None) -> None:
        doc = _load(self.root, METRICS) or {"runs": []}
        doc["runs"].append({
            "schema_version": "m7-metrics-1", "run_id": self.run_id, "project_id": "prj-fake",
            "mode": self.mode, "through": "package", "started_at": self.started,
            "finished_at": _now(), "outcome": outcome, "error_code": error_code,
            "stopped_at": self.current, "target_seconds": 60,
            "measured_video_seconds": 4.0 * len(self.scenes),
            "wall_seconds": round(time.monotonic() - self.t0, 3),
            "active_seconds": round(time.monotonic() - self.t0, 3),
            "stages": [{"name": n, "mode": self.mode, "status": "completed",
                        "wall_seconds": 0.01, "reused": n in self.reused, "detail": {}}
                       for n in MEDIA if n in self.recs],
            "scenes": {"total": len(self.scenes), "render_cache_hits": 0,
                       "rendered": len(self.scenes)},
            "tts": {"cache_hits": 0, "synthesized": len(self.scenes), "retries": 0},
            "retries": {"transient": 0, "permanent": 0},
            "resources": {"peak_rss_bytes": 1000000},
            "providers": {"estimated_usd": 0.0, "known_billed_usd": None,
                          "pricing_basis": "no paid provider was selected (default spend $0)",
                          "paid_calls": 0, "network_requests": 0, "generated_images": 0},
            "environment": {"engine": "fake"}, "limitations": [],
        })  # fmt: skip
        _write(self.root, METRICS, doc)

    def fail(self, status: str, code: str) -> None:
        name = self.current
        if name is None:
            return
        self.recs[name].update(status=status, finished_at=_now(), error_code=code)
        self.man["last_failure"] = f"{name}: {status}"
        self.save()

    def run(self) -> int:
        _write(self.root, RUN, {"command": "resume", "pid": os.getpid(), "started_at": _now(),
                                "run_id": self.run_id})  # fmt: skip
        try:
            for name in EARLY:
                _log(f"stage {name}: started")
                _log(f"stage {name}: completed (reused)")
            through = "captions" if self.cli_through_captions else "package"
            for name in MEDIA[: MEDIA.index(through) + 1]:
                self.stage(name, getattr(self, name))
        except KeyboardInterrupt:
            self.fail("interrupted", "KeyboardInterrupt")
            _log(f"stage {self.current} ({self.mode}): interrupted")
            self.metrics("interrupted", "interrupted")
            return _error("interrupted", 130, "interrupted; run resume again to continue")
        except RuntimeError as exc:
            self.fail("failed", "internal_error")
            self.metrics("failed", "internal_error")
            return _error("internal_error", 1, str(exc))
        finally:
            (self.root / RUN).unlink(missing_ok=True)
        self.man["last_failure"] = None
        self.save()
        self.metrics("completed", None)
        rows = _stage_rows(self.root, self.man, self.mode)
        return _out({
            "status": "completed", "dry_run": False, "run_id": self.run_id, "mode": self.mode,
            "through": "package", "stopped_at": None, "reached": "package",
            "stages": dict.fromkeys(EARLY, "completed") | {r["stage"]: r["status"] for r in rows},
            "reused": [*EARLY, *self.reused], "already_current": len(self.reused) == len(MEDIA),
            "findings": [], "deliverables": {VIDEO: self.m.get("video_sha256")},
            "revision": _revision(self.root),
        })  # fmt: skip


def _resume(root: Path, o: dict, argv: list[str]) -> int:
    mode = o.get("mode", "preview")
    if o.get("through") != "package" or mode not in ("preview", "release"):
        return _error("invalid_input", 2, "--through package and --mode preview|release")
    if "--json" not in argv:
        return _error("invalid_input", 2, "the fake supports --json only")
    chapters = "--chapters" in argv
    if "--dry-run" in argv:  # as the engine: no lock, so a held lease or recovery is planned
        want = o.get("expect-revision")
        if want is not None and want != _revision(root):
            return _error("revision_mismatch", 9, "the production state changed",
                          current_revision=_revision(root))  # fmt: skip
        return _plan(root, mode, chapters)
    if (r := _refusal(root, o)) is not None:
        return r
    fake = os.environ.get("FAKE_MODE")
    if fake == "production_terminated":  # the backend stopping: resume's SIGTERM handler
        return _error("terminated", 143, "terminated; run resume again to continue")
    if fake == "production_blocked_long":  # a refusal longer than the kept stdout tail
        many = [{"severity": "blocker", "stage": "visuals", "code": "visuals_selection_needed",
                 "artifact": None, "detail": f"scene {i}", "next_action": None}
                for i in range(120)]  # fmt: skip
        err = {"code": "production_blocked", "exit_code": 16, "message": "blocked",
               "details": {"findings": many}}  # fmt: skip
        print(json.dumps({"ok": False, "error": err}, indent=2))
        return 16
    pre = _preflight(root, mode)
    if pre:
        return _error("production_blocked", 16, f"{pre[0]['stage']}: {pre[0]['detail']}",
                      details={"findings": pre})  # fmt: skip
    return _Build(root, mode, chapters).run()


# ---------------------------------------------------------------------- reports


def _check(root: Path, mode: str) -> int:
    if os.environ.get("FAKE_MODE") == "production_no_check":
        print("error: boom", file=sys.stderr)
        return 1
    state = _state(root)
    built = bool(state["modes"][mode]["video"])
    blockers = _preflight(root, mode)
    if not built:
        blockers.append({"severity": "blocker", "stage": "package", "code": "video_missing",
                         "artifact": VIDEO, "detail": "no video has been built",
                         "next_action": f"resume --through package --mode {mode}"})  # fmt: skip
    report = {
        "schema_version": "m7-qa-1", "mode": mode, "project_id": "prj-fake", "title": "Bản nháp",
        "language": "vi", "technical_pass": built, "release_ready": False,
        "target_duration_seconds": 60, "measured_duration_seconds": 12.0 if built else None,
        "caption_timing_method": "narration_segment_aligned" if built else None,
        "gates": _gates(root, mode), "blockers": blockers,
        "warnings": [{"severity": "warning", "stage": "captions",
                      "code": "approximate_caption_timing", "artifact": None,
                      "detail": "caption timing inside each sentence is approximate",
                      "next_action": None}],
        "info": [], "unverified_claims": [], "deliverables": {},
        "duration": {"policy_version": "m7-duration-1", "profile": "short", "target_seconds": 60,
                     "acceptable_range_seconds": [54, 66], "soft_range_seconds": [48, 72]},
        "coverage": {}, "human_checklist": CHECKLIST,
        "note": "technical checks only; not editorial approval",
    }  # fmt: skip
    return _out(report, 16 if blockers else 0)


def _metrics(root: Path, run_id: str | None) -> int:
    runs = (_load(root, METRICS) or {}).get("runs") or []
    if run_id:
        hit = [r for r in runs if r["run_id"] == run_id]
        if not hit:
            return _error("invalid_input", 2, f"no metrics for run {run_id}")
        return _out(hit[0])
    history = [{k: r.get(k) for k in ("run_id", "mode", "outcome", "wall_seconds")}
               | {"rendered": r["scenes"]["rendered"], "synthesized": r["tts"]["synthesized"]}
               for r in runs]  # fmt: skip
    return _out({"runs": len(runs), "latest": runs[-1] if runs else None, "history": history})


def main(cmd: str, root: Path, o: dict, argv: list[str]) -> int:
    with open(root / "production-calls.jsonl", "a", encoding="utf-8") as fh:
        fh.write(json.dumps({"argv": argv}) + "\n")
    if cmd == "production-state":
        if os.environ.get("FAKE_MODE") == "production_state_fail":
            print("error: boom", file=sys.stderr)
            return 1
        return _out(_state(root))
    if cmd == "resume":
        return _resume(root, o, argv)
    if cmd == "production-check":
        return _check(root, o.get("mode", "preview"))
    if cmd == "production-metrics":
        return _metrics(root, o.get("run"))
    return _error("invalid_input", 2, f"unknown command {cmd}")
