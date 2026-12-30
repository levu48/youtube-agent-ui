"""Visuals API (M4 UI-A and UI-B): the engine's visuals snapshot, hash-addressed images, the
plan job, the preview-bound image search, the image import, and (UI-B) the visuals edits -
shots, rights clearances and revocations, plan narrowing - and apply.

Every mutation is one allowlisted engine command under the visuals revision the page loaded
(``--expect-revision``), refused first by the backend when the current snapshot reports a
pending publication (``recovery_required``) or another revision. The engine is the authority
and checks again under its lock. The UI never writes, moves or deletes an engine file.
"""

from __future__ import annotations

import asyncio
import json
import re
from typing import Annotated, Any

from fastapi import APIRouter, Depends, Query, Request
from fastapi.responses import Response
from pydantic import ValidationError
from python_multipart.multipart import MultipartParser, parse_options_header

from app import visuals as V
from app.api.routes import _engine_json_error
from app.artifacts import engine_revision
from app.engine import commands
from app.engine.errors import redact
from app.engine.public_errors import MAX_ENGINE_MESSAGE, to_public
from app.errors import ApiError
from app.jobs import ARCHIVED_MESSAGE
from app.ollama import model_installed, ollama_info
from app.projects import ProjectRow
from app.schemas import (
    AcquirePreviewRequest,
    AcquireRequest,
    JobCreated,
    VisualsImportFields,
    VisualsPlanRequest,
    VisualsReimportRequest,
    VisualsRemoveRequest,
)
from app.state import AppState, get_state
from app.visuals_schemas import (
    CLEARANCE_ACKNOWLEDGEMENT,
    CLEARANCE_BASES,
    CLEARANCE_WAIVER_ACKNOWLEDGEMENT,
    FITS,
    MAX_SHOTS,
    MOTIONS,
    SLIDE_DEFAULT_SECONDS,
    SLIDE_MAX_BULLET,
    SLIDE_MAX_BULLETS,
    SLIDE_MAX_HEADING,
    SLIDE_SECONDS,
    SlideJobRequest,
    VisualsApplyRequest,
    VisualsEditRequest,
)

router = APIRouter(prefix="/api/v1")
State = Annotated[AppState, Depends(get_state)]

_IMAGE_READS = asyncio.Semaphore(4)  # bounds concurrent large image reads
_IMAGE_HEADERS = {
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; sandbox",
    "Content-Disposition": "inline",
    "Cache-Control": "private, max-age=31536000, immutable",
}
EDITING = {
    # "supported" and "reason" come from the engine itself (``editing_support``).
    # The engine's exact clearance acknowledgement and its bases (visuals/models.py), shown
    # verbatim; the engine refuses any other text.
    "acknowledgement": CLEARANCE_ACKNOWLEDGEMENT,
    # D-132: the stronger text a clearance that waives incomplete evidence must carry.
    "waiver_acknowledgement": CLEARANCE_WAIVER_ACKNOWLEDGEMENT,
    "bases": list(CLEARANCE_BASES),
    "motions": list(MOTIONS),
    "fits": list(FITS),
    "max_shots": MAX_SHOTS,
    # Engine D-140: the slide text's Markdown subset and a slide's time at either end.
    "slide_limits": {
        "heading": SLIDE_MAX_HEADING,
        "bullet": SLIDE_MAX_BULLET,
        "bullets": SLIDE_MAX_BULLETS,
        "seconds": list(SLIDE_SECONDS),
        "default_seconds": SLIDE_DEFAULT_SECONDS,
    },
}


# ---------------------------------------------------------------------- snapshot and view


def _provider(s: AppState) -> str:
    if s.settings.visuals_search_provider == "fixture" and s.settings.allow_fixture_provider:
        return "fixture"
    return "wikimedia"


async def _snapshot(s: AppState, row: ProjectRow, root, *, fresh: bool) -> dict:
    try:
        if fresh:
            return await s.visuals.fresh(row.id, root)
        return await s.visuals.current(row.id, root)
    except Exception as exc:
        pe = to_public(exc, operation="visuals-state")
        if pe.code == "engine_unsupported":
            raise ApiError(502, pe.code, pe.message) from None
        raise ApiError(
            503,
            "state_unavailable",
            f"The engine's visuals state could not be read. {pe.message}",
        ) from None


async def _view(s: AppState, row: ProjectRow, root, snap: dict) -> dict:
    active = s.jobs.active_for(row.id)
    out = {k: v for k, v in snap.items() if k != "ok"}
    # Reading and hashing the storyboard is file I/O: off the event loop, like image reads.
    out["narration"] = await asyncio.to_thread(V.scene_narrations, snap, root)
    out["network"] = {"enabled": s.settings.visuals_network, "search_provider": _provider(s)}
    supported, reason = await s.engine.editing_support()
    if supported and s.projects.is_archived(row.id):
        supported, reason = False, ARCHIVED_MESSAGE
    out["editing"] = {
        "supported": supported,
        "reason": reason,
        "remove": supported and await s.engine.remove_support(),
        # Engine D-140: text slides (``visuals-slide`` and the ``slide.*`` edits).
        "slides": supported and await s.engine.slide_support(),
        **EDITING,
    }
    out["active_job_id"] = active.id if active else None
    return out


@router.get("/projects/{project_id}/visuals")
async def project_visuals(project_id: str, s: State) -> dict:
    """The visuals workspace: one engine ``visuals-state`` run (every fact, G1 and G3
    included, from that one snapshot), plus the UI's own settings. Nothing is written."""
    row = s.projects.require(project_id)
    root = s.projects.confined_root(row)
    return await _view(s, row, root, await _snapshot(s, row, root, fresh=True))


