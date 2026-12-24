"""Production API (M6 UI-A, UI-B): the engine's production snapshot, its QA report and run
metrics, the dry-run plan of a build, the build as a job (a preview, the release candidate, or
publishing the approved candidate), the final review (G4) bound to the candidate, and each
mode's video and its captions served by mode and expected hash.

Video is built only through ``resume --through package --mode M`` (decision 1), with the
engine's render defaults and the backend's ``--render-workers`` / ``--max-work-disk-gb``
(decision 2); never standalone ``render``, never a provider, network, paid, quality or output
flag. Every build and plan is pre-checked against a fresh ``production-state`` (pending
recovery, a run holding the lease, the loaded revision); the engine checks the revision again
(``--expect-revision``). The UI never writes, moves or deletes an engine file.
"""

from __future__ import annotations

import json
from functools import partial
from typing import Annotated

from fastapi import APIRouter, Depends, Query, Request
from fastapi.responses import Response

from app import narration as N
from app import production as P
from app.api.narration_routes import _serve, open_audio_owned
from app.api.routes import _engine_json_error
from app.artifacts import engine_revision
from app.engine import commands
from app.engine.errors import redact
from app.engine.public_errors import MAX_ENGINE_MESSAGE, to_public
from app.errors import ApiError
from app.production_schemas import BuildRequest, ReviewRequest
from app.projects import ProjectRow
from app.schemas import JobCreated
from app.state import AppState, get_state

router = APIRouter(prefix="/api/v1")
State = Annotated[AppState, Depends(get_state)]

_MEDIA_HEADERS = {
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; sandbox",
    "Content-Disposition": "inline",
    "Cache-Control": "private, max-age=31536000, immutable",
    "Accept-Ranges": "bytes",
}
MAX_FINDINGS = 50


async def _supported(s: AppState) -> None:
    supported, reason = await s.engine.production_support()
    if not supported:
        raise ApiError(502, "engine_unsupported", reason or "Not supported by this engine.")


async def _snapshot(s: AppState, row: ProjectRow, root, *, fresh: bool) -> dict:
    try:
        if fresh:
            return await s.production.fresh(row.id, root)
        return await s.production.current(row.id, root)
    except Exception as exc:
        pe = to_public(exc, operation="production-state")
        if pe.code == "engine_unsupported":
            raise ApiError(502, pe.code, pe.message) from None
        if pe.code in ("invalid_input", "engine_invalid_input"):
            raise ApiError(
                409,
                "production_unreadable",
                f"The engine cannot read this project's production records: {pe.message}",
            ) from None
        raise ApiError(
            503,
            "state_unavailable",
            f"The engine's production state could not be read. {pe.message}",
        ) from None


def _view(s: AppState, row: ProjectRow, snap: dict) -> dict:
    active = s.jobs.active_for(row.id)
    out = {k: v for k, v in snap.items() if k != "ok"}
    if isinstance(out.get("run"), dict):
        run = out["run"]
        out["run"] = {**run, "command": redact(str(run.get("command") or ""))[:40] or None}
    out["active_job_id"] = active.id if active else None
    out["review_supported"] = review_supported(snap)
    # The decision the engine will act on (a pending one included): what Publish and the
    # candidate build are offered by.
    out["effective_decision"] = effective_decision(snap)
    out["fixture_allowed"] = s.settings.allow_fixture_provider
    out["render"] = {
        "workers": s.settings.render_workers,
        "max_work_disk_gb": s.settings.max_work_disk_gb,
    }
    return out


def review_supported(snap: dict) -> bool:
    """Whether the engine has the G4 contract (P2, D-129): its snapshot reports the history."""
    fr = snap.get("final_review")
    return isinstance(fr, dict) and isinstance(fr.get("history"), dict)


@router.get("/projects/{project_id}/production")
async def project_production(project_id: str, s: State) -> dict:
    """The production studio: one engine ``production-state`` run (per mode stages, video,
    captions, timeline and gates; the package; the candidate; G4; the run holding the lease;
    pending recovery; the revision). Nothing is written."""
    await _supported(s)
    row = s.projects.require(project_id)
    root = s.projects.confined_root(row)
    return _view(s, row, await _snapshot(s, row, root, fresh=True))


