"""Typed engine operations used by the API (read-only commands + create)."""

from __future__ import annotations

import asyncio
import json
import re
import time
from pathlib import Path
from typing import Any

from app.config import home_relative
from app.engine import commands
from app.engine.public_errors import FIXED, to_public
from app.engine.runner import EngineCLI, EngineResult, EngineUnavailable
from app.schemas import EngineInfo, StageOut, StatusSummary

CAPABILITIES = [
    "create",
    "draft",
    "production-status",
    "draft-check",
    "draft-approve",
    "draft-edit",
    "research-check",
    "research-plan",
    "research-collect",
    "research-add-url",
    "research-edit",
    "research-add-document",
    "narration-attest",
    "narration-provenance-init",
    "research-approve",
    "research-apply",
    "research-export",
    "visuals-state",
    "visuals-plan",
    "visuals-acquire",
    "visuals-import",
    "visuals-edit",
    "visuals-apply",
    "visuals-remove",
    "visuals-slide",
    "narration-state",
    "narration-settings",
    "narrate",
    "voices",
    "narrate-preview",
    "voice-clearance",
    "production-state",
    "production-check",
    "production-metrics",
    "resume",
    "production-review",
    "project-delete",
    "input-edit",
    "draft-import",
]
# The engine's visuals editing (D-123/D-124): the UI offers selection, clearances, plan
# narrowing and apply only when the engine has both commands.
EDITING_COMMANDS = ("visuals-edit", "visuals-apply")
# Removing an unused import (engine D-130), offered only when the engine has it.
REMOVE_COMMAND = "visuals-remove"
# Text slides (engine D-140), offered only when present.
SLIDE_COMMAND = "visuals-slide"
# Deleting a project (engine D-135): moves its folder to the Trash; offered only when present.
DELETE_COMMAND = "project-delete"
# Editing the project brief (engine D-136); offered only when present.
BRIEF_COMMAND = "input-edit"
MAX_BRIEF_BYTES = 64 * 1024  # the engine's own limit for an input-edit patch
# Importing an author's text (engine D-141); offered only when present.
IMPORT_COMMAND = "draft-import"
# The engine's narration contract (D-125, M5 N1): the studio needs all three commands.
NARRATION_COMMANDS = ("narration-state", "narration-settings", "voices")
# Single-scene preview and voice clearance by command (D-126, M5 N2), offered only when present.
PREVIEW_COMMAND, CLEARANCE_COMMAND = "narrate-preview", "voice-clearance"
# The production CLI contract (engine P1, D-127): `production-state` is new in P1 (`resume`,
# `production-check` and `production-metrics` existed before it without --json/--dry-run).
PRODUCTION_COMMANDS = ("production-state", "production-check", "production-metrics", "resume")
PRODUCTION_STATE_SCHEMA = "p1-production-state-1"
_SUBCOMMANDS_TTL = 60.0
_USAGE_GROUP = re.compile(r"\{([a-z0-9,-]+)\}")
MAX_PATCH_BYTES = 1024 * 1024  # the engine's own limit for a draft-edit/research-edit patch
MAX_DOCUMENT_BYTES = 400_000 * 4  # the engine reads at most 400k characters of UTF-8
MAX_IMAGE_BYTES = 20 * 1024 * 1024  # the engine's ImageLimits.max_bytes (visuals import)
_STATUS_TTL = 20.0


