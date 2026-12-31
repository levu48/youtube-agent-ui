"""Allowlisted argv builders for the engine CLI.

Only these operations exist. Every free-text value is validated and passed as a single
``--option=value`` argv element, so a value can never be parsed as another flag, and argv is
never handed to a shell. Force/replace/paid options are not representable here.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from enum import StrEnum
from pathlib import Path

SLUG_RE = re.compile(r"^[a-z0-9][a-z0-9-]{0,62}$")
MODEL_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$")
_CONTROL_RE = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]")

LANGUAGES = ("en", "vi")
PROVIDERS = ("ollama", "fixture")
FROM_STAGES = ("outline", "script", "storyboard")
MIN_DURATION, MAX_DURATION = 60, 3600

FIELD_LIMITS = {
    "idea": (5, 2000),
    "audience": (0, 500),
    "tone": (0, 200),
    "guidance": (0, 4000),
    # Engine ReviewRecord limits (models.py): reviewer 1-200, comment <= 2000.
    "reviewer": (1, 200),
    "comment": (0, 2000),
    # Engine D-133 research waiver: reason and revoke reason at most 2000 characters.
    "reason": (1, 2000),
    "acknowledgement": (1, 500),
}


class EngineOp(StrEnum):
    VERSION = "version"
    CREATE = "create"
    DRAFT = "draft"
    PRODUCTION_STATUS = "production-status"
    DRAFT_CHECK = "draft-check"
    DRAFT_APPROVE = "draft-approve"
    DRAFT_EDIT = "draft-edit"
    RESEARCH_CHECK = "research-check"
    RESEARCH_PLAN = "research-plan"
    RESEARCH_COLLECT = "research-collect"
    RESEARCH_ADD_URL = "research-add-url"
    RESEARCH_EDIT = "research-edit"
    RESEARCH_ADD_DOCUMENT = "research-add-document"
    NARRATION_ATTEST = "narration-attest"
    NARRATION_PROVENANCE_INIT = "narration-provenance-init"
    RESEARCH_APPROVE = "research-approve"
    RESEARCH_APPLY = "research-apply"
    RESEARCH_EXPORT = "research-export"
    RESEARCH_WAIVE = "research-waive"
    VISUALS_STATE = "visuals-state"
    VISUALS_PLAN = "visuals-plan"
    VISUALS_ACQUIRE = "visuals-acquire"
    VISUALS_IMPORT = "visuals-import"
    VISUALS_EDIT = "visuals-edit"
    VISUALS_APPLY = "visuals-apply"
    VISUALS_REMOVE = "visuals-remove"  # engine D-130
    VISUALS_SLIDE = "visuals-slide"  # engine D-140
    NARRATION_STATE = "narration-state"
    NARRATION_SETTINGS = "narration-settings"
    NARRATE = "narrate"
    VOICES = "voices"
    NARRATE_PREVIEW = "narrate-preview"
    VOICE_CLEARANCE = "voice-clearance"
    # Production (M6, engine P1, D-127)
    PRODUCTION_STATE = "production-state"
    PRODUCTION_CHECK = "production-check"
    PRODUCTION_METRICS = "production-metrics"
    RESUME = "resume"
    # Final review (M6 UI-B, engine P2, D-129)
    PRODUCTION_REVIEW = "production-review"
    # Delete a project by moving its folder to the Trash (engine D-135)
    PROJECT_DELETE = "project-delete"
    # Edit the project brief, input.json (engine D-136)
    INPUT_EDIT = "input-edit"
    # Import an author's text as the draft or as source notes (engine D-141)
    DRAFT_IMPORT = "draft-import"


class ArgumentError(ValueError):
    """A value was rejected before reaching the engine."""


def clean_text(name: str, value: str | None, *, required: bool = False) -> str | None:
    if value is None or not value.strip():
        if required:
            raise ArgumentError(f"{name} is required")
        return None
    value = value.strip()
    if _CONTROL_RE.search(value):
        raise ArgumentError(f"{name} contains control characters")
    lo, hi = FIELD_LIMITS[name]
    if not lo <= len(value) <= hi:
        raise ArgumentError(f"{name} must be {lo}-{hi} characters")
    return value


def check_slug(slug: str) -> str:
    if not isinstance(slug, str) or not SLUG_RE.fullmatch(slug):
        raise ArgumentError("slug must match ^[a-z0-9][a-z0-9-]{0,62}$")
    return slug


def check_model(model: str) -> str:
    if not isinstance(model, str) or not MODEL_RE.fullmatch(model):
        raise ArgumentError("model name contains unsupported characters")
    return model


def _root(root: Path) -> str:
    if not isinstance(root, Path) or not root.is_absolute():
        raise ArgumentError("project root must be an absolute path")
    return f"--project-root={root}"


@dataclass(frozen=True)
class CreateSpec:
    idea: str
    language: str
    duration_seconds: int = 180
    audience: str | None = None
    tone: str | None = None
    guidance: str | None = None
    visual_strategy: str | None = None  # engine D-139; None: the engine's default (mixed)


# Engine D-139: how the model chooses scene image kinds.
VISUAL_STRATEGIES = ("mixed", "archival")
# Engine D-139: the kinds a person may give a scene (none of them allows generated images).
VISUAL_KINDS = ("archival", "document", "chart")


def _visual_strategy(value: str | None) -> list[str]:
    if value is None:
        return []
    if value not in VISUAL_STRATEGIES:
        raise ArgumentError("visual strategy must be mixed or archival")
    return [f"--visual-strategy={value}"]


def version_args() -> list[str]:
    return ["--version"]


def help_args() -> list[str]:
    """``ytagent --help``: the engine's subcommands (read-only; nothing is run)."""
    return ["--help"]


def create_args(root: Path, spec: CreateSpec) -> list[str]:
    idea = clean_text("idea", spec.idea, required=True)
    if spec.language not in LANGUAGES:
        raise ArgumentError("language must be en or vi")
    if (
        isinstance(spec.duration_seconds, bool)
        or not isinstance(spec.duration_seconds, int)
        or not MIN_DURATION <= spec.duration_seconds <= MAX_DURATION
    ):
        raise ArgumentError("duration must be an integer 60-3600")
    argv = [
        EngineOp.CREATE.value,
        _root(root),
        f"--idea={idea}",
        f"--language={spec.language}",
        f"--duration={spec.duration_seconds}",
    ]
    for name, flag in (("audience", "--audience"), ("tone", "--tone"), ("guidance", "--guidance")):
        v = clean_text(name, getattr(spec, name))
        if v is not None:
            argv.append(f"{flag}={v}")
    argv += _visual_strategy(spec.visual_strategy)
    argv.append("--draft-provider=none")
    return argv