# ---------------------------------------------------------------------- reports


def _mode(mode: str) -> str:
    if mode not in commands.PRODUCTION_MODES:
        raise ApiError(400, "invalid_input", "mode must be preview or release.")
    return mode


@router.get("/projects/{project_id}/production/check")
async def production_check(
    project_id: str, s: State, mode: Annotated[str, Query()] = "preview"
) -> dict:
    """``production-check --mode M --json``: the engine's QA report (read-only; a report with
    blockers is a report, not an error)."""
    await _supported(s)
    row = s.projects.require(project_id)
    root = s.projects.confined_root(row)
    try:
        data = await s.engine.production_check(root, mode=_mode(mode))
    except ApiError:
        raise
    except Exception as exc:
        pe = to_public(exc, operation="production-check")
        raise ApiError(pe.status, pe.code, pe.message) from None
    return {k: v for k, v in data.items() if k != "ok"}


@router.get("/projects/{project_id}/production/metrics")
async def production_metrics(
    project_id: str, s: State, run: Annotated[str | None, Query()] = None
) -> dict:
    """``production-metrics [--run ID] --json``: the engine's recorded run metrics."""
    if run is not None and not commands.RUN_ID_RE.fullmatch(run):
        raise ApiError(400, "invalid_input", "Not a run id.")
    await _supported(s)
    row = s.projects.require(project_id)
    root = s.projects.confined_root(row)
    try:
        data = await s.engine.production_metrics(root, run_id=run)
    except Exception as exc:
        pe = to_public(exc, operation="production-metrics")
        raise ApiError(pe.status, pe.code, pe.message) from None
    return {k: v for k, v in data.items() if k != "ok"}


# ---------------------------------------------------------------------- pre-checks


def _recovery_error(snap: dict, checked_by: str) -> ApiError:
    return ApiError(
        409,
        "recovery_required",
        "An interrupted engine publication must be recovered in the CLI first "
        "(`ytagent resume --project-root <project>`, without --expect-revision). Nothing was "
        "done.",
        {"checked_by": checked_by},
    )


def _busy_error(run: object) -> ApiError:
    command = run.get("command") if isinstance(run, dict) else None
    return ApiError(
        409,
        "engine_busy",
        "Another engine run is using this project"
        + (f" ({redact(str(command))[:40]})" if command else "")
        + ". Nothing was started; try again when it has finished.",
    )


async def _precheck(
    s: AppState, row: ProjectRow, root, expected_revision: str, before_revision=None
) -> dict:
    """Refuse before any engine command when the engine's state, read now, has a pending
    publication, a run holding the lease, or another revision. Always a fresh
    ``production-state`` run, never the kept snapshot. The engine checks again.
    ``before_revision(snap)`` runs the command's own checks that the engine makes before the
    revision (the final review checks the candidate first), so the refusal is as specific."""
    snap = await _snapshot(s, row, root, fresh=True)
    if snap.get("recovery_required"):
        raise _recovery_error(snap, "backend")
    if snap.get("run"):
        raise _busy_error(snap.get("run"))
    if before_revision is not None:
        before_revision(snap)
    if snap.get("revision") != expected_revision:
        raise ApiError(
            409,
            "revision_conflict",
            "The production state changed since you loaded it (another action, the CLI or a "
            "job). Nothing was done. Reload, then try again.",
            {"current_revision": snap.get("revision")},
        )
    return snap


# ---------------------------------------------------------------------- engine failures


def _first_line(message: str) -> str:
    lines = [line for line in message.splitlines() if line.strip()]
    return lines[0].removeprefix("error:").strip()[:MAX_ENGINE_MESSAGE] if lines else ""


def _finding(f: object) -> dict | None:
    if not isinstance(f, dict):
        return None
    sev = f.get("severity") if f.get("severity") in ("blocker", "warning", "info") else "info"
    return {
        "severity": sev,
        "stage": str(f.get("stage") or "")[:40],
        "code": str(f.get("code") or "")[:60],
        "detail": redact(str(f.get("detail") or ""))[:1000],
        "next_action": redact(str(f["next_action"]))[:300] if f.get("next_action") else None,
    }


