"""Import an author's text as the draft or as source notes (engine D-141, ``draft-import``).

The UI never writes a draft file: the text goes to ``ytagent draft-import`` on stdin, the
engine parses it, checks the revision the person loaded and publishes under its own lock. A
script import leaves placeholder visual descriptions, so the studio then queues the existing
``draft --from-stage storyboard`` job; a notes import is followed by ``draft`` from the outline.
Regenerating an outline or script a person wrote or edited needs ``--replace-edits``: the
studio sends it only for ``draft --from-stage outline`` after notes, and only when the person
confirmed the files the engine reports as edited (``confirm_replace_edits``; the one confirmed
exception to "no replace flags", approved by the owner on 2026-12-31). Without that
confirmation the case is reported with the files, never forced.
"""

from __future__ import annotations

import json
from typing import Annotated, Any

from fastapi import APIRouter, Depends

from app.api.routes import submit_draft_job
from app.artifacts import engine_revision
from app.engine import commands
from app.engine.errors import redact
from app.engine.public_errors import MAX_ENGINE_MESSAGE, to_public
from app.errors import ApiError
from app.import_schemas import ImportPreview, ImportRequest, RegenerateFromNotes
from app.jobs import ARCHIVED_MESSAGE
from app.projects import ProjectRow
from app.state import AppState, get_state

router = APIRouter(prefix="/api/v1")
State = Annotated[AppState, Depends(get_state)]

UNSUPPORTED = (
    "This engine has no draft-import (engine D-141): it cannot import your own text. Update "
    "youtube-agent to the pinned ENGINE_REF."
)
LIMITS = {
    "max_bytes": commands.MAX_IMPORT_BYTES,
    "max_notes_characters": commands.MAX_NOTES_CHARS,
    "min_sections": 2,
    "max_sections": 40,
}
DRAFT_TEXT = ("outline.json", "script.json")
EDITED_NOTE = (
    "The outline or script was written or edited by a person (an imported script counts). "
    "Writing the draft from your notes replaces it. Confirm the files to replace, then the "
    "model writes a new outline and script from the notes."
)


async def _require_support(s: AppState) -> None:
    if not await s.engine.import_support():
        raise ApiError(502, "engine_unsupported", UNSUPPORTED)


def _artifacts(check: dict | None) -> dict[str, dict]:
    items = (check or {}).get("artifacts")
    if not isinstance(items, list):
        return {}
    return {a["path"]: a for a in items if isinstance(a, dict) and isinstance(a.get("path"), str)}


def _draft_exists(check: dict | None) -> bool:
    return any(
        _artifacts(check).get(rel, {}).get("sha256") for rel in DRAFT_TEXT
    )  # fmt: skip


def _edited(check: dict | None) -> list[str]:
    arts = _artifacts(check)
    return [rel for rel in DRAFT_TEXT if arts.get(rel, {}).get("state") == "edited"]


def _protected(check: dict | None) -> list[str]:
    """Every draft file the engine reports as written or edited by a person: ``draft
    --from-stage outline`` replaces them only with ``--replace-edits``."""
    return sorted(p for p, a in _artifacts(check).items() if a.get("state") == "edited")[:20]


def _source_notes(check: dict | None) -> dict | None:
    notes = (check or {}).get("source_notes")
    if not isinstance(notes, dict):
        return None
    state = notes.get("state")
    chars = notes.get("characters")
    return {
        "state": state if state in ("ok", "changed", "missing") else None,
        "characters": chars if isinstance(chars, int) and not isinstance(chars, bool) else None,
    }


def _first_line(message: str) -> str:
    first = message.splitlines()[0].removeprefix("error:").strip() if message else ""
    return first[:MAX_ENGINE_MESSAGE]


def _engine_error(res) -> dict:
    try:
        data = json.loads(res.stdout)
    except ValueError:
        return {}
    err = data.get("error") if isinstance(data, dict) else None
    return err if isinstance(err, dict) else {}


def _paths(value: object) -> list[str]:
    if not isinstance(value, list):
        return []
    return [p for p in value if isinstance(p, str) and not p.startswith("/") and ".." not in p][:20]