def draft_help_args() -> list[str]:
    """``ytagent draft --help``: its options (read-only; nothing is run). Used to tell whether
    the engine has ``--visual-strategy`` (D-139)."""
    return [EngineOp.DRAFT.value, "--help"]


def draft_args(
    root: Path,
    *,
    provider: str,
    model: str | None,
    from_stage: str,
    visual_strategy: str | None = None,
    replace_edits: bool = False,
) -> list[str]:
    """``ytagent draft``. ``replace_edits`` is the one confirmed exception to "no replace
    flags" (owner decision, 2026-12-31): regenerating the outline and script from the
    author's source notes (engine D-141) over a person's outline or script, only from the
    outline stage and only after the person confirmed which files are replaced."""
    if replace_edits is not False and replace_edits is not True:
        raise ArgumentError("replace_edits must be a boolean")
    if replace_edits and from_stage != "outline":
        raise ArgumentError("replacing edits is allowed only when drafting from the outline")
    if provider not in PROVIDERS:
        raise ArgumentError("provider must be ollama or fixture")
    if from_stage not in FROM_STAGES:
        raise ArgumentError("from_stage must be outline, script or storyboard")
    argv = [EngineOp.DRAFT.value, _root(root), f"--provider={provider}"]
    if provider == "ollama":
        if model is None:
            raise ArgumentError("model is required for the ollama provider")
        argv.append(f"--model={check_model(model)}")
    argv.append(f"--from-stage={from_stage}")
    argv += _visual_strategy(visual_strategy)
    if replace_edits:
        argv.append(REPLACE_EDITS)
    return argv


# The confirmed exception (see draft_args): allowed in a draft argv from the outline stage only.
REPLACE_EDITS = "--replace-edits"


def production_status_args(root: Path) -> list[str]:
    return [EngineOp.PRODUCTION_STATUS.value, _root(root), "--json"]


def draft_check_args(root: Path) -> list[str]:
    return [EngineOp.DRAFT_CHECK.value, _root(root), "--json"]


def draft_approve_args(
    root: Path,
    *,
    reviewer: str,
    comment: str | None = None,
    expect_revision: str | None = None,
) -> list[str]:
    """G1 approval. ``--reviewer`` is always explicit: the engine would otherwise fall back to
    ``$YTA_REVIEWER`` or the OS user name.

    With ``expect_revision`` (engines that report a draft ``revision``), the engine itself
    refuses the approval unless its locked snapshot is still at that revision, and answers
    in JSON."""
    name = clean_text("reviewer", reviewer, required=True) or ""
    if any(ch in name for ch in "\r\n\t"):
        raise ArgumentError("reviewer must be a single line")
    argv = [EngineOp.DRAFT_APPROVE.value, _root(root), f"--reviewer={name}"]
    note = clean_text("comment", comment)
    if note is not None:
        argv.append(f"--comment={note}")
    if expect_revision is not None:
        if not re.fullmatch(r"[0-9a-f]{64}", expect_revision):
            raise ArgumentError("expect_revision must be a 64-character hex revision")
        argv += [f"--expect-revision={expect_revision}", "--json"]
    return argv


REVISION_RE = re.compile(r"[0-9a-f]{64}")


def draft_edit_args(root: Path, *, expect_revision: str, dry_run: bool = False) -> list[str]:
    """Human edit of outline.json/script.json (engine D-117). The JSON patch goes on stdin,
    never on the command line; the engine refuses unless the draft is at ``expect_revision``."""
    if not isinstance(expect_revision, str) or not REVISION_RE.fullmatch(expect_revision):
        raise ArgumentError("expect_revision must be a 64-character hex revision")
    argv = [EngineOp.DRAFT_EDIT.value, _root(root), f"--expect-revision={expect_revision}"]
    argv.append("--json")
    if dry_run:
        argv.append("--dry-run")
    return argv


# ---------------------------------------------------------------------- research (M3)

CLAIM_ID_RE = re.compile(r"^clm-[a-z0-9-]{3,40}$")
_LABEL = r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?"
HOST_RE = re.compile(rf"^(?=.{{1,253}}$){_LABEL}(?:\.{_LABEL})+$")
SEARCH_PROVIDERS = ("wikipedia", "fixture")
RESEARCH_LANGUAGES = ("vi", "en")
COLLECT_LIMITS = {"max_queries": (0, 50), "max_results_per_query": (0, 20), "max_pages": (0, 100)}
MAX_URL = 2000


def _revision(value: str) -> str:
    if not isinstance(value, str) or not REVISION_RE.fullmatch(value):
        raise ArgumentError("expect_revision must be a 64-character hex revision")
    return f"--expect-revision={value}"


def check_host(host: str) -> str:
    """A DNS host name (not an IP literal, not a single label such as localhost)."""
    import ipaddress

    if not isinstance(host, str) or not HOST_RE.fullmatch(host):
        raise ArgumentError(f"not a host name: {host!r}")
    try:
        ipaddress.ip_address(host)
    except ValueError:
        return host
    raise ArgumentError(f"IP addresses are not accepted as research hosts: {host!r}")


def url_host(url: str) -> str:
    """The host of an https URL accepted for research-add-url (validated, lower-case)."""
    from urllib.parse import urlsplit

    if (
        not isinstance(url, str)
        or len(url) > MAX_URL
        or _CONTROL_RE.search(url)
        or any(ch.isspace() for ch in url)
    ):
        raise ArgumentError("the URL is too long or contains spaces or control characters")
    parts = urlsplit(url)
    if parts.scheme != "https" or not parts.hostname or parts.username or parts.password:
        raise ArgumentError("only https URLs without credentials are accepted")
    return check_host(parts.hostname.lower())


def research_check_args(root: Path) -> list[str]:
    return [EngineOp.RESEARCH_CHECK.value, _root(root), "--json"]


def research_plan_args(root: Path, *, expect_revision: str) -> list[str]:
    """The claim inventory, without an LLM (``--claim-provider=none``) and without network."""
    return [
        EngineOp.RESEARCH_PLAN.value,
        _root(root),
        "--claim-provider=none",
        _revision(expect_revision),
        "--json",
    ]