class EngineService:
    def __init__(self, cli: EngineCLI, *, read_timeout: float = 60.0) -> None:
        self.cli = cli
        self.read_timeout = read_timeout
        # One scene of speech with Piper may take a while; the request holds the project.
        self.preview_timeout = read_timeout * 5
        self._status_cache: dict[str, tuple[float, StatusSummary]] = {}
        self._sem = asyncio.Semaphore(4)
        self._subcommands: tuple[float, frozenset[str] | None] | None = None
        self._visual_kinds: tuple[float, bool | None] | None = None
        self._import_template: str | None = None  # engine D-141, fixed text

    async def info(self) -> EngineInfo:
        repo = home_relative(self.cli.cwd)
        try:
            res = await self.cli.run(commands.version_args(), timeout=self.read_timeout)
        except EngineUnavailable as exc:
            return EngineInfo(available=False, repo=repo, reason=str(exc))
        if not res.ok:
            return EngineInfo(
                available=False,
                repo=repo,
                reason=f"`ytagent --version` failed: {res.message}. {res.diagnostic()[:500]}",
            )
        version = res.stdout.strip().removeprefix("ytagent").strip() or res.stdout.strip()
        have = await self.subcommands()
        caps = CAPABILITIES if have is None else [c for c in CAPABILITIES if c in have]
        if await self.visual_kinds_support():  # engine D-139: an option, not a subcommand
            caps = [*caps, "visual-strategy"]
        return EngineInfo(available=True, version=version, repo=repo, capabilities=caps)

    async def subcommands(self) -> frozenset[str] | None:
        """The engine's subcommands, from ``ytagent --help`` (cached for a minute, so updating
        the engine checkout is seen without a restart). None when they cannot be read: the
        caller then assumes the pinned engine, and the engine's own refusals stay truthful."""
        now = time.monotonic()
        if self._subcommands and now - self._subcommands[0] < _SUBCOMMANDS_TTL:
            return self._subcommands[1]
        found: frozenset[str] | None = None
        try:
            res = await self.cli.run(commands.help_args(), timeout=self.read_timeout)
            m = _USAGE_GROUP.search(res.stdout) if res.ok else None
            found = frozenset(m.group(1).split(",")) if m else None
        except EngineUnavailable:
            found = None
        self._subcommands = (now, found)
        return found

    async def editing_support(self) -> tuple[bool, str | None]:
        """Whether this engine has visuals editing (``visuals-edit`` and ``visuals-apply``)."""
        have = await self.subcommands()
        missing = [c for c in EDITING_COMMANDS if have is not None and c not in have]
        if not missing:
            return True, None
        return False, (
            f"This engine has no {' or '.join(missing)}: it predates visuals editing (engine "
            "D-123/D-124). Choosing images, rights clearances, plan narrowing and apply are not "
            "supported by this engine. Update youtube-agent to the pinned ENGINE_REF."
        )

    async def remove_support(self) -> bool:
        """Whether this engine has ``visuals-remove`` (D-130). An unreadable list assumes the
        pinned engine, as ``subcommands`` documents."""
        have = await self.subcommands()
        return have is None or REMOVE_COMMAND in have

    async def slide_support(self) -> bool:
        """Whether this engine has ``visuals-slide`` (D-140). An unreadable list assumes the
        pinned engine, as ``subcommands`` documents."""
        have = await self.subcommands()
        return have is None or SLIDE_COMMAND in have

    async def visual_kinds_support(self) -> bool:
        """Whether this engine has D-139: ``draft --visual-strategy``, ``create
        --visual-strategy`` and ``draft-edit`` scene kinds. Read from ``ytagent draft --help``
        (cached like ``subcommands``); unreadable help assumes the pinned engine."""
        now = time.monotonic()
        if self._visual_kinds and now - self._visual_kinds[0] < _SUBCOMMANDS_TTL:
            found = self._visual_kinds[1]
        else:
            found = None
            try:
                res = await self.cli.run(commands.draft_help_args(), timeout=self.read_timeout)
                found = "--visual-strategy" in res.stdout if res.ok else None
            except EngineUnavailable:
                found = None
            self._visual_kinds = (now, found)
        return found is None or found

    async def brief_support(self) -> bool:
        """Whether this engine has ``input-edit`` (D-136). An unreadable list assumes the
        pinned engine, as ``subcommands`` documents."""
        have = await self.subcommands()
        return have is None or BRIEF_COMMAND in have

    async def input_edit(
        self, root: Path, patch: dict[str, Any], *, expect_revision: str, dry_run: bool = False
    ) -> EngineResult:
        """``input-edit --json`` with the fields on stdin (engine D-136): the engine checks the
        revision, validates and writes input.json under the draft lock."""
        args = commands.input_edit_args(root, expect_revision=expect_revision, dry_run=dry_run)
        data = json.dumps(patch, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        if len(data) > MAX_BRIEF_BYTES:
            raise commands.ArgumentError(f"the brief is larger than {MAX_BRIEF_BYTES} bytes")
        async with self._sem:
            return await self.cli.run(args, timeout=self.read_timeout, stdin=data)

    async def import_support(self) -> bool:
        """Whether this engine has ``draft-import`` (D-141). An unreadable list assumes the
        pinned engine, as ``subcommands`` documents."""
        have = await self.subcommands()
        return have is None or IMPORT_COMMAND in have

    async def draft_import(
        self, root: Path, markdown: str, *, mode: str, expect_revision: str, dry_run: bool = False
    ) -> EngineResult:
        """``draft-import --json`` with the Markdown on stdin (engine D-141): the engine parses
        it, checks the revision and publishes under the draft lock (a dry run writes nothing)."""
        args = commands.draft_import_args(
            root, mode=mode, expect_revision=expect_revision, dry_run=dry_run
        )
        data = markdown.encode("utf-8")
        if len(data) > commands.MAX_IMPORT_BYTES:
            raise commands.ArgumentError(
                f"the text is larger than {commands.MAX_IMPORT_BYTES // 1024} KiB"
            )
        async with self._sem:
            return await self.cli.run(args, timeout=self.read_timeout, stdin=data)

    async def draft_import_template(self) -> str | None:
        """The engine's blank import template (``draft-import --template``), read once and
        kept: it is fixed text. None when the engine did not return it."""
        if self._import_template is None:
            async with self._sem:
                res = await self.cli.run(
                    commands.draft_import_template_args(), timeout=self.read_timeout
                )
            if res.exit_code == 0 and not res.timed_out and res.stdout.strip():
                self._import_template = res.stdout
        return self._import_template

    async def delete_support(self) -> bool:
        """Whether this engine has ``project-delete`` (D-135). An unreadable list assumes the
        pinned engine, as ``subcommands`` documents."""
        have = await self.subcommands()
        return have is None or DELETE_COMMAND in have

    async def project_delete(self, root: Path, *, confirm_name: str) -> EngineResult:
        """``project-delete --json`` (engine D-135): the engine moves the folder to the Trash."""
        args = commands.project_delete_args(root, confirm_name=confirm_name)
        async with self._sem:
            return await self.cli.run(args, timeout=self.read_timeout)

    async def create(self, root: Path, spec: commands.CreateSpec) -> EngineResult:
        return await self.cli.run(commands.create_args(root, spec), timeout=self.read_timeout)

    async def _json(self, args: list[str], ok_codes: tuple[int, ...] = (0,)) -> Any:
        async with self._sem:
            res = await self.cli.run(args, timeout=self.read_timeout)
        if res.timed_out:
            raise EngineReadError("engine_timeout", "The engine did not answer in time.")
        if res.exit_code not in ok_codes:
            raise EngineReadError(res.classification.code, res.message, res.diagnostic())
        try:
            return res.json()
        except ValueError:
            raise EngineReadError(
                "engine_bad_json", "The engine returned malformed JSON.", res.diagnostic()
            ) from None

    async def production_status(self, project_id: str, root: Path) -> StatusSummary:
        try:
            data = await self._json(commands.production_status_args(root))
            stages = [StageOut.model_validate(s) for s in data.get("stages", [])]
        except (AttributeError, TypeError, ValueError):
            summary = StatusSummary(
                available=False, error=FIXED["engine_bad_json"][1], error_code="engine_bad_json"
            )
        except Exception as exc:  # normalized; diagnostics are logged, not returned
            pe = to_public(exc, operation="production-status")
            summary = StatusSummary(available=False, error=pe.message, error_code=pe.code)
        else:
            summary = StatusSummary(available=True, stages=stages, current_stage=_current(stages))
        self._status_cache[project_id] = (time.monotonic(), summary)
        return summary

    async def cached_status(self, project_id: str, root: Path) -> StatusSummary:
        hit = self._status_cache.get(project_id)
        if hit and time.monotonic() - hit[0] < _STATUS_TTL:
            return hit[1]
        return await self.production_status(project_id, root)

    def invalidate(self, project_id: str) -> None:
        self._status_cache.pop(project_id, None)

    async def draft_check(self, root: Path) -> dict[str, Any]:
        # draft-check exits 2 when the report is not ok; the JSON is still the report.
        data = await self._json(commands.draft_check_args(root), ok_codes=(0, 2))
        if not isinstance(data, dict) or "ok" not in data:
            raise EngineReadError("engine_bad_json", "Unrecognised draft-check report.")
        return data

    async def draft_approve(
        self,
        root: Path,
        *,
        reviewer: str,
        comment: str | None,
        expect_revision: str | None = None,
    ) -> EngineResult:
        """Run ``draft-approve`` (a short, lock-protected engine write). Callers interpret the
        exit code; afterwards the engine's draft-check is the source of truth."""
        args = commands.draft_approve_args(
            root, reviewer=reviewer, comment=comment, expect_revision=expect_revision
        )
        async with self._sem:
            return await self.cli.run(args, timeout=self.read_timeout)

    async def draft_edit(
        self, root: Path, patch: dict[str, Any], *, expect_revision: str, dry_run: bool = False
    ) -> EngineResult:
        """Run ``draft-edit --json`` with the patch on stdin (engine D-117). The engine checks
        the revision, validates and publishes under its lock; callers interpret its JSON."""
        args = commands.draft_edit_args(root, expect_revision=expect_revision, dry_run=dry_run)
        data = json.dumps(patch, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        if len(data) > MAX_PATCH_BYTES:
            raise commands.ArgumentError(f"the edit is larger than {MAX_PATCH_BYTES} bytes")
        async with self._sem:
            return await self.cli.run(args, timeout=self.read_timeout, stdin=data)

    # ------------------------------------------------------------------ research (M3)

    async def research_check(self, root: Path) -> dict[str, Any]:
        """The engine's research report plus its revision (D-118). Exit 14 (not approvable)
        still prints the report."""
        data = await self._json(commands.research_check_args(root), ok_codes=(0, 14))
        if not isinstance(data, dict) or not isinstance(data.get("revision"), str):
            raise EngineReadError(
                "engine_unsupported",
                "This engine does not report a research revision: it predates the research "
                "CLI contract (engine D-118). Update youtube-agent to the pinned ENGINE_REF.",
            )
        return data

    async def collect_preview(self, root: Path, **params: Any) -> EngineResult:
        """``research-collect --dry-run``: the fetch plan, contacting nothing."""
        args = commands.research_collect_args(root, dry_run=True, **params)
        async with self._sem:
            return await self.cli.run(args, timeout=self.read_timeout)

    async def research_edit(
        self, root: Path, patch: dict[str, Any], *, expect_revision: str, dry_run: bool = False
    ) -> EngineResult:
        """``research-edit --json`` with the patch on stdin (engine D-119). The engine checks
        the revision, applies every operation and publishes atomically, or writes nothing."""
        args = commands.research_edit_args(root, expect_revision=expect_revision, dry_run=dry_run)
        data = json.dumps(patch, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        if len(data) > MAX_PATCH_BYTES:
            raise commands.ArgumentError(f"the edit is larger than {MAX_PATCH_BYTES} bytes")
        async with self._sem:
            return await self.cli.run(args, timeout=self.read_timeout, stdin=data)

    async def add_document(
        self, root: Path, text: str, *, expect_revision: str, **fields: Any
    ) -> EngineResult:
        """``research-add-document --json`` with the plain text on stdin (engine D-120)."""
        args = commands.research_add_document_args(root, expect_revision=expect_revision, **fields)
        data = text.encode("utf-8")
        if len(data) > MAX_DOCUMENT_BYTES:
            raise commands.ArgumentError("the document is too large")
        async with self._sem:
            return await self.cli.run(args, timeout=self.read_timeout, stdin=data)

    async def narration_attest(self, root: Path, **kw: Any) -> EngineResult:
        async with self._sem:
            return await self.cli.run(
                commands.narration_attest_args(root, **kw), timeout=self.read_timeout
            )

    async def provenance_init(self, root: Path, *, expect_revision: str) -> EngineResult:
        """Offline regeneration may take longer than a read: allow it twice the read time."""
        args = commands.narration_provenance_init_args(root, expect_revision=expect_revision)
        async with self._sem:
            return await self.cli.run(args, timeout=self.read_timeout * 2)

    async def research_approve(self, root: Path, **kw: Any) -> EngineResult:
        async with self._sem:
            return await self.cli.run(
                commands.research_approve_args(root, **kw), timeout=self.read_timeout
            )

    async def research_apply(self, root: Path, *, expect_revision: str) -> EngineResult:
        args = commands.research_apply_args(root, expect_revision=expect_revision)
        async with self._sem:
            return await self.cli.run(args, timeout=self.read_timeout)

    async def research_export(self, root: Path, *, expect_revision: str) -> EngineResult:
        args = commands.research_export_args(root, expect_revision=expect_revision)
        async with self._sem:
            return await self.cli.run(args, timeout=self.read_timeout)

    async def research_waive(
        self, root: Path, *, revoke: bool = False, bypass: bool = False, **kw: Any
    ) -> EngineResult:
        if revoke:
            args = commands.research_waive_revoke_args(root, **kw)
        elif bypass:  # engine D-134: the reviewer's name only
            args = commands.research_bypass_args(root, **kw)
        else:
            args = commands.research_waive_args(root, **kw)
        async with self._sem:
            return await self.cli.run(args, timeout=self.read_timeout)

    # ------------------------------------------------------------------ visuals (M4)

    async def visuals_state(self, root: Path) -> dict[str, Any]:
        """``visuals-state --json``: the engine's one consistent read-only snapshot (D-122)."""
        data = await self._json(commands.visuals_state_args(root))
        if (
            not isinstance(data, dict)
            or data.get("scheme") != "m4-visuals-state-1"
            or not isinstance(data.get("revision"), str)
            or not isinstance(data.get("inputs"), dict)
        ):
            raise EngineReadError(
                "engine_unsupported",
                "This engine has no visuals-state snapshot: it predates the visuals CLI "
                "contract (engine D-122). Update youtube-agent to the pinned ENGINE_REF.",
            )
        return data

    async def acquire_preview(self, root: Path, **params: Any) -> EngineResult:
        """``visuals-acquire --dry-run``: the canonical acquisition preview, contacting
        nothing and writing nothing."""
        args = commands.visuals_acquire_args(root, dry_run=True, **params)
        async with self._sem:
            return await self.cli.run(args, timeout=self.read_timeout)

    async def visuals_import(
        self, root: Path, data: bytes, *, expect_revision: str, **fields: Any
    ) -> EngineResult:
        """``visuals-import --stdin``: the image bytes on stdin, never a path."""
        args = commands.visuals_import_args(root, expect_revision=expect_revision, **fields)
        if not data or len(data) > MAX_IMAGE_BYTES:
            raise commands.ArgumentError("the image is empty or larger than 20 MB")
        async with self._sem:
            return await self.cli.run(args, timeout=self.read_timeout * 2, stdin=data)

    async def visuals_edit(
        self, root: Path, patch: dict[str, Any], *, expect_revision: str, dry_run: bool = False
    ) -> EngineResult:
        """``visuals-edit --json`` with the patch on stdin (engine D-123). The engine checks the
        revision, verifies every image it selects or clears under its lock, and publishes all
        operations atomically, or writes nothing. A dry run writes nothing at all."""
        args = commands.visuals_edit_args(root, expect_revision=expect_revision, dry_run=dry_run)
        data = json.dumps(patch, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        if len(data) > MAX_PATCH_BYTES:
            raise commands.ArgumentError(f"the edit is larger than {MAX_PATCH_BYTES} bytes")
        async with self._sem:
            return await self.cli.run(args, timeout=self.read_timeout, stdin=data)

    async def visuals_remove(
        self, root: Path, *, candidate_id: str, expect_revision: str
    ) -> EngineResult:
        """``visuals-remove --json`` (engine D-130): checked again by the engine under its lock."""
        args = commands.visuals_remove_args(
            root, expect_revision=expect_revision, candidate_id=candidate_id
        )
        async with self._sem:
            return await self.cli.run(args, timeout=self.read_timeout)

    async def narration_support(self) -> tuple[bool, str | None]:
        """Whether the engine has the narration contract (D-125)."""
        have = await self.subcommands()
        missing = [c for c in NARRATION_COMMANDS if have is not None and c not in have]
        if missing:
            return False, (
                f"This engine has no {', '.join(missing)} (the narration CLI contract, engine "
                "D-125). Update youtube-agent to the pinned ENGINE_REF."
            )
        return True, None

    async def narration_n2(self) -> dict[str, bool]:
        """Which N2 commands (D-126) this engine has: ``preview`` and ``clearance``. An
        unreadable list assumes the pinned engine, as ``subcommands`` documents."""
        have = await self.subcommands()
        return {
            "preview": have is None or PREVIEW_COMMAND in have,
            "clearance": have is None or CLEARANCE_COMMAND in have,
        }

    async def narrate_preview(
        self, root: Path, *, scene_id: str, expect_revision: str,
        overrides: dict[str, Any], voices_dir: Path | None,
    ) -> EngineResult:  # fmt: skip
        """``narrate-preview --json``: one scene synthesised into the preview cache (D-126).
        Publishes nothing; one scene of speech may take a while with Piper."""
        args = commands.narrate_preview_args(
            root, scene_id=scene_id, expect_revision=expect_revision, overrides=overrides,
            voices_dir=voices_dir,
        )  # fmt: skip
        async with self._sem:
            return await self.cli.run(args, timeout=self.preview_timeout)

    async def voice_clearance(self, args: list[str]) -> EngineResult:
        """``voice-clearance set|revoke --json`` (D-126), argv from the builders."""
        async with self._sem:
            return await self.cli.run(args, timeout=self.read_timeout)

    async def narration_state(self, root: Path, *, voices_dir: Path | None) -> dict[str, Any]:
        """``narration-state --json``: the engine's read-only narration snapshot (D-125)."""
        data = await self._json(commands.narration_state_args(root, voices_dir=voices_dir))
        if (
            not isinstance(data, dict)
            or data.get("scheme") != "m5-narration-state-1"
            or not isinstance(data.get("revision"), str)
            or not isinstance(data.get("inputs"), dict)
        ):
            raise EngineReadError(
                "engine_unsupported",
                "This engine has no narration-state snapshot (engine D-125). Update "
                "youtube-agent to the pinned ENGINE_REF.",
            )
        return data

    async def voices(
        self, provider: str, *, root: Path | None, voices_dir: Path | None
    ) -> dict[str, Any]:
        """``voices --json``: the provider's fixed catalogue (rights, installed, weights)."""
        data = await self._json(commands.voices_args(provider, root=root, voices_dir=voices_dir))
        if not isinstance(data, dict) or not isinstance(data.get("voices"), list):
            raise EngineReadError(
                "engine_bad_json", "The engine returned an unrecognised voice list."
            )
        return data

    async def narration_settings(
        self, root: Path, changes: dict[str, Any], *, expect_revision: str,
        voices_dir: Path | None,
    ) -> EngineResult:  # fmt: skip
        args = commands.narration_settings_args(
            root, changes, expect_revision=expect_revision, voices_dir=voices_dir
        )
        async with self._sem:
            return await self.cli.run(args, timeout=self.read_timeout)

    async def narrate_plan(
        self, root: Path, *, expect_revision: str, scene_ids: list[str], voices_dir: Path | None
    ) -> EngineResult:
        """``narrate --dry-run``: what a run would reuse and synthesise. Writes nothing."""
        args = commands.narrate_args(
            root, expect_revision=expect_revision, scene_ids=scene_ids, dry_run=True,
            voices_dir=voices_dir,
        )  # fmt: skip
        async with self._sem:
            return await self.cli.run(args, timeout=self.read_timeout)

    async def visuals_apply(
        self, root: Path, *, expect_revision: str, reviewer: str
    ) -> EngineResult:
        """``visuals-apply --json``: re-hashes each candidate under the lock and installs the
        content-addressed images; may take longer than a read."""
        args = commands.visuals_apply_args(root, expect_revision=expect_revision, reviewer=reviewer)
        async with self._sem:
            return await self.cli.run(args, timeout=self.read_timeout * 2)

    # ------------------------------------------------------------ production (M6, P1)

    async def production_support(self) -> tuple[bool, str | None]:
        """Whether the engine has the production CLI contract (P1, D-127)."""
        have = await self.subcommands()
        missing = [c for c in PRODUCTION_COMMANDS if have is not None and c not in have]
        if missing:
            return False, (
                f"This engine has no {', '.join(missing)} (the production CLI contract, engine "
                "P1, D-127). Update youtube-agent to the pinned ENGINE_REF."
            )
        return True, None

    async def production_state(self, root: Path) -> dict[str, Any]:
        """``production-state --json``: the engine's read-only production snapshot (P1)."""
        data = await self._json(commands.production_state_args(root))
        if (
            not isinstance(data, dict)
            or data.get("schema_version") != PRODUCTION_STATE_SCHEMA
            or not commands.REVISION_RE.fullmatch(str(data.get("revision") or ""))
            or not isinstance(data.get("modes"), dict)
        ):
            raise EngineReadError(
                "engine_unsupported",
                "This engine has no production-state snapshot (engine P1, D-127). Update "
                "youtube-agent to the pinned ENGINE_REF.",
            )
        return data

    async def production_check(self, root: Path, *, mode: str) -> dict[str, Any]:
        """``production-check --mode M --json``: the QA report (exit 16 while it has
        blockers, which is a report, not a failure)."""
        data = await self._json(commands.production_check_args(root, mode=mode), (0, 16))
        if not isinstance(data, dict) or data.get("mode") != mode:
            raise EngineReadError("engine_bad_json", "The engine returned an unrecognised report.")
        return data

    async def production_metrics(self, root: Path, *, run_id: str | None) -> dict[str, Any]:
        """``production-metrics [--run ID] --json``: recorded run metrics (read-only)."""
        data = await self._json(commands.production_metrics_args(root, run_id=run_id))
        if not isinstance(data, dict):
            raise EngineReadError("engine_bad_json", "The engine returned unrecognised metrics.")
        return data

    async def production_review(self, args: list[str]) -> EngineResult:
        """``production-review --json`` (engine P2, D-129), argv from the builder. Takes the
        run lease: a busy project is refused at once (exit 9, ``concurrency``)."""
        async with self._sem:
            return await self.cli.run(args, timeout=self.read_timeout)

    async def resume_plan(self, args: list[str]) -> EngineResult:
        """``resume --dry-run --json`` (argv from ``commands.resume_args``): what a build would
        run, reuse or stop at, and why. Reads one snapshot; writes nothing, takes no lock."""
        async with self._sem:
            return await self.cli.run(args, timeout=self.read_timeout)


class EngineReadError(RuntimeError):
    def __init__(self, code: str, message: str, diagnostic: str = "") -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.diagnostic = diagnostic


def _current(stages: list[StageOut]) -> StageOut | None:
    """The first stage that is not completed, as reported by the engine."""
    for s in stages:
        if s.status != "completed":
            return s
    return stages[-1] if stages else None
