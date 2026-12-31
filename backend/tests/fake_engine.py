"""Stand-in for the engine CLI in unit tests (behaviour selected with FAKE_MODE).

Modes for ``draft``: ``ok`` (default), ``slow`` (prints a line every 0.05 s for ~20 s),
``fail`` (exit 10), ``gate`` (exit 16), ``stubborn`` (ignores SIGINT), ``secret``
(credential-looking output), ``tree_wait|tree_orphan|tree_ignore`` (launcher + child,
see spawn_tree.py), ``secret``
(prints a credential-looking line), ``bad_json`` (status/check print garbage).

``draft-approve`` mirrors the real engine (verified at d1325c4): exit 2 with the check's errors
when the draft is incomplete, "already approved" when review.json matches, otherwise it writes
review.json binding the reviewed files' hashes. Modes: ``approve_conflict`` (exit 9),
``approve_race`` (the outline changes just before the engine snapshots it), ``approve_slow``,
``approve_garbled`` (draft-check lists no artifacts, as a malformed or incomplete report).

``FAKE_REVISION=1`` emulates an engine with the draft revision of engine D-117 (PR B):
draft-check reports ``revision`` and draft-approve takes ``--expect-revision`` and ``--json``,
checking the revision on the same snapshot it approves (so ``approve_race`` is refused).

``input-edit`` (engine D-136, needs ``FAKE_REVISION=1``) edits the brief in input.json from a
JSON object on stdin, with the engine's order: validation (``invalid_input`` with per-field
``details``), the revision (``revision_mismatch``), then the write. Mode ``brief_conflict``
(exit 9 ``concurrency``). After an edit with a draft present, draft-check reports
``input_changed_since_draft`` until the next draft run.

``draft-edit`` (needs ``FAKE_REVISION=1``) mirrors the real engine's order and JSON errors
(verified at 573ebdd): patch validation (``invalid_patch``), revision (``revision_mismatch``),
downstream artifacts (``downstream_artifacts``), then the edit, published with regenerated
Markdown views. Modes: ``edit_conflict`` (exit 9 ``concurrency``), ``edit_race`` (the outline
changes before the revision check), ``edit_slow``. Every call is appended to
``edit-calls.jsonl`` as ``{"argv": [...], "stdin": "<patch>"}``.
"""

from __future__ import annotations

import hashlib
import json
import os
import shutil
import signal
import sys
import time
from pathlib import Path

FIXTURES = Path(__file__).parent / "fixtures" / "engine"
DRAFT_FILES = ("outline.json", "outline.md", "script.json", "script.md", "storyboard.draft.json")
REVIEWED = ("input.json", "outline.json", "script.json", "storyboard.draft.json", "assets.json")
MEANING = (
    "Approval means editorial acceptance of this draft. It is not factual verification, "
    "rights clearance, or permission to publish, and it does not start narration."
)


def _revision(root: Path) -> str:
    files = {n: _sha(root / n) for n in sorted({*REVIEWED, *DRAFT_FILES})}
    blob = json.dumps(
        {"files": files, "scheme": "m3-draft-revision-1"}, sort_keys=True, separators=(",", ":")
    )
    return hashlib.sha256(blob.encode()).hexdigest()


def _json_error(code: str, exit_code: int, message: str, **extra) -> int:
    err = {"code": code, "exit_code": exit_code, "message": message, **extra}
    print(json.dumps({"ok": False, "error": err}, ensure_ascii=False))
    return exit_code


DOWNSTREAM = ("research-plan.json", "research.json", "visuals.json", "storyboard.json")
OUTLINE_KEYS = {"title", "thesis_or_question", "sections"}
O_SECTION_KEYS = {"id", "heading", "purpose", "key_points", "claims_to_investigate"}
S_SECTION_KEYS = {"outline_section_id", "heading", "narration", "summary", "editorial_notes"}
VISUAL_KINDS = ("archival", "document", "chart")  # engine D-139
KIND_NOTE = "A real {kind}: credit and verify its source."