def research_collect_args(
    root: Path,
    *,
    expect_revision: str,
    search_provider: str,
    languages: list[str],
    claim_ids: list[str],
    max_queries: int,
    max_results_per_query: int,
    max_pages: int,
    allow_hosts: list[str] | None = None,
    dry_run: bool = False,
) -> list[str]:
    """Search and fetch (engine D-118). Live network use needs one --allow-host per host the
    reviewer confirmed; the engine refuses every other host, on requests and redirects."""
    if search_provider not in SEARCH_PROVIDERS:
        raise ArgumentError("search provider must be wikipedia or fixture")
    langs = list(dict.fromkeys(languages))
    if not langs or any(x not in RESEARCH_LANGUAGES for x in langs):
        raise ArgumentError("languages must be vi and/or en")
    argv = [
        EngineOp.RESEARCH_COLLECT.value,
        _root(root),
        f"--search-provider={search_provider}",
        "--fetch=auto",
    ]
    if len(langs) == 1:  # both is the engine's default (--languages takes several values)
        argv.append(f"--languages={langs[0]}")
    for cid in dict.fromkeys(claim_ids):
        if not isinstance(cid, str) or not CLAIM_ID_RE.fullmatch(cid):
            raise ArgumentError(f"not a claim id: {cid!r}")
        argv.append(f"--claim={cid}")
    for name, value in (
        ("max_queries", max_queries),
        ("max_results_per_query", max_results_per_query),
        ("max_pages", max_pages),
    ):
        lo, hi = COLLECT_LIMITS[name]
        if isinstance(value, bool) or not isinstance(value, int) or not lo <= value <= hi:
            raise ArgumentError(f"{name} must be an integer {lo}-{hi}")
        argv.append(f"--{name.replace('_', '-')}={value}")
    for host in dict.fromkeys(allow_hosts or []):
        argv.append(f"--allow-host={check_host(host)}")
    argv += [_revision(expect_revision), "--json"]
    if dry_run:
        argv.append("--dry-run")
    return argv


def research_add_url_args(
    root: Path,
    *,
    expect_revision: str,
    url: str,
    claim_ids: list[str],
    fetch: str,
    allow_host: str | None = None,
) -> list[str]:
    """Add a researcher-chosen URL: queue it (no network) or fetch it now, confined to the
    URL's own host, which the reviewer confirmed."""
    host = url_host(url)
    if fetch not in ("queue", "live", "fixture"):
        raise ArgumentError("fetch must be queue or live")
    argv = [EngineOp.RESEARCH_ADD_URL.value, _root(root), f"--url={url}", f"--fetch={fetch}"]
    for cid in dict.fromkeys(claim_ids):
        if not isinstance(cid, str) or not CLAIM_ID_RE.fullmatch(cid):
            raise ArgumentError(f"not a claim id: {cid!r}")
        argv.append(f"--claim={cid}")
    if fetch == "live":
        if allow_host != host:
            raise ArgumentError("a live fetch must confirm exactly the URL's host")
        argv.append(f"--allow-host={host}")
    argv += [_revision(expect_revision), "--json"]
    return argv


def research_edit_args(root: Path, *, expect_revision: str, dry_run: bool = False) -> list[str]:
    """Claims, evidence, translations, decisions, completeness, rechecks and attestations as one
    publication (engine D-119/D-120); the JSON patch goes on stdin."""
    argv = [EngineOp.RESEARCH_EDIT.value, _root(root), _revision(expect_revision), "--json"]
    if dry_run:
        argv.append("--dry-run")
    return argv


DOC_ID_RE = re.compile(r"^doc-[0-9a-f]{16}$")
SEGMENT_ID_RE = re.compile(r"^seg-[0-9a-f]{16}$")
# Engine limits (D-120): research-add-document provenance fields.
DOCUMENT_FIELDS = {
    "title": (1, 300, True),
    "language": (2, 20, True),
    "citation": (1, 2000, True),
    "imported_by": (1, 200, True),
    "edition": (1, 200, False),
    "declared_url": (9, MAX_URL, False),
    "original_published_at": (1, 100, False),
    "license": (1, 200, False),
    "note": (1, 4000, False),
}


def research_add_document_args(
    root: Path, *, expect_revision: str, new_version_of: str | None = None, **fields: str | None
) -> list[str]:
    """Import an offline document (engine D-120): provenance as separate argv elements, the
    text on stdin. No network: a declared URL is stored as data and never fetched."""
    unknown = set(fields) - set(DOCUMENT_FIELDS)
    if unknown:
        raise ArgumentError(f"unknown document fields: {sorted(unknown)}")
    argv = [EngineOp.RESEARCH_ADD_DOCUMENT.value, _root(root)]
    for name, (lo, hi, required) in DOCUMENT_FIELDS.items():
        value = fields.get(name)
        if value is None or value == "":
            if required:
                raise ArgumentError(f"{name} is required")
            continue
        if not isinstance(value, str) or _CONTROL_RE.search(value) or not lo <= len(value) <= hi:
            raise ArgumentError(f"{name} must be {lo}-{hi} characters without control characters")
        if name == "declared_url":
            url_host(value)
        argv.append(f"--{name.replace('_', '-')}={value}")
    if new_version_of is not None:
        if not isinstance(new_version_of, str) or not DOC_ID_RE.fullmatch(new_version_of):
            raise ArgumentError("new_version_of must be a doc- source id")
        argv.append(f"--new-version-of={new_version_of}")
    argv += [_revision(expect_revision), "--json"]
    return argv


def narration_attest_args(
    root: Path, *, expect_revision: str, reviewer: str, statement: str, segment_ids: list[str]
) -> list[str]:
    """Attest rewritten fixture-derived sentences (engine D-120); the engine decides."""
    ids = list(dict.fromkeys(segment_ids))
    if not ids or len(ids) > 500:
        raise ArgumentError("give 1-500 segments")
    argv = [EngineOp.NARRATION_ATTEST.value, _root(root)]
    for sid in ids:
        if not isinstance(sid, str) or not SEGMENT_ID_RE.fullmatch(sid):
            raise ArgumentError(f"not a segment id: {sid!r}")
        argv.append(f"--segment={sid}")
    who = clean_text("reviewer", reviewer, required=True)
    if (
        not isinstance(statement, str)
        or _CONTROL_RE.search(statement)
        or not 1 <= len(statement.strip()) <= 4000
    ):
        raise ArgumentError("statement must be 1-4000 characters without control characters")
    argv += [
        f"--reviewer={who}",
        f"--statement={statement.strip()}",
        _revision(expect_revision),
        "--json",
    ]
    return argv


def narration_provenance_init_args(root: Path, *, expect_revision: str) -> list[str]:
    return [
        EngineOp.NARRATION_PROVENANCE_INIT.value,
        _root(root),
        _revision(expect_revision),
        "--json",
    ]