def _findings(value: object) -> list[dict]:
    items = value if isinstance(value, list) else []
    return [x for f in items[:MAX_FINDINGS] if (x := _finding(f))]


_PLAIN = {"ffmpeg_missing", "provider_unavailable", "voice_not_installed", "g1_not_current"}
# G4 (engine P2): the decision the engine refuses to record, and why.
G4_CODES = ("needs_final_review", "final_review_rejected", "final_review_stale",
            "final_review_invalid", "final_review_pending")  # fmt: skip


def _production_failure(res, what: str) -> ApiError:
    """Map a refused production command (``--json`` error envelope, engine P1)."""
    jerr = _engine_json_error(res)
    code = jerr.get("code")
    first = _first_line(redact(str(jerr.get("message") or "")).strip())
    details = jerr.get("details") if isinstance(jerr.get("details"), dict) else {}
    if code == "revision_mismatch":
        current = jerr.get("current_revision")
        return ApiError(
            409,
            "revision_conflict",
            "The production state changed since you loaded it (another action, the CLI or a "
            "job). Nothing was done. Reload, then try again.",
            {"current_revision": current if engine_revision({"revision": current}) else None},
        )
    if code == "recovery_required":
        return _recovery_error({}, "engine")
    if code == "settings_changed":
        return ApiError(
            409,
            "settings_changed",
            "The narration settings changed while the engine was reading them. Nothing was "
            "done. Reload, then try again.",
        )
    if code == "concurrency":
        return ApiError(
            409,
            "engine_conflict",
            "Another engine run is using this project. Nothing was started; try again when it "
            "has finished.",
        )
    if code == "candidate_changed":
        return ApiError(
            409,
            "candidate_changed",
            "The release candidate is no longer the one you watched (a build changed it). "
            "Nothing was recorded. Reload, watch the current candidate, and review it.",
            {"current_candidate": _rev(details.get("current"))},
        )
    if code == "release_blocked":
        return ApiError(
            409,
            "release_blocked",
            "The engine's objective release checks fail, so the candidate cannot be approved. "
            "Nothing was recorded. You can still reject it.",
            {"findings": _findings(details.get("findings"))},
        )
    if code == "history_tampered":
        problems = details.get("problems") if isinstance(details.get("problems"), list) else []
        return ApiError(
            409,
            "history_tampered",
            "The final-review history is not intact, so the engine records no approval on it. "
            "Restore it, or record a rejection (which keeps the damaged file and starts a new "
            "history).",
            {"problems": [redact(str(p))[:300] for p in problems][:20]},
        )
    if code == "production_blocked":
        return ApiError(
            409,
            "production_blocked",
            first or "The engine stopped before building anything.",
            {"findings": _findings(details.get("findings"))},
        )
    if code in _PLAIN:
        return ApiError(409, code, first or f"The engine refused to {what}.")
    if code == "invalid_input":
        return ApiError(422, "production_refused", f"The engine refused to {what}: {first}")
    if res.exit_code == 9:
        return ApiError(409, "engine_conflict", "Another engine run is using this project.")
    return ApiError(502, res.classification.code, first or res.classification.summary)


def _rev(value: object) -> str | None:
    return value if engine_revision({"revision": value}) else None


def _ok_json(res) -> dict:
    if res.timed_out:
        raise ApiError(504, "engine_timeout", "The engine did not finish in time.")
    try:
        data = json.loads(res.stdout)
    except ValueError:
        data = None
    if not isinstance(data, dict) or data.get("ok") is not True:
        raise ApiError(502, "engine_bad_json", "The engine returned an unrecognised result.")
    return data


PLAN_ACTIONS = ("reuse", "run", "after_upstream", "checked_at_run_time", "blocked", "not_reached")


