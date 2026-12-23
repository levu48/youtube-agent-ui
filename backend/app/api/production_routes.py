"""Production API (M6 UI-A): the engine's production snapshot, its QA report and run metrics,
the dry-run plan of a preview build, the build as a job, and the preview video and its
captions served by mode and expected hash.

Video is built only through ``resume --through package --mode preview`` (decision 1), with the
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
from app.production_schemas import BuildRequest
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
    out["fixture_allowed"] = s.settings.allow_fixture_provider
    out["render"] = {
        "workers": s.settings.render_workers,
        "max_work_disk_gb": s.settings.max_work_disk_gb,
    }
    return out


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


async def _precheck(s: AppState, row: ProjectRow, root, expected_revision: str) -> dict:
    """Refuse before any engine command when the engine's state, read now, has a pending
    publication, a run holding the lease, or another revision. Always a fresh
    ``production-state`` run, never the kept snapshot. The engine checks again."""
    snap = await _snapshot(s, row, root, fresh=True)
    if snap.get("recovery_required"):
        raise _recovery_error(snap, "backend")
    if snap.get("run"):
        raise _busy_error(snap.get("run"))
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


@router.post("/projects/{project_id}/production/plan")
async def production_plan(project_id: str, body: BuildRequest, s: State) -> dict:
    """``resume --through package --mode preview --dry-run --expect-revision R --json``: what a
    build would run, reuse or stop at, and why (the engine's preflight blockers). The engine
    reads one snapshot and writes nothing (no lock, no file)."""
    await _supported(s)
    row = s.projects.require(project_id)
    root = s.projects.confined_root(row)
    await _precheck(s, row, root, body.expected_revision)
    plan = await _plan(s, root, body)
    plan["fixture_refused"] = bool(
        (plan.get("voice") or {}).get("provider") == "fixture"
        and not s.settings.allow_fixture_provider
    )
    return plan


@router.post("/projects/{project_id}/production/build", response_model=JobCreated, status_code=202)
async def production_build(project_id: str, body: BuildRequest, s: State) -> JobCreated:
    """``resume --through package --mode preview --expect-revision R --json [--chapters]`` as
    a job. Refused first when the engine's own dry run reports a blocker (nothing would be
    built) or a fixture voice this app does not allow. The engine re-checks everything."""
    await _supported(s)
    row = s.projects.require(project_id)
    root = s.projects.confined_root(row)
    with s.jobs.exclusive(row.id):
        await _precheck(s, row, root, body.expected_revision)
        plan = await _plan(s, root, body)
        _fixture_refused(s, plan)
        if plan["stops_at"] is not None or plan["preflight"]:
            raise ApiError(
                409,
                "not_buildable",
                "The engine reports why it cannot build the preview now. Nothing was started.",
                {"stops_at": plan["stops_at"], "findings": plan["preflight"][:10]},
            )
        args = _resume_args(s, root, body, dry_run=False)
    job = s.jobs.submit(
        project_id, "production-build", args, {"mode": body.mode, "chapters": body.chapters}
    )
    s.production.invalidate(row.id)
    s.engine.invalidate(row.id)
    s.projects.touch(project_id)
    return JobCreated(job_id=job.id, project_id=project_id, status=job.status)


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