def research_approve_args(
    root: Path, *, expect_revision: str, reviewer: str, comment: str | None = None
) -> list[str]:
    """G2: a named reviewer's attestation of the exact research state they validated
    (``expect_revision``). The engine refuses unless that state is current and approvable,
    and G1 is current; ``real_person`` on the reviewer is the engine's to judge."""
    who = clean_text("reviewer", reviewer, required=True) or ""
    if any(ch in who for ch in "\r\n\t"):
        raise ArgumentError("reviewer must be a single line")
    argv = [EngineOp.RESEARCH_APPROVE.value, _root(root), f"--reviewer={who}"]
    note = clean_text("comment", comment)
    if note is not None:
        argv.append(f"--comment={note}")
    return [*argv, _revision(expect_revision), "--json"]


def research_apply_args(root: Path, *, expect_revision: str) -> list[str]:
    """Write the approved claim IDs to the draft's scenes (only ``claim_ids`` change)."""
    return [EngineOp.RESEARCH_APPLY.value, _root(root), _revision(expect_revision), "--json"]


def research_export_args(root: Path, *, expect_revision: str) -> list[str]:
    """Write sources.md, the citation plan and the report. Never ``--replace-output``: a
    hand-edited export is refused by the engine and left for the CLI."""
    return [EngineOp.RESEARCH_EXPORT.value, _root(root), _revision(expect_revision), "--json"]


def _single_line(name: str, value: str) -> str:
    if any(ch in value for ch in "\r\n\t"):
        raise ArgumentError(f"{name} must be a single line")
    return value


def research_waive_args(
    root: Path, *, expect_revision: str, reviewer: str, reason: str, acknowledgement: str
) -> list[str]:
    """G2 without verified research (engine D-133): a named reviewer's recorded waiver, at
    the revision they looked at. The reason's quality (at least 40 characters and 6 words,
    not a placeholder) and the exact acknowledgement are the engine's to judge."""
    who = _single_line("reviewer", clean_text("reviewer", reviewer, required=True) or "")
    why = clean_text("reason", reason, required=True) or ""
    ack = _single_line(
        "acknowledgement", clean_text("acknowledgement", acknowledgement, required=True) or ""
    )
    return [
        EngineOp.RESEARCH_WAIVE.value, _root(root), f"--reviewer={who}", f"--reason={why}",
        f"--acknowledge={ack}", _revision(expect_revision), "--json",
    ]  # fmt: skip


def research_bypass_args(root: Path, *, expect_revision: str, reviewer: str) -> list[str]:
    """A one-click research bypass (engine D-134): the D-133 waiver with only the reviewer's
    name, no reason and no acknowledgement (the engine refuses either with ``--bypass``)."""
    who = _single_line("reviewer", clean_text("reviewer", reviewer, required=True) or "")
    return [
        EngineOp.RESEARCH_WAIVE.value, _root(root), f"--reviewer={who}", "--bypass",
        _revision(expect_revision), "--json",
    ]  # fmt: skip


def research_waive_revoke_args(
    root: Path, *, expect_revision: str, reviewer: str, reason: str | None = None
) -> list[str]:
    """Revoke the research waiver (engine D-133): G2 needs verified research again. Never
    with ``--acknowledge`` (the engine refuses it with ``--revoke``)."""
    who = _single_line("reviewer", clean_text("reviewer", reviewer, required=True) or "")
    argv = [EngineOp.RESEARCH_WAIVE.value, _root(root), f"--reviewer={who}", "--revoke"]
    why = clean_text("reason", reason)
    if why is not None:
        argv.append(f"--reason={why}")
    return [*argv, _revision(expect_revision), "--json"]


# ---------------------------------------------------------------------- visuals (M4, D-122)

# Scene IDs are the draft's (``scene-001`` from drafting; any non-empty ID in a hand-edited
# storyboard): accepted when they are a safe single token.
SCENE_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$")
# Engine candidate IDs: ``<scene>-cm|gen|imp|slide-<10 hex>`` (search, generated, imported,
# and text slides, engine D-140).
CANDIDATE_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}-(?:cm|gen|imp|slide)-[0-9a-f]{10}$")
ASSET_ID_RE = re.compile(r"^img-[0-9a-f]{16}$")
VISUALS_SEARCH_PROVIDERS = ("wikimedia", "fixture")
IMPORT_KINDS = ("archival", "document", "chart", "generated")
MAX_CANDIDATES_PER_SCENE = (1, 20)
# Engine limits (visuals_import, D-122) and this UI's own bounds for one argv element.
IMPORT_FIELDS = {
    "title": (1, 200, True),
    "provenance": (10, 2000, True),
    "source_url": (9, MAX_URL, False),
    "creator": (1, 300, False),
    "license_name": (1, 200, False),
    "license_url": (9, MAX_URL, False),
    "attribution": (1, 1000, False),
}


def _scene_ids(scene_ids: list[str]) -> list[str]:
    out = []
    for sid in dict.fromkeys(scene_ids):
        if not isinstance(sid, str) or not SCENE_ID_RE.fullmatch(sid):
            raise ArgumentError(f"not a scene id: {sid!r}")
        out.append(sid)
    if len(out) > 500:
        raise ArgumentError("too many scenes")
    return out


def visuals_state_args(root: Path) -> list[str]:
    """The engine's read-only visuals snapshot (D-122): writes nothing, recovers nothing."""
    return [EngineOp.VISUALS_STATE.value, _root(root), "--json"]


def visuals_plan_args(root: Path, *, expect_revision: str) -> list[str]:
    """One planned visual per scene. Never ``--replace-plan``: a hand-edited plan is kept."""
    return [EngineOp.VISUALS_PLAN.value, _root(root), _revision(expect_revision), "--json"]


