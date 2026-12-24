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
blocked by G2 and G3, as on a fixture project, unless the project's idea contains
``[release]``: then every objective release gate passes (G2 approved, G3 ready, the voice
cleared; a fixture voice is still ``voice_placeholder``, as in the engine) and the release
path of engine P2 (D-129) works as captured from the real engine:
``resume --mode release`` builds the candidate (``render/production/release/``, its manifest
binding the video and captions) and stops at the package stage with exit 16 and a G4 finding
(``needs_final_review``, ``final_review_rejected`` or ``final_review_stale``) until
``production-review`` approves that exact candidate; the next release run publishes
``output/video.mp4``. ``production-review --json --expect-revision --expect-candidate``
records each decision in a hash-chained history (``production-review-history.json``).

Modes (FAKE_MODE): ``production_slow`` (each scene takes 0.3 s), ``production_fail`` (render
fails, exit 1 ``internal_error``), ``production_busy`` (another run holds the lease),
``production_review_crash`` (a G4 decision killed after the history's commit point: pending),
``production_inputs_moved`` (a release run refused with the engine's exit 9 "release inputs
changed while the package was being prepared"), ``production_recovery`` (an interrupted
publication is pending), ``production_cli_captions``
(a CLI ``resume --through captions`` that re-runs render and captions and stops before
composite), ``production_captions_rebuilt`` (captions rebuilt, render and composite reused:
a genuine pair), ``production_composite_fail`` (a composite rebuild fails; the record keeps
the old video's hashes), ``production_terminated``
(resume exits 143, as on SIGTERM), ``production_blocked_long`` (an indented exit-16 refusal
longer than the job's stdout tail), ``production_state_fail``
(production-state exits 1), ``production_no_check`` (production-check exits 1),
``production_review_hang`` (production-review records the decision, then does not answer),
``production_history_damaged`` (the G4 history is reported damaged), ``production_no_p2`` (an
engine before P2: no G4 history in the snapshot), ``production_release_fail``
(release checks fail when approving: ``release_blocked``). Every argv is appended to
``production-calls.jsonl``.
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
RELEASE = "render/production/release"
CAND = f"{RELEASE}/candidate-manifest.json"
REVIEW = "production-review.json"
HISTORY = "production-review-history.json"
PENDING = "production-review.pending.json"  # engine P2 (review_history.FINAL_REVIEW_PENDING)
PATHS = {
    "preview": {"video": VIDEO, "vtt": VTT, "srt": SRT},
    "release": {"video": f"{RELEASE}/final-candidate.mp4", "vtt": f"{RELEASE}/captions.vtt",
                "srt": f"{RELEASE}/captions.srt"},
}  # fmt: skip
G4_MEANING = (
    "A named reviewer watched and listened to this exact candidate video and checked its "
    "captions, credits, sources and on-screen labels. It is an editorial sign-off, not legal "
    "advice, not a guarantee of historical truth, and not an upload."
)
NOT_PEOPLE = {"test", "reviewer", "your name", "admin", "user"}
MEDIA = ("narration", "render", "captions", "composite", "package")
EARLY = ("intake", "draft", "research", "visuals", "reconcile")
REVISION_INPUTS = ("input.json", "review.json", "narration-settings.json", "storyboard.draft.json",
                   MANIFEST, PACKAGE, CAND, REVIEW, HISTORY, PENDING)  # fmt: skip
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


def _release_ready(root: Path) -> bool:
    """Every objective release gate passes (the idea contains ``[release]``)."""
    inp = _load(root, "input.json") or {}
    return "[release]" in str(inp.get("idea") or "")


def _gates(root: Path, mode: str) -> dict:
    ready = _release_ready(root)
    if mode == "preview":
        g4 = "not applicable (preview)"
    else:
        status, _f, review = _g4(root)
        g4 = f"approved by {review['reviewer']}" if status == "approved" and review else status
    return {
        "G1 editorial": "approved" if (root / "review.json").is_file() else "pending",
        "G2 research": "approved" if ready else "needs_review",
        "G3 visuals": "ready" if ready else "needs_review",
        "voice": "human_attestation (voice-clearance.json)"
        if ready
        else "not_cleared (not_applicable)",
        "G4 final cut": g4,
    }


# ---------------------------------------------------------------------- G4 (engine P2)


class _InputsMoved(Exception):
    """The engine's ConcurrencyError for release inputs that moved during the run (exit 9)."""


def _g4_finding(code: str, detail: str, nxt: str | None) -> dict:
    return {"severity": "blocker", "stage": "package", "code": code, "artifact": None,
            "detail": detail, "next_action": nxt}  # fmt: skip


def _candidate(root: Path) -> dict | None:
    cm_sha = _sha(root / CAND)
    if cm_sha is None:
        return None
    cm = _load(root, CAND) or {}
    files = {rel: _file(root, rel, h) for rel, h in sorted((cm.get("files") or {}).items())}
    return {"manifest": CAND, "manifest_sha256": cm_sha, "video": files.get(cm.get("video")),
            "files": files, "current": all(f and f["intact"] for f in files.values())}  # fmt: skip


def _history(root: Path) -> dict:
    data = (root / HISTORY).read_bytes() if (root / HISTORY).is_file() else None
    entries = (json.loads(data) or {}).get("entries", []) if data else []
    damaged = os.environ.get("FAKE_MODE") == "production_history_damaged"
    problems = ["entry fr-00001: prev_sha256 does not chain"] if damaged else []
    return {"file": HISTORY, "sha256": hashlib.sha256(data).hexdigest() if data else None,
            "intact": not problems, "problems": problems,
            "entries": [] if problems else entries,
            "pending": None if problems else _pending_id(root, entries),
            "changed_outside_tool": False}  # fmt: skip


def _pending_id(root: Path, entries: list[dict]) -> str | None:
    """As the engine (review_history.pending_entry; never for a damaged history, which the
    caller checks): the marker names the history's last decision by id and digest, that
    decision carries a review, and the review file is still the one that decision started
    from (its write never happened). A file that is neither was changed by hand after the
    write: not pending, never written back."""
    if os.environ.get("FAKE_MODE") == "production_history_damaged":
        return None
    marker = _load(root, PENDING)
    if not marker or not entries or marker.get("entry_id") != entries[-1]["id"]:
        return None
    last = entries[-1]
    digest = hashlib.sha256(json.dumps(last, sort_keys=True).encode()).hexdigest()
    if marker.get("entry_sha256") != digest or not last.get("review"):
        return None
    started, wrote = last["previous_file_sha256"], last["review_file_sha256"]
    return last["id"] if _sha(root / REVIEW) == started != wrote else None


def _complete_pending(root: Path) -> str | None:
    """As the engine's complete_pending (run by resume and production-review first): write
    the review the pending decision recorded, then remove the marker."""
    if not (root / PENDING).exists():
        return None
    doc = _load(root, HISTORY) or {"entries": []}
    pid = _pending_id(root, doc["entries"])
    if pid is not None:
        raw = json.dumps(doc["entries"][-1]["review"], indent=2, ensure_ascii=False).encode()
        _write(root, REVIEW, raw)
    (root / PENDING).unlink(missing_ok=True)
    return pid


def _g4(root: Path) -> tuple[str, list[dict], dict | None]:
    """G4 as the engine judges it: (status, findings, the recorded review)."""
    review = _load(root, REVIEW)
    cand = _candidate(root)
    if cand is None:
        f = _g4_finding("candidate_missing", "no release candidate exists",
                        "resume --through package --mode release")  # fmt: skip
        return "candidate_missing", [f], review
    video = cand["video"] or {}
    nxt = (f"watch {PATHS['release']['video']} completely, then ytagent production-review "
           "--reviewer 'Your name' --decision approve --confirm-checklist")  # fmt: skip
    if not cand["current"]:
        f = _g4_finding("candidate_changed", "candidate files changed after the candidate was "
                        "built", "resume --through package --mode release")  # fmt: skip
        return "candidate_changed", [f], review
    doc = _load(root, HISTORY) or {"entries": []}
    if (pid := _pending_id(root, doc["entries"])) is not None:
        e = doc["entries"][-1]
        f = _g4_finding("final_review_pending", f"G4: the {e['action']} recorded by "
                        f"{e['by_reviewer']} ({pid}) was not written to {REVIEW}; the file is "
                        "not the current decision",
                        "ytagent resume or ytagent production-review completes it")  # fmt: skip
        return "final_review_pending", [f], review
    if review is None:
        f = _g4_finding("needs_final_review", f"G4: no final human review of candidate "
                        f"{cand['manifest_sha256'][:12]} (video {video.get('sha256', '')[:12]})",
                        nxt)  # fmt: skip
        return "needs_final_review", [f], review
    # As the engine (orchestrator.py, P2): a rejection is reported before the candidates are
    # compared, so a new candidate built after a rejection is still final_review_rejected.
    if review["decision"] != "approve":
        f = _g4_finding("final_review_rejected", f"{review['reviewer']} rejected the candidate: "
                        f"{review.get('comment') or 'no comment'}",
                        "fix the issues, rebuild the candidate, review again")  # fmt: skip
        return "final_review_rejected", [f], review
    if review["candidate_manifest_sha256"] != cand["manifest_sha256"]:
        f = _g4_finding("final_review_stale", "the final review is for a different candidate "
                        "(it is never carried forward)", nxt)  # fmt: skip
        return "final_review_stale", [f], review
    return "approved", [], review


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
    paths = PATHS[mode]
    if m.get("video_sha256"):
        out["video"] = _file(root, paths["video"], m["video_sha256"])
    if m.get("vtt_sha256"):
        out["captions"] = {
            "files": {"srt": _file(root, paths["srt"], m.get("srt_sha256")),
                      "vtt": _file(root, paths["vtt"], m["vtt_sha256"])},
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
    release = pkg["mode"] == "release"
    return {
        "mode": pkg["mode"], "built_at": pkg["built_at"], "title": pkg.get("title"),
        "measured_duration_seconds": pkg.get("measured_duration_seconds"), "outputs": outputs,
        "intact": all(o and o["intact"] for o in outputs.values()),
        "video": outputs.get("output/video.mp4" if release else "output/preview.mp4"),
        "qa": {"technical_pass": True, "release_ready": True, "blockers": []} if release
        else {"technical_pass": True, "release_ready": False,
              "blockers": ["research_review_needed", "visuals_selection_needed"]},
        "voice": pkg.get("voice"),
        "notice": "Release-ready local package for a human upload decision; nothing was "
        "uploaded." if release else "REVIEW PREVIEW - NOT FOR PUBLICATION",
        "candidate_manifest_sha256": pkg.get("candidate_manifest_sha256"),
        "final_review_sha256": pkg.get("final_review_sha256"),
        "final_reviewer": pkg.get("final_reviewer"),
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


def _final_review(root: Path) -> dict:
    status, findings, review = _g4(root)
    out = {"status": status, "findings": findings, "review": review, "checklist": CHECKLIST,
           "meaning": G4_MEANING, "history": _history(root)}  # fmt: skip
    if os.environ.get("FAKE_MODE") == "production_no_p2":  # an engine before P2 (D-129)
        del out["history"]
    return out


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
        "candidate": _candidate(root),
        "final_review": _final_review(root),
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
    if mode == "release" and _release_ready(root) and _voice(root)["synthetic_placeholder"]:
        prov = _voice(root)["provider"]
        out.append({"severity": "blocker", "stage": "narration", "code": "voice_placeholder",
                    "artifact": None,
                    "detail": f"{prov} produces test tones, not speech: never publishable",
                    "next_action": "narrate with a real voice (--tts-provider local)"})  # fmt: skip
    if mode == "release" and not _release_ready(root):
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
    if mode == "release":  # as the engine: reconcile (the storyboard export) comes first
        if pre:
            stages.append({"stage": "reconcile", "action": "blocked", "reasons": ["stopped here"]})
        elif rows:
            stages.append({"stage": "reconcile", "action": "reuse", "reasons": []})
        else:
            why = ["exports the approved draft to storyboard.json"]
            stages.append({"stage": "reconcile", "action": "run", "reasons": why})
            upstream = "reconcile"
    for name in MEDIA:
        r = rows.get(name)
        current = r is not None and r["status"] == "completed"
        if pre:
            stages.append({"stage": name, "action": "not_reached", "reasons": []})
        elif upstream:
            reasons = [f"decided after {upstream} runs"]
            if mode == "release" and name == "package":
                reasons.append(
                    "G4 is judged against the candidate this run builds: a changed "
                    "candidate needs a new review before it can be published"
                )
            stages.append({"stage": name, "action": "after_upstream", "reasons": reasons})
        elif name == "composite":
            # As the engine: judged by an intact video, not by the record's status (a failed
            # or stopped rebuild keeps the old, still intact video's hashes). A video that was
            # changed or removed is run (a lost candidate video is rebuilt; bit-exact, so the
            # same candidate).
            if r is not None and r["outputs"] and r["outputs_intact"]:
                why = "the overlay plan is rebuilt and compared; an unchanged video is reused"
                stages.append({"stage": name, "action": "checked_at_run_time", "reasons": [why]})
            else:
                stages.append({"stage": name, "action": "run",
                               "reasons": [f"no intact composited {mode} video"]})  # fmt: skip
                upstream = name
        elif name == "package":
            reasons = _package_reasons(root)
            if mode != "release":
                reasons = reasons[:1]
            stages.append({"stage": name, "action": "checked_at_run_time", "reasons": reasons})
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
    rebuild = not pre and any(
        s["action"] in ("run", "after_upstream") for s in stages if s["stage"] != "reconcile"
    )
    return _out({
        "status": "dry_run", "dry_run": True, "revision": state["revision"], "run": state["run"],
        "mode": mode, "through": "package", "chapters": chapters,
        "stops_at": pre[0]["stage"] if pre else None, "preflight": pre, "stages": stages,
        "voice": _voice(root), "would_rebuild": rebuild,
    })  # fmt: skip


def _package_reasons(root: Path) -> list[str]:
    status, findings, _review = _g4(root)
    g4 = (f"G4 now: {status}: {findings[0]['detail']}" if findings else
          "G4 now approves the current candidate; it applies only if the run rebuilds the very "
          "same candidate (any change needs a new review)")  # fmt: skip
    reasons = ["the package files are rebuilt in memory and published only if they differ", g4]
    if status == "final_review_pending":
        reasons.append("the run first completes the pending decision, then judges G4 on it")
    return reasons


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
        self.published: dict | None = None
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
        vtt, srt = PATHS[self.mode]["vtt"], PATHS[self.mode]["srt"]
        self.m["vtt_sha256"] = _write(self.root, vtt, _vtt(self.scenes))
        self.m["srt_sha256"] = _write(self.root, srt, _srt(self.scenes))
        return {vtt: self.m["vtt_sha256"], srt: self.m["srt_sha256"]}

    def composite(self, tag: str) -> dict:
        if self.composite_fail:
            raise RuntimeError("composite failed: ffmpeg exited 1")
        video = PATHS[self.mode]["video"]
        # As the engine: chapters affect only the package stage, never the video.
        seed = f"{self.mode}:{self.man['settings_key']}"
        self.m["video_sha256"] = _write(self.root, video, _mp4(4.0 * len(self.scenes), seed))
        return {video: self.m["video_sha256"]}

    def release_package(self) -> list[dict] | None:
        """The release package stage: write the candidate manifest (content-addressed, so an
        identical rebuild keeps its digest), then stop for G4 (its findings) or publish."""
        tag = f"package ({self.mode})"
        _log(f"stage {tag}: started")
        paths = PATHS["release"]
        files = {rel: _sha(self.root / rel) for rel in paths.values()}
        if self.chapters:  # as the engine: both chapters files are bound in the manifest
            # chapter times follow the narration, so the bytes change with its settings
            key = self.man["settings_key"][:12]
            doc = {"chapters": self.scenes, "timing": key}
            files[f"{RELEASE}/chapters.json"] = _write(self.root, f"{RELEASE}/chapters.json", doc)
            txt = "".join(f"00:{4 * i:02d} {sid} {key}\n" for i, sid in enumerate(self.scenes))
            files[f"{RELEASE}/chapters.txt"] = _write(self.root, f"{RELEASE}/chapters.txt", txt)
        cm = {"schema_version": "m6-candidate-1", "project_id": "prj-fake",
              "video": paths["video"], "files": dict(sorted(files.items()))}  # fmt: skip
        raw = json.dumps(cm, sort_keys=True, indent=2).encode()
        before = _load(self.root, CAND) or {}
        if _sha(self.root / CAND) != hashlib.sha256(raw).hexdigest():
            _write(self.root, CAND, raw)
        status, findings, review = _g4(self.root)
        # As the engine at P2 9ef2221 (orchestrator.py, after G4 passes): when G4 approves the
        # candidate this run wrote and the previous manifest bound chapters files that this one
        # drops or binds with other bytes (they are rewritten after the engine's snapshot, and
        # only files the snapshot did not list are its own), they count among the release
        # inputs that "changed" while it checked the candidate: exit 9, nothing published (the
        # manifest is already rewritten; the next run goes on). When G4 does not approve it,
        # the run stops for G4 (exit 16) instead.
        prev = before.get("files") or {}
        dropped = [r for r in (f"{RELEASE}/chapters.json", f"{RELEASE}/chapters.txt")
                   if r in prev and files.get(r) != prev[r]]  # fmt: skip
        if dropped and not findings:
            raise _InputsMoved(f"release inputs changed while the candidate was checked "
                               f"({', '.join(dropped)}); nothing was published. Run resume "
                               "again.")  # fmt: skip
        rec = {"status": "running", "started_at": None, "attempts": 1, "outputs": {}}
        self.recs["package"] = rec
        if findings:
            rec.update(status="needs_review", finished_at=_now(), error_code=None)
            self.save()
            _log(f"stage {tag}: needs_review")
            return findings
        # As the engine: publishing the candidate already published (same candidate, same
        # review, outputs intact) reuses the package, and the run reports already_current.
        pkg = _load(self.root, PACKAGE) or {}
        outs = pkg.get("outputs") if isinstance(pkg.get("outputs"), dict) else {}
        if (
            pkg.get("mode") == "release"
            and pkg.get("candidate_manifest_sha256") == _sha(self.root / CAND)
            and pkg.get("final_review_sha256") == _sha(self.root / REVIEW)
            and outs
            and all(_sha(self.root / k) == v for k, v in outs.items())
            and not self.ran
        ):
            rec.update(status="completed", finished_at=_now(), outputs=outs, error_code=None)
            self.save()
            self.reused.append("package")
            _log(f"stage {tag}: completed (reused)")
            self.published = outs
            return None
        outputs = {
            "output/video.mp4": _write(self.root, "output/video.mp4",
                                       (self.root / paths["video"]).read_bytes()),
            "output/captions.vtt": _write(self.root, "output/captions.vtt",
                                          (self.root / paths["vtt"]).read_bytes()),
            "output/captions.srt": _write(self.root, "output/captions.srt",
                                          (self.root / paths["srt"]).read_bytes()),
            "output/report.md": _write(self.root, "output/report.md", "# Report\n"),
        }  # fmt: skip
        _write(self.root, PACKAGE, {
            "mode": "release", "built_at": _now(), "title": "Bản phát hành",
            "measured_duration_seconds": 4.0 * len(self.scenes), "outputs": outputs,
            "voice": self.m.get("voice"), "candidate_manifest_sha256": _sha(self.root / CAND),
            "final_review_sha256": _sha(self.root / REVIEW),
            "final_reviewer": review["reviewer"] if review else None,
        })  # fmt: skip
        rec.update(status="completed", finished_at=_now(), outputs=outputs, error_code=None)
        self.save()
        _log(f"stage {tag}: completed")
        self.published = outputs
        return None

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
        if os.environ.get("FAKE_MODE") == "production_inputs_moved" and self.mode == "release":
            # the engine's other exit 9 (orchestrator._check_dependencies)
            return _error("concurrency", 9, "release inputs changed while the package was being "
                          "prepared (production-review.json); nothing was published and the "
                          "previous package is unchanged. Run resume again (a changed approval "
                          "or candidate needs a new review).")  # fmt: skip
        _write(self.root, RUN, {"command": "resume", "pid": os.getpid(), "started_at": _now(),
                                "run_id": self.run_id})  # fmt: skip
        # As the engine (P2): a G4 decision recorded but never written is completed first.
        _complete_pending(self.root)
        try:
            for name in EARLY:
                _log(f"stage {name}: started")
                _log(f"stage {name}: completed (reused)")
            through = "captions" if self.cli_through_captions else "package"
            if self.mode == "release" and through == "package":
                through = "composite"  # the release package stage: release_package below
            for name in MEDIA[: MEDIA.index(through) + 1]:
                self.stage(name, getattr(self, name))
            g4 = self.release_package() if self.mode == "release" else None
        except _InputsMoved as exc:
            self.metrics("failed", "concurrency")
            return _error("concurrency", 9, str(exc))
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
        if g4:  # as the engine: a release target not completed is exit 16
            self.metrics("stopped", None)
            warn = {"severity": "warning", "stage": "captions", "code": "caption_readability",
                    "artifact": None, "detail": "cue 3 (scene-001): shown 8.27s, longer than 7.0s",
                    "next_action": None}  # fmt: skip
            return _error("production_blocked", 16, "stopped at package (needs_review) before "
                          "completing package", details={"findings": [warn, *g4]})  # fmt: skip
        self.metrics("completed", None)
        rows = _stage_rows(self.root, self.man, self.mode)
        video = PATHS[self.mode]["video"]
        return _out({
            "status": "completed", "dry_run": False, "run_id": self.run_id, "mode": self.mode,
            "through": "package", "stopped_at": None, "reached": "package",
            "stages": dict.fromkeys(EARLY, "completed") | {r["stage"]: r["status"] for r in rows},
            "reused": [*EARLY, *self.reused], "already_current": len(self.reused) == len(MEDIA),
            "findings": [],
            "deliverables": self.published or {video: self.m.get("video_sha256")},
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


# ---------------------------------------------------------------------- production-review (P2)


def _review(root: Path, o: dict, argv: list[str]) -> int:  # noqa: C901, PLR0911
    """``production-review --json`` (engine P2, D-129), in the engine's order of checks."""
    if "--json" not in argv:
        return _error("invalid_input", 2, "the fake supports --json only")
    decision, reviewer = o.get("decision"), " ".join(str(o.get("reviewer") or "").split())
    comment = o.get("comment")
    if decision not in ("approve", "reject"):
        return _error("invalid_input", 2, "--decision must be approve or reject")
    if not reviewer or reviewer.casefold() in NOT_PEOPLE:
        return _error("invalid_input", 2, "--reviewer must name the human who watched the "
                      "candidate")  # fmt: skip
    if comment is not None and len(comment) > 4000:
        return _error("invalid_input", 2, "--comment is longer than 4000 characters")
    confirmed = "--confirm-checklist" in argv
    if decision == "approve" and not confirmed:
        return _error("invalid_input", 2, "approving needs --confirm-checklist: the reviewer "
                      "confirms every item of the final-review checklist")  # fmt: skip
    if _run_record(root):
        return _error("concurrency", 9, "another resume, production-review, narrate or "
                      "narration-settings is running for this project")  # fmt: skip
    cm_sha = _sha(root / CAND)
    want = o.get("expect-candidate")
    if want is not None and want != cm_sha:
        return _error("candidate_changed", 9, "the release candidate is not the one reviewed: "
                      f"expected manifest {want[:12]}, found "
                      f"{'no candidate' if cm_sha is None else cm_sha[:12]}. Nothing was "
                      "recorded; watch the current candidate and review it.",
                      details={"expected": want, "current": cm_sha})  # fmt: skip
    rev = o.get("expect-revision")
    previous = _revision(root)
    if rev is not None and rev != previous:
        return _error("revision_mismatch", 9, "production revision mismatch: the project changed "
                      "since it was read. Nothing was done by production-review",
                      current_revision=previous)  # fmt: skip
    completed = _complete_pending(root)  # as the engine, before the new decision
    hist = _history(root)
    if decision == "approve" and not hist["intact"]:
        return _error("history_tampered", 2, f"the G4 history {HISTORY} is not intact",
                      details={"problems": hist["problems"]})  # fmt: skip
    cand = _candidate(root)
    if cand is None:
        f = _g4_finding("candidate_missing", "no release candidate exists",
                        "resume --through package --mode release")  # fmt: skip
        return _error("production_blocked", 16, "there is no release candidate to review: run "
                      "resume --through package --mode release (a preview can never be signed "
                      "off for release)", details={"findings": [f]})  # fmt: skip
    if decision == "approve" and (
        not _release_ready(root) or os.environ.get("FAKE_MODE") == "production_release_fail"
    ):
        f = {"severity": "blocker", "stage": "reconcile", "code": "research_gate_open",
             "artifact": None, "detail": "G2 research review is not complete",
             "next_action": "ytagent research-check"}  # fmt: skip
        return _error("release_blocked", 16, "objective release gates fail, so the candidate "
                      "cannot be approved", details={"findings": [f]})  # fmt: skip
    review = {
        "schema_version": "m6-final-review-1", "decision": decision, "reviewer": reviewer,
        "reviewed_at": _now(), "comment": comment,
        "candidate_manifest_sha256": cand["manifest_sha256"],
        "candidate_video_sha256": (cand["video"] or {}).get("sha256"),
        "checklist": CHECKLIST, "meaning": G4_MEANING,
    }  # fmt: skip
    doc = _load(root, HISTORY) or {"schema_version": "m6-final-review-history-1", "entries": []}
    entries = doc["entries"]
    last = json.dumps(entries[-1], sort_keys=True).encode() if entries else None
    prev = hashlib.sha256(last).hexdigest() if last else None
    review_raw = json.dumps(review, indent=2, ensure_ascii=False).encode()
    review_sha = hashlib.sha256(review_raw).hexdigest()
    entry = {
        "id": f"fr-{len(entries) + 1:05d}", "seq": len(entries) + 1, "prev_sha256": prev,
        "action": decision, "at": review["reviewed_at"], "by_reviewer": reviewer,
        "comment": comment, "candidate_manifest_sha256": review["candidate_manifest_sha256"],
        "candidate_video_sha256": review["candidate_video_sha256"],
        "checklist_confirmed": confirmed, "review": review,
        "previous_file_sha256": _sha(root / REVIEW), "review_file_sha256": review_sha,
        "history_reset": None,
    }  # fmt: skip
    entries.append(entry)
    digest = hashlib.sha256(json.dumps(entry, sort_keys=True).encode()).hexdigest()
    _write(root, PENDING, {"entry_id": entry["id"], "entry_sha256": digest})
    _write(root, HISTORY, doc)  # the commit point
    if os.environ.get("FAKE_MODE") == "production_review_crash":
        return _error("internal_error", 1, "killed after the history commit")  # as a timeout
    _write(root, REVIEW, review_raw)
    (root / PENDING).unlink(missing_ok=True)
    if os.environ.get("FAKE_MODE") == "production_review_hang":
        time.sleep(30)  # the decision is recorded, but the answer never comes in time
    return _out({
        "status": "recorded", "decision": decision, "reviewer": reviewer,
        "reviewed_at": review["reviewed_at"], "comment": comment,
        "candidate_manifest_sha256": review["candidate_manifest_sha256"],
        "candidate_video_sha256": review["candidate_video_sha256"],
        "checklist_confirmed": confirmed, "checklist": CHECKLIST,
        "history_entry": {"id": entry["id"], "seq": entry["seq"], "action": decision},
        "observed_external_change": False, "completed_pending": completed, "history_reset": None,
        "previous_revision": previous, "revision": _revision(root), "meaning": G4_MEANING,
    })  # fmt: skip


# ---------------------------------------------------------------------- reports


def _check(root: Path, mode: str) -> int:
    if os.environ.get("FAKE_MODE") == "production_no_check":
        print("error: boom", file=sys.stderr)
        return 1
    state = _state(root)
    built = bool(state["modes"][mode]["video"])
    blockers = _preflight(root, mode)
    pkg = state["package"]
    published = mode == "release" and bool(pkg) and pkg["mode"] == "release"
    if mode == "release" and built and not published:
        # As the engine: G4 judged again, and no release package in output/ yet.
        blockers += state["final_review"]["findings"]
        blockers.append(_g4_finding("package_missing", "no release package in output/",
                                    "ytagent resume --through package --mode release"))  # fmt: skip
    if mode == "release" and published:
        # As the engine (production_check, P2): G4 is judged again, and the package must be the
        # reviewed candidate under the review file it was packaged with.
        blockers += state["final_review"]["findings"]
        raw = _load(root, PACKAGE) or {}
        if raw.get("candidate_manifest_sha256") != _sha(root / CAND):
            why = "the package is not the reviewed candidate"
            blockers.append(_g4_finding("candidate_mismatch", why, None))
        if raw.get("final_review_sha256") != _sha(root / REVIEW):
            why = f"{REVIEW} changed after packaging"
            blockers.append(_g4_finding("final_review_changed", why, None))
    if not built:
        blockers.append({"severity": "blocker", "stage": "package", "code": "video_missing",
                         "artifact": VIDEO, "detail": "no video has been built",
                         "next_action": f"resume --through package --mode {mode}"})  # fmt: skip
    report = {
        "schema_version": "m7-qa-1", "mode": mode, "project_id": "prj-fake", "title": "Bản nháp",
        "language": "vi", "technical_pass": built,
        "release_ready": published and not blockers,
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
    if cmd == "production-review":
        return _review(root, o, argv)
    return _error("invalid_input", 2, f"unknown command {cmd}")