async def _precheck(s: AppState, row: ProjectRow, root, expected_revision: str) -> dict:
    """Refuse before any engine command when the current snapshot (re-validated against the
    files) has a pending publication, or is not at the reviewer's revision."""
    snap = await _snapshot(s, row, root, fresh=False)
    if snap.get("recovery_required"):
        raise ApiError(
            409,
            "recovery_required",
            "An interrupted engine publication must be recovered in the CLI first. Nothing was "
            "done.",
            {"checked_by": "backend", "journals": _journals(snap.get("pending_journals"))},
        )
    if snap.get("revision") != expected_revision:
        raise ApiError(
            409,
            "revision_conflict",
            "The visuals changed since you loaded them (another action, the CLI or a job). "
            "Nothing was done. Reload, then try again.",
            {"current_revision": snap.get("revision")},
        )
    return snap


def _journals(items: object) -> list[dict]:
    out = []
    for f in items if isinstance(items, list) else []:
        if isinstance(f, dict):
            out.append({
                k: (redact(str(f.get(k)))[:500] if f.get(k) is not None else None)
                for k in ("stage", "code", "detail", "next_action")
            })  # fmt: skip
    return out[:10]


def _network_allowed(s: AppState) -> None:
    if not s.settings.visuals_network:
        raise ApiError(
            403,
            "network_disabled",
            "Network visuals actions are turned off (YTA_VISUALS_NETWORK=false).",
        )


# ---------------------------------------------------------------------- engine failures


_PATH_SAFE = re.compile(r"^(?:render/visuals|assets/images)/[A-Za-z0-9._-]{1,120}$")
_JOURNAL = re.compile(r"^render/(?:llm|research|production)/manifest\.json$")
# The content-addressed files visuals-remove keeps (engine D-130).
_KEPT = re.compile(r"^render/visuals/(?:candidates|originals)/[0-9a-f]{64}\.(?:png|jpg)$")


def _first_line(message: str) -> str:
    """The engine message's first line, or "" for a missing, empty or blank message."""
    lines = [line for line in message.splitlines() if line.strip()]
    return lines[0].removeprefix("error:").strip()[:MAX_ENGINE_MESSAGE] if lines else ""


def _ids(value: object, pattern: re.Pattern[str]) -> list[str]:
    if not isinstance(value, list):
        return []
    return [v for v in value if isinstance(v, str) and pattern.fullmatch(v)][:50]


def _notes(value: object) -> list[str]:
    """The engine's one-line reasons a file was not deleted (D-131), redacted and capped."""
    if not isinstance(value, list):
        return []
    return [redact(v)[:500] for v in value if isinstance(v, str) and v.strip()][:10]


def _visuals_failure(res, what: str) -> ApiError:
    """Map a refused visuals command (``--json`` error envelope, engine D-122)."""
    jerr = _engine_json_error(res)
    code = jerr.get("code")
    message = redact(str(jerr.get("message") or "")).strip()
    first = _first_line(message)
    details = jerr.get("details") if isinstance(jerr.get("details"), dict) else {}
    if code == "revision_mismatch":
        current = jerr.get("current_revision") or details.get("current_revision")
        return ApiError(
            409,
            "revision_conflict",
            "The visuals changed since you loaded them (another action, the CLI or a job). "
            "Nothing was done. Reload, then try again.",
            {"current_revision": current if engine_revision({"revision": current}) else None},
        )
    if code == "recovery_required":
        return ApiError(
            409,
            "recovery_required",
            "An interrupted engine publication must be recovered in the CLI first. Nothing was "
            "done.",
            {"checked_by": "engine", "journals": _ids(details.get("journals"), _JOURNAL)},
        )
    if code == "preview_mismatch":
        sha = details.get("preview_sha256")
        hosts = details.get("hosts")
        return ApiError(
            409,
            "preview_mismatch",
            "What this search would contact changed since you confirmed it. Nothing was "
            "contacted. Check again and confirm the new list.",
            {
                "checked_by": "engine",
                "preview_sha256": sha if engine_revision({"revision": sha}) else None,
                "hosts": [h for h in hosts if isinstance(h, str)][:50]
                if isinstance(hosts, list)
                else [],
            },
        )
    if code == "catalog_untrusted":
        return ApiError(
            409,
            "catalog_untrusted",
            "The candidate catalogue was changed outside the engine, so nothing in it is "
            "trusted. A new search rebuilds it.",
        )
    if code == "image_integrity":
        return ApiError(
            409,
            "image_integrity",
            first or "An image file does not match its recorded hash.",
            {
                "candidate_ids": _ids(details.get("candidate_ids"), commands.CANDIDATE_ID_RE),
                "asset_ids": _ids(details.get("asset_ids"), commands.ASSET_ID_RE),
                "paths": _ids(details.get("paths"), _PATH_SAFE),
            },
        )
    if code == "invalid_patch":
        return _patch_failure(jerr, first, what)
    if code == "candidate_in_use":
        return ApiError(
            409,
            "candidate_in_use",
            "This image is still used, so it was not removed. Undo each use first.",
            {"uses": _uses(details.get("uses"))},
        )
    if code == "not_removable":
        return ApiError(409, code, first or "Only an image you imported can be removed.")
    if code == "unknown_candidate":
        return ApiError(404, "not_found", "No such candidate image in this project.")
    if code == "not_ready":
        errors = details.get("errors") if isinstance(details.get("errors"), list) else []
        return ApiError(
            409,
            "not_ready",
            first or f"The engine refused to {what}.",
            {"errors": [redact(str(e))[:500] for e in errors][:25]},
        )
    if code == "human_edit_conflict":
        return ApiError(
            409,
            "human_edit_conflict",
            "The draft has shots that visuals-apply did not write (edited by hand). The UI "
            "never replaces them: keep them, or resolve them in the CLI.",
            {"conflicts": _lines(jerr.get("message"))},
        )
    if code == "g1_not_current":
        return ApiError(409, code, first or f"The engine refused to {what}.")
    if code == "concurrency":
        return ApiError(
            409,
            "engine_conflict",
            "The project changed while the engine was working (another command, a job or the "
            "CLI). Nothing was written. Reload, then try again.",
        )
    if code == "invalid_input":
        return ApiError(422, "visuals_refused", f"The engine refused to {what}: {first}")
    if code == "error" and res.exit_code == 3:  # e.g. undecodable import bytes
        return ApiError(422, "visuals_refused", f"The engine refused to {what}: {first}")
    if res.exit_code == 9:
        return ApiError(409, "engine_conflict", "Another engine run is using this project.")
    return ApiError(502, res.classification.code, first or res.classification.summary)


