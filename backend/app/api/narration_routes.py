"""Narration API (M5 UI-A and UI-B): the engine's narration snapshot and voice catalogue, the
project's narration settings, the dry-run plan, narration as a job, hash-addressed scene audio,
and (engine D-126) single-scene previews and the voice clearance.

Every mutation is one allowlisted engine command under the narration revision the page
loaded (``--expect-revision``), refused first by the backend when the current snapshot reports
a pending publication or another revision. The engine checks both again under its locks. The
UI never writes, moves or deletes an engine file, never offers ``--force``,
``--replace-modified`` or ``--replace-output`` (decision 6), and offers fixture voices only
with ``YTA_ALLOW_FIXTURE_PROVIDER`` (decision 7).
"""

from __future__ import annotations

import asyncio
import json
import time
from typing import Annotated

from fastapi import APIRouter, Body, Depends, Query, Request
from fastapi.responses import Response, StreamingResponse

from app import narration as N
from app.api.routes import _engine_json_error
from app.artifacts import engine_revision
from app.engine import commands
from app.engine.errors import redact
from app.engine.public_errors import MAX_ENGINE_MESSAGE, to_public
from app.errors import ApiError
from app.narration_schemas import (
    VOICE_ACKNOWLEDGEMENT,
    ClearanceSet,
    NarrateRequest,
    NarrationPlanRequest,
    NarrationSettingsRequest,
    PreviewRequest,
    VoiceClearanceRequest,
)
from app.projects import ProjectRow
from app.schemas import JobCreated
from app.state import AppState, get_state

router = APIRouter(prefix="/api/v1")
State = Annotated[AppState, Depends(get_state)]

_AUDIO_HEADERS = {
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; sandbox",
    "Content-Disposition": "inline",
    "Cache-Control": "private, max-age=31536000, immutable",
    "Accept-Ranges": "bytes",
}
_VOICES_TTL = 60.0
# (project id, provider) -> (time, catalogue). The catalogue hashes every installed voice's
# weights, so it is not read on every page load; any narration write clears it.
_voices_cache: dict[tuple[str, str], tuple[float, dict]] = {}


def _providers(s: AppState) -> list[str]:
    return ["local", "fixture"] if s.settings.allow_fixture_provider else ["local"]


def _invalidate(s: AppState, project_id: str) -> None:
    s.narration.invalidate(project_id)
    s.engine.invalidate(project_id)
    for key in [k for k in _voices_cache if k[0] == project_id]:
        _voices_cache.pop(key, None)


async def _supported(s: AppState) -> None:
    supported, reason = await s.engine.narration_support()
    if not supported:
        raise ApiError(502, "engine_unsupported", reason or "Not supported by this engine.")


async def _snapshot(s: AppState, row: ProjectRow, root, *, fresh: bool) -> dict:
    try:
        if fresh:
            return await s.narration.fresh(row.id, root)
        return await s.narration.current(row.id, root)
    except Exception as exc:
        pe = to_public(exc, operation="narration-state")
        if pe.code == "engine_unsupported":
            raise ApiError(502, pe.code, pe.message) from None
        if pe.code == "invalid_input":
            raise ApiError(
                409,
                "narration_unreadable",
                f"The engine cannot read this project's narration: {pe.message}",
            ) from None
        raise ApiError(
            503,
            "state_unavailable",
            f"The engine's narration state could not be read. {pe.message}",
        ) from None


async def _voices(s: AppState, row: ProjectRow, root, provider: str) -> dict:
    key = (row.id, provider)
    hit = _voices_cache.get(key)
    if hit and time.monotonic() - hit[0] < _VOICES_TTL:
        return hit[1]
    try:
        data = await s.engine.voices(provider, root=root, voices_dir=s.settings.voices_dir)
    except Exception as exc:
        pe = to_public(exc, operation="voices")
        return {"provider": provider, "error": pe.message, "voices": []}
    out = {k: v for k, v in data.items() if k != "ok"}
    _voices_cache[key] = (time.monotonic(), out)
    return out