def _patch_problems(patch: object, outline: dict, script: dict) -> list[dict]:
    if not isinstance(patch, dict) or not patch or set(patch) - {"outline", "script", "storyboard"}:
        return [{"loc": "<root>", "msg": "invalid patch"}]
    out: list[dict] = []
    sb = patch.get("storyboard")
    if sb is not None:  # engine D-139: scene kinds
        scenes = sb.get("scenes") if isinstance(sb, dict) else None
        if not isinstance(scenes, list) or not scenes or set(sb) - {"scenes"}:
            out.append({"loc": "storyboard", "msg": "invalid storyboard patch"})
        else:
            for n, x in enumerate(scenes):
                if set(x) != {"id", "visual_kind"} or x["visual_kind"] not in VISUAL_KINDS:
                    out.append({"loc": f"storyboard.scenes.{n}", "msg": "invalid scene patch"})
    o, sc = patch.get("outline"), patch.get("script")
    if o is not None:
        if not isinstance(o, dict) or set(o) - OUTLINE_KEYS or not o:
            out.append({"loc": "outline", "msg": "invalid outline patch"})
        else:
            ids = {x["id"] for x in outline["sections"]}
            for n, x in enumerate(o.get("sections") or []):
                if set(x) - O_SECTION_KEYS or any(v is None for v in x.values()):
                    out.append({"loc": f"outline.sections.{n}", "msg": "invalid section patch"})
                elif x.get("id") not in ids:
                    out.append(
                        {"loc": f"outline.sections.{n}.id", "msg": f"no section {x.get('id')!r}"}
                    )
            if any(v is None for v in o.values()):
                out.append({"loc": "outline", "msg": "null is not allowed"})
    if sc is not None:
        ids = {x["outline_section_id"] for x in script["sections"]}
        for n, x in enumerate((sc or {}).get("sections") or []):
            if set(x) - S_SECTION_KEYS or any(v is None for v in x.values()):
                out.append({"loc": f"script.sections.{n}", "msg": "invalid section patch"})
            elif x.get("outline_section_id") not in ids:
                sid = x.get("outline_section_id")
                out.append(
                    {"loc": f"script.sections.{n}.outline_section_id", "msg": f"no section {sid!r}"}
                )
    return out


def _views(outline: dict, script: dict) -> tuple[str, str]:
    o = [f"# {outline['title']}", ""]
    for x in outline["sections"]:
        o += [f"## {x['heading']}", "", x.get("purpose") or "", ""]
    sc = [f"# {script['title']}", ""]
    for x in script["sections"]:
        sc += [f"## {x['heading']}", "", x["narration"], ""]
    return "\n".join(o), "\n".join(sc)


def _lineage(root: Path, *, edited: bool) -> None:
    """Narration lineage (engine D-120): a fixture draft's sentences are ``fixture``; a new
    sentence from an edit is ``fixture_derived`` unless it equals fixture text."""
    sys.path.insert(0, str(Path(__file__).parent))
    import fake_research_edit as E

    rec = json.loads((root / E.LINEAGE).read_text("utf-8")) if (root / E.LINEAGE).is_file() else {}
    fixture = {s["norm"] for s in rec.get("segments", []) if s["origin"] == "fixture"}
    E.write_lineage(
        root,
        lambda _sec, t: "fixture" if not edited or E._norm(t) in fixture else "fixture_derived",
    )