_USE_KINDS = ("shot", "clearance", "applied")


def _uses(raw: object) -> list[dict]:
    """``candidate_in_use`` ``details.uses`` (engine D-130): ``{kind, scene_ids, message}``."""
    out = []
    for u in raw if isinstance(raw, list) else []:
        if not isinstance(u, dict):
            continue
        kind = u.get("kind")
        out.append({
            "kind": kind if kind in _USE_KINDS else "other",
            "scene_ids": _ids(u.get("scene_ids"), commands.SCENE_ID_RE),
            "message": redact(str(u.get("message") or ""))[:500],
        })  # fmt: skip
    return out[:20]


def _lines(message: object) -> list[str]:
    """The ``  - item`` lines of an engine message (its listed problems)."""
    out = []
    for line in redact(str(message or "")).splitlines():
        line = line.strip()
        if line.startswith("- "):
            out.append(line[2:][:500])
    return out[:25]


def _patch_failure(jerr: dict, first: str, what: str) -> ApiError:
    """``invalid_patch`` (engine D-123): ``details`` is a list of ``{loc, msg, code}``. A broken
    clearance history refuses every edit and has its own status, as in M3."""
    raw = jerr.get("details")
    errors = [
        {
            "loc": str(d.get("loc", ""))[:200],
            "msg": redact(str(d.get("msg", "")))[:500],
            "code": str(d.get("code", ""))[:60] or None,
        }
        for d in (raw if isinstance(raw, list) else [])
        if isinstance(d, dict)
    ][:50]
    if any(e["code"] == "history_tampered" for e in errors):
        return ApiError(
            409,
            "history_tampered",
            "The clearance history is not intact, so the engine refuses every visuals edit. "
            "Restore it or resolve it in the CLI.",
            {"errors": errors},
        )
    return ApiError(
        422, "invalid_edit", first or f"The engine refused to {what}.", {"errors": errors}
    )


def _ok_json(res) -> dict:
    if res.timed_out:
        raise ApiError(
            504,
            "engine_timeout",
            "The engine did not finish in time. Reload the visuals to see whether anything "
            "was recorded before trying again.",
        )
    try:
        data = json.loads(res.stdout)
    except ValueError:
        data = None
    if not isinstance(data, dict) or data.get("ok") is not True:
        raise ApiError(502, "engine_bad_json", "The engine returned an unrecognised result.")
    return data


# ---------------------------------------------------------------------- images


def _image_response(data: bytes, content_type: str, sha: str) -> Response:
    return Response(
        content=data, media_type=content_type, headers={**_IMAGE_HEADERS, "ETag": f'"{sha}"'}
    )


def _sha_param(sha256: str | None) -> str:
    if not isinstance(sha256, str) or not V.SHA_RE.fullmatch(sha256):
        raise ApiError(400, "invalid_input", "sha256 must be 64 lowercase hexadecimal digits.")
    return sha256


async def _read_image(root, rel: str, sha: str, pattern) -> tuple[bytes, str]:
    async with _IMAGE_READS:
        try:
            return await asyncio.to_thread(V.read_verified, root, rel, sha, pattern)
        except V.VisualsError as exc:
            raise ApiError(exc.status, exc.code, exc.message, exc.details) from None


@router.get("/projects/{project_id}/visuals/candidates/{candidate_id}/image")
async def candidate_image(
    project_id: str,
    candidate_id: str,
    s: State,
    sha256: Annotated[str | None, Query()] = None,
) -> Response:
    """A candidate's normalised image, by engine ID and expected hash, from a current
    snapshot's trusted catalogue, verified on the exact bytes served."""
    sha = _sha_param(sha256)
    if not commands.CANDIDATE_ID_RE.fullmatch(candidate_id):
        raise ApiError(400, "invalid_input", "Not a candidate ID.")
    row = s.projects.require(project_id)
    root = s.projects.confined_root(row)
    snap = await _snapshot(s, row, root, fresh=False)
    if not snap.get("catalog_trusted"):
        raise ApiError(
            409, "catalog_untrusted", "The candidate catalogue is not trusted; nothing is served."
        )
    rec = V.candidate_record(snap, candidate_id)
    if rec is None or not rec.get("local_path") or not rec.get("sha256"):
        raise ApiError(404, "not_found", "No such candidate image in this project.")
    if rec["sha256"] != sha:
        raise ApiError(
            409,
            "image_changed",
            "This image URL is outdated: the candidate now has another image. Reload.",
            {"current_sha256": rec["sha256"]},
        )
    data, ctype = await _read_image(root, rec["local_path"], sha, V.CANDIDATE_PATH)
    return _image_response(data, ctype, sha)