async def _view(s: AppState, row: ProjectRow, root, snap: dict) -> dict:
    active = s.jobs.active_for(row.id)
    out = {k: v for k, v in snap.items() if k != "ok"}
    out["voices"] = {p: await _voices(s, row, root, p) for p in _providers(s)}
    out["fixture_allowed"] = s.settings.allow_fixture_provider
    out["active_job_id"] = active.id if active else None
    # D-126: what this engine offers, and the clearance statement it requires verbatim.
    out["n2"] = await s.engine.narration_n2()
    out["voice_acknowledgement"] = VOICE_ACKNOWLEDGEMENT
    return out


@router.get("/projects/{project_id}/narration")
async def project_narration(project_id: str, s: State) -> dict:
    """The narration studio: one engine ``narration-state`` run (scenes, settings, voice,
    publication, timing, blockers, revision) and the voice catalogue. Nothing is written."""
    await _supported(s)
    row = s.projects.require(project_id)
    root = s.projects.confined_root(row)
    return await _view(s, row, root, await _snapshot(s, row, root, fresh=True))


def _recovery_error(snap: dict, checked_by: str) -> ApiError:
    return ApiError(
        409,
        "recovery_required",
        "An interrupted engine publication must be recovered in the CLI first "
        "(`ytagent narrate --project-root <project>` or `ytagent resume`). Nothing was done.",
        {"checked_by": checked_by, "tts_pending": list(snap.get("tts_pending") or [])[:10]},
    )


def _fixture_refused(s: AppState, provider: object) -> None:
    if provider == "fixture" and not s.settings.allow_fixture_provider:
        raise ApiError(
            403,
            "fixture_not_allowed",
            "Fixture voices are test tones, never publishable; they are available only with "
            "YTA_ALLOW_FIXTURE_PROVIDER=true.",
        )


async def _precheck(s: AppState, row: ProjectRow, root, expected_revision: str) -> dict:
    """Refuse before any engine command when the engine's state, read now, has a pending
    publication or is not at the reviewer's revision. Always a fresh ``narration-state`` run,
    never the kept snapshot: the revision covers the voice model's identity, which lives
    outside the project and which the kept snapshot's file checks cannot see (an installed
    voice replaced between page load and the action). The engine checks again under its
    locks; this run only spares a doomed engine command or job."""
    snap = await _snapshot(s, row, root, fresh=True)
    if snap.get("recovery_required"):
        raise _recovery_error(snap, "backend")
    if snap.get("revision") != expected_revision:
        raise ApiError(
            409,
            "revision_conflict",
            "The narration changed since you loaded it (another action, the CLI or a job). "
            "Nothing was done. Reload, then try again.",
            {"current_revision": snap.get("revision")},
        )
    return snap


# ---------------------------------------------------------------------- engine failures


def _first_line(message: str) -> str:
    lines = [line for line in message.splitlines() if line.strip()]
    return lines[0].removeprefix("error:").strip()[:MAX_ENGINE_MESSAGE] if lines else ""


def _scene_ids(value: object) -> list[str]:
    out = []
    for item in value if isinstance(value, list) else []:
        sid = item.get("scene_id") if isinstance(item, dict) else item
        if isinstance(sid, str) and commands.SCENE_ID_RE.fullmatch(sid):
            out.append(sid)
    return out[:200]


_PLAIN = {
    "g1_not_current": "The draft approval (G1) is not current. Approve the draft again first.",
    "voice_not_installed": None,  # the engine's message names the voice and how to install it
    "provider_unavailable": None,
    "ffmpeg_missing": None,
    "tts_failed": None,  # a preview's synthesis failed (D-126); nothing was kept
    # voice-clearance (D-126): the engine's own message says why
    "not_clearable": None,
    "unknown_clearance": None,
    "history_tampered": None,
    "pending_conflict": None,
}