def import_failure(res) -> ApiError:
    """Map a failed ``draft-import --json`` to a public error. Messages are redacted."""
    jerr = _engine_error(res)
    code = jerr.get("code")
    message = redact(str(jerr.get("message") or "")).strip()
    first = _first_line(message)
    if code == "invalid_import":
        details = jerr.get("details") if isinstance(jerr.get("details"), list) else []
        errors = []
        for d in details[:50]:
            if not isinstance(d, dict):
                continue
            line = d.get("line")
            errors.append(
                {
                    "line": line if isinstance(line, int) and not isinstance(line, bool) else 0,
                    "code": str(d.get("code") or "")[:40],
                    "msg": redact(str(d.get("msg") or ""))[:500],
                }
            )
        return ApiError(
            422,
            "invalid_import",
            "The engine cannot import this text. Nothing was written.",
            {"errors": errors},
        )
    if code == "revision_mismatch":
        current = jerr.get("current_revision")
        return ApiError(
            409,
            "revision_conflict",
            "The draft changed since you opened the import (a save, the CLI or a draft job). "
            "Nothing was written. Reload, then import again.",
            {"current_revision": current if engine_revision({"revision": current}) else None},
        )
    if code == "downstream_artifacts":
        return ApiError(
            409,
            "downstream_artifacts",
            "The draft cannot be replaced: later-stage work (visuals, research or an export) "
            "depends on it. Nothing was written.",
            {"paths": _paths(jerr.get("paths"))},
        )
    if code == "human_edit_conflict":
        return ApiError(
            409,
            "human_edit_conflict",
            f"The engine refused the import: {first}" if first else "The engine refused it.",
        )
    if code == "invalid_input":
        return ApiError(
            422,
            "import_refused",
            f"The engine refused the import: {first}" if first else "The engine refused it.",
        )
    if code == "unresolved_publication":
        return ApiError(
            409,
            "unresolved_publication",
            "An earlier engine write of this draft was interrupted and must be resolved in "
            "the CLI first. Nothing was written.",
        )
    if res.exit_code == 9:
        return ApiError(
            409,
            "engine_conflict",
            "Another engine run is using this project. Try again when it has finished.",
        )
    return ApiError(
        502,
        res.classification.code,
        f"The engine reported an error: {first}" if first else res.classification.summary,
    )


def _num(value: Any) -> float | None:
    return value if isinstance(value, int | float) and not isinstance(value, bool) else None


def _strs(value: Any, limit: int, size: int = 300) -> list[str]:
    if not isinstance(value, list):
        return []
    return [redact(str(v))[:size] for v in value[:limit]]


def public_result(data: dict) -> dict:
    """The engine's import report without paths or run details."""
    sections = []
    for sec in data.get("sections") or []:
        if not isinstance(sec, dict):
            continue
        sections.append(
            {
                "id": str(sec.get("id") or "")[:40],
                "role": str(sec.get("role") or "")[:20],
                "heading": str(sec.get("heading") or "")[:200],
                "line": sec.get("line") if isinstance(sec.get("line"), int) else None,
                "purpose": str(sec.get("purpose") or "")[:600],
                "purpose_given": sec.get("purpose_given") is True,
                "key_points": _strs(sec.get("key_points"), 8),
                "key_points_given": sec.get("key_points_given") is True,
                "claims": _strs(sec.get("claims"), 8),
                "paragraphs": _num(sec.get("paragraphs")),
                "scenes": _num(sec.get("scenes")),
                "target_seconds": _num(sec.get("target_seconds")),
                "estimated_seconds": _num(sec.get("estimated_seconds")),
            }
        )
    dur = data.get("duration") if isinstance(data.get("duration"), dict) else None
    duration = None
    if dur:
        duration = {
            "target_seconds": _num(dur.get("target_seconds")),
            "estimated_seconds": _num(dur.get("estimated_seconds")),
            "acceptable_range_seconds": [
                x for x in dur.get("acceptable_range_seconds") or [] if _num(x) is not None
            ][:2],
            "soft_range_seconds": [
                x for x in dur.get("soft_range_seconds") or [] if _num(x) is not None
            ][:2],
            "verdict": dur.get("verdict")
            if dur.get("verdict") in ("within_soft_range", "within_range", "out_of_range")
            else None,
        }
    check = data.get("check") if isinstance(data.get("check"), dict) else {}
    nxt = data.get("next") if isinstance(data.get("next"), dict) else None
    return {
        "mode": data.get("mode") if data.get("mode") in commands.IMPORT_MODES else None,
        "status": data.get("status")
        if data.get("status") in ("published", "already_current", "would_publish")
        else None,
        "dry_run": data.get("dry_run") is True,
        "previous_revision": data.get("previous_revision")
        if engine_revision({"revision": data.get("previous_revision")})
        else None,
        "revision": data.get("revision") if engine_revision(data) else None,
        "changed_files": _paths(data.get("changed_files")),
        "replaced_edits": _paths(data.get("replaced_edits")),
        "title": str(data["title"])[:200] if data.get("title") else None,
        "thesis": str(data["thesis"])[:600] if data.get("thesis") else None,
        "sections": sections,
        "scenes": _num(data.get("scenes")) or 0,
        "claims": _num(data.get("claims")) or 0,
        "duration": duration,
        "notes_characters": _num(data.get("notes_characters")),
        "warnings": _strs(data.get("warnings"), 20, 1000),
        "check": {
            "ok": check.get("ok") is True,
            "errors": _strs(check.get("errors"), 20, 500),
            "warnings": _strs(check.get("warnings"), 20, 500),
        },
        "approval_status": data.get("approval_status")
        if data.get("approval_status") in ("not_approved", "approved", "stale")
        else None,
        "next": {
            "from_stage": nxt.get("from_stage"),
            "reason": redact(str(nxt.get("reason") or ""))[:300],
        }
        if nxt and nxt.get("from_stage") in ("outline", "storyboard")
        else None,
    }