def visuals_acquire_args(
    root: Path,
    *,
    expect_revision: str,
    search_provider: str,
    scene_ids: list[str],
    max_candidates_per_scene: int,
    dry_run: bool = False,
    expect_preview: str | None = None,
    allow_hosts: list[str] | None = None,
) -> list[str]:
    """Image search only (``--image-provider=none``: never generation, never paid), never
    ``--force``. A real run is bound to the preview the reviewer confirmed: the engine
    recomputes it and refuses (``preview_mismatch``) unless its hash and the hosts match."""
    if search_provider not in VISUALS_SEARCH_PROVIDERS:
        raise ArgumentError("search provider must be wikimedia or fixture")
    lo, hi = MAX_CANDIDATES_PER_SCENE
    n = max_candidates_per_scene
    if isinstance(n, bool) or not isinstance(n, int) or not lo <= n <= hi:
        raise ArgumentError(f"max_candidates_per_scene must be an integer {lo}-{hi}")
    argv = [
        EngineOp.VISUALS_ACQUIRE.value,
        _root(root),
        f"--search-provider={search_provider}",
        "--image-provider=none",
    ]
    argv += [f"--scene={sid}" for sid in _scene_ids(scene_ids)]
    argv.append(f"--max-candidates-per-scene={n}")
    if dry_run:
        if expect_preview is not None or allow_hosts:
            raise ArgumentError("a dry run takes no preview binding")
        return [*argv, "--dry-run", _revision(expect_revision), "--json"]
    if not isinstance(expect_preview, str) or not REVISION_RE.fullmatch(expect_preview):
        raise ArgumentError("expect_preview must be the 64-character preview hash")
    hosts = list(dict.fromkeys(allow_hosts or []))
    if not hosts:
        raise ArgumentError("a run needs the confirmed hosts")
    argv.append(f"--expect-preview={expect_preview}")
    argv += [f"--allow-host={check_host(h)}" for h in hosts]
    return [*argv, _revision(expect_revision), "--json"]


def visuals_import_args(root: Path, *, expect_revision: str, scene_id: str, kind: str,
                        **fields: str | None) -> list[str]:  # fmt: skip
    """Add an image the reviewer owns or has cleared. The bytes go on stdin (``--stdin``),
    never a path; provenance travels as separate argv elements."""
    if not isinstance(scene_id, str) or not SCENE_ID_RE.fullmatch(scene_id):
        raise ArgumentError("not a scene id")
    if kind not in IMPORT_KINDS:
        raise ArgumentError(f"kind must be one of {', '.join(IMPORT_KINDS)}")
    unknown = set(fields) - set(IMPORT_FIELDS)
    if unknown:
        raise ArgumentError(f"unknown import fields: {sorted(unknown)}")
    argv = [
        EngineOp.VISUALS_IMPORT.value,
        _root(root),
        f"--scene={scene_id}",
        "--stdin",
        f"--kind={kind}",
    ]
    for name, (lo, hi, required) in IMPORT_FIELDS.items():
        value = fields.get(name)
        if value is None or value == "":
            if required:
                raise ArgumentError(f"{name} is required")
            continue
        if (
            not isinstance(value, str)
            or _CONTROL_RE.search(value)
            or any(ch in value for ch in "\r\n\t")
            or not lo <= len(value) <= hi
        ):
            raise ArgumentError(f"{name} must be {lo}-{hi} characters on one line")
        if name in ("source_url", "license_url"):
            url_host(value)
        argv.append(f"--{name.replace('_', '-')}={value}")
    return [*argv, _revision(expect_revision), "--json"]


def visuals_edit_args(root: Path, *, expect_revision: str, dry_run: bool = False) -> list[str]:
    """Shots, rights clearances, revocations and plan narrowing as one publication (engine
    D-123); the JSON patch goes on stdin. ``--dry-run`` is read-only in the engine."""
    argv = [EngineOp.VISUALS_EDIT.value, _root(root), _revision(expect_revision), "--json"]
    if dry_run:
        argv.append("--dry-run")
    return argv


# Engine D-140: the built-in slide renderer. The UI only ever passes this name.
SLIDE_RENDERERS = ("basic",)


def visuals_slide_args(
    root: Path,
    *,
    scene_id: str,
    provider: str,
    model: str | None,
    expect_revision: str,
    renderer: str = "basic",
) -> list[str]:
    """The model's first draft of a scene's text slide (engine D-140): a heading and bullets
    from the scene's narration, drawn by the engine and added as a candidate. Nothing is
    selected; a person reviews or edits it through ``visuals-edit``."""
    if not isinstance(scene_id, str) or not SCENE_ID_RE.fullmatch(scene_id):
        raise ArgumentError("not a scene id")
    if provider not in PROVIDERS:
        raise ArgumentError("provider must be ollama or fixture")
    if renderer not in SLIDE_RENDERERS:
        raise ArgumentError("unknown slide renderer")
    argv = [
        EngineOp.VISUALS_SLIDE.value,
        _root(root),
        f"--scene={scene_id}",
        f"--provider={provider}",
    ]
    if provider == "ollama":
        if not model:
            raise ArgumentError("model is required for the ollama provider")
        argv.append(f"--model={check_model(model)}")
    argv.append(f"--renderer={renderer}")
    return [*argv, _revision(expect_revision), "--json"]


def visuals_remove_args(root: Path, *, expect_revision: str, candidate_id: str) -> list[str]:
    """Remove one of the reviewer's own imports that nothing uses (engine D-130). The engine
    refuses a search or generated image and an image still chosen, cleared or shown."""
    if not isinstance(candidate_id, str) or not CANDIDATE_ID_RE.fullmatch(candidate_id):
        raise ArgumentError("not a candidate id")
    return [
        EngineOp.VISUALS_REMOVE.value,
        _root(root),
        f"--candidate={candidate_id}",
        _revision(expect_revision),
        "--json",
    ]


def input_edit_args(root: Path, *, expect_revision: str, dry_run: bool = False) -> list[str]:
    """Edit the project brief (engine D-136). The fields go on stdin as JSON, never on the
    command line; the engine refuses unless the draft is at ``expect_revision``."""
    if not isinstance(expect_revision, str) or not REVISION_RE.fullmatch(expect_revision):
        raise ArgumentError("expect_revision must be a 64-character hex revision")
    argv = [EngineOp.INPUT_EDIT.value, _root(root), f"--expect-revision={expect_revision}"]
    argv.append("--json")
    if dry_run:
        argv.append("--dry-run")
    return argv


# Engine D-141: what an imported text becomes, and the engine's own size limits.
IMPORT_MODES = ("script", "notes")
MAX_IMPORT_BYTES = 256 * 1024  # UTF-8 Markdown on stdin
MAX_NOTES_CHARS = 30_000


def draft_import_args(
    root: Path, *, mode: str, expect_revision: str, dry_run: bool = False
) -> list[str]:
    """Import an author's Markdown as the draft (``script``) or as source notes (``notes``),
    engine D-141. The text goes on stdin, never on the command line; the engine refuses
    unless the draft is at ``expect_revision``."""
    if mode not in IMPORT_MODES:
        raise ArgumentError("mode must be script or notes")
    argv = [
        EngineOp.DRAFT_IMPORT.value,
        _root(root),
        f"--as={mode}",
        _revision(expect_revision),
        "--json",
    ]
    if dry_run:
        argv.append("--dry-run")
    return argv