def _narration_failure(res, what: str) -> ApiError:
    """Map a refused narration command (``--json`` error envelope, engine D-125)."""
    jerr = _engine_json_error(res)
    code = jerr.get("code")
    first = _first_line(redact(str(jerr.get("message") or "")).strip())
    details = jerr.get("details") if isinstance(jerr.get("details"), dict) else {}
    if code == "revision_mismatch":
        current = jerr.get("current_revision")
        return ApiError(
            409,
            "revision_conflict",
            "The narration changed since you loaded it (another action, the CLI or a job). "
            "Nothing was done. Reload, then try again.",
            {"current_revision": current if engine_revision({"revision": current}) else None},
        )
    if code == "recovery_required":
        return _recovery_error({}, "engine")
    if code == "audio_modified":
        return ApiError(
            409,
            "audio_modified",
            "Audio generated earlier was changed by hand. It is kept and never replaced from the "
            "browser; resolve it in the CLI (`ytagent narrate --project-root <project> "
            "--replace-modified`).",
            {"scenes": _scene_ids(details.get("scenes"))},
        )
    if code == "target_changed":
        return ApiError(
            409,
            "voice_changed",
            "The installed voice model is not the one you reviewed, so nothing was recorded. "
            "Check the narration again and review the voice as it is now.",
        )
    if code == "clearance_invalid":
        problems = details.get("problems") if isinstance(details.get("problems"), list) else []
        return ApiError(
            422,
            "clearance_invalid",
            "The engine would not accept this clearance. Nothing was recorded.",
            {"problems": [redact(str(p))[:300] for p in problems][:20]},
        )
    if code in _PLAIN:
        reason = details.get("reason")
        extra = {"reason": reason} if isinstance(reason, str) and len(reason) <= 40 else None
        return ApiError(409, code, _PLAIN[code] or first or f"The engine refused to {what}.", extra)
    if code == "narration_superseded":
        return ApiError(
            409,
            "narration_superseded",
            "The draft or its visuals changed while narrating, so nothing was published. The "
            "completed audio is kept and reused. Reload, then narrate again.",
        )
    if code == "concurrency" and details.get("reason") == "preview_running":
        return ApiError(
            409,
            "preview_running",
            "Another preview of this project is being made. Nothing was done; try again when it "
            "has finished.",
        )
    if code == "concurrency":
        return ApiError(
            409,
            "engine_conflict",
            "Another engine run is using this project, or it changed while the engine was "
            "reading it. Nothing was written. Reload, then try again.",
        )
    if code == "invalid_input":
        return ApiError(422, "narration_refused", f"The engine refused to {what}: {first}")
    if res.exit_code == 9:
        return ApiError(409, "engine_conflict", "Another engine run is using this project.")
    return ApiError(502, res.classification.code, first or res.classification.summary)


def _ok_json(res) -> dict:
    if res.timed_out:
        raise ApiError(
            504,
            "engine_timeout",
            "The engine did not finish in time. Reload the narration to see whether anything "
            "was recorded before trying again.",
        )
    try:
        data = json.loads(res.stdout)
    except ValueError:
        data = None
    if not isinstance(data, dict) or data.get("ok") is not True:
        raise ApiError(502, "engine_bad_json", "The engine returned an unrecognised result.")
    return data


def _rev(value: object) -> str | None:
    return value if engine_revision({"revision": value}) else None


# ---------------------------------------------------------------------- settings