def _draft_edit(root: Path, o: dict, mode: str) -> int:
    if mode == "edit_slow":
        time.sleep(30)
    raw = sys.stdin.buffer.read()
    with open(root / "edit-calls.jsonl", "a", encoding="utf-8") as fh:
        fh.write(json.dumps({"argv": sys.argv[1:], "stdin": raw.decode("utf-8")}) + "\n")
    try:
        patch = json.loads(raw)
        outline = json.loads((root / "outline.json").read_text(encoding="utf-8"))
        script = json.loads((root / "script.json").read_text(encoding="utf-8"))
    except (ValueError, OSError) as exc:
        return _json_error("invalid_patch", 2, f"the patch is invalid: {exc}", details=[])
    problems = _patch_problems(patch, outline, script)
    if problems:
        msg = "the patch is invalid:\n" + "\n".join(f"  - {p['loc']}: {p['msg']}" for p in problems)
        return _json_error("invalid_patch", 2, msg, details=problems)
    if mode == "edit_conflict":
        return _json_error("concurrency", 9, "another run holds the draft lock")
    if (root / BRIEF_MARK).exists():  # as the engine: a draft older than its brief has errors
        return _json_error(
            "invalid_input",
            2,
            "cannot edit: the draft has errors (script.json was written with "
            "a different input.json); regenerate it with `draft`",
        )
    if mode == "edit_race":
        with open(root / "outline.json", "a", encoding="utf-8") as fh:
            fh.write("\n")
    previous = _revision(root)
    if o.get("expect-revision") != previous:
        msg = f"draft revision mismatch: the current revision is {previous}; nothing was written"
        return _json_error("revision_mismatch", 9, msg, current_revision=previous)
    kinds = (patch.get("storyboard") or {}).get("scenes") or []
    kinds_only = set(patch) == {"storyboard"}  # engine D-139: allowed with later work present
    downstream = [] if kinds_only else [n for n in DOWNSTREAM if (root / n).exists()]
    if downstream:
        msg = "cannot edit the draft in place: later-stage work depends on it (" + (
            "; ".join(downstream) + ")."
        )
        return _json_error("downstream_artifacts", 9, msg, paths=downstream)
    before = {n: _sha(root / n) for n in DRAFT_FILES}
    op = patch.get("outline") or {}
    for k in ("title", "thesis_or_question"):
        if k in op:
            outline[k] = op[k]
    if "title" in op:
        script["title"] = op["title"]
    by_id = {x["id"]: x for x in outline["sections"]}
    for x in op.get("sections") or []:
        by_id[x["id"]].update({k: v for k, v in x.items() if k != "id"})
    s_by_id = {x["outline_section_id"]: x for x in script["sections"]}
    for x in (patch.get("script") or {}).get("sections") or []:
        s_by_id[x["outline_section_id"]].update(
            {k: v for k, v in x.items() if k != "outline_section_id"}
        )
    board = json.loads((root / "storyboard.draft.json").read_text(encoding="utf-8"))
    by_scene = {x["id"]: x for x in board["scenes"]}
    unknown = [
        {"loc": f"storyboard.scenes.{n}.id", "msg": f"no scene {x['id']!r}"}
        for n, x in enumerate(kinds)
        if x["id"] not in by_scene
    ]
    if unknown:
        msg = "the patch refers to unknown scenes:\n" + "\n".join(
            f"  - {u['loc']}: {u['msg']}" for u in unknown
        )
        return _json_error("invalid_patch", 2, msg, details=unknown)
    kinds_changed = []
    for x in kinds:
        brief = by_scene[x["id"]]["visual_brief"]
        if brief["suggested_kind"] != x["visual_kind"]:
            brief["suggested_kind"] = x["visual_kind"]
            brief["authenticity_note"] = KIND_NOTE.format(kind=x["visual_kind"])
            kinds_changed.append(x["id"])
    o_md, s_md = _views(outline, script)
    out_bytes = {
        "outline.json": json.dumps(outline, ensure_ascii=False, indent=2).encode(),
        "script.json": json.dumps(script, ensure_ascii=False, indent=2).encode(),
        "outline.md": o_md.encode(),
        "script.md": s_md.encode(),
    }
    if kinds_changed:
        board_bytes = json.dumps(board, ensure_ascii=False, indent=2).encode()
        out_bytes["storyboard.draft.json"] = board_bytes
    changed = sorted(
        n for n, b in out_bytes.items() if hashlib.sha256(b).hexdigest() != before.get(n)
    )
    dry = "dry-run" in o
    if changed and not dry:
        for n in changed:
            (root / n).write_bytes(out_bytes[n])
        _lineage(root, edited=True)
    status = "already_current" if not changed else ("would_publish" if dry else "published")
    check = _check(root)
    report = {
        "ok": True,
        "status": status,
        "dry_run": dry,
        "project_root": str(root),
        "run_id": None if dry or not changed else "edit-fake",
        "previous_revision": previous,
        "revision": _revision(root),
        "changed_files": changed,
        "files": {n: _sha(root / n) for n in REVIEWED},
        "human_edited": [] if dry else [n for n in changed if n in ("outline.json", "script.json")],
        "storyboard": {
            "resplit_sections": [],
            "scenes_added": [],
            "scenes_removed": [],
            "briefs_need_review": [],
            "kinds_changed": kinds_changed,
        },
        "check": {k: check[k] for k in ("ok", "errors", "warnings", "review_blockers")},
        "approval_status": check["approval_status"],
        "approval_changed": check["approval_changed"],
    }
    print(json.dumps(report, ensure_ascii=False))
    return 0