async def _check(s: AppState, root) -> dict | None:
    try:
        return await s.engine.draft_check(root)
    except Exception:  # noqa: BLE001 - reported as "cannot import now", never fabricated
        return None


async def _template(s: AppState) -> str:
    try:
        text = await s.engine.draft_import_template()
    except Exception as exc:
        pe = to_public(exc, operation="draft-import --template")
        raise ApiError(pe.status, pe.code, pe.message) from None
    if not text:
        raise ApiError(502, "engine_error", "The engine did not return the import template.")
    return text


async def _script_blocked(s: AppState, root, revision: str) -> dict | None:
    """Whether a script import is refused now, asked of the engine itself: a dry run of its
    own template (valid by construction) at the current revision. None: allowed."""
    try:
        res = await s.engine.draft_import(
            root, await _template(s), mode="script", expect_revision=revision, dry_run=True
        )
    except ApiError as exc:
        return {"reason": exc.message, "reason_code": exc.code, "paths": []}
    except Exception as exc:
        pe = to_public(exc, operation="draft-import")
        return {"reason": pe.message, "reason_code": pe.code, "paths": []}
    if res.exit_code == 0 and not res.timed_out:
        return None
    if res.timed_out:
        return {"reason": "The engine did not answer in time.", "reason_code": "engine_timeout",
                "paths": []}  # fmt: skip
    err = import_failure(res)
    if err.code == "revision_conflict":
        return {"reason": "The draft changed while it was being checked. Reload.",
                "reason_code": "revision_conflict", "paths": []}  # fmt: skip
    return {
        "reason": err.message,
        "reason_code": err.code,
        "paths": (err.details or {}).get("paths", []),
    }


async def import_view(s: AppState, row: ProjectRow, root) -> dict:
    """What the Import panel needs: support, the revision every import is based on, whether a
    draft would be replaced, and the engine's own reason when a script import is refused."""
    out: dict = {
        "supported": True,
        "can_import": False,
        "reason": None,
        "reason_code": None,
        "revision": None,
        "draft_exists": False,
        "edited": [],
        "protected": [],
        "script_blocked": None,
        "source_notes": None,
        "limits": LIMITS,
    }
    if not await s.engine.import_support():
        out.update(supported=False, reason=UNSUPPORTED, reason_code="engine_unsupported")
        return out
    if s.projects.is_archived(row.id):
        out.update(reason=ARCHIVED_MESSAGE, reason_code="project_archived")
        return out
    check = await _check(s, root)
    revision = engine_revision(check)
    if revision is None:
        out.update(reason="The engine check could not be run.", reason_code="check_unavailable")
        return out
    out.update(
        revision=revision,
        draft_exists=_draft_exists(check),
        edited=_edited(check),
        protected=_protected(check),
        source_notes=_source_notes(check),
    )
    if s.jobs.active_for(row.id):
        out.update(
            reason="A job is running for this project. Wait for it to finish.",
            reason_code="job_conflict",
        )
        return out
    out["can_import"] = True
    if out["draft_exists"]:
        out["script_blocked"] = await _script_blocked(s, root, revision)
    return out


@router.get("/draft-import/template")
async def import_template(s: State) -> dict:
    """The engine's blank template (``draft-import --template``)."""
    await _require_support(s)
    return {"markdown": await _template(s)}


@router.get("/projects/{project_id}/draft/import")
async def project_import(project_id: str, s: State) -> dict:
    row = s.projects.require(project_id)
    return await import_view(s, row, s.projects.confined_root(row))


def _parse(res) -> dict:
    if res.timed_out:
        raise ApiError(
            504,
            "engine_timeout",
            "The engine did not finish in time. Reload the draft to see whether the import "
            "was written before trying again.",
        )
    if res.exit_code != 0:
        raise import_failure(res)
    try:
        data = json.loads(res.stdout)
    except ValueError:
        data = None
    if not isinstance(data, dict) or data.get("ok") is not True:
        raise ApiError(502, "engine_bad_json", "The engine returned an unrecognised result.")
    return data