def _plan_out(data: dict) -> dict:
    stages = []
    for row in data.get("stages") or []:
        if not isinstance(row, dict) or not isinstance(row.get("stage"), str):
            continue
        stages.append({
            "stage": row["stage"][:40],
            "action": row.get("action") if row.get("action") in PLAN_ACTIONS else None,
            "reasons": [redact(str(r))[:300] for r in row.get("reasons") or []][:12],
        })  # fmt: skip
    voice = data.get("voice") if isinstance(data.get("voice"), dict) else None
    run = data.get("run") if isinstance(data.get("run"), dict) else None
    return {
        "revision": data.get("revision") if engine_revision(data) else None,
        "mode": data.get("mode"),
        "chapters": data.get("chapters") is True,
        "stops_at": str(data["stops_at"])[:40] if data.get("stops_at") else None,
        "preflight": _findings(data.get("preflight")),
        "stages": stages,
        "would_rebuild": data.get("would_rebuild") is True,
        "voice": (
            {
                k: voice.get(k)
                for k in (
                    "provider",
                    "voice_id",
                    "rights",
                    "licence",
                    "synthetic_placeholder",
                    "speed",
                    "language",
                )
            }  # fmt: skip
            if voice
            else None
        ),
        "run": (
            {
                "command": redact(str(run.get("command") or ""))[:40] or None,
                "pid": run.get("pid") if isinstance(run.get("pid"), int) else None,
                "started_at": str(run["started_at"])[:40] if run.get("started_at") else None,
            }
            if run
            else None
        ),  # fmt: skip
    }


def _fixture_refused(s: AppState, plan: dict) -> None:
    voice = plan.get("voice") or {}
    if voice.get("provider") == "fixture" and not s.settings.allow_fixture_provider:
        raise ApiError(
            403,
            "fixture_not_allowed",
            "The project's narration uses the fixture voice engine (test tones, never "
            "publishable), which is available only with YTA_ALLOW_FIXTURE_PROVIDER=true. "
            "Switch the voice engine to Local in the narration studio first.",
        )


def _resume_args(s: AppState, root, body: BuildRequest, *, dry_run: bool) -> list[str]:
    try:
        return commands.resume_args(
            root, mode=body.mode, expect_revision=body.expected_revision, chapters=body.chapters,
            dry_run=dry_run, render_workers=s.settings.render_workers,
            max_work_disk_gb=s.settings.max_work_disk_gb, voices_dir=s.settings.voices_dir,
        )  # fmt: skip
    except commands.ArgumentError as exc:
        raise ApiError(422, "validation_error", str(exc)) from None


async def _plan(s: AppState, root, body: BuildRequest) -> dict:
    try:
        res = await s.engine.resume_plan(_resume_args(s, root, body, dry_run=True))
    except ApiError:
        raise
    except Exception as exc:
        pe = to_public(exc, operation="resume --dry-run")
        raise ApiError(pe.status, pe.code, pe.message) from None
    if res.exit_code != 0 and not res.timed_out:
        raise _production_failure(res, "plan the build")
    return _plan_out(_ok_json(res))


# ---------------------------------------------------------------------- plan and build


def _candidate_chapters(snap: dict) -> bool:
    """Whether the release candidate was built with chapter markers: the candidate binds its
    staged ``chapters.json`` (engine D-109). Publishing must rebuild exactly that candidate."""
    cand = P.candidate_record(snap) or {}
    return "render/production/release/chapters.json" in (cand.get("files") or {})


def _g4_status(snap: dict) -> str | None:
    fr = snap.get("final_review") if isinstance(snap.get("final_review"), dict) else {}
    status = fr.get("status")
    return status if isinstance(status, str) else None


def effective_decision(snap: dict) -> dict | None:
    """The final-review decision the engine will act on, ``{decision, candidate_manifest_sha256}``:
    a decision recorded in the history but never written to the review file
    (``history.pending``, interrupted after the history's commit point) is completed by the
    next ``resume`` or ``production-review`` before G4 is judged (engine P2,
    ``complete_pending``), so it counts; otherwise the review file's. None: no decision, or a
    pending one the snapshot does not list."""
    fr = snap.get("final_review") if isinstance(snap.get("final_review"), dict) else {}
    hist = fr.get("history") if isinstance(fr.get("history"), dict) else {}
    pending = hist.get("pending")
    if pending:
        entries = hist.get("entries") if isinstance(hist.get("entries"), list) else []
        found = [e for e in entries if isinstance(e, dict) and e.get("id") == pending]
        rec = {"decision": found[0].get("action"), **found[0]} if found else None
    else:
        rec = fr.get("review") if isinstance(fr.get("review"), dict) else None
    if not rec or rec.get("decision") not in ("approve", "reject"):
        return None
    return {
        "decision": rec["decision"],
        "candidate_manifest_sha256": _rev(rec.get("candidate_manifest_sha256")),
        "pending": bool(pending),
    }