@router.get("/projects/{project_id}/visuals/assets/{asset_id}/image")
async def asset_image(
    project_id: str,
    asset_id: str,
    s: State,
    sha256: Annotated[str | None, Query()] = None,
) -> Response:
    """An applied asset's image: its ``assets.json`` record must be the one ``visuals-apply``
    wrote (``record_intact``), and its bytes must match the content address."""
    sha = _sha_param(sha256)
    if not commands.ASSET_ID_RE.fullmatch(asset_id):
        raise ApiError(400, "invalid_input", "Not an asset ID.")
    row = s.projects.require(project_id)
    root = s.projects.confined_root(row)
    snap = await _snapshot(s, row, root, fresh=False)
    rec = V.asset_record(snap, asset_id)
    if rec is None or not rec.get("local_path") or not rec.get("sha256"):
        raise ApiError(404, "not_found", "No such applied image in this project.")
    if rec["sha256"] != sha:
        raise ApiError(
            409,
            "image_changed",
            "This image URL is outdated: the asset now has another image. Reload.",
            {"current_sha256": rec["sha256"]},
        )
    if rec.get("record_intact") is not True:
        raise ApiError(
            409,
            "image_integrity",
            "The asset's record is not the one visuals-apply wrote; nothing is served.",
        )
    data, ctype = await _read_image(root, rec["local_path"], sha, V.ASSET_PATH)
    return _image_response(data, ctype, sha)


# ---------------------------------------------------------------------- plan and acquire


@router.post("/projects/{project_id}/visuals/plan", response_model=JobCreated, status_code=202)
async def visuals_plan_job(project_id: str, body: VisualsPlanRequest, s: State) -> JobCreated:
    """``visuals-plan`` as a job (no network, no LLM). Never ``--replace-plan``."""
    row = s.projects.require(project_id)
    root = s.projects.confined_root(row)
    await _precheck(s, row, root, body.expected_revision)
    args = commands.visuals_plan_args(root, expect_revision=body.expected_revision)
    job = s.jobs.submit(project_id, "visuals-plan", args, {})
    s.visuals.invalidate(row.id)
    s.projects.touch(project_id)
    return JobCreated(job_id=job.id, project_id=project_id, status=job.status)


SLIDES_UNSUPPORTED = (
    "This engine has no text slides (engine D-140 `visuals-slide`). Update youtube-agent to "
    "the pinned ENGINE_REF."
)


@router.post("/projects/{project_id}/visuals/slides", response_model=JobCreated, status_code=202)
async def visuals_slide_job(project_id: str, body: SlideJobRequest, s: State) -> JobCreated:
    """``visuals-slide`` as a job (engine D-140): the model drafts a heading and bullets from
    one scene's narration; the engine draws the slide and adds it as a candidate. Nothing is
    selected. Local Ollama, or the offline fixture where it is allowed; no other network."""
    row = s.projects.require(project_id)
    root = s.projects.confined_root(row)
    if not await s.engine.slide_support():
        raise ApiError(502, "engine_unsupported", SLIDES_UNSUPPORTED)
    model = None
    if body.provider == "fixture":
        if not s.settings.allow_fixture_provider:
            raise ApiError(
                422,
                "provider_disabled",
                "The fixture provider is for offline tests and is disabled here.",
            )
    else:
        model = body.model or s.settings.default_model
        info = await ollama_info(s.settings.ollama_base_url, s.settings.default_model)
        if not info.available:
            raise ApiError(503, "ollama_unavailable", info.reason or "Ollama is unavailable.")
        if not model_installed(info, model):
            raise ApiError(
                422,
                "model_not_installed",
                f"The model {model!r} is not installed. Run `ollama pull {model}`.",
                {"model": model},
            )
    await _precheck(s, row, root, body.expected_revision)
    try:
        args = commands.visuals_slide_args(
            root,
            scene_id=body.scene_id,
            provider=body.provider,
            model=model,
            expect_revision=body.expected_revision,
        )
    except commands.ArgumentError as exc:
        raise ApiError(422, "validation_error", str(exc)) from None
    job = s.jobs.submit(
        project_id,
        "visuals-slide",
        args,
        {"scene_id": body.scene_id, "provider": body.provider, "model": model},
    )
    s.visuals.invalidate(row.id)
    s.projects.touch(project_id)
    return JobCreated(job_id=job.id, project_id=project_id, status=job.status)


def _acquire_params(s: AppState, body: AcquirePreviewRequest) -> dict[str, Any]:
    return {
        "expect_revision": body.expected_revision,
        "search_provider": _provider(s),
        "scene_ids": list(body.scene_ids),
        "max_candidates_per_scene": body.max_candidates_per_scene,
    }