@router.post("/projects/{project_id}/narration/settings")
async def narration_settings(project_id: str, body: NarrationSettingsRequest, s: State) -> dict:
    """The project's voice, speed, pauses and loudness through ``ytagent narration-settings``
    (decision 4), under the loaded revision. The CLI and ``resume`` use the same settings."""
    await _supported(s)
    row = s.projects.require(project_id)
    root = s.projects.confined_root(row)
    changes = body.changes()
    _fixture_refused(s, changes.get("provider"))
    with s.jobs.exclusive(row.id):
        snap = await _precheck(s, row, root, body.expected_revision)
        # A project saved with the fixture engine while fixture providers are refused: the
        # only settings change allowed is the one that leaves it (to Local).
        _fixture_refused(s, changes.get("provider") or (snap.get("settings") or {}).get("provider"))
        try:
            res = await s.engine.narration_settings(
                root, changes, expect_revision=body.expected_revision,
                voices_dir=s.settings.voices_dir,
            )  # fmt: skip
        except commands.ArgumentError as exc:
            raise ApiError(422, "validation_error", str(exc)) from None
        except Exception as exc:
            pe = to_public(exc, operation="narration-settings")
            raise ApiError(pe.status, pe.code, pe.message) from None
        finally:
            _invalidate(s, row.id)
            s.projects.touch(row.id)
        if res.exit_code != 0 and not res.timed_out:
            raise _narration_failure(res, "change the narration settings")
        data = _ok_json(res)
    result = {
        "status": data.get("status"),
        "settings": data.get("settings") if isinstance(data.get("settings"), dict) else None,
        "previous_revision": _rev(data.get("previous_revision")),
        "revision": _rev(data.get("revision")),
        # D-125: a committed write whose state could not be read again afterwards.
        "refresh_required": bool(data.get("refresh_required")),
        "warnings": [redact(str(w))[:300] for w in data.get("warnings") or []][:10],
    }
    return {"result": result, "narration": await _fresh_view(s, row, root)}


async def _fresh_view(s: AppState, row: ProjectRow, root) -> dict | None:
    """The studio after a write. None when it cannot be read: the write stands, and the page
    must reload before the next action (it never assumes a state it did not read)."""
    try:
        return await _view(s, row, root, await _snapshot(s, row, root, fresh=True))
    except ApiError:
        return None


# ---------------------------------------------------------------------- plan and narrate


async def _ready(s: AppState, row: ProjectRow, root, expected: str) -> dict:
    snap = await _precheck(s, row, root, expected)
    _fixture_refused(s, (snap.get("settings") or {}).get("provider"))
    return snap


@router.post("/projects/{project_id}/narration/plan")
async def narration_plan(project_id: str, body: NarrationPlanRequest, s: State) -> dict:
    """``narrate --dry-run``: which scenes a run would reuse and synthesise, and why. The
    engine reads one snapshot and writes nothing (no lock, no file)."""
    await _supported(s)
    row = s.projects.require(project_id)
    root = s.projects.confined_root(row)
    await _ready(s, row, root, body.expected_revision)
    try:
        res = await s.engine.narrate_plan(
            root, expect_revision=body.expected_revision, scene_ids=list(body.scene_ids),
            voices_dir=s.settings.voices_dir,
        )  # fmt: skip
    except commands.ArgumentError as exc:
        raise ApiError(422, "validation_error", str(exc)) from None
    except Exception as exc:
        pe = to_public(exc, operation="narrate --dry-run")
        raise ApiError(pe.status, pe.code, pe.message) from None
    if res.exit_code != 0 and not res.timed_out:
        raise _narration_failure(res, "plan the narration")
    data = _ok_json(res)
    plan = [
        {
            "scene_id": p.get("scene_id"),
            "action": p.get("action") if p.get("action") in ("reuse", "synthesise") else None,
            "reasons": [redact(str(r))[:60] for r in p.get("reasons") or []][:12],
        }
        for p in data.get("plan") or []
        if isinstance(p, dict) and isinstance(p.get("scene_id"), str)
    ]
    return {
        "revision": _rev(data.get("revision")),
        "plan": plan,
        "would_synthesise": int(data.get("would_synthesise") or 0),
        "would_reuse": int(data.get("would_reuse") or 0),
        "scene_ids": list(body.scene_ids),
    }