def _imported(root: Path) -> bool:
    try:
        script = json.loads((root / "script.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return False
    return script.get("generated_by") == "human:draft-import"


def _write_briefs(root: Path) -> None:
    """The storyboard step after an imported script: the placeholder briefs are replaced
    (as the fixture provider would) and the scenes' narration is kept byte for byte."""
    path = root / "storyboard.draft.json"
    sb = json.loads(path.read_text(encoding="utf-8"))
    for i, scene in enumerate(sb.get("scenes", []), start=1):
        scene["visual_brief"] = {
            "description": f"Hình minh hoạ tạm cho cảnh {i}.",
            "suggested_kind": "archival",
            "search_keywords": ["placeholder", "test"],
        }
        scene["review_flags"] = []
    sb["generated_by"] = "fixture:fixture-llm-v1"
    path.write_text(json.dumps(sb, ensure_ascii=False, indent=2), encoding="utf-8")


def _sha(p: Path) -> str | None:
    return hashlib.sha256(p.read_bytes()).hexdigest() if p.exists() else None


def _approval(root: Path) -> tuple[str, list[str], dict | None]:
    try:
        rec = json.loads((root / "review.json").read_text(encoding="utf-8"))
    except FileNotFoundError:
        return "not_approved", [], None
    except ValueError:
        return "stale", ["review.json (unreadable)"], None
    current = {n: h for n in REVIEWED if (h := _sha(root / n))}
    changed = sorted(
        n for n in set(current) | set(rec["artifacts"]) if current.get(n) != rec["artifacts"].get(n)
    )
    return ("stale" if changed else "approved"), changed, rec


def _check(root: Path) -> dict:
    ok = (root / "script.json").exists()
    name = "draft-check-ok.json" if ok else "draft-check-missing.json"
    report = json.loads((FIXTURES / name).read_text(encoding="utf-8"))
    if ok:
        for a in report["artifacts"]:
            h = _sha(root / a["path"])
            a["state"] = "generated" if h == a["sha256"] else "edited"
            a["sha256"] = h
    status, changed, _ = _approval(root)
    report["approval_status"], report["approval_changed"] = status, changed
    if os.environ.get("FAKE_REVISION") == "1":
        report["revision"] = _revision(root)
        if (root / "outline.json").exists():
            changed = (root / BRIEF_MARK).exists()
            report["input_changed_since_draft"] = changed
            if changed:  # as the engine: the draft is stale until generated again
                report["ok"] = False
                report.setdefault("errors", []).append(
                    "script.json was written with a different input.json (idea, tone, audience "
                    "or guidance changed; stale); regenerate it with `draft`"
                )
    if os.environ.get("FAKE_MODE") == "approve_garbled":
        report["artifacts"] = []
    try:  # engine D-141: source notes recorded in input.json
        noted = json.loads((root / "input.json").read_text(encoding="utf-8"))
        noted = noted.get("source_notes_sha256")
    except (OSError, ValueError):
        noted = None
    report["source_notes"] = None
    if noted:
        have = _sha(root / "source-notes.md")
        text = (root / "source-notes.md").read_text("utf-8") if have else ""
        report["source_notes"] = {
            "path": "source-notes.md", "sha256": noted,
            "state": "missing" if have is None else "ok" if have == noted else "changed",
            "characters": len(text.strip()) if have else None,
        }  # fmt: skip
    return report


def _opts(argv: list[str]) -> dict[str, str]:
    out = {}
    for a in argv:
        if a.startswith("--") and "=" in a:
            k, v = a[2:].split("=", 1)
            out[k] = v
        elif a.startswith("--"):
            out[a[2:]] = "1"
    return out


BRIEF_MARK = ".fake-brief-changed"
BRIEF_FIELDS = {
    "idea": (str, 5, 2000, False),
    "audience": (str, 0, 500, True),
    "tone": (str, 1, 200, False),
    "editorial_guidance": (str, 0, 2000, True),
    "target_duration_seconds": (int, 60, 3600, False),
}


def _input_edit(root: Path, o: dict, mode: str) -> int:
    try:
        patch = json.loads(sys.stdin.read() or "null")
    except ValueError:
        patch = None
    problems = []
    if not isinstance(patch, dict) or not patch:
        problems.append({"loc": "", "msg": "expected a non-empty JSON object"})
        patch = {}
    for key, value in patch.items():
        if key == "language":
            problems.append({"loc": key, "msg": "the language cannot change"})
            continue
        spec = BRIEF_FIELDS.get(key)
        if spec is None:
            problems.append({"loc": key, "msg": "unknown field"})
            continue
        typ, lo, hi, nullable = spec
        if nullable and isinstance(value, str) and not value.strip():
            patch[key] = value = None  # as DraftInput: blank text clears an optional field
        if value is None:
            if not nullable:
                problems.append({"loc": key, "msg": "cannot be null"})
            continue
        if typ is int and (isinstance(value, bool) or not isinstance(value, int)):
            problems.append({"loc": key, "msg": "must be an integer"})
        elif typ is str and not isinstance(value, str):
            problems.append({"loc": key, "msg": "must be a string"})
        elif not lo <= (value if typ is int else len(value)) <= hi:
            problems.append({"loc": key, "msg": f"must be {lo}-{hi}"})
    if problems:
        return _json_error("invalid_input", 2, "invalid brief", details=problems)
    if mode == "brief_conflict":
        return _json_error("concurrency", 9, "another run holds the draft lock")
    previous = _revision(root)
    if o.get("expect-revision") != previous:
        return _json_error("revision_mismatch", 9, "the draft changed", current_revision=previous)
    current = json.loads((root / "input.json").read_text(encoding="utf-8"))
    review = root / "review.json"
    covered = review.exists() and _sha(root / "input.json") in review.read_text(encoding="utf-8")
    new = {**current, **patch}
    changed = [k for k in patch if current.get(k) != new.get(k)]
    dry = "dry-run" in o
    if changed and not dry:
        (root / "input.json").write_text(json.dumps(new, ensure_ascii=False), encoding="utf-8")
        if (root / "outline.json").exists():
            (root / BRIEF_MARK).write_text("1", encoding="utf-8")
    print(json.dumps({
        "ok": True, "dry_run": dry, "changed": changed, "input": new,
        "previous_revision": previous, "revision": _revision(root),
        "approval_stale": bool(changed) and covered and not dry,
        "draft_needs_regeneration": bool(changed) and (root / "outline.json").exists(),
    }, ensure_ascii=False))  # fmt: skip
    return 0


def _project_delete(root: Path, o: dict, mode: str) -> int:
    """As the engine: refuse unless the name is the folder's own and it is a project; move it
    (one rename) into YTAGENT_TRASH_DIR, else a ``.fake-trash`` folder beside the projects."""
    if o.get("confirm-name") != root.name:
        return _json_error("invalid_input", 2, "--confirm-name is not the project's folder name")
    if root.is_symlink() or not all(
        (root / f).is_file() and not (root / f).is_symlink() for f in ("input.json", "state.json")
    ):
        return _json_error("not_a_project", 2, f"{root} is not a project directory")
    trash = Path(os.environ.get("YTAGENT_TRASH_DIR") or root.parent / ".fake-trash")
    if "YTAGENT_TRASH_DIR" not in os.environ:
        trash.mkdir(exist_ok=True)  # the fake's own default; the engine never creates a Trash
    if mode == "trash_unavailable" or trash.is_symlink() or not trash.is_dir():
        return _json_error("trash_unavailable", 2, "the Trash is missing or on another volume")
    if mode == "delete_busy":
        return _json_error(
            "busy",
            9,
            "another run holds the project (production run lock)",
            details={"lock": "render/production/run.lock", "run": None},
        )
    dest = trash / root.name
    if os.path.lexists(dest):
        stamp = time.strftime("%Y-%m-%d %H.%M.%S")
        dest, n = trash / f"{root.name} {stamp}", 1
        while os.path.lexists(dest):
            n += 1
            dest = trash / f"{root.name} {stamp} {n}"
    os.rename(root, dest)
    payload = {"ok": True, "project_root": str(root), "name": root.name, "trashed_to": str(dest)}
    print(json.dumps(payload))
    return 0


def main() -> int:
    argv = sys.argv[1:]
    mode = os.environ.get("FAKE_MODE", "ok")
    if argv == ["--version"]:
        print("ytagent 0.1.0+fake")
        return 0
    if argv == ["draft", "--help"]:  # the draft options (engine D-139: --visual-strategy)
        strategy = "" if mode == "no_visual_kinds" else " [--visual-strategy {mixed,archival}]"
        print(f"usage: ytagent draft [-h] --project-root PROJECT_ROOT{strategy}")
        return 0
    if argv == ["--help"]:  # the subcommand list, as argparse prints it
        cmds = [
            "create",
            "draft",
            "draft-check",
            "draft-approve",
            "draft-edit",
            "production-status",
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
            "research-waive",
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
        if mode == "no_draft_import":  # an engine before D-141
            cmds = [c for c in cmds if c != "draft-import"]
        if mode == "no_input_edit":  # an engine before D-136
            cmds = [c for c in cmds if c != "input-edit"]
        if mode == "no_project_delete":  # an engine before D-135
            cmds = [c for c in cmds if c != "project-delete"]
        if mode == "no_production":  # an engine before P1 (D-127)
            cmds = [c for c in cmds if not c.startswith("production-") and c != "resume"]
        if mode == "no_narration_n2":  # an engine before D-126
            cmds = [c for c in cmds if c not in ("narrate-preview", "voice-clearance")]
        if mode == "no_narration":  # an engine before D-125
            cmds = [c for c in cmds if c not in ("narration-state", "narration-settings", "voices")]
        if mode == "no_slides":  # an engine before D-140
            cmds = [c for c in cmds if c != "visuals-slide"]
        if mode == "no_visuals_remove":  # an engine before D-130
            cmds = [c for c in cmds if c != "visuals-remove"]
        if mode == "no_visuals_edit":  # an engine before D-123
            cmds = [c for c in cmds if c not in ("visuals-edit", "visuals-apply")]
        group = ",".join(cmds)
        print(f"usage: ytagent [-h] [--version] [-v]\n  {{{group}}}\n  ...")
        return 0
    cmd, o = argv[0], _opts(argv[1:])
    if cmd in ("narration-state", "narration-settings", "narrate", "voices", "narrate-preview",
               "voice-clearance"):  # fmt: skip
        import fake_narration  # the fake's narration commands (engine D-125)

        nroot = Path(o["project-root"]) if "project-root" in o else None
        return fake_narration.main(cmd, nroot, o, argv)
    if cmd in ("production-state", "production-check", "production-metrics", "resume",
               "production-review"):  # fmt: skip
        import fake_production  # the fake's production commands (engine P1 and P2)

        return fake_production.main(cmd, Path(o["project-root"]), o, argv)
    if cmd == "draft-import" and "template" in o:  # engine D-141: no project needed
        import fake_draft_import

        return fake_draft_import.run(Path("."), o, argv, revision=_revision, check=_check,
                                     json_error=_json_error, downstream=DOWNSTREAM)  # fmt: skip
    root = Path(o["project-root"])
    # Per-project override for browser tests: an idea containing "[slow]" drafts slowly.
    try:
        if "[slow]" in json.loads((root / "input.json").read_text(encoding="utf-8"))["idea"]:
            mode = "slow"
    except (OSError, ValueError, KeyError):
        pass
    if cmd == "project-delete":  # engine D-135: move the folder to the Trash
        return _project_delete(root, o, mode)
    if cmd == "input-edit" and os.environ.get("FAKE_REVISION") == "1":  # engine D-136
        return _input_edit(root, o, mode)
    if cmd == "draft-import" and os.environ.get("FAKE_REVISION") == "1":  # engine D-141
        import fake_draft_import

        if mode == "import_conflict":
            return _json_error("concurrency", 9, "another run holds the draft lock")
        return fake_draft_import.run(root, o, argv, revision=_revision, check=_check,
                                     json_error=_json_error, downstream=DOWNSTREAM)  # fmt: skip
    if cmd == "create":
        if (root / "input.json").exists():
            print(f"error: {root} is already a project", file=sys.stderr)
            return 2
        if mode == "create_fail":
            print("error: invalid project input: idea: bad", file=sys.stderr)
            return 2
        root.mkdir(parents=True, exist_ok=True)
        (root / "input.json").write_text(
            json.dumps(
                {
                    "idea": o["idea"],
                    "language": o["language"],
                    "target_duration_seconds": int(o["duration"]),
                    "audience": o.get("audience"),
                    "tone": o.get("tone"),
                    "editorial_guidance": o.get("guidance"),
                    **({"visual_strategy": o["visual-strategy"]} if "visual-strategy" in o else {}),
                }
            ),
            encoding="utf-8",
        )
        (root / "state.json").write_text("{}", encoding="utf-8")
        (root / "argv.json").write_text(json.dumps(argv), encoding="utf-8")
        print(f"created {root}")
        return 0
    if cmd == "draft":
        (root / "draft-argv.json").write_text(json.dumps(argv), encoding="utf-8")
        (root / BRIEF_MARK).unlink(missing_ok=True)  # the new draft is from the current brief
        print("starting draft", flush=True)
        if mode.startswith("tree_"):
            # Launcher/child process tree (see tests/spawn_tree.py).
            sys.path.insert(0, str(Path(__file__).parent))
            import spawn_tree

            os.environ["TREE_MODE"] = mode.removeprefix("tree_")
            return spawn_tree.main()
        if mode == "secret":
            print("using api_key=sk-abcdefghijklmnop1234 Bearer abcdefghijklmnop", flush=True)
        if mode in ("slow", "stubborn"):
            if mode == "stubborn":
                signal.signal(signal.SIGINT, signal.SIG_IGN)
            try:
                for i in range(400):
                    print(f"working {i}", flush=True)
                    time.sleep(0.05)
            except KeyboardInterrupt:
                print("interrupted", file=sys.stderr, flush=True)
                return 130
        if mode == "fail":
            print("error: LLM request failed: model crashed", file=sys.stderr)
            return 10
        if mode == "gate":
            print("error: human gate", file=sys.stderr)
            return 16
        if o.get("from-stage") != "storyboard" and _imported(root) and "replace-edits" not in o:
            # As the engine: a person's outline/script is replaced only with --replace-edits.
            print("error: outline.json, script.json were edited after generation; pass "
                  "--replace-edits to overwrite them", file=sys.stderr)  # fmt: skip
            return 2
        if o.get("from-stage") == "storyboard" and _imported(root):
            _write_briefs(root)  # engine D-141: the narration is kept as imported
            print("draft published", flush=True)
            return 0
        # Publish the real engine's fixture-provider output (captured from youtube-agent).
        for name in DRAFT_FILES:
            shutil.copyfile(FIXTURES / "draft" / name, root / name)
        _lineage(root, edited=False)
        print("draft published", flush=True)
        return 0
    if cmd == "production-status":
        if mode == "bad_json":
            print("not json")
            return 0
        drafted = (root / "script.json").exists()
        name = "production-status-drafted.json" if drafted else "production-status-created.json"
        status = json.loads((FIXTURES / name).read_text(encoding="utf-8"))
        import fake_research_g2  # G1/G2 once research has started

        status["stages"] = fake_research_g2.production_stages(root, status["stages"])
        print(json.dumps(status, ensure_ascii=False))
        return 0
    if cmd == "draft-check":
        if mode == "bad_json":
            print("{oops")
            return 0
        report = _check(root)
        print(json.dumps(report, ensure_ascii=False))
        return 0 if report["ok"] else 2
    if cmd == "draft-approve":
        (root / "approve-argv.json").write_text(json.dumps(argv), encoding="utf-8")
        if mode == "approve_slow":
            time.sleep(30)
        as_json = "json" in o
        if mode == "approve_conflict":
            if as_json:
                return _json_error("concurrency", 9, "another run holds the draft lock")
            print("error: another run holds the draft lock", file=sys.stderr)
            return 9
        if mode == "approve_race":  # lands before the engine takes its snapshot
            with open(root / "outline.json", "a", encoding="utf-8") as fh:
                fh.write("\n")
        report = _check(root)
        expect = o.get("expect-revision")
        if expect is not None and expect != report.get("revision"):
            msg = "draft revision mismatch; nothing was approved"
            return _json_error("revision_mismatch", 9, msg, current_revision=report["revision"])
        if not report["ok"]:
            msg = "cannot approve: the draft has errors:\n" + "\n".join(
                f"  - {e}" for e in report["errors"]
            )
            if as_json:
                return _json_error("invalid_input", 2, msg)
            print(f"error: {msg}", file=sys.stderr)
            return 2
        status, _, rec = _approval(root)
        if status == "approved" and rec:
            if as_json:
                out = {"ok": True, "already_approved": True, "revision": report.get("revision")}
                print(json.dumps({**out, **rec}, ensure_ascii=False))
                return 0
            print(f"already approved by {rec['reviewer']} at {rec['approved_at'][:16]}Z")
            return 0
        rec = {
            "schema_version": "m3-review-0.1",
            "status": "approved",
            "reviewer": o.get("reviewer") or "os-user",
            "approved_at": "2026-11-21T12:00:00Z",
            "comment": o.get("comment"),
            "artifacts": {n: h for n in REVIEWED if (h := _sha(root / n))},
            "unresolved_blockers": report["review_blockers"],
            "meaning": MEANING,
        }
        (root / "review.json").write_text(json.dumps(rec, ensure_ascii=False), encoding="utf-8")
        if as_json:
            out = {"ok": True, "already_approved": False, "revision": report.get("revision")}
            print(json.dumps({**out, **rec}, ensure_ascii=False))
            return 0
        print(f"approved by {rec['reviewer']}; recorded in {root / 'review.json'}")
        return 0
    if cmd == "draft-edit" and os.environ.get("FAKE_REVISION") == "1":
        return _draft_edit(root, o, mode)
    if cmd.startswith("visuals-"):
        import fake_visuals  # the fake's visuals commands (engine D-122)

        return fake_visuals.main(cmd, root, o, argv)
    if cmd.startswith(("research-", "narration-")):
        import fake_research  # the fake's research commands (engine D-118)

        return fake_research.main(cmd, root, o, argv)
    print(f"error: unknown command {cmd}", file=sys.stderr)
    return 2


if __name__ == "__main__":
    sys.exit(main())