async def _preview(s: AppState, root, body: AcquirePreviewRequest) -> dict:
    try:
        res = await s.engine.acquire_preview(root, **_acquire_params(s, body))
    except commands.ArgumentError as exc:
        raise ApiError(422, "validation_error", str(exc)) from None
    except Exception as exc:
        pe = to_public(exc, operation="visuals-acquire --dry-run")
        raise ApiError(pe.status, pe.code, pe.message) from None
    if res.exit_code != 0 and not res.timed_out:
        raise _visuals_failure(res, "preview the image search")
    data = _ok_json(res)
    preview, digest = data.get("preview"), data.get("preview_sha256")
    if (
        not isinstance(preview, dict)
        or not engine_revision({"revision": digest})
        or preview.get("scheme") != "m4-acquire-preview-1"
        or not isinstance(preview.get("hosts"), list)
    ):
        raise ApiError(502, "engine_bad_json", "The engine returned an unrecognised preview.")
    return {"preview": preview, "preview_sha256": digest}


@router.post("/projects/{project_id}/visuals/acquire/preview")
async def visuals_acquire_preview(project_id: str, body: AcquirePreviewRequest, s: State) -> dict:
    """The engine's canonical acquisition preview (``visuals-acquire --dry-run``): the exact
    scenes, queries and hosts a search with these parameters may contact. Nothing is
    contacted or written."""
    _network_allowed(s)
    row = s.projects.require(project_id)
    root = s.projects.confined_root(row)
    await _precheck(s, row, root, body.expected_revision)
    return await _preview(s, root, body)


@router.post("/projects/{project_id}/visuals/acquire", response_model=JobCreated, status_code=202)
async def visuals_acquire_job(project_id: str, body: AcquireRequest, s: State) -> JobCreated:
    """Run the image search the reviewer confirmed. The preview is computed again
    immediately before the job is queued; the job starts only if its hash and hosts are
    exactly what was confirmed (``preview_mismatch``, checked by the backend). The engine
    recomputes it before any request (``--expect-preview``), enforces the hosts on every
    request and redirect, and checks the revision again before recording anything."""
    _network_allowed(s)
    row = s.projects.require(project_id)
    root = s.projects.confined_root(row)
    await _precheck(s, row, root, body.expected_revision)
    current = await _preview(s, root, body)
    confirmed = sorted(set(body.allow_hosts))
    hosts = sorted(set(current["preview"]["hosts"]))
    if current["preview_sha256"] != body.preview_sha256 or hosts != confirmed:
        raise ApiError(
            409,
            "preview_mismatch",
            "What this search would contact changed since you confirmed it. Nothing was "
            "contacted. Check the new list and confirm it again.",
            {"checked_by": "backend", **current},
        )
    if not confirmed:
        raise ApiError(422, "nothing_to_search", "There is nothing to search.")
    try:
        args = commands.visuals_acquire_args(
            root,
            expect_preview=body.preview_sha256,
            allow_hosts=confirmed,
            **_acquire_params(s, body),
        )
    except commands.ArgumentError as exc:
        raise ApiError(422, "validation_error", str(exc)) from None
    job = s.jobs.submit(project_id, "visuals-acquire", args, {"hosts": confirmed})
    s.visuals.invalidate(row.id)
    s.projects.touch(project_id)
    return JobCreated(job_id=job.id, project_id=project_id, status=job.status)


# ---------------------------------------------------------------------- import


MAX_FIELD_BYTES = 8 * 1024
MAX_BODY = V.MAX_IMAGE_BYTES + 256 * 1024
FILE_FIELD = "file"
_TITLE_SAFE = re.compile(r"[^A-Za-z0-9 ._()-]+")


class _Upload:
    """A streaming multipart reader: text fields first, then one ``file`` part, kept in
    memory only. ``ready`` turns true once the file part's headers are parsed. Until the caller
    has validated the fields and checked the revision (``open_gate``), file bytes are only
    *held*: never appended to ``file``, never counted as the image, and at most the rest of the
    network chunk that carried the file part's headers (the caller reads no further chunk
    before the check). A refused upload discards them."""

    def __init__(self, boundary: bytes) -> None:
        self.fields: dict[str, str] = {}
        self.filename: str | None = None
        self.file = bytearray()
        self.held = bytearray()  # file bytes that arrived before the gate opened
        self.gate_open = False
        self.ready = False
        self.error: str | None = None
        self._headers: dict[str, str] = {}
        self._hf = bytearray()
        self._hv = bytearray()
        self._name: str | None = None
        self._buf = bytearray()
        self.parser = MultipartParser(
            boundary,
            {
                "on_part_begin": self._begin,
                "on_header_field": lambda d, a, b: self._hf.extend(d[a:b]),
                "on_header_value": lambda d, a, b: self._hv.extend(d[a:b]),
                "on_header_end": self._header_end,
                "on_headers_finished": self._headers_done,
                "on_part_data": self._data,
                "on_part_end": self._end,
            },
            max_size=MAX_BODY,
        )

    def _fail(self, msg: str) -> None:
        self.error = self.error or msg

    def _begin(self) -> None:
        self._headers, self._name, self._buf = {}, None, bytearray()

    def _header_end(self) -> None:
        self._headers[self._hf.decode("latin-1").lower()] = self._hv.decode("latin-1")
        self._hf.clear()
        self._hv.clear()

    def _headers_done(self) -> None:
        disp, opts = parse_options_header(self._headers.get("content-disposition", ""))
        name = opts.get(b"name", b"").decode("utf-8", "replace")
        if disp != b"form-data" or not name:
            return self._fail("every part needs a form-data name")
        if self.ready:
            return self._fail("the file must be the last part")
        if name == FILE_FIELD:
            self.filename = opts.get(b"filename", b"").decode("utf-8", "replace")
            self.ready = True
        elif name in self.fields:
            return self._fail(f"{name} was sent twice")
        self._name = name

    def open_gate(self) -> None:
        """The fields and revision passed: accept the held file bytes (moved, not copied:
        ``file`` is still empty here), and any that follow."""
        self.gate_open = True
        self.file, self.held = self.held, bytearray()

    def _data(self, d: bytes, a: int, b: int) -> None:
        if self._name == FILE_FIELD:
            # The cap is checked before any byte is buffered: an oversized chunk, or one that
            # would take the total past 20 MB, is refused without being copied.
            if len(self.file) + len(self.held) + (b - a) > V.MAX_IMAGE_BYTES:
                self._fail("the image is larger than 20 MB")
                return
            (self.file if self.gate_open else self.held).extend(d[a:b])
        elif self._name is not None:
            self._buf.extend(d[a:b])
            if len(self._buf) > MAX_FIELD_BYTES:
                self._fail(f"{self._name} is too long")

    def _end(self) -> None:
        if self._name and self._name != FILE_FIELD:
            try:
                self.fields[self._name] = self._buf.decode("utf-8")
            except UnicodeDecodeError:
                self._fail(f"{self._name} is not UTF-8")