@router.post("/projects/{project_id}/narration/narrate", response_model=JobCreated, status_code=202)
async def narrate_job(project_id: str, body: NarrateRequest, s: State) -> JobCreated:
    """``narrate --project-root --expect-revision --json [--scene …]`` as a job. The engine
    narrates the approved draft with the project's settings, reusing unchanged scenes, and
    refuses on any blocker before synthesising anything."""
    await _supported(s)
    row = s.projects.require(project_id)
    root = s.projects.confined_root(row)
    snap = await _ready(s, row, root, body.expected_revision)
    blockers = [b for b in snap.get("blockers") or [] if isinstance(b, dict)]
    if blockers:
        first = blockers[0]
        raise ApiError(
            409,
            "not_narratable",
            "The engine reports why it cannot narrate now. Nothing was started.",
            {
                "blockers": [
                    {
                        "code": str(b.get("code"))[:40],
                        "message": redact(str(b.get("message")))[:500],
                    }
                    for b in blockers[:10]
                ],
                "first": str(first.get("code"))[:40],
            },
        )
    try:
        args = commands.narrate_args(
            root, expect_revision=body.expected_revision, scene_ids=list(body.scene_ids),
            voices_dir=s.settings.voices_dir,
        )  # fmt: skip
    except commands.ArgumentError as exc:
        raise ApiError(422, "validation_error", str(exc)) from None
    job = s.jobs.submit(project_id, "narrate", args, {"scene_ids": list(body.scene_ids)})
    _invalidate(s, row.id)
    s.projects.touch(project_id)
    return JobCreated(job_id=job.id, project_id=project_id, status=job.status)


# ---------------------------------------------------------------------- audio


@router.get("/projects/{project_id}/narration/scenes/{scene_id}/audio")
async def scene_audio(
    project_id: str,
    scene_id: str,
    request: Request,
    s: State,
    sha256: Annotated[str | None, Query()] = None,
) -> Response:
    """A scene's published WAV, by scene and expected hash, from a current snapshot's
    published record judged intact by the engine, verified on the exact bytes served."""
    if not isinstance(sha256, str) or not N.SHA_RE.fullmatch(sha256):
        raise ApiError(400, "invalid_input", "sha256 must be 64 lowercase hexadecimal digits.")
    if not commands.SCENE_ID_RE.fullmatch(scene_id):
        raise ApiError(400, "invalid_input", "Not a scene ID.")
    await _supported(s)
    row = s.projects.require(project_id)
    root = s.projects.confined_root(row)
    snap = await _snapshot(s, row, root, fresh=False)
    sc = N.scene_record(snap, scene_id)
    rec = sc.get("published") if sc else None
    if not isinstance(rec, dict) or not rec.get("audio_path") or not rec.get("audio_sha256"):
        raise ApiError(404, "not_found", "This scene has no published audio.")
    if rec["audio_sha256"] != sha256:
        raise ApiError(
            409,
            "audio_changed",
            "This audio URL is outdated: the scene now has other audio. Reload.",
            {"current_sha256": rec["audio_sha256"]},
        )
    if sc.get("published_file") != "ok":
        raise ApiError(
            409,
            "audio_integrity",
            "The engine reports this scene's audio file as missing or changed; nothing is served.",
        )
    try:
        audio = await open_audio_owned(
            s.narration.verify_slots, N.open_audio, root, rec["audio_path"], sha256, scene_id,
            s.narration.stats,
        )  # fmt: skip
    except N.NarrationError as exc:
        raise ApiError(exc.status, exc.code, exc.message, exc.details) from None
    return _serve(request, audio, sha256)


def _serve(
    request: Request,
    audio: N.VerifiedFile,
    sha256: str,
    *,
    media_type: str = "audio/wav",
    base_headers: dict[str, str] = _AUDIO_HEADERS,
) -> Response:
    """A verified file (a WAV here; a video or captions file for production), whole or one
    range, streamed from its descriptor (owned from here)."""
    try:
        size = audio.size
        try:
            rng = N.byte_range(request.headers.get("range"), size)
        except N.NarrationError:
            audio.close()
            return Response(
                status_code=416,
                headers={"Content-Range": f"bytes */{size}", "Cache-Control": "no-store"},
            )
        start, end = rng if rng is not None else (0, size - 1)
        headers = {**base_headers, "ETag": f'"{sha256}"', "Content-Length": str(end - start + 1)}
        if rng is not None:
            headers["Content-Range"] = f"bytes {start}-{end}/{size}"
        return AudioResponse(
            audio,
            start,
            end,
            status_code=206 if rng is not None else 200,
            headers=headers,
            media_type=media_type,
        )
    except BaseException:
        audio.close()
        raise


