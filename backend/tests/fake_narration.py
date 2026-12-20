"""Narration commands of the fake engine (mirrors engines D-125 and D-126 at 9adbd1d, simplified).

``narration-state --json`` prints the snapshot shape of the real engine
(``m5-narration-state-1``): revision, inputs, audio_inputs, image_inputs, tts_pending,
recovery_required, source, gates.g1, settings, limits, provider, voice, tools, scenes,
publication (freshness and eligibility), timing, narratable and blockers.
``narration-settings`` writes ``narration-settings.json``; ``narrate --project-root`` (with
``--dry-run``) narrates the draft into content-addressed WAVs (``assets/audio/<scene>-<sha12>.wav``,
tiny RIFF/WAVE files) and a narrated storyboard; ``voices --json`` prints a fixed catalogue.

G1 is "approved" when ``review.json`` exists. A scene's key is the hash of its text and the
settings it uses; the stale reasons compare the record's own fields, as the engine does.

Modes (FAKE_MODE): ``narration_slow`` (each scene takes 0.3 s), ``narration_fail`` (a scene
fails: exit 8 ``tts_failed``), ``narration_superseded`` (exit 9 ``narration_superseded``),
``narration_no_piper`` (the local provider is unavailable), ``narration_refresh_fails``
(the result reports ``refresh_required``), ``narration_state_fail`` (narration-state exits 1),
``preview_busy`` (another preview holds the lock), ``clearance_partial`` (the history step is
left to the next command). Representative recovery outcomes (results only; the engine's
transaction is not reproduced): ``clearance_pending`` (a journal is reported pending),
``clearance_reconcile_unknown`` (revoke: an earlier interrupted revocation is completed first,
removing the clearance, then ``unknown_clearance``), ``clearance_superseded`` (revoke: an
unrecoverable journal set aside, a damaged history replaced, the history step pending),
``clearance_slow`` / ``preview_slow`` (the command writes, then outlives the backend's timeout).

N2 (D-126): ``narrate-preview`` writes ``render/tts/preview/<sha256>.wav`` and its index (the
newest 30 kept; never narration, not in the revision); ``voice-clearance set|revoke`` writes
``voice-clearance.json`` and a chained history, which the voice's release basis then reflects.
Every argv is appended to ``narration-calls.jsonl``.
"""

from __future__ import annotations

import hashlib
import json
import os
import struct
import sys
import time
from pathlib import Path

SETTINGS = "narration-settings.json"
MANIFEST = "render/tts/manifest.json"
NARRATED = "render/production/preview/storyboard.narrated.json"
SOURCE = "render/production/preview/storyboard.json"
CLEARANCE = "voice-clearance.json"
HISTORY = "render/tts/voice-clearance-history.json"
PENDING = "render/tts/voice-clearance.pending.json"
PREVIEW_DIR = "render/tts/preview"
PREVIEW_INDEX = f"{PREVIEW_DIR}/index.json"
MAX_PREVIEWS = 30
DAMAGED = "render/tts/voice-clearance-history.damaged-20261205T000000Z-abcdef012345.json"
VOICE_ACK = "I understand this is my rights attestation, not tool-verified legal advice."
REVISION_FILES = (SETTINGS, MANIFEST, NARRATED, CLEARANCE, HISTORY, PENDING, "review.json",
                  "storyboard.draft.json", "input.json")  # fmt: skip
DEFAULTS = {
    "schema_version": "m5-narration-settings-1", "provider": "local", "voice": "default",
    "speed": 1.0, "pause_sentence_ms": 400, "pause_paragraph_ms": 800, "pause_comma_ms": 50,
    "pause_semicolon_ms": 0, "target_lufs": -16.0,
}  # fmt: skip
LIMITS = {
    "speed": {"range": [0.5, 2.0], "default": 1.0},
    "pause_sentence_ms": {"range": [0, 3000], "default": 400},
    "pause_paragraph_ms": {"range": [0, 5000], "default": 800},
    "pause_comma_ms": {"range": [0, 3000], "default": 50},
    "pause_semicolon_ms": {"range": [0, 3000], "default": 0},
    "target_lufs": {"range": [-40, -5], "default": -16.0},
    "provider": {"choices": ["local", "fixture"], "default": "local"},
    "voice": {"default": "default"},
}
WEIGHTS = {"vi_VN-vais1000-medium": "1" * 64, "en_US-ljspeech-high": "2" * 64,
           "en_US-lessac-medium": "3" * 64}  # fmt: skip
CATALOG = {
    "local": [
        ("en_US-ljspeech-high", "en", "accepted", True, "LJ Speech dataset, public domain"),
        ("en_US-lessac-medium", "en", "rejected", True, "research-only licence"),
        ("vi_VN-vais1000-medium", "vi", "manual_review", True, "VAIS-1000 corpus, CC BY 4.0"),
        ("vi_VN-25hours_single-low", "vi", "rejected", False, "licence unknown"),
    ],
    "fixture": [
        ("fixture-en-low", "en", "not_applicable", True, "test placeholder, not speech"),
        ("fixture-en-high", "en", "not_applicable", True, "test placeholder, not speech"),
        ("fixture-vi-low", "vi", "not_applicable", True, "test placeholder, not speech"),
        ("fixture-vi-high", "vi", "not_applicable", True, "test placeholder, not speech"),
    ],
}
DEFAULT_VOICES = {
    "local": {"en": "en_US-ljspeech-high", "vi": "vi_VN-vais1000-medium"},
    "fixture": {"en": "fixture-en-low", "vi": "fixture-vi-low"},
}