def draft_import_template_args() -> list[str]:
    """``draft-import --template``: the blank template (read-only; no project)."""
    return [EngineOp.DRAFT_IMPORT.value, "--template"]


def project_delete_args(root: Path, *, confirm_name: str) -> list[str]:
    """Move the project folder to the Trash (engine D-135). The engine checks again that the
    name is the folder's own and refuses while any of its writers holds the project."""
    check_slug(confirm_name)
    if root.name != confirm_name:
        raise ArgumentError("the confirmation is not this project's folder name")
    return [
        EngineOp.PROJECT_DELETE.value,
        _root(root),
        f"--confirm-name={confirm_name}",
        "--json",
    ]


def visuals_apply_args(root: Path, *, expect_revision: str, reviewer: str) -> list[str]:
    """Apply the selection to the draft (a human action). Never ``--replace-shots`` or
    ``--replace-assets``: hand-edited shots and assets are refused, never overwritten."""
    who = clean_text("reviewer", reviewer, required=True)
    return [
        EngineOp.VISUALS_APPLY.value,
        _root(root),
        f"--reviewer={who}",
        _revision(expect_revision),
        "--json",
    ]


# ---------------------------------------------------------------------- narration (M5, D-125)

TTS_PROVIDERS = ("local", "fixture")
VOICE_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$")
# narration-settings options: name -> (flag, kind, low, high). Ranges are the engine's
# (NarrationSettings and the providers' speed range); the engine validates them again.
NARRATION_SETTING_FLAGS = {
    "speed": ("--speed", float, 0.5, 2.0),
    "pause_sentence_ms": ("--pause-sentence-ms", int, 0, 3000),
    "pause_paragraph_ms": ("--pause-paragraph-ms", int, 0, 5000),
    "pause_comma_ms": ("--pause-comma-ms", int, 0, 3000),
    "pause_semicolon_ms": ("--pause-semicolon-ms", int, 0, 3000),
    "target_lufs": ("--loudness", float, -40.0, -5.0),
}
MAX_NARRATE_SCENES = 200


def _voices_dir(voices_dir: Path | None) -> list[str]:
    """``--voices-dir`` from backend configuration only, never from a request."""
    if voices_dir is None:
        return []
    if not isinstance(voices_dir, Path) or not voices_dir.is_absolute():
        raise ArgumentError("the voices directory must be an absolute path")
    return [f"--voices-dir={voices_dir}"]


def narration_state_args(root: Path, *, voices_dir: Path | None = None) -> list[str]:
    """The engine's read-only narration snapshot (D-125): writes nothing, takes no lock."""
    return [EngineOp.NARRATION_STATE.value, _root(root), *_voices_dir(voices_dir), "--json"]


def voices_args(
    provider: str, *, root: Path | None = None, voices_dir: Path | None = None
) -> list[str]:
    """The provider's fixed voice catalogue; downloads nothing, loads no model."""
    if provider not in TTS_PROVIDERS:
        raise ArgumentError("provider must be local or fixture")
    argv = [EngineOp.VOICES.value, f"--provider={provider}", *_voices_dir(voices_dir), "--json"]
    if root is not None:
        argv.insert(2, _root(root))
    return argv


def narration_settings_args(
    root: Path,
    changes: dict[str, object],
    *,
    expect_revision: str,
    voices_dir: Path | None = None,
) -> list[str]:
    """``narration-settings``: the project's voice, speed, pauses and loudness (decision 4).
    Provider ``local`` or ``fixture``; a voice id from the catalogue or ``default``."""
    if not changes:
        raise ArgumentError("no narration setting to change")
    argv = [EngineOp.NARRATION_SETTINGS.value, _root(root)]
    argv += _setting_flags(changes, allowed=PREVIEW_OVERRIDE_FLAGS)
    return [*argv, *_voices_dir(voices_dir), _revision(expect_revision), "--json"]


def narrate_args(
    root: Path,
    *,
    expect_revision: str,
    scene_ids: list[str] | tuple[str, ...] = (),
    dry_run: bool = False,
    voices_dir: Path | None = None,
) -> list[str]:
    """``narrate --project-root`` (project mode, D-125): the approved draft's narration
    source with the project's settings. ``--scene`` regenerates those scenes (every other
    stale scene is narrated too). Never ``--force``, ``--replace-modified``,
    ``--replace-output``, ``--audio-dir``, ``--work-dir`` or ``--storyboard`` (decision 6)."""
    ids = list(dict.fromkeys(scene_ids))
    if len(ids) > MAX_NARRATE_SCENES:
        raise ArgumentError(f"at most {MAX_NARRATE_SCENES} scenes")
    for sid in ids:
        if not isinstance(sid, str) or not SCENE_ID_RE.fullmatch(sid):
            raise ArgumentError("not a scene id")
    argv = [EngineOp.NARRATE.value, _root(root), _revision(expect_revision), "--json"]
    argv += [f"--scene={sid}" for sid in ids]
    if dry_run:
        argv.append("--dry-run")
    return [*argv, *_voices_dir(voices_dir)]


# ---------------------------------------------------------------------- narration N2 (M5, D-126)

PREVIEW_OVERRIDE_FLAGS = {"provider": "--provider", "voice": "--voice", **{
    k: v[0] for k, v in NARRATION_SETTING_FLAGS.items()}}  # fmt: skip
# voice-clearance limits (agents/voice_clearance.py): the engine checks them again.
MAX_CLEARANCE_EVIDENCE = 20
CLEARANCE_TEXT_LIMITS = {"reviewer": 200, "evidence": 2000, "rationale": 4000,
                         "acknowledgement": 500, "reason": 4000, "comment": 4000}  # fmt: skip
_ISO_UTC = re.compile(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,6})?)?(Z|[+-]\d{2}:\d{2})$")


def _setting_flags(changes: dict[str, object], *, allowed: dict[str, str]) -> list[str]:
    """``--provider``, ``--voice`` and the numeric settings, validated as for
    ``narration-settings`` (the engine validates them again)."""
    out = []
    for name, value in changes.items():
        if name not in allowed:
            raise ArgumentError(f"unknown narration setting: {name}")
        if name == "provider":
            if value not in TTS_PROVIDERS:
                raise ArgumentError("provider must be local or fixture")
            out.append(f"--provider={value}")
        elif name == "voice":
            if not isinstance(value, str) or not VOICE_ID_RE.fullmatch(value):
                raise ArgumentError("voice must be a voice id or 'default'")
            out.append(f"--voice={value}")
        else:
            flag, kind, lo, hi = NARRATION_SETTING_FLAGS[name]
            if isinstance(value, bool) or not isinstance(value, (int, float)):
                raise ArgumentError(f"{name} must be a number")
            if kind is int and (not isinstance(value, int) and not float(value).is_integer()):
                raise ArgumentError(f"{name} must be a whole number")
            num = kind(value)
            if not lo <= num <= hi:
                raise ArgumentError(f"{name} must be between {lo:g} and {hi:g}")
            out.append(f"{flag}={num}")
    return out