async def open_audio_owned(slots: asyncio.Semaphore, opener, *args) -> N.VerifiedAudio:
    """``opener`` (``open_audio`` or ``open_preview_audio``) in a worker thread, under one of
    ``slots`` (the app's verification limit), without leaking its descriptor or its permit
    when the request is cancelled meanwhile.

    The permit belongs to the verification, not to the request: it is taken and released by
    the verification task itself, around the thread. A request cancelled while its thread runs
    (the thread cannot be stopped) leaves the permit held until the thread ends, and the late
    result is closed by a done-callback. A request cancelled before its verification got a
    permit cancels the verification, so nothing is hashed for it."""
    started = False

    async def verify() -> N.VerifiedAudio:
        nonlocal started
        async with slots:
            started = True  # no await between this and the thread's start
            return await asyncio.to_thread(opener, *args)

    task = asyncio.ensure_future(verify())
    try:
        return await asyncio.shield(task)
    except asyncio.CancelledError:
        if started:
            task.add_done_callback(_close_result)
        else:
            task.cancel()  # still waiting for a permit: never start the hash
        raise


def _close_result(task: asyncio.Future) -> None:
    if not task.cancelled() and task.exception() is None:
        task.result().close()


class AudioResponse(StreamingResponse):
    """A verified media file (a scene WAV; for production a video or captions file) streamed
    from its descriptor; the response owns the descriptor and
    closes it when the ASGI call ends, however it ends: completion, client disconnect, a
    failed send (``ClientDisconnect``), cancellation, or a response that never starts. (In
    Starlette 1.10 ``background`` runs only after a normal finish, and a suspended body
    generator's ``finally`` only when it is collected; neither is relied on.)"""

    def __init__(
        self, audio: N.VerifiedFile, start: int, end: int, *, media_type: str = "audio/wav", **kw
    ) -> None:
        self.audio = audio
        super().__init__(audio.chunks(start, end), media_type=media_type, **kw)

    async def __call__(self, scope, receive, send) -> None:
        try:
            await super().__call__(scope, receive, send)
        finally:
            self.audio.close()


# ---------------------------------------------------------------------- N2: preview (D-126)


async def _n2(s: AppState, what: str) -> None:
    await _supported(s)
    if not (await s.engine.narration_n2())[what]:
        cmd = "narrate-preview" if what == "preview" else "voice-clearance"
        raise ApiError(
            502,
            "engine_unsupported",
            f"This engine has no {cmd} (engine D-126, M5 N2). Update youtube-agent to the "
            "pinned ENGINE_REF.",
        )


_PREVIEW_FACTS = ("scene_id", "audio_sha256", "duration_seconds", "integrated_lufs",
                  "true_peak_dbtp", "inserted_pause_seconds", "created_at", "revision",
                  "synthetic_placeholder")  # fmt: skip


def _preview_out(rec: object) -> dict | None:
    if not isinstance(rec, dict) or not N.SHA_RE.fullmatch(str(rec.get("audio_sha256") or "")):
        return None
    out = {k: rec.get(k) for k in _PREVIEW_FACTS}
    for k in ("settings", "overrides"):
        out[k] = rec.get(k) if isinstance(rec.get(k), dict) else {}
    voice = rec.get("voice") if isinstance(rec.get("voice"), dict) else {}
    out["voice"] = {k: voice.get(k) for k in ("id", "provider", "rights")}
    return out