def _title(upload: _Upload, fields: VisualsImportFields) -> str:
    if fields.title:
        return fields.title
    name = (upload.filename or "").rsplit("/", 1)[-1].rsplit("\\", 1)[-1]
    name = " ".join(_TITLE_SAFE.sub(" ", name).split())[:200]
    return name or "Imported image"


async def _read_upload(request: Request, on_ready) -> tuple[_Upload, VisualsImportFields]:
    ctype, opts = parse_options_header(request.headers.get("content-type", ""))
    boundary = opts.get(b"boundary")
    if ctype != b"multipart/form-data" or not boundary:
        raise ApiError(415, "unsupported_media_type", "Send the image as multipart/form-data.")
    try:
        declared = int(request.headers.get("content-length", "0"))
    except ValueError:
        declared = 0
    if declared > MAX_BODY:
        raise ApiError(413, "too_large", "The image is larger than 20 MB.")
    up = _Upload(boundary)
    fields: VisualsImportFields | None = None
    total = 0
    async for chunk in request.stream():
        total += len(chunk)
        if total > MAX_BODY:
            raise ApiError(413, "too_large", "The image is larger than 20 MB.")
        try:
            up.parser.write(chunk)
        except Exception:
            raise ApiError(400, "bad_request", "The upload is not valid multipart data.") from None
        if up.error:
            status = 413 if "20 MB" in up.error else 422
            raise ApiError(status, "too_large" if status == 413 else "validation_error", up.error)
        if up.ready and fields is None:
            # The file part has started: everything else is known. Validate it and check the
            # revision now, before any file byte is accepted and before the next chunk is read.
            fields = _fields(up.fields)
            await on_ready(fields)
            up.open_gate()
    if fields is None:
        raise ApiError(422, "validation_error", "No image file was sent (field 'file').")
    try:
        up.parser.finalize()
    except Exception:
        raise ApiError(400, "bad_request", "The upload is not valid multipart data.") from None
    if up.error:
        raise ApiError(422, "validation_error", up.error)
    return up, fields


def _fields(raw: dict[str, str]) -> VisualsImportFields:
    try:
        return VisualsImportFields.model_validate(raw)
    except ValidationError as exc:
        errs: dict[str, str] = {}
        for e in exc.errors():
            loc = ".".join(str(p) for p in e.get("loc", ())) or "request"
            errs[loc] = str(e.get("msg", "invalid")).removeprefix("Value error, ")
        raise ApiError(
            422, "validation_error", "Some fields are invalid.", {"fields": errs}
        ) from None


@router.post("/projects/{project_id}/visuals/import")
async def visuals_import(project_id: str, request: Request, s: State) -> dict:
    """Add an image the reviewer owns or has cleared (``visuals-import --stdin``). The text
    fields come first; they are validated and the revision is checked against the current
    snapshot before the file part is read. The bytes stay in memory and go to the engine on
    stdin; the engine checks the revision again under its lock and is authoritative."""
    row = s.projects.require(project_id)
    root = s.projects.confined_root(row)

    # The upload is received without holding the project (a slow upload never blocks other
    # actions), but the fields, recovery and revision are checked before any file byte is
    # accepted. Bounded (20 MB) and in memory only.
    async def on_ready(fields: VisualsImportFields) -> None:
        await _precheck(s, row, root, fields.expected_revision)

    up, fields = await _read_upload(request, on_ready)
    data = bytes(up.file)
    if not data:
        raise ApiError(422, "validation_error", "The image file is empty.")
    if V.sniff(data) is None:
        raise ApiError(
            422,
            "invalid_input",
            "The file is not a JPEG, PNG, WebP or TIFF image (checked by its first bytes).",
        )
    return await _import_now(
        s, row, root, data, fields, scene_id=fields.scene_id, title=_title(up, fields)
    )