def narrate_preview_args(
    root: Path,
    *,
    scene_id: str,
    expect_revision: str,
    overrides: dict[str, object] | None = None,
    voices_dir: Path | None = None,
) -> list[str]:
    """``narrate-preview`` (D-126): one scene into the preview cache; publishes nothing.
    Overrides apply to this preview only and are never saved."""
    if not isinstance(scene_id, str) or not SCENE_ID_RE.fullmatch(scene_id):
        raise ArgumentError("not a scene id")
    flags = _setting_flags(overrides or {}, allowed=PREVIEW_OVERRIDE_FLAGS)
    return [
        EngineOp.NARRATE_PREVIEW.value, _root(root), f"--scene={scene_id}",
        _revision(expect_revision), *flags, *_voices_dir(voices_dir), "--json",
    ]  # fmt: skip


def _clearance_text(name: str, value: object, *, multiline: bool = False) -> str:
    if not isinstance(value, str) or not value.strip():
        raise ArgumentError(f"{name} is required")
    value = value.strip()
    bad = _CONTROL_RE if multiline else re.compile(r"[\x00-\x1f\x7f]")
    if bad.search(value):
        raise ArgumentError(f"{name} contains control characters")
    if len(value) > CLEARANCE_TEXT_LIMITS[name]:
        raise ArgumentError(f"{name} is longer than {CLEARANCE_TEXT_LIMITS[name]} characters")
    return value


def voice_clearance_set_args(
    root: Path,
    *,
    expect_revision: str,
    reviewer: str,
    expected_weights_sha256: str,
    evidence: list[str],
    rationale: str,
    acknowledgement: str,
    expires_at: str | None = None,
    voices_dir: Path | None = None,
) -> list[str]:
    """``voice-clearance set`` (D-126): clears the voice the project's settings resolve to,
    bound to the weights the reviewer saw. Python fills the voice, decision and dates."""
    if not isinstance(expected_weights_sha256, str) or not REVISION_RE.fullmatch(
        expected_weights_sha256
    ):
        raise ArgumentError("expected_weights_sha256 must be 64 lowercase hex digits")
    if not isinstance(evidence, list) or not 1 <= len(evidence) <= MAX_CLEARANCE_EVIDENCE:
        raise ArgumentError(f"give 1 to {MAX_CLEARANCE_EVIDENCE} evidence items")
    argv = [
        EngineOp.VOICE_CLEARANCE.value, "set", _root(root), _revision(expect_revision),
        f"--reviewer={_clearance_text('reviewer', reviewer)}",
        f"--expected-weights-sha256={expected_weights_sha256}",
        *[f"--evidence={_clearance_text('evidence', e)}" for e in evidence],
        f"--rationale={_clearance_text('rationale', rationale, multiline=True)}",
        f"--acknowledgement={_clearance_text('acknowledgement', acknowledgement)}",
    ]  # fmt: skip
    if expires_at is not None:
        if not isinstance(expires_at, str) or not _ISO_UTC.fullmatch(expires_at):
            raise ArgumentError("expires_at must be an ISO 8601 time with a time zone")
        argv.append(f"--expires-at={expires_at}")
    return [*argv, *_voices_dir(voices_dir), "--json"]


def voice_clearance_revoke_args(
    root: Path, *, expect_revision: str, reviewer: str, reason: str,
    voices_dir: Path | None = None,
) -> list[str]:  # fmt: skip
    """``voice-clearance revoke`` (D-126): withdraws the clearance; never blocked by a
    damaged history or an unrecoverable journal."""
    return [
        EngineOp.VOICE_CLEARANCE.value, "revoke", _root(root), _revision(expect_revision),
        f"--reviewer={_clearance_text('reviewer', reviewer)}",
        f"--reason={_clearance_text('reason', reason, multiline=True)}",
        *_voices_dir(voices_dir), "--json",
    ]  # fmt: skip


# ---------------------------------------------------------------------- production (M6, P1)

PRODUCTION_MODES = ("preview", "release")
RUN_ID_RE = re.compile(r"^\d{8}T\d{6}Z-[0-9a-f]{8}$")  # the engine's run ids (state.run_id)
MAX_RENDER_WORKERS = 4  # the engine's --render-workers range is 1-4
# Every flag `resume` may ever receive from this UI (decision 1, Security). Checked again in
# assert_allowlisted: no provider, network, paid, quality or output flag can be built.
RESUME_FLAGS = frozenset({
    "--project-root", "--through", "--mode", "--chapters", "--json", "--expect-revision",
    "--dry-run", "--render-workers", "--max-work-disk-gb", "--voices-dir",
})  # fmt: skip


def _mode(mode: str) -> str:
    if mode not in PRODUCTION_MODES:
        raise ArgumentError("mode must be preview or release")
    return f"--mode={mode}"


def production_state_args(root: Path) -> list[str]:
    """The engine's read-only production snapshot (P1): no lock, no recovery, no write."""
    return [EngineOp.PRODUCTION_STATE.value, _root(root), "--json"]


def production_check_args(root: Path, *, mode: str) -> list[str]:
    """The engine's read-only QA report for ``mode`` (exit 16 while it has blockers)."""
    return [EngineOp.PRODUCTION_CHECK.value, _root(root), _mode(mode), "--json"]


def production_metrics_args(root: Path, *, run_id: str | None = None) -> list[str]:
    """The engine's recorded run metrics (read-only); one run with ``run_id``."""
    argv = [EngineOp.PRODUCTION_METRICS.value, _root(root), "--json"]
    if run_id is not None:
        if not isinstance(run_id, str) or not RUN_ID_RE.fullmatch(run_id):
            raise ArgumentError("not a run id")
        argv.append(f"--run={run_id}")
    return argv