def _approval_recorded(snap: dict) -> bool:
    """Whether the decision the engine will act on is an approval, of whichever candidate
    (G4 ``approved``, ``final_review_stale``, ``final_review_pending`` or a changed
    candidate)."""
    eff = effective_decision(snap)
    return bool(eff) and eff["decision"] == "approve"


def _approves_current(snap: dict) -> bool:
    """Whether that approval is of the current candidate manifest (its files may have changed
    since: a rebuild then reproduces it, with the manifest's own chapters setting)."""
    eff = effective_decision(snap)
    cand = snap.get("candidate") if isinstance(snap.get("candidate"), dict) else {}
    return (
        bool(eff)
        and eff["decision"] == "approve"
        and eff["candidate_manifest_sha256"] is not None
        and eff["candidate_manifest_sha256"] == cand.get("manifest_sha256")
    )


def _check_intent(snap: dict, body: BuildRequest) -> BuildRequest:
    """A release build is either a candidate build or publishing (decision 5). Publishing
    needs a recorded approval (the decision the engine will act on): the engine rebuilds what
    is needed and publishes only the very candidate G4 approved, else stops for a new review
    with nothing published."""
    if body.mode != "release":
        return body
    if body.publish and not _approval_recorded(snap):
        raise ApiError(
            409,
            "not_approved",
            "No final-review approval is recorded, so nothing can be published. Nothing was "
            "started.",
            {"g4": _g4_status(snap)},
        )
    if body.publish and _approves_current(snap):
        # the approval is for the current candidate manifest: rebuild exactly it
        return body.model_copy(update={"chapters": _candidate_chapters(snap)})
    # The approval is for another candidate (stale, changed, pending): the request chooses the
    # chapters setting, so the way back to the approved candidate's setting exists; the engine
    # publishes only if the rebuild is that candidate.
    return body


def _would_publish(snap: dict, body: BuildRequest) -> bool:
    """Whether a release run could publish: an approval is recorded and the run could
    reproduce the approved candidate. The candidate manifest is content-addressed and renders
    are bit-exact (engine D-97, D-13), so a rebuild of the same inputs is the approved
    candidate, and the engine publishes it (P2: G4 is judged on the candidate the run built),
    whatever ``would_rebuild`` says. Only another chapters setting than the approved current
    candidate manifest's cannot (chapters are bound in the manifest). A candidate build
    that could publish is refused: publishing is its own,
    explicit action (decision 5)."""
    if body.mode != "release" or not _approval_recorded(snap):
        return False
    other_chapters = body.chapters != _candidate_chapters(snap)
    return not (_approves_current(snap) and other_chapters)


def _already_approved() -> ApiError:
    return ApiError(
        409,
        "already_approved",
        "A final-review approval is recorded, so a release build that reproduces the approved "
        "candidate would publish it. Use Publish final package… (when the approval is for an "
        "earlier candidate, choose that candidate's chapter-markers setting there); the engine "
        "publishes only the approved candidate, else it stops for a new review with nothing "
        "published. Or record a rejection first. Nothing was started.",
    )


@router.post("/projects/{project_id}/production/plan")
async def production_plan(project_id: str, body: BuildRequest, s: State) -> dict:
    """``resume --through package --mode M --dry-run --expect-revision R --json``: what a
    build would run, reuse or stop at, and why (the engine's preflight blockers). The engine
    reads one snapshot and writes nothing (no lock, no file)."""
    await _supported(s)
    row = s.projects.require(project_id)
    root = s.projects.confined_root(row)
    snap = await _precheck(s, row, root, body.expected_revision)
    body = _check_intent(snap, body)
    plan = await _plan(s, root, body)
    plan["fixture_refused"] = bool(
        (plan.get("voice") or {}).get("provider") == "fixture"
        and not s.settings.allow_fixture_provider
    )
    plan["publish"] = body.publish
    plan["would_publish"] = _would_publish(snap, body)
    return plan