async def _import_now(
    s: AppState,
    row: ProjectRow,
    root,
    data: bytes,
    fields: VisualsImportFields | VisualsReimportRequest,
    *,
    scene_id: str,
    title: str | None,
) -> dict:
    """``visuals-import --stdin`` with ``data``, holding the project: recovery and the revision
    are checked again first, since the project may have changed meanwhile."""
    with s.jobs.exclusive(row.id):
        await _precheck(s, row, root, fields.expected_revision)
        try:
            res = await s.engine.visuals_import(
                root,
                data,
                expect_revision=fields.expected_revision,
                scene_id=scene_id,
                kind=fields.kind,
                title=title,
                provenance=fields.provenance,
                source_url=fields.source_url,
                creator=fields.creator,
                license_name=fields.license_name,
                license_url=fields.license_url,
                attribution=fields.attribution,
            )
        except commands.ArgumentError as exc:
            raise ApiError(422, "validation_error", str(exc)) from None
        except Exception as exc:
            pe = to_public(exc, operation="visuals-import")
            raise ApiError(pe.status, pe.code, pe.message) from None
        finally:
            s.visuals.invalidate(row.id)
            s.engine.invalidate(row.id)
            s.projects.touch(row.id)
        if res.exit_code != 0 and not res.timed_out:
            raise _visuals_failure(res, "import the image")
        out = _ok_json(res)
    result = {
        "candidate_id": out.get("candidate_id"),
        "scene_id": out.get("scene_id"),
        "sha256": out.get("sha256"),
        "width": out.get("width"),
        "height": out.get("height"),
        "rights_status": out.get("rights_status"),
        "warnings": [redact(str(w))[:500] for w in out.get("warnings") or []][:20],
        "revision": out.get("revision") if engine_revision(out) else None,
    }
    snap = await _snapshot(s, row, root, fresh=True)
    return {"result": result, "visuals": await _view(s, row, root, snap)}


@router.post("/projects/{project_id}/visuals/candidates/{candidate_id}/reimport")
async def visuals_reimport(
    project_id: str, candidate_id: str, body: VisualsReimportRequest, s: State
) -> dict:
    """Change an imported image's details: the engine imports the original it stored for that
    image again, for the same scene, with the new details (``visuals-import --stdin``). The
    candidate ID is the scene and the processed image's hash, so the same bytes replace the
    candidate instead of adding one. Only an import from a trusted catalogue, whose image is
    still the one the reviewer saw (``expected_sha256``); the original is read verified. Any
    rights clearance of the image stops counting (its rights evidence changed)."""
    if not commands.CANDIDATE_ID_RE.fullmatch(candidate_id):
        raise ApiError(400, "invalid_input", "Not a candidate ID.")
    row = s.projects.require(project_id)
    root = s.projects.confined_root(row)
    await _precheck(s, row, root, body.expected_revision)
    snap = await _snapshot(s, row, root, fresh=True)
    if not snap.get("catalog_trusted"):
        raise ApiError(
            409, "catalog_untrusted", "The candidate catalogue is not trusted; nothing is changed."
        )
    rec = V.candidate_record(snap, candidate_id)
    if rec is None:
        raise ApiError(404, "not_found", "No such candidate image in this project.")
    if rec.get("source_type") != "import" or rec.get("provider") != "import":
        raise ApiError(
            409,
            "not_an_import",
            "Only an image you imported can have its details edited; search results keep the "
            "details of their source.",
        )
    if rec.get("sha256") != body.expected_sha256:
        raise ApiError(
            409,
            "image_changed",
            "This image changed since you opened it. Reload.",
            {"current_sha256": rec.get("sha256")},
        )
    scene_id = rec.get("scene_id")
    if not isinstance(scene_id, str) or not commands.SCENE_ID_RE.fullmatch(scene_id):
        raise ApiError(409, "image_integrity", "The image record has no valid scene.")
    async with _IMAGE_READS:
        try:
            data = await asyncio.to_thread(V.read_original, root, str(rec.get("original_sha256")))
        except V.VisualsError as exc:
            raise ApiError(exc.status, exc.code, exc.message, exc.details) from None
    out = await _import_now(s, row, root, data, body, scene_id=scene_id, title=body.title)
    # The engine names an import by its scene and processed bytes: the same original gives the
    # same ID. Say so if it ever does not (a new candidate was added beside the old one).
    out["result"]["replaced"] = out["result"].get("candidate_id") == candidate_id
    return out


@router.post("/projects/{project_id}/visuals/candidates/{candidate_id}/remove")
async def visuals_remove(
    project_id: str, candidate_id: str, body: VisualsRemoveRequest, s: State
) -> dict:
    """Remove one of the reviewer's own imports that nothing uses (``visuals-remove``, engine
    D-130), under the loaded revision and only while the image is still the one the reviewer
    saw. The engine decides: it refuses a search or generated image (``not_removable``) and an
    image still chosen as a shot, cleared, or shown by the draft (``candidate_in_use``, with
    each use). Then it deletes the image files unless something else still uses them (D-131);
    ``deleted_files``, ``kept_files`` and ``notes`` say what it did with each."""
    if not commands.CANDIDATE_ID_RE.fullmatch(candidate_id):
        raise ApiError(400, "invalid_input", "Not a candidate ID.")
    row = s.projects.require(project_id)
    root = s.projects.confined_root(row)
    if not await s.engine.remove_support():
        raise ApiError(
            502,
            "engine_unsupported",
            "This engine has no visuals-remove (engine D-130). Update youtube-agent to the "
            "pinned ENGINE_REF.",
        )
    await _precheck(s, row, root, body.expected_revision)
    rec = V.candidate_record(await _snapshot(s, row, root, fresh=True), candidate_id)
    if rec is None:
        raise ApiError(404, "not_found", "No such candidate image in this project.")
    if rec.get("sha256") != body.expected_sha256:
        raise ApiError(
            409,
            "image_changed",
            "This image changed since you opened it. Reload.",
            {"current_sha256": rec.get("sha256")},
        )
    data = await _write(
        s,
        row,
        root,
        body.expected_revision,
        "remove the image",
        lambda: s.engine.visuals_remove(
            root, candidate_id=candidate_id, expect_revision=body.expected_revision
        ),
    )
    result = {
        "candidate_id": data.get("candidate_id"),
        "scene_id": data.get("scene_id"),
        "revision": _rev(data.get("revision")),
        # None: an engine before D-131, which keeps every file and says nothing about it.
        "deleted_files": (
            _ids(deleted, _KEPT) if isinstance(deleted := data.get("deleted_files"), list) else None
        ),
        "kept_files": _ids(data.get("kept_files"), _KEPT),
        "notes": _notes(data.get("notes")),
    }
    snap = await _snapshot(s, row, root, fresh=True)
    return {"result": result, "visuals": await _view(s, row, root, snap)}