@router.post("/projects/{project_id}/narration/preview")
async def narration_preview(project_id: str, body: PreviewRequest, s: State) -> dict:
    """``narrate-preview --scene S --expect-revision R --json`` (D-126): one scene synthesised
    with the saved settings, or with overrides for this preview only (never saved). It
    publishes nothing and changes no narration state; the WAV is kept in the engine's preview
    cache and played by its hash."""
    await _n2(s, "preview")
    row = s.projects.require(project_id)
    root = s.projects.confined_root(row)
    overrides = body.override_values()
    _fixture_refused(s, overrides.get("provider"))
    with s.jobs.exclusive(row.id):
        snap = await _precheck(s, row, root, body.expected_revision)
        saved = (snap.get("settings") or {}).get("provider")
        _fixture_refused(s, overrides.get("provider") or saved)
        if N.scene_record(snap, body.scene_id) is None:
            raise ApiError(404, "not_found", "This scene is not in the approved draft's narration.")
        try:
            res = await s.engine.narrate_preview(
                root, scene_id=body.scene_id, expect_revision=body.expected_revision,
                overrides=overrides, voices_dir=s.settings.voices_dir,
            )  # fmt: skip
        except commands.ArgumentError as exc:
            raise ApiError(422, "validation_error", str(exc)) from None
        except Exception as exc:
            pe = to_public(exc, operation="narrate-preview")
            raise ApiError(pe.status, pe.code, pe.message) from None
        finally:
            # The preview cache is not in the snapshot's inputs: read it again next time.
            s.narration.invalidate(row.id)
        if res.exit_code != 0 and not res.timed_out:
            raise _narration_failure(res, "make the preview")
        data = _ok_json(res)
    preview = _preview_out(data.get("preview"))
    if preview is None:
        raise ApiError(502, "engine_bad_json", "The engine returned an unrecognised preview.")
    result = {
        "status": data.get("status") if data.get("status") in ("synthesised", "cached") else None,
        "scene_id": body.scene_id,
        "preview": preview,
        "matches_project_settings": data.get("matches_project_settings") is True,
        "revision": _rev(data.get("revision")),
    }
    return {"result": result, "narration": await _fresh_view(s, row, root)}


@router.get("/projects/{project_id}/narration/preview/{sha256}")
async def preview_audio(project_id: str, sha256: str, request: Request, s: State) -> Response:
    """A preview WAV by its hash, only if the loaded narration state lists it, verified on the
    exact bytes served (the preview index itself is never trusted)."""
    if not N.SHA_RE.fullmatch(sha256):
        raise ApiError(400, "invalid_input", "sha256 must be 64 lowercase hexadecimal digits.")
    await _n2(s, "preview")
    row = s.projects.require(project_id)
    root = s.projects.confined_root(row)
    snap = await _snapshot(s, row, root, fresh=False)
    rec = N.preview_record(snap, sha256)
    if rec is None:
        raise ApiError(
            404,
            "not_found",
            "This preview is not in the loaded narration state (the engine keeps the newest "
            "30). Check the narration again.",
        )
    try:
        audio = await open_audio_owned(
            s.narration.verify_slots, N.open_preview_audio, root, str(rec.get("audio_path")),
            sha256, s.narration.stats,
        )  # fmt: skip
    except N.NarrationError as exc:
        raise ApiError(exc.status, exc.code, exc.message, exc.details) from None
    return _serve(request, audio, sha256)


# ---------------------------------------------------------------------- N2: voice clearance