BUILD_JOBS = {"preview": "production-build", "candidate": "production-candidate",
              "publish": "production-publish"}  # fmt: skip


@router.post("/projects/{project_id}/production/build", response_model=JobCreated, status_code=202)
async def production_build(project_id: str, body: BuildRequest, s: State) -> JobCreated:
    """``resume --through package --mode M --expect-revision R --json [--chapters]`` as a
    job: a preview, the release candidate, or publishing the approved candidate (decision 5:
    a separate, explicit action, never started by an approval). Refused first when the
    engine's own dry run reports a blocker (nothing would be built) or a fixture voice this app
    does not allow. The engine re-checks everything, G4 included."""
    await _supported(s)
    row = s.projects.require(project_id)
    root = s.projects.confined_root(row)
    with s.jobs.exclusive(row.id):
        snap = await _precheck(s, row, root, body.expected_revision)
        body = _check_intent(snap, body)
        plan = await _plan(s, root, body)
        _fixture_refused(s, plan)
        if plan["stops_at"] is not None or plan["preflight"]:
            what = {"preview": "the preview", "release": "the release candidate"}[body.mode]
            raise ApiError(
                409,
                "not_buildable",
                f"The engine reports why it cannot build {what} now. Nothing was started.",
                {"stops_at": plan["stops_at"], "findings": plan["preflight"][:10]},
            )
        if not body.publish and _would_publish(snap, body):
            raise _already_approved()
        args = _resume_args(s, root, body, dry_run=False)
    kind = "preview" if body.mode == "preview" else "publish" if body.publish else "candidate"
    job = s.jobs.submit(
        project_id, BUILD_JOBS[kind], args,
        {"mode": body.mode, "chapters": body.chapters, "publish": body.publish},
    )  # fmt: skip
    s.production.invalidate(row.id)
    s.engine.invalidate(row.id)
    s.projects.touch(project_id)
    return JobCreated(job_id=job.id, project_id=project_id, status=job.status)


# ---------------------------------------------------------------------- final review (G4)


def _reset(value: object) -> dict | None:
    """A damaged history archived and a new one started (engine P2): the archive's name."""
    if not isinstance(value, dict):
        return None
    damaged = value.get("damaged_file")
    return {"damaged_file": redact(str(damaged))[:200] if damaged else None}


def _review_result(data: dict) -> dict:
    entry = data.get("history_entry") if isinstance(data.get("history_entry"), dict) else {}
    return {
        "decision": data.get("decision") if data.get("decision") in ("approve", "reject") else None,
        "reviewer": redact(str(data.get("reviewer") or ""))[:200],
        "reviewed_at": str(data.get("reviewed_at") or "")[:40] or None,
        "candidate_manifest_sha256": _rev(data.get("candidate_manifest_sha256")),
        "candidate_video_sha256": _rev(data.get("candidate_video_sha256")),
        "checklist_confirmed": data.get("checklist_confirmed") is True,
        "history_entry": {
            "id": str(entry.get("id") or "")[:20] or None,
            "seq": entry.get("seq") if isinstance(entry.get("seq"), int) else None,
            "action": str(entry.get("action") or "")[:20] or None,
        },
        "observed_external_change": data.get("observed_external_change") is True,
        "completed_pending": (
            str(data["completed_pending"])[:20] if data.get("completed_pending") else None
        ),
        "history_reset": _reset(data.get("history_reset")),
        "previous_revision": _rev(data.get("previous_revision")),
        "revision": _rev(data.get("revision")),
        "meaning": redact(str(data.get("meaning") or ""))[:600] or None,
    }