def _sha(p: Path) -> str | None:
    return hashlib.sha256(p.read_bytes()).hexdigest() if p.is_file() else None


def _sj(obj: object) -> str:
    return hashlib.sha256(
        json.dumps(obj, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode()
    ).hexdigest()


def _out(obj: dict) -> int:
    print(json.dumps({"ok": True, **obj}, ensure_ascii=False, indent=2))
    return 0


def _error(code: str, exit_code: int, message: str, **extra) -> int:
    print(json.dumps({"ok": False, "error": {"code": code, "exit_code": exit_code,
                      "message": message, **extra}}, ensure_ascii=False))  # fmt: skip
    print(f"error: {message}", file=sys.stderr)
    return exit_code


def _load(root: Path, rel: str) -> dict | None:
    p = root / rel
    return json.loads(p.read_text("utf-8")) if p.is_file() else None


def _settings(root: Path) -> tuple[dict | None, str | None]:
    doc = _load(root, SETTINGS)
    if doc is None:
        return dict(DEFAULTS), None
    try:
        s = {**DEFAULTS, **doc}
        float(s["speed"])
        return s, None
    except (TypeError, ValueError, KeyError):
        return None, f"{SETTINGS} is not valid"


def _voice(provider: str, voice: str, language: str) -> dict | None:
    vid = DEFAULT_VOICES[provider].get(language) if voice == "default" else voice
    for v_id, lang, rights, installed, licence in CATALOG[provider]:
        if v_id == vid:
            return {"id": v_id, "language": lang, "rights": rights, "installed": installed,
                    "licence": licence}  # fmt: skip
    return None


def _voice_record(provider: str, info: dict, root: Path | None, requested: str | None) -> dict:
    synthetic = provider == "fixture"
    rec = {
        "id": info["id"],
        "provider": provider,
        "language": info["language"],
        "locale": info["language"],
        "description": info["id"],
        "default": DEFAULT_VOICES[provider].get(info["language"]) == info["id"],
        "installed": info["installed"],
        "rights": info["rights"],
        "licence": info["licence"],
        "attribution": None,
        "notes": "" if info["installed"] else "Download it with piper",
        "synthetic_placeholder": synthetic,
        "model_id": f"fake;{info['id']}" if info["installed"] else None,
        # FAKE_VOICE_WEIGHTS: the installed model replaced outside the project (it changes the
        # voice identity, hence the revision, with no project file changed).
        "model_weights_sha256": (
            os.environ.get("FAKE_VOICE_WEIGHTS") or WEIGHTS.get(info["id"], "4" * 64)
        )
        if info["installed"]
        else None,
    }
    if root is not None:
        if synthetic:
            basis, findings = "not_cleared (not_applicable)", [{"code": "voice_placeholder"}]
        elif info["rights"] == "accepted":
            basis, findings = "catalog_accepted", []
        elif info["rights"] == "rejected":
            basis, findings = "not_cleared (rejected)", [{"code": "voice_rights_rejected"}]
        elif _cleared(root, provider, info["id"], rec["model_weights_sha256"]):
            basis, findings = f"human_attestation ({CLEARANCE})", []
        else:
            basis, findings = "not_cleared (manual_review)", [{"code": "voice_rights_not_cleared"}]
        rec["release"] = {"basis": basis, "ok": not findings, "findings": [
            {**f, "severity": "blocker", "stage": "narration", "detail": f["code"]}
            for f in findings]}  # fmt: skip
    if requested is not None:
        rec["requested"] = requested
    return rec


def _cleared(root: Path, provider: str, voice_id: str, weights: str | None) -> bool:
    vc = _load(root, CLEARANCE)
    return bool(vc) and (vc.get("provider"), vc.get("voice_id"), vc.get("model_weights_sha256"),
                         vc.get("decision")) == (provider, voice_id, weights,
                                                 "cleared_for_project_publication")  # fmt: skip


def _clearance_status(root: Path) -> dict:
    path = root / CLEARANCE
    vc = _load(root, CLEARANCE)
    sha = _sha(path)
    entries = (_load(root, HISTORY) or {}).get("entries") or []
    last = entries[-1] if entries else None
    if last is None:
        source = "none" if vc is None else "hand_written"
    elif sha == last.get("clearance_file_sha256"):
        source = "none" if vc is None else "voice_clearance"
    else:
        source = "changed_outside_tool"
    return {
        "file": CLEARANCE, "present": vc is not None, "sha256": sha, "clearance": vc,
        "problem": None, "source": source, "history_file": HISTORY, "history_problems": [],
        "history": [{"id": e["id"], "seq": e["seq"], "action": e["action"], "at": e["at"],
                     "by_reviewer": e["by_reviewer"], "observed": e["by_reviewer"] is None,
                     "reason": e.get("reason"), "voice_id": e["voice_id"],
                     "provider": e["provider"],
                     "model_weights_sha256": e.get("model_weights_sha256"),
                     "history_reset": None} for e in entries],
        "pending": (root / PENDING).is_file() or os.environ.get("FAKE_MODE") == "clearance_pending",
    }  # fmt: skip


def _previews(root: Path, keys: dict[str, str]) -> list[dict]:
    entries = (_load(root, PREVIEW_INDEX) or {}).get("entries") or []
    return [{**e, "current": keys.get(e["scene_id"]) == e["cache_key"]} for e in entries]


def _wav(seconds: float, seed: str) -> bytes:
    """A tiny, valid RIFF/WAVE (8 kHz mono 16-bit), unique per seed."""
    n = max(80, int(8000 * seconds / 50))  # keep files small: 1/50 of real time
    body = hashlib.sha256(seed.encode()).digest() * (n * 2 // 32 + 1)
    data = body[: n * 2]
    header = (
        b"RIFF"
        + struct.pack("<I", 36 + len(data))
        + b"WAVEfmt "
        + struct.pack("<IHHIIHH", 16, 1, 1, 8000, 16000, 2, 16)
        + b"data"
        + struct.pack("<I", len(data))
    )
    return header + data


def _key(text: str, s: dict, voice: str, provider: str) -> str:
    return _sj({"text": text, "voice": voice, "provider": provider, "speed": s["speed"],
                "pauses": [s[k] for k in ("pause_sentence_ms", "pause_paragraph_ms",
                                          "pause_comma_ms", "pause_semicolon_ms")],
                "lufs": s["target_lufs"]})  # fmt: skip


def _scenes(root: Path) -> tuple[list[dict], str, int]:
    doc = _load(root, "storyboard.draft.json") or {}
    return (
        list(doc.get("scenes") or []),
        str(doc.get("language") or "en"),
        int(doc.get("target_duration_seconds") or 60),
    )


def _state(root: Path) -> dict:  # noqa: C901, PLR0912, PLR0915
    mode = os.environ.get("FAKE_MODE", "")
    blockers: list[dict] = []
    scenes, language, target = _scenes(root)
    manifest = _load(root, MANIFEST) or {"files": {}, "published": None, "pending": []}
    tts_pending = list(manifest.get("pending") or [])
    if tts_pending:
        blockers.append({"code": "recovery_required", "message": "an interrupted narration "
                         "publication is pending", "journals": [MANIFEST]})  # fmt: skip
    approved = (root / "review.json").is_file() and bool(scenes)
    g1 = {"status": "approved" if approved else ("not_approved" if scenes else "missing"),
          "findings": [] if approved else [{"code": "editorial_not_approved"}]}  # fmt: skip
    if not approved:
        blockers.append({"code": "g1_not_current", "message": f"G1 editorial approval is "
                         f"{g1['status']}: narration needs the approved draft"})  # fmt: skip
    s, problem = _settings(root)
    if problem:
        blockers.append({"code": "invalid_input", "message": problem})
    provider_info = voice_info = None
    if s is not None:
        no_piper = mode == "narration_no_piper" and s["provider"] == "local"
        provider_info = {"name": s["provider"], "model_id": f"fake-{s['provider']}",
                         "ready": not no_piper,
                         "problem": "Piper is not installed." if no_piper else None,
                         "synthetic_placeholder": s["provider"] == "fixture",
                         "speed_range": [0.5, 2.0]}  # fmt: skip
        if no_piper:
            blockers.append({"code": "provider_unavailable", "message": "Piper is not installed."})
        info = _voice(s["provider"], s["voice"], language)
        if info is None:
            blockers.append({"code": "invalid_input", "message": f"no voice {s['voice']}"})
        else:
            voice_info = _voice_record(s["provider"], info, root, s["voice"])
            if not info["installed"]:
                blockers.append({"code": "voice_not_installed",
                                 "message": f"voice {info['id']} is not installed"})  # fmt: skip
    published = manifest.get("published") or None
    rows, audio_inputs, modified, keys = [], {}, [], {}
    for i, sc in enumerate(scenes, 1):
        text = str(sc.get("narration") or "").strip()
        rec = None
        if published:
            path = published["audio_paths"].get(sc["id"])
            rec = manifest["files"].get(path) if path else None
        file_state = None
        if rec is not None:
            actual = _sha(root / rec["audio_path"])
            file_state = "ok" if actual == rec["audio_sha256"] else (
                "missing" if actual is None else "modified")  # fmt: skip
            audio_inputs[rec["audio_path"]] = file_state
        row = {"scene_id": sc["id"], "index": i, "narration": text, "characters": len(text),
               "text_sha256": _sj(text), "estimated_duration_seconds":
               sc.get("estimated_duration_seconds"), "problems": [], "state": "unknown",
               "reasons": [], "next": None, "cached_audio_path": None,
               "pause_plan": {"segments": max(1, text.count(".")), "boundaries": ["sentence"],
                              "inserted_pause_seconds": 0.4 * text.count(".")},
               "published": rec, "published_file": file_state}  # fmt: skip
        if s is not None and voice_info is not None and voice_info["installed"]:
            key = _key(text, s, voice_info["id"], s["provider"])
            keys[sc["id"]] = key
            cached = next((r for r in manifest["files"].values() if r["scene_id"] == sc["id"]
                           and r["cache_key"] == key
                           and _sha(root / r["audio_path"]) == r["audio_sha256"]),
                          None)  # fmt: skip
            if cached:
                row["cached_audio_path"] = cached["audio_path"]
            if file_state == "modified" and rec["cache_key"] == key:
                row.update(state="modified", next="blocked")
                modified.append(sc["id"])
            elif rec is not None and file_state == "ok" and rec["cache_key"] == key:
                row.update(state="current", next="reuse")
            elif rec is not None and file_state == "ok":
                reasons = []
                if rec["text_sha256"] != _sj(text):
                    reasons.append("text")
                if rec["voice_id"] != voice_info["id"]:
                    reasons.append("voice")
                if rec["speed"] != s["speed"]:
                    reasons.append("speed")
                if rec["settings_facts"]["pauses"] != _key_pauses(s):
                    reasons.append("pauses")
                if rec["settings_facts"]["lufs"] != s["target_lufs"]:
                    reasons.append("loudness")
                row.update(state="stale", reasons=reasons or ["settings"],
                           next="reuse" if cached else "synthesise")  # fmt: skip
            elif file_state == "modified":
                row.update(state="modified", reasons=["superseded"],
                           next="reuse" if cached else "synthesise")  # fmt: skip
            else:
                row.update(state="missing", reasons=["audio_missing"] if file_state else [],
                           next="reuse" if cached else "synthesise")  # fmt: skip
        rows.append(row)
    if modified:
        blockers.append({"code": "audio_modified", "message": "generated audio was changed after "
                         f"narration for {', '.join(modified)}", "scenes": modified})  # fmt: skip
    source_sha = _sj([[sc["id"], sc.get("narration"), sc.get("shots")] for sc in scenes])
    publication: dict = {"status": "none", "narrated_storyboard": NARRATED}
    if published:
        stale = []
        if not rows or any(r["state"] != "current" for r in rows):
            stale.append("audio")
        if set(published["audio_paths"]) != {r["scene_id"] for r in rows}:
            stale.append("scenes")
        if published["source_sha256"] != source_sha:
            stale.append("source")
        intact = _sha(root / NARRATED) == published["narrated_sha256"]
        publication.update({
            "status": "output_changed" if not intact else "stale" if stale else "current",
            "stale_reasons": stale, "audio_current": not ({"audio", "scenes"} & set(stale)),
            "source_current": "source" not in stale, "run_id": published["run_id"],
            "published_at": published["published_at"], "source_sha256": published["source_sha256"],
            "narrated_sha256": published["narrated_sha256"],
            "scene_ids": sorted(published["audio_paths"]),
        })  # fmt: skip
    ineligible = []
    if publication["status"] != "current":
        ineligible.append(f"publication_{publication['status']}")
    if not approved:
        ineligible.append("g1_not_current")
    if tts_pending:
        ineligible.append("recovery_required")
    publication.update(eligible=not ineligible, ineligible_reasons=ineligible)
    all_current = bool(rows) and all(r["state"] == "current" for r in rows)
    pubs = [r["published"] for r in rows if r["published"]]
    measured = round(sum(p["duration_seconds"] for p in pubs), 3) if all_current else None
    verdict = None
    if measured is not None:
        verdict = ("within_soft_range" if 0.95 * target <= measured <= 1.05 * target
                   else "within_range" if 0.9 * target <= measured <= 1.1 * target
                   else "out_of_range")  # fmt: skip
    inputs = {rel: _sha(root / rel) for rel in REVISION_FILES}
    revision = _sj({"files": inputs, "audio": {p: _sha(root / p) for p in audio_inputs},
                    "voice": voice_info and voice_info.get("model_weights_sha256")})  # fmt: skip
    return {
        "scheme": "m5-narration-state-1", "revision": revision,
        "revision_scheme": "m5-narration-revision-1", "inputs": inputs,
        "audio_inputs": audio_inputs, "image_inputs": {}, "pending_journals": [],
        "tts_pending": tts_pending, "recovery_required": bool(tts_pending),
        "manifest_problem": None,
        "source": {"kind": "preview_adapter", "draft": "storyboard.draft.json",
                   "storyboard": SOURCE, "narrated_storyboard": NARRATED, "sha256": source_sha},
        "language": language, "gates": {"g1": g1}, "settings": s,
        "settings_source": "invalid" if s is None else "file" if (root / SETTINGS).is_file()
        else "default", "settings_problem": problem, "limits": LIMITS,
        "provider": provider_info, "voice": voice_info, "voice_problem": None,
        "previews": _previews(root, keys), "previews_problem": None,
        "voice_clearance": _clearance_status(root),
        "tools": {"ffmpeg": True, "problem": None}, "scenes": rows,
        "publication": publication,
        "timing": {"target_seconds": target, "policy_version": "fake", "profile": "short",
                   "acceptable_range_seconds": [0.9 * target, 1.1 * target],
                   "soft_range_seconds": [0.95 * target, 1.05 * target],
                   "estimated_seconds": round(sum(float(r["estimated_duration_seconds"] or 0)
                                                  for r in rows), 3),
                   "measured_narration_seconds": measured,
                   "published_narration_seconds": round(sum(p["duration_seconds"]
                                                            for p in pubs), 3) if pubs else None,
                   "inserted_pause_seconds": 1.2 if all_current else None,
                   "narration_verdict": verdict,
                   "basis": "the sum of the scenes' measured narration audio, against the "
                   "release duration windows; the release check itself measures the encoded "
                   "video"},
        "narratable": not blockers, "blockers": blockers,
        "publication_note": "Successful narration does not imply permission to publish.",
    }  # fmt: skip


def _key_pauses(s: dict) -> list:
    return [s[k] for k in ("pause_sentence_ms", "pause_paragraph_ms", "pause_comma_ms",
                           "pause_semicolon_ms")]  # fmt: skip


def _check_rev(root: Path, o: dict) -> int | None:
    want = o.get("expect-revision")
    if want is None:
        return None
    current = _state(root)["revision"]
    if want != current:
        return _error("revision_mismatch", 9, "narration revision mismatch",
                      current_revision=current)  # fmt: skip
    return None


def _settings_cmd(root: Path, o: dict) -> int:
    if (refused := _check_rev(root, o)) is not None:
        return refused
    before = _state(root)["revision"]
    s, _problem = _settings(root)
    s = dict(s or DEFAULTS)
    flags = {"provider": "provider", "voice": "voice", "speed": "speed",
             "pause-sentence-ms": "pause_sentence_ms", "pause-paragraph-ms":
             "pause_paragraph_ms", "pause-comma-ms": "pause_comma_ms",
             "pause-semicolon-ms": "pause_semicolon_ms", "loudness": "target_lufs"}  # fmt: skip
    changes = {flags[k]: v for k, v in o.items() if k in flags}
    if not changes:
        st = _state(root)
        return _out({"status": "unchanged", "settings": st["settings"], "revision": st["revision"]})
    if "provider" in changes and "voice" not in changes and changes["provider"] != s["provider"]:
        s["voice"] = "default"
    for k, v in changes.items():
        s[k] = v if k in ("provider", "voice") else (
            float(v) if k in ("speed", "target_lufs") else int(v))  # fmt: skip
    if not 0.5 <= s["speed"] <= 2.0:
        return _error("invalid_input", 2, "invalid narration settings: speed out of range")
    _, language, _ = _scenes(root)
    if s["voice"] != "default":
        info = _voice(s["provider"], s["voice"], language)
        if info is None or info["language"] != language:
            return _error("invalid_input", 2, f"voice {s['voice']} does not speak {language}")
    path = root / SETTINGS
    data = json.dumps(s, ensure_ascii=False, indent=2)
    status = "already_current" if path.is_file() and path.read_text("utf-8") == data else "written"
    if status == "written":
        path.write_text(data, "utf-8")
    refresh = os.environ.get("FAKE_MODE") == "narration_refresh_fails"
    return _out({"status": status, "settings": s, "previous_revision": before,
                 "revision": None if refresh else _state(root)["revision"],
                 "refresh_required": refresh,
                 "refresh_error": "could not read" if refresh else None,
                 "warnings": []})  # fmt: skip


def _narrate(root: Path, o: dict, scenes_forced: list[str]) -> int:  # noqa: C901, PLR0912
    mode = os.environ.get("FAKE_MODE", "")
    if (refused := _check_rev(root, o)) is not None:
        return refused
    st = _state(root)
    for b in st["blockers"]:
        code = b["code"]
        exit_code = {"recovery_required": 9, "g1_not_current": 12, "provider_unavailable": 7,
                     "audio_modified": 8}.get(code, 2)  # fmt: skip
        extra = (
            {
                "details": {
                    "scenes": [
                        {"scene_id": x, "code": "audio_modified"} for x in b.get("scenes", [])
                    ]
                }
            }
            if code == "audio_modified"
            else {}
        )  # noqa: E501
        return _error(code, exit_code, b["message"], **extra)
    unknown = set(scenes_forced) - {r["scene_id"] for r in st["scenes"]}
    if unknown:
        return _error(
            "invalid_input", 2, f"--scene refers to unknown scene id(s): {sorted(unknown)}"
        )
    plan = []
    for r in st["scenes"]:
        if r["scene_id"] in scenes_forced:
            plan.append({"scene_id": r["scene_id"], "action": "synthesise", "reasons": ["forced"]})
        else:
            plan.append({"scene_id": r["scene_id"], "action": r["next"], "reasons": r["reasons"]})
    summary = {"would_synthesise": sum(p["action"] == "synthesise" for p in plan),
               "would_reuse": sum(p["action"] == "reuse" for p in plan)}  # fmt: skip
    if "dry-run" in o:
        return _out({"status": "dry_run", "dry_run": True, "previous_revision": st["revision"],
                     "revision": st["revision"], "plan": plan, **summary, "voice": st["voice"],
                     "settings": st["settings"]})  # fmt: skip
    s, voice = st["settings"], st["voice"]
    manifest = _load(root, MANIFEST) or {"files": {}, "published": None, "pending": []}
    (root / "assets/audio").mkdir(parents=True, exist_ok=True)
    run_id = hashlib.sha256(str(time.time()).encode()).hexdigest()[:12]
    outcomes, paths, n = [], {}, len(plan)
    for i, (p, r) in enumerate(zip(plan, st["scenes"], strict=True), 1):
        sid, text = r["scene_id"], r["narration"]
        if mode == "narration_slow":
            time.sleep(0.3)
        if mode == "narration_fail" and i == n:
            print(f"INFO youtube_agent.narration.progress: scene {i}/{n} {sid}: FAILED: tts_failed",
                  file=sys.stderr, flush=True)  # fmt: skip
            return _error(
                "tts_failed",
                8,
                f"1 scene(s) failed, so nothing was published.\n  - {sid}: boom",
                details={"scenes": [{"scene_id": sid, "code": "tts_failed", "message": "boom"}]},
            )  # noqa: E501
        key = _key(text, s, voice["id"], s["provider"])
        if p["action"] == "reuse" and r["cached_audio_path"]:
            rec = next(
                x for x in manifest["files"].values() if x["audio_path"] == r["cached_audio_path"]
            )
            status = "cached"
        else:
            seconds = round(max(1.0, len(text) * 0.06 / float(s["speed"])), 3)
            data = _wav(seconds, f"{key}:{run_id if sid in scenes_forced else ''}")
            sha = hashlib.sha256(data).hexdigest()
            rel = f"assets/audio/{sid}-{sha[:12]}.wav"
            (root / rel).write_bytes(data)
            rec = {"scene_id": sid, "cache_key": key, "audio_path": rel, "audio_sha256": sha,
                   "duration_seconds": seconds, "samples": (len(data) - 44) // 2,
                   "sample_rate": 8000, "channels": 1, "integrated_lufs": s["target_lufs"],
                   "true_peak_dbtp": -2.0, "normalization_type": "linear",
                   "provider": s["provider"], "model_id": voice["model_id"],
                   "voice_id": voice["id"], "language": voice["language"],
                   "speed": s["speed"], "rights": voice["rights"], "attribution": None,
                   "synthetic_placeholder": s["provider"] == "fixture",
                   "text_sha256": _sj(text), "chunk_count": 1,
                   "segments": [{"words": len(text.split()), "boundary": None,
                                 "start_seconds": 0.05, "end_seconds": seconds - 0.8,
                                 "pause_after_ms": 0}],
                   "inserted_pause_seconds": 0.8,
                   "settings_facts": {"pauses": _key_pauses(s), "lufs": s["target_lufs"]},
                   "generated_at": "2026-11-28T00:00:00+00:00", "run_id": run_id}  # fmt: skip
            manifest["files"][rel] = rec
            status = "generated"
        paths[sid] = rec["audio_path"]
        print(f"INFO youtube_agent.narration.progress: scene {i}/{n} {sid}: "
              f"{'reused' if status == 'cached' else 'generated'} ({rec['duration_seconds']:.1f}s)",
              file=sys.stderr, flush=True)  # fmt: skip
        outcomes.append({"scene_id": sid, "status": status, "error_code": None,
                         "audio_path": rec["audio_path"],
                         "duration_seconds": rec["duration_seconds"],
                         "integrated_lufs": rec["integrated_lufs"],
                         "true_peak_dbtp": rec["true_peak_dbtp"]})  # fmt: skip
    if mode == "narration_superseded":
        (root / MANIFEST).parent.mkdir(parents=True, exist_ok=True)
        (root / MANIFEST).write_text(json.dumps(manifest), "utf-8")
        return _error("narration_superseded", 9, "the draft changed while narration ran")
    narrated = json.dumps({"scenes": [{"id": k, "audio_path": v} for k, v in paths.items()]})
    (root / NARRATED).parent.mkdir(parents=True, exist_ok=True)
    (root / NARRATED).write_text(narrated, "utf-8")
    manifest["published"] = {"run_id": run_id, "published_at": "2026-11-28T00:00:00+00:00",
                             "source_sha256": st["source"]["sha256"],
                             "narrated_sha256": hashlib.sha256(narrated.encode()).hexdigest(),
                             "audio_paths": paths}  # fmt: skip
    (root / MANIFEST).parent.mkdir(parents=True, exist_ok=True)
    (root / MANIFEST).write_text(json.dumps(manifest), "utf-8")
    refresh = mode == "narration_refresh_fails"
    return _out(
        {
            "status": "published",
            "dry_run": False,
            "previous_revision": st["revision"],
            "revision": None if refresh else _state(root)["revision"],
            "refresh_required": refresh,
            "refresh_error": "x" if refresh else None,
            "run_id": run_id,
            "plan": plan,
            "scenes": outcomes,
            "generated": sum(x["status"] == "generated" for x in outcomes),
            "cached": sum(x["status"] == "cached" for x in outcomes),
            "total_duration_seconds": round(sum(x["duration_seconds"] for x in outcomes), 3),
            "total_inserted_pause_seconds": 0.8 * len(outcomes),
            "removed_audio": [],
            "voice": voice,
            "settings": s,
            "warnings": [],
            "publication_note": "Successful narration does not imply permission to publish.",
        }
    )  # noqa: E501


def _voices(o: dict, root: Path | None) -> int:
    provider = o.get("provider", "local")
    no_piper = os.environ.get("FAKE_MODE") == "narration_no_piper" and provider == "local"
    voices = [
        _voice_record(provider, {"id": v, "language": lang, "rights": rights,
                                 "installed": inst, "licence": lic}, root, None)
        for v, lang, rights, inst, lic in CATALOG[provider]
    ]  # fmt: skip
    return _out({"provider": provider, "model_id": f"fake-{provider}", "languages": ["en", "vi"],
                 "default_voices": DEFAULT_VOICES[provider], "speed_range": [0.5, 2.0],
                 "synthetic_placeholder": provider == "fixture",
                 "provider_problem": "Piper is not installed." if no_piper else None,
                 "voices": voices})  # fmt: skip


_OVERRIDES = {"provider": "provider", "voice": "voice", "speed": "speed",
              "pause-sentence-ms": "pause_sentence_ms", "pause-paragraph-ms": "pause_paragraph_ms",
              "pause-comma-ms": "pause_comma_ms", "pause-semicolon-ms": "pause_semicolon_ms",
              "loudness": "target_lufs"}  # fmt: skip
_EXIT = {"recovery_required": 9, "g1_not_current": 12, "provider_unavailable": 7,
         "voice_not_installed": 2, "invalid_input": 2}  # fmt: skip


def _preview(root: Path, o: dict) -> int:  # noqa: C901
    """``narrate-preview`` (D-126): one scene into the preview cache; publishes nothing."""
    mode = os.environ.get("FAKE_MODE", "")
    if "expect-revision" not in o:
        return _error("invalid_input", 2, "narrate-preview needs --expect-revision")
    if (refused := _check_rev(root, o)) is not None:
        return refused
    st = _state(root)
    for b in st["blockers"]:
        if b["code"] in _EXIT:  # audio_modified elsewhere does not block a preview
            return _error(b["code"], _EXIT[b["code"]], b["message"])
    row = next((r for r in st["scenes"] if r["scene_id"] == o.get("scene")), None)
    if row is None:
        sid = o.get("scene")
        return _error("invalid_input", 2, f"--scene refers to an unknown scene id: {sid!r}")
    if mode == "preview_busy":
        return _error("concurrency", 9, "another preview of this project is running",
                      details={"reason": "preview_running"})  # fmt: skip
    overrides = {}
    for flag, name in _OVERRIDES.items():
        if flag in o:
            v = o[flag]
            overrides[name] = v if name in ("provider", "voice") else (
                float(v) if name in ("speed", "target_lufs") else int(v))  # fmt: skip
    s = {**st["settings"], **overrides}
    if "provider" in overrides and "voice" not in overrides:
        s["voice"] = "default"
    info = _voice(s["provider"], s["voice"], st["language"] or "en")
    if info is None or not 0.5 <= s["speed"] <= 2.0:
        return _error("invalid_input", 2, "invalid preview settings")
    if not info["installed"]:
        return _error("voice_not_installed", 2, f"voice {info['id']} is not installed")
    if mode == "narration_fail":
        return _error("tts_failed", 8, f"scene {row['scene_id']}: boom")
    text = row["narration"]
    key = _key(text, s, info["id"], s["provider"])
    project_key = (
        _key(text, st["settings"], st["voice"]["id"], st["settings"]["provider"])
        if st["voice"]
        else None
    )
    index = _load(root, PREVIEW_INDEX) or {"schema_version": "m5-narration-preview-index-1",
                                            "entries": []}  # fmt: skip
    hit = next((e for e in index["entries"] if e["cache_key"] == key
                and e["scene_id"] == row["scene_id"]
                and _sha(root / e["audio_path"]) == e["audio_sha256"]), None)  # fmt: skip
    if hit is None:
        seconds = round(max(1.0, len(text) * 0.06 / float(s["speed"])), 3)
        data = _wav(seconds, f"preview:{key}")
        sha = hashlib.sha256(data).hexdigest()
        rel = f"{PREVIEW_DIR}/{sha}.wav"
        (root / PREVIEW_DIR).mkdir(parents=True, exist_ok=True)
        (root / rel).write_bytes(data)
        voice = _voice_record(s["provider"], info, None, None)
        hit = {"scene_id": row["scene_id"], "cache_key": key, "audio_path": rel,
               "audio_sha256": sha, "duration_seconds": seconds,
               "integrated_lufs": s["target_lufs"], "true_peak_dbtp": -2.0,
               "inserted_pause_seconds": 0.4, "text_sha256": _sj(text),
               "settings": s, "overrides": overrides,
               "voice": {k: voice[k] for k in ("id", "provider", "model_id",
                                               "model_weights_sha256", "rights")},
               "synthetic_placeholder": s["provider"] == "fixture",
               "revision": st["revision"],
               "created_at": f"2026-12-05T00:00:{len(index['entries']):02d}+00:00"}  # fmt: skip
        status = "synthesised"
    else:
        status = "cached"
    index["entries"] = [e for e in index["entries"] if e is not hit][-(MAX_PREVIEWS - 1) :] + [hit]
    (root / PREVIEW_INDEX).write_text(json.dumps(index), "utf-8")
    if mode == "preview_slow":
        time.sleep(float(os.environ.get("FAKE_SLOW_SECONDS", "3")))  # kept; backend gave up
    return _out({"status": status, "scene_id": row["scene_id"], "revision": st["revision"],
                 "preview": hit, "matches_project_settings": key == project_key,
                 "published": False, "note": "A preview is never published."})  # fmt: skip


def _multi(argv: list[str], flag: str) -> list[str]:
    return [a.split("=", 1)[1] for a in argv if a.startswith(f"--{flag}=")]


def _words(text: str) -> int:
    return len([w for w in text.split() if any(c.isalpha() for c in w)])


def _clearance(root: Path, o: dict, argv: list[str]) -> int:  # noqa: C901, PLR0911, PLR0912
    """``voice-clearance set|revoke`` (D-126), simplified: one chained history, no journal."""
    action = argv[1] if len(argv) > 1 else ""
    if action not in ("set", "revoke") or "expect-revision" not in o:
        return _error("invalid_input", 2, "voice-clearance set|revoke needs --expect-revision")
    if (refused := _check_rev(root, o)) is not None:
        return refused
    st = _state(root)
    if st["recovery_required"]:
        return _error("recovery_required", 9, "a publication is pending")
    who = " ".join(o.get("reviewer", "").split())
    hist = _load(root, HISTORY) or {"schema_version": "m5-voice-clearance-history-1",
                                    "entries": []}  # fmt: skip
    entries = hist["entries"]
    before = _sha(root / CLEARANCE)
    voice = st["voice"] or {}
    now = "2026-12-05T00:00:00+00:00"

    def entry(kind: str, by: str | None, after: str | None, **extra) -> dict:
        prev = entries[-1] if entries else None
        e = {"id": f"vch-{len(entries) + 1:04d}", "seq": len(entries) + 1, "action": kind,
             "at": now, "by_reviewer": by, "voice_id": voice.get("id"),
             "provider": voice.get("provider"),
             "model_weights_sha256": voice.get("model_weights_sha256"),
             "previous_file_sha256": before, "clearance_file_sha256": after,
             "prev_sha256": _sj(prev) if prev else None, **extra}  # fmt: skip
        entries.append(e)
        return e

    mode = os.environ.get("FAKE_MODE", "")
    if action == "revoke" and mode == "clearance_reconcile_unknown" and before is not None:
        # an earlier revocation's journal is completed first (the file goes), then this one
        # finds nothing to revoke
        (root / CLEARANCE).unlink()
        entry("revoked", "Earlier Reviewer", None, reason="completed from the pending journal")
        (root / HISTORY).parent.mkdir(parents=True, exist_ok=True)
        (root / HISTORY).write_text(json.dumps(hist, ensure_ascii=False), "utf-8")
        return _error("unknown_clearance", 2, f"there is no {CLEARANCE} to revoke")
    observed = False
    if entries and entries[-1]["clearance_file_sha256"] != before:
        entry("external_change", None, before)
        observed = True
    if action == "set":
        if voice.get("synthetic_placeholder"):
            return _error("not_clearable", 2, f"{voice.get('provider')} produces test tones, not "
                          "speech: never publishable, so it cannot be cleared",
                          details={"reason": "placeholder"})  # fmt: skip
        if voice.get("rights") == "accepted":
            return _error("not_clearable", 2, f"voice {voice['id']} is accepted in the catalogue; "
                          "it needs no clearance", details={"reason": "accepted"})  # fmt: skip
        if voice.get("rights") != "manual_review":
            return _error("not_clearable", 2, f"voice {voice.get('id')} rights are "
                          f"{voice.get('rights')}; a clearance cannot override this",
                          details={"reason": "rejected"})  # fmt: skip
        if o.get("expected-weights-sha256") != voice.get("model_weights_sha256"):
            return _error("target_changed", 9, "the installed model is not the one you reviewed")
        problems = []
        if len(who) < 2:
            problems.append("reviewer must be a named person")
        rationale = o.get("rationale", "")
        if _words(rationale) < 12 or len(" ".join(rationale.split())) < 80:
            problems.append("rationale must be a specific rights analysis")
        if o.get("acknowledgement") != VOICE_ACK:
            problems.append("acknowledgement text must be exactly the documented sentence")
        evidence = _multi(argv, "evidence")
        for ev in evidence:
            if not ev.startswith("https://") and not (root / ev).is_file():
                problems.append(f"evidence {ev!r} is neither an https URL nor a project file")
        if problems:
            return _error("clearance_invalid", 2, "the clearance would not clear the voice: "
                          + "; ".join(problems), details={"problems": problems})  # fmt: skip
        vc = {"schema_version": "m6-voice-clearance-1", "voice_id": voice["id"],
              "provider": voice["provider"], "model_weights_sha256": voice["model_weights_sha256"],
              "licence_and_lineage_evidence": evidence,
              "decision": "cleared_for_project_publication", "reviewer": who,
              "reviewed_at": now, "expires_at": o.get("expires-at"), "rationale": rationale,
              "acknowledgement": o["acknowledgement"]}  # fmt: skip
        data = json.dumps(vc, ensure_ascii=False, indent=2)
        (root / CLEARANCE).write_text(data, "utf-8")
        last = entry("replaced" if before else "set", who,
                     hashlib.sha256(data.encode()).hexdigest())  # fmt: skip
        status, kind = "recorded", last["action"]
    else:
        if before is None:
            return _error("unknown_clearance", 2, f"there is no {CLEARANCE} to revoke")
        reason = o.get("reason", "")
        if len(who) < 2 or _words(reason) < 6:
            return _error("invalid_input", 2, "reason must explain the decision (at least ~6 "
                          "real words)")  # fmt: skip
        (root / CLEARANCE).unlink()
        last = entry("revoked", who, None, reason=reason)
        status, kind = "revoked", "revoked"
    superseded = mode == "clearance_superseded" and action == "revoke"
    partial = mode == "clearance_partial" or superseded
    (root / HISTORY).parent.mkdir(parents=True, exist_ok=True)
    (root / HISTORY).write_text(json.dumps(hist, ensure_ascii=False), "utf-8")
    if mode == "clearance_slow":
        time.sleep(float(os.environ.get("FAKE_SLOW_SECONDS", "3")))  # written; backend gave up
    after = _state(root)
    return _out({
        "status": status, "action": kind,
        "voice": {k: voice.get(k) for k in ("id", "provider", "model_weights_sha256")},
        "clearance": _load(root, CLEARANCE),
        "history_entry": {"id": last["id"], "seq": last["seq"], "action": last["action"]},
        "observed_external_change": observed,
        "history_reset": {"damaged_file": DAMAGED, "damaged_sha256": "e" * 64,
                          "problems": ["entry 2 does not chain"]} if superseded else None,
        "history_committed": not partial, "reconcile_required": partial,
        "reconcile_problem": "history write refused" if partial else None,
        "superseded_pending": {"archive": "render/tts/voice-clearance.pending.superseded-x.json"}
        if superseded else None,
        "previous_revision": st["revision"],
        "revision": after["revision"], "refresh_required": False, "refresh_error": None,
        "release": (after["voice"] or {}).get("release"),
    })  # fmt: skip


def main(cmd: str, root: Path | None, o: dict, argv: list[str]) -> int:
    if root is not None:
        with open(root / "narration-calls.jsonl", "a", encoding="utf-8") as fh:
            fh.write(json.dumps({"argv": argv}) + "\n")
    if cmd == "voices":
        return _voices(o, root)
    assert root is not None  # noqa: S101
    if cmd == "narration-state":
        if os.environ.get("FAKE_MODE") == "narration_state_fail":
            print("error: boom", file=sys.stderr)
            return 1
        return _out(_state(root))
    if cmd == "narration-settings":
        return _settings_cmd(root, o)
    if cmd == "narrate":
        forced = [a.split("=", 1)[1] for a in argv if a.startswith("--scene=")]
        return _narrate(root, o, forced)
    if cmd == "narrate-preview":
        return _preview(root, o)
    if cmd == "voice-clearance":
        return _clearance(root, o, argv)
    return _error("invalid_input", 2, f"unknown command {cmd}")