@router.post("/projects/{project_id}/draft/import/preview")
async def preview_import(project_id: str, body: ImportPreview, s: State) -> dict:
    """``draft-import --dry-run``: the sections, scenes, claims and duration the import would
    give, its warnings and the edits it would replace, or the engine's per-line refusals.
    Nothing is written and no lock is taken."""
    row = s.projects.require(project_id)
    root = s.projects.confined_root(row)
    await _require_support(s)
    try:
        res = await s.engine.draft_import(
            root, body.markdown, mode=body.mode, expect_revision=body.expected_revision,
            dry_run=True,
        )  # fmt: skip
    except commands.ArgumentError as exc:
        raise ApiError(422, "validation_error", str(exc)) from None
    except Exception as exc:
        pe = to_public(exc, operation="draft-import")
        raise ApiError(pe.status, pe.code, pe.message) from None
    return {"result": public_result(_parse(res))}


@router.post("/projects/{project_id}/draft/import")
async def run_import(project_id: str, body: ImportRequest, s: State) -> dict:
    """Import the text through ``ytagent draft-import`` at ``expected_revision``, then (with
    ``follow_up``) queue the next draft job: the storyboard step after a script, the full
    draft after notes. A script import over an existing draft needs ``confirm_replace``."""
    row = s.projects.require(project_id)
    root = s.projects.confined_root(row)
    await _require_support(s)
    if body.mode == "script" and not body.confirm_replace and _draft_exists(await _check(s, root)):
        raise ApiError(
            409,
            "confirm_required",
            "This replaces the current outline and script. Confirm the import to go ahead.",
        )
    with s.jobs.exclusive(row.id):
        try:
            res = await s.engine.draft_import(
                root, body.markdown, mode=body.mode, expect_revision=body.expected_revision
            )
        except commands.ArgumentError as exc:
            raise ApiError(422, "validation_error", str(exc)) from None
        except Exception as exc:
            pe = to_public(exc, operation="draft-import")
            raise ApiError(pe.status, pe.code, pe.message) from None
        finally:
            s.engine.invalidate(row.id)
            s.projects.touch(row.id)
        data = _parse(res)
    result = public_result(data)
    follow_up: dict | None = None
    follow_error: dict | None = None
    nxt = result["next"]
    if body.follow_up is not None and nxt is not None:
        stage = nxt["from_stage"]
        protected = _protected(await _check(s, root)) if stage == "outline" else []
        if protected and not body.confirm_replace_edits:
            follow_error = {"code": "edits_protected", "message": EDITED_NOTE,
                            "from_stage": stage, "files": protected}  # fmt: skip
        else:
            try:
                job = await submit_draft_job(
                    s, project_id, root, provider=body.follow_up.provider,
                    model=body.follow_up.model, from_stage=stage,
                    replace_edits=bool(protected),
                )  # fmt: skip
                follow_up = {"job_id": job.id, "from_stage": stage, "replaced_edits": protected}
            except ApiError as exc:
                follow_error = {"code": exc.code, "message": exc.message, "from_stage": stage}
            except commands.ArgumentError as exc:
                follow_error = {"code": "validation_error", "message": str(exc),
                                "from_stage": stage}  # fmt: skip
    return {
        "result": result,
        "follow_up": follow_up,
        "follow_up_error": follow_error,
        "import": await import_view(s, row, root),
    }


@router.post("/projects/{project_id}/draft/regenerate-from-notes")
async def regenerate_from_notes(project_id: str, body: RegenerateFromNotes, s: State) -> dict:
    """Queue ``draft --from-stage outline`` to write the outline and script from the project's
    source notes. Over files a person wrote or edited it needs ``confirm_replace_edits`` (then
    ``--replace-edits`` is sent); otherwise ``409 edits_protected`` lists them."""
    row = s.projects.require(project_id)
    root = s.projects.confined_root(row)
    await _require_support(s)
    check = await _check(s, root)
    revision = engine_revision(check)
    if revision is None:
        raise ApiError(502, "check_unavailable", "The engine check could not be run.")
    if revision != body.expected_revision:
        raise ApiError(
            409,
            "revision_conflict",
            "The draft changed since you opened it. Nothing was started. Reload, then try again.",
            {"current_revision": revision},
        )
    notes = _source_notes(check)
    if not notes or notes["state"] != "ok":
        raise ApiError(
            409,
            "no_source_notes",
            "This project has no usable source notes: import notes first."
            if not notes
            else "The source notes were changed or removed outside the engine: import them again.",
        )
    protected = _protected(check)
    if protected and not body.confirm_replace_edits:
        raise ApiError(409, "edits_protected", EDITED_NOTE, {"files": protected})
    try:
        job = await submit_draft_job(
            s, project_id, root, provider=body.provider, model=body.model,
            from_stage="outline", replace_edits=bool(protected),
        )  # fmt: skip
    except commands.ArgumentError as exc:
        raise ApiError(422, "validation_error", str(exc)) from None
    return {"job_id": job.id, "from_stage": "outline", "replaced_edits": protected}