def _check_review(snap: dict, body: ReviewRequest) -> None:
    """Refuse before the engine runs when the candidate is not the one the reviewer watched,
    is not current, or (approving) the confirmed checklist is not the engine's."""
    if not review_supported(snap):
        raise ApiError(
            502,
            "engine_unsupported",
            "This engine has no final-review contract (engine P2, D-129: production-review "
            "--json --expect-candidate and its history). Update youtube-agent to the pinned "
            "ENGINE_REF.",
        )
    cand = P.candidate_record(snap)
    raw = snap.get("candidate") if isinstance(snap.get("candidate"), dict) else None
    current = raw.get("manifest_sha256") if raw else None
    if current is None:
        raise ApiError(
            409,
            "candidate_missing",
            "There is no release candidate to review: build the release candidate first. "
            "Nothing was recorded.",
        )
    if current != body.expected_candidate:
        raise ApiError(
            409,
            "candidate_changed",
            "The release candidate is no longer the one you watched (a build changed it). "
            "Nothing was recorded. Reload, watch the current candidate, and review it.",
            {"current_candidate": _rev(current), "checked_by": "backend"},
        )
    if cand is None or cand.get("current") is not True:
        raise ApiError(
            409,
            "candidate_not_current",
            "The engine reports the release candidate's files as missing or changed, so it "
            "cannot be reviewed. Rebuild the release candidate. Nothing was recorded.",
        )
    if body.decision == "approve":
        fr = snap.get("final_review") if isinstance(snap.get("final_review"), dict) else {}
        checklist = fr.get("checklist") if isinstance(fr.get("checklist"), list) else None
        # The checklist the dialog showed, when sent, tells a changed engine checklist (an
        # item added, removed or renamed by an engine update) from an incomplete confirmation;
        # without it, only an item the engine does not have shows a change.
        shown = body.shown_checklist
        changed = (
            list(shown) != checklist
            if shown is not None
            else any(item not in checklist for item in body.confirmed_checklist)
        )
        if checklist and changed:
            raise ApiError(
                409,
                "checklist_changed",
                "The engine's final-review checklist changed since you opened the review (an "
                "engine update). Nothing was recorded. Reload and confirm the current checklist.",
                {"checklist": [redact(str(i))[:500] for i in checklist][:20]},
            )
        if not checklist or list(body.confirmed_checklist) != checklist:
            raise ApiError(
                422,
                "checklist_incomplete",
                "Approving needs every item of the engine's final-review checklist confirmed. "
                "Nothing was recorded.",
            )


@router.post("/projects/{project_id}/production/review")
async def production_review(project_id: str, body: ReviewRequest, s: State) -> dict:
    """``production-review --json --expect-revision R --expect-candidate C --reviewer N
    --decision D [--comment T] [--confirm-checklist]`` (engine P2, decision 4): G4 for exactly
    the candidate the reviewer watched. The engine refuses a changed candidate
    (``candidate_changed``), another revision, or an approval while an objective release check
    fails (``release_blocked``), and records every decision in its hash-chained history.
    Approving never publishes. If the answer is lost (timeout), the outcome is unknown: the
    page reads the state again."""
    await _supported(s)
    row = s.projects.require(project_id)
    root = s.projects.confined_root(row)
    with s.jobs.exclusive(row.id):
        await _precheck(
            s, row, root, body.expected_revision, lambda snap: _check_review(snap, body)
        )
        try:
            args = commands.production_review_args(
                root, expect_revision=body.expected_revision,
                expect_candidate=body.expected_candidate, reviewer=body.reviewer,
                decision=body.decision, comment=body.comment,
                confirm_checklist=body.decision == "approve",
            )  # fmt: skip
        except commands.ArgumentError as exc:
            raise ApiError(422, "validation_error", str(exc)) from None
        try:
            res = await s.engine.production_review(args)
        except Exception as exc:
            pe = to_public(exc, operation="production-review")
            raise ApiError(pe.status, pe.code, pe.message) from None
        finally:
            s.production.invalidate(row.id)
            s.engine.invalidate(row.id)
            s.projects.touch(row.id)
        if res.timed_out:
            raise ApiError(
                504,
                "engine_timeout",
                "The engine did not answer in time, so whether the review was recorded is "
                "unknown. Reload the studio to see the engine's final-review history before "
                "trying again.",
            )
        if res.exit_code != 0:
            raise _production_failure(res, "record the final review")
        data = _ok_json(res)
    # The decision is recorded: report it even if the state cannot be read again right now
    # (the page then reads it itself).
    try:
        production = _view(s, row, await _snapshot(s, row, root, fresh=True))
    except ApiError:
        production = None
    return {"result": _review_result(data), "production": production}