# ---------------------------------------------------------------------- edit and apply (UI-B)


async def _write(s: AppState, row: ProjectRow, root, expected: str, what: str, call) -> dict:
    """One short engine write while holding the project: the backend's recovery and revision
    pre-checks first, then the engine (which checks both again under its lock). Refused before
    anything runs when the engine has no visuals editing."""
    supported, reason = await s.engine.editing_support()
    if not supported:
        raise ApiError(502, "engine_unsupported", reason or "Not supported by this engine.")
    with s.jobs.exclusive(row.id):
        await _precheck(s, row, root, expected)
        try:
            res = await call()
        except commands.ArgumentError as exc:
            raise ApiError(422, "validation_error", str(exc)) from None
        except Exception as exc:
            pe = to_public(exc, operation=what)
            raise ApiError(pe.status, pe.code, pe.message) from None
        finally:
            s.visuals.invalidate(row.id)
            s.engine.invalidate(row.id)
            s.projects.touch(row.id)
        if res.exit_code != 0 and not res.timed_out:
            raise _visuals_failure(res, what)
        return _ok_json(res)


def _rev(value: object) -> str | None:
    return value if engine_revision({"revision": value}) else None


def _strs(value: object, limit: int = 500) -> list[str]:
    return [redact(str(v))[:200] for v in value][:limit] if isinstance(value, list) else []


@router.post("/projects/{project_id}/visuals/edit")
async def visuals_edit(project_id: str, body: VisualsEditRequest, s: State) -> dict:
    """Shots, rights clearances, revocations and plan narrowing through ``ytagent
    visuals-edit``, under the loaded revision. All operations publish together or not at all;
    a dry run writes nothing. A clearance is bound by the engine to the image bytes and rights
    evidence the reviewer saw (``expected_candidate_sha256``, ``expected_rights_fingerprint``)."""
    row = s.projects.require(project_id)
    root = s.projects.confined_root(row)
    data = await _write(
        s,
        row,
        root,
        body.expected_revision,
        "edit the visuals",
        lambda: s.engine.visuals_edit(
            root, body.patch(), expect_revision=body.expected_revision, dry_run=body.dry_run
        ),
    )
    history = [
        {
            "op_index": h.get("op_index"),
            "id": str(h.get("id", ""))[:40],
            "action": str(h.get("action", ""))[:20],
            "candidate_id": str(h.get("candidate_id", ""))[:120],
        }
        for h in data.get("history") or []
        if isinstance(h, dict)
    ][: MAX_SHOTS * 10]
    # Engine D-140: the slides an edit drew (candidate ID and the image's hash).
    slides = [
        {
            "op_index": x.get("op_index"),
            "candidate_id": str(x.get("candidate_id", ""))[:120],
            "scene_id": str(x.get("scene_id", ""))[:80],
            "sha256": _rev(x.get("sha256")),
        }
        for x in data.get("slides") or []
        if isinstance(x, dict)
    ][: MAX_SHOTS * 10]
    result = {
        "status": data.get("status"),
        "dry_run": bool(data.get("dry_run")),
        "previous_revision": _rev(data.get("previous_revision")),
        "revision": _rev(data.get("revision")),
        "changed_files": _strs(data.get("changed_files"), 20),
        "history": history,
        "slides": slides,
        "check": data.get("check") if isinstance(data.get("check"), dict) else None,
    }
    out: dict[str, Any] = {"result": result}
    if not body.dry_run:
        out["visuals"] = await _view(s, row, root, await _snapshot(s, row, root, fresh=True))
    return out


@router.post("/projects/{project_id}/visuals/apply")
async def visuals_apply(project_id: str, body: VisualsApplyRequest, s: State) -> dict:
    """Apply the selection to the draft (``visuals-apply --reviewer``), bound to the revision
    the reviewer validated. Never ``--replace-shots`` or ``--replace-assets``. Apply changes the
    draft, so G1 goes out of date until ``draft-approve`` runs again."""
    row = s.projects.require(project_id)
    root = s.projects.confined_root(row)
    data = await _write(
        s,
        row,
        root,
        body.expected_revision,
        "apply the visuals",
        lambda: s.engine.visuals_apply(
            root, expect_revision=body.expected_revision, reviewer=body.reviewer
        ),
    )
    result = {
        "status": data.get("status"),
        "scenes_changed": _strs(data.get("scenes_changed")),
        "assets_added": _strs(data.get("assets_added")),
        "assets_unchanged": _strs(data.get("assets_unchanged")),
        "rights_unverified": _strs(data.get("rights_unverified")),
        "images_restored": _strs(data.get("images_restored")),
        "revision": _rev(data.get("revision")),
    }
    snap = await _snapshot(s, row, root, fresh=True)
    return {"result": result, "visuals": await _view(s, row, root, snap)}