def resume_args(  # noqa: PLR0913
    root: Path,
    *,
    mode: str,
    expect_revision: str,
    chapters: bool = False,
    dry_run: bool = False,
    render_workers: int = 1,
    max_work_disk_gb: float | None = None,
    voices_dir: Path | None = None,
) -> list[str]:
    """``resume --through package --mode M --expect-revision R --json`` (decision 1): the
    only way this UI builds video. Never standalone ``render``, never a partial ``--through``,
    never a provider, network, paid, quality or output flag: upstream stages only check and
    narration uses the project's settings (M5). ``--render-workers`` and
    ``--max-work-disk-gb`` come from backend configuration (decision 2); ``--chapters`` from
    the reviewer's checkbox (decision 8)."""
    if not isinstance(render_workers, int) or not 1 <= render_workers <= MAX_RENDER_WORKERS:
        raise ArgumentError(f"render workers must be 1-{MAX_RENDER_WORKERS}")
    argv = [
        EngineOp.RESUME.value, _root(root), "--through=package", _mode(mode),
        _revision(expect_revision), "--json", f"--render-workers={render_workers}",
    ]  # fmt: skip
    if max_work_disk_gb is not None:
        if not isinstance(max_work_disk_gb, int | float) or not 0 < max_work_disk_gb <= 10_000:
            raise ArgumentError("the work-disk budget must be a positive number of GB")
        argv.append(f"--max-work-disk-gb={float(max_work_disk_gb):g}")
    if chapters:
        argv.append("--chapters")
    if dry_run:
        argv.append("--dry-run")
    return [*argv, *_voices_dir(voices_dir)]


REVIEW_DECISIONS = ("approve", "reject")
# Every flag `production-review` may receive from this UI (engine P2, D-129).
REVIEW_FLAGS = frozenset({
    "--project-root", "--reviewer", "--decision", "--comment", "--confirm-checklist",
    "--expect-candidate", "--expect-revision", "--json",
})  # fmt: skip


def production_review_args(  # noqa: PLR0913
    root: Path,
    *,
    expect_revision: str,
    expect_candidate: str,
    reviewer: str,
    decision: str,
    comment: str | None = None,
    confirm_checklist: bool = False,
) -> list[str]:
    """``production-review --json --expect-revision R --expect-candidate C`` (engine P2,
    decision 4): G4 for exactly the candidate the reviewer watched, under the revision they
    loaded. Approving needs ``--confirm-checklist`` (every item of the engine's checklist)."""
    if decision not in REVIEW_DECISIONS:
        raise ArgumentError("decision must be approve or reject")
    if not isinstance(expect_candidate, str) or not REVISION_RE.fullmatch(expect_candidate):
        raise ArgumentError("expect_candidate must be 64 lowercase hex digits")
    if decision == "approve" and confirm_checklist is not True:
        raise ArgumentError("approving needs every checklist item confirmed")
    argv = [
        EngineOp.PRODUCTION_REVIEW.value, _root(root), _revision(expect_revision),
        f"--expect-candidate={expect_candidate}",
        f"--reviewer={_clearance_text('reviewer', reviewer)}", f"--decision={decision}",
    ]  # fmt: skip
    if comment is not None and comment.strip():
        argv.append(f"--comment={_clearance_text('comment', comment, multiline=True)}")
    if confirm_checklist:
        argv.append("--confirm-checklist")
    return [*argv, "--json"]


ALLOWED_SUBCOMMANDS = frozenset(op.value for op in EngineOp if op is not EngineOp.VERSION)
# The only positional engine arguments: a subcommand's action, directly after it.
ALLOWED_ACTIONS = {EngineOp.VOICE_CLEARANCE.value: ("set", "revoke")}
FORBIDDEN_FLAGS = (
    "--force",
    "--replace-edits",
    "--replace-output",
    "--replace-plan",
    "--replace-shots",
    "--replace-assets",
    "--allow-paid",
    "--max-spend-usd",
    "--max-generated",
    "--file",
    "--section",
    # narration (M5, decision 6): never from the browser
    "--replace-modified",
    "--storyboard",
    "--output",
    "--audio-dir",
    "--work-dir",
    "--reset",
)
# Flags whose value is fixed in this UI: no generation provider, ever; video is built only
# through to the package (M6 decision 1).
FIXED_VALUES = {"--image-provider": "none", "--through": "package"}
# Subcommands whose every flag must be in an explicit allowlist.
PROJECT_DELETE_FLAGS = frozenset({"--project-root", "--confirm-name", "--json"})
INPUT_EDIT_FLAGS = frozenset({"--project-root", "--expect-revision", "--json", "--dry-run"})
DRAFT_IMPORT_FLAGS = frozenset(
    {"--project-root", "--as", "--expect-revision", "--json", "--dry-run", "--template"}
)
FLAG_ALLOWLISTS = {
    EngineOp.DRAFT_IMPORT.value: DRAFT_IMPORT_FLAGS,
    EngineOp.INPUT_EDIT.value: INPUT_EDIT_FLAGS,
    EngineOp.PROJECT_DELETE.value: PROJECT_DELETE_FLAGS,
    EngineOp.RESUME.value: RESUME_FLAGS,
    EngineOp.PRODUCTION_REVIEW.value: REVIEW_FLAGS,
}


def assert_allowlisted(argv: list[str]) -> None:
    """Last line of defence before spawning: shape check of a built argv."""
    if argv in (["--version"], ["--help"]):
        return
    if not argv or argv[0] not in ALLOWED_SUBCOMMANDS:
        raise ArgumentError("subcommand not allowlisted")
    rest = argv[1:]
    if argv[0] in ALLOWED_ACTIONS:
        if not rest or rest[0] not in ALLOWED_ACTIONS[argv[0]]:
            raise ArgumentError(f"{argv[0]} needs one of {', '.join(ALLOWED_ACTIONS[argv[0]])}")
        rest = rest[1:]
    for a in rest:
        if not a.startswith("--"):
            raise ArgumentError("positional engine arguments are not allowed")
        flag, _, value = a.partition("=")
        if (
            a == REPLACE_EDITS
            and argv[0] == EngineOp.DRAFT.value
            and ("--from-stage=outline" in rest)
        ):
            continue  # the confirmed regeneration from source notes (see draft_args)
        if flag in FORBIDDEN_FLAGS:
            raise ArgumentError(f"{flag} is not allowed in this UI")
        if flag == "--as" and value not in IMPORT_MODES:
            raise ArgumentError("--as must be script or notes")
        if flag == "--visual-strategy" and value not in VISUAL_STRATEGIES:
            raise ArgumentError("--visual-strategy must be mixed or archival")
        if flag in FIXED_VALUES and value != FIXED_VALUES[flag]:
            raise ArgumentError(f"{flag} must be {FIXED_VALUES[flag]} in this UI")
        allowed = FLAG_ALLOWLISTS.get(argv[0])
        if allowed is not None and flag not in allowed:
            raise ArgumentError(f"{flag} is not allowed for {argv[0]} in this UI")
        if "\x00" in a:
            raise ArgumentError("NUL in argument")