def _clearance_args(s: AppState, root, body, snap: dict) -> list[str]:
    if not isinstance(body, ClearanceSet):
        return commands.voice_clearance_revoke_args(
            root, expect_revision=body.expected_revision, reviewer=body.reviewer,
            reason=body.reason, voices_dir=s.settings.voices_dir,
        )  # fmt: skip
    voice = snap.get("voice") if isinstance(snap.get("voice"), dict) else {}
    bound = (voice.get("id"), voice.get("provider"), voice.get("model_weights_sha256"))
    if bound != (body.voice_id, body.provider, body.expected_weights_sha256):
        raise ApiError(
            409,
            "voice_changed",
            "The project's voice or its installed model is not the one you reviewed, so nothing "
            "was recorded. Check the narration again and review the voice as it is now.",
        )
    if body.acknowledgement != VOICE_ACKNOWLEDGEMENT:
        raise ApiError(
            422, "validation_error", "The statement must be exactly the engine's sentence."
        )
    return commands.voice_clearance_set_args(
        root, expect_revision=body.expected_revision, reviewer=body.reviewer,
        expected_weights_sha256=body.expected_weights_sha256, evidence=list(body.evidence),
        rationale=body.rationale, acknowledgement=body.acknowledgement,
        # a date: the clearance lapses at the end of that day (UTC)
        expires_at=f"{body.expires_at}T23:59:59Z" if body.expires_at else None,
        voices_dir=s.settings.voices_dir,
    )  # fmt: skip


def _clearance_result(data: dict) -> dict:
    reset = data.get("history_reset") if isinstance(data.get("history_reset"), dict) else None
    entry = data.get("history_entry") if isinstance(data.get("history_entry"), dict) else {}
    voice = data.get("voice") if isinstance(data.get("voice"), dict) else {}
    release = data.get("release") if isinstance(data.get("release"), dict) else None
    return {
        "status": data.get("status") if data.get("status") in ("recorded", "revoked") else None,
        "action": str(data.get("action") or "")[:20] or None,
        "voice": {k: voice.get(k) for k in ("id", "provider", "model_weights_sha256")},
        "history_entry": {k: entry.get(k) for k in ("id", "seq", "action")},
        "observed_external_change": data.get("observed_external_change") is True,
        "history_reset": (
            {
                "damaged_file": str(reset.get("damaged_file") or "")[:300],
                "problems": [redact(str(p))[:300] for p in reset.get("problems") or []][:10],
            }
            if reset
            else None
        ),
        # the clearance is in effect either way; when false the next command completes it
        "history_committed": data.get("history_committed") is not False,
        "reconcile_required": data.get("reconcile_required") is True,
        "reconcile_problem": (
            redact(str(data["reconcile_problem"]))[:300] if data.get("reconcile_problem") else None
        ),
        "superseded_pending": data.get("superseded_pending") is not None,
        "previous_revision": _rev(data.get("previous_revision")),
        "revision": _rev(data.get("revision")),
        "refresh_required": bool(data.get("refresh_required")),
        "release": (
            {"basis": str(release.get("basis") or "")[:200], "ok": release.get("ok") is True}
            if release
            else None
        ),
    }


@router.post("/projects/{project_id}/narration/voice-clearance")
async def voice_clearance(
    project_id: str, body: Annotated[VoiceClearanceRequest, Body()], s: State
) -> dict:
    """``voice-clearance set|revoke --expect-revision R --json`` (D-126). ``set`` clears the
    project's voice for publication, bound to the exact weights the reviewer saw, with the
    engine's statement verbatim; ``revoke`` withdraws it. The engine writes
    ``voice-clearance.json`` and its hash-chained history; ``gates.voice`` stays the judge."""
    await _n2(s, "clearance")
    row = s.projects.require(project_id)
    root = s.projects.confined_root(row)
    with s.jobs.exclusive(row.id):
        snap = await _precheck(s, row, root, body.expected_revision)
        try:
            args = _clearance_args(s, root, body, snap)
        except commands.ArgumentError as exc:
            raise ApiError(422, "validation_error", str(exc)) from None
        try:
            res = await s.engine.voice_clearance(args)
        except Exception as exc:
            pe = to_public(exc, operation="voice-clearance")
            raise ApiError(pe.status, pe.code, pe.message) from None
        finally:
            _invalidate(s, row.id)
            s.projects.touch(row.id)
        if res.exit_code != 0 and not res.timed_out:
            what = "record the clearance" if body.action == "set" else "revoke the clearance"
            raise _narration_failure(res, what)
        data = _ok_json(res)
    return {"result": _clearance_result(data), "narration": await _fresh_view(s, row, root)}