# ---------------------------------------------------------------------- media


def _sha_param(sha256: str | None) -> str:
    if not isinstance(sha256, str) or not N.SHA_RE.fullmatch(sha256):
        raise ApiError(400, "invalid_input", "sha256 must be 64 lowercase hexadecimal digits.")
    return sha256


@router.get("/projects/{project_id}/production/video/{mode}")
async def production_video(
    project_id: str,
    mode: str,
    request: Request,
    s: State,
    sha256: Annotated[str | None, Query()] = None,
) -> Response:
    """A mode's video, by mode and expected hash, from a current snapshot's record that the
    engine judged intact, verified on the exact bytes served (``O_NOFOLLOW``, size cap,
    SHA-256, ``ftyp``). Ranges are answered in chunks of at most 1 MiB."""
    expected = _sha_param(sha256)
    if mode not in P.VIDEO_PATHS:
        raise ApiError(404, "not_found", "No video is served for this mode.")
    await _supported(s)
    row = s.projects.require(project_id)
    root = s.projects.confined_root(row)
    snap = await _snapshot(s, row, root, fresh=False)
    rec = P.video_record(snap, mode)
    if not rec or not rec.get("sha256"):
        raise ApiError(404, "not_found", "This mode has no video yet.")
    if rec["sha256"] != expected:
        raise ApiError(
            409,
            "video_changed",
            "This video URL is outdated: the engine now reports another video. Reload.",
            {"current_sha256": rec["sha256"]},
        )
    if rec.get("intact") is not True:
        raise ApiError(
            409,
            "video_integrity",
            "The engine reports this video file as missing or changed; nothing is served.",
        )
    try:
        media = await open_audio_owned(
            s.production.verify_slots,
            partial(P.open_video, limit=s.production.max_video_bytes),
            root, mode, str(rec.get("path")), expected, s.production.stats,
        )  # fmt: skip
    except N.MediaError as exc:
        raise ApiError(exc.status, exc.code, exc.message, exc.details) from None
    return _serve(request, media, expected, media_type="video/mp4", base_headers=_MEDIA_HEADERS)


@router.get("/projects/{project_id}/production/captions/{mode}")
async def production_captions(
    project_id: str,
    mode: str,
    request: Request,
    s: State,
    sha256: Annotated[str | None, Query()] = None,
) -> Response:
    """A mode's WebVTT captions (``captions.vtt``, engine P1), served as ``video`` is."""
    expected = _sha_param(sha256)
    if mode not in P.CAPTIONS_PATHS:
        raise ApiError(404, "not_found", "No captions are served for this mode.")
    await _supported(s)
    row = s.projects.require(project_id)
    root = s.projects.confined_root(row)
    snap = await _snapshot(s, row, root, fresh=False)
    rec = P.captions_record(snap, mode)
    if not rec or not rec.get("sha256"):
        raise ApiError(404, "not_found", "This mode has no captions yet.")
    if rec["sha256"] != expected:
        raise ApiError(
            409,
            "captions_changed",
            "This captions URL is outdated: the engine now reports other captions. Reload.",
            {"current_sha256": rec["sha256"]},
        )
    if rec.get("intact") is not True:
        raise ApiError(
            409,
            "captions_integrity",
            "The engine reports this captions file as missing or changed; nothing is served.",
        )
    try:
        media = await open_audio_owned(
            s.production.verify_slots, P.open_captions, root, mode, str(rec.get("path")),
            expected, s.production.stats,
        )  # fmt: skip
    except N.MediaError as exc:
        raise ApiError(exc.status, exc.code, exc.message, exc.details) from None
    return _serve(
        request, media, expected, media_type="text/vtt; charset=utf-8", base_headers=_MEDIA_HEADERS
    )
