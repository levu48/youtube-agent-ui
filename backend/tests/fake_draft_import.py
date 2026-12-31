"""The fake engine's ``draft-import`` (engine D-141), for unit and fake-engine E2E tests.

Mirrors the real command's order and JSON (verified against the engine branch
feat/draft-import @ ca35011): the text is parsed first (``invalid_import``, exit 2, with
per-line ``details``), then the revision (``revision_mismatch``, exit 9), then, for a script,
later-stage work (``downstream_artifacts``, exit 9). A script import writes outline.json,
script.json, their Markdown views and storyboard.draft.json with placeholder visual briefs and
reports ``next: draft --from-stage storyboard``; a notes import writes source-notes.md and
records its hash in input.json and reports ``next: draft --from-stage outline``. A small
subset of the real parser: a ``# title``, an optional ``Thesis:`` line, ``## sections`` (2-40)
with an optional ``Purpose:`` line, ``Key points:`` / ``Claims:`` lists and narration
paragraphs; a Markdown link or image is refused with its line number. Every call is appended
to ``import-calls.jsonl`` as ``{"argv": [...], "stdin": "<text>"}``.
"""

from __future__ import annotations

import hashlib
import json
import re
import sys
from pathlib import Path

TEMPLATE = """# Title of the video

Thesis: The central question or thesis, in one line (optional).

## Opening section heading

Purpose: What this section does, in one line (optional).

Key points:
- A point this section makes (optional list)

Claims:
- A factual claim that research must check (optional list)

The narration of this section, exactly as it will be spoken.

## Closing section heading

The narration of this section.
"""
MAX_BYTES = 256 * 1024
MAX_NOTES = 30_000
LINK = re.compile(r"!?\[[^\]]*\]\([^)]*\)")
LABELS = {
    "thesis": ("thesis", "luận điểm", "câu hỏi"),
    "purpose": ("purpose", "mục đích"),
    "key_points": ("key points", "ý chính"),
    "claims": ("claims", "cần kiểm chứng"),
}
NOTICE = (
    "Editorial draft written by a person and imported (draft-import). Nothing in it is "
    "verified research: every factual statement, date, figure and attribution needs a source "
    "before publication."
)
PLACEHOLDER = "Visual brief to be written (imported scene)."


def _label(line: str) -> tuple[str | None, str]:
    head, sep, rest = line.partition(":")
    if not sep:
        return None, line
    key = head.strip().casefold()
    for name, names in LABELS.items():
        if key in names:
            return name, rest.strip()
    return None, line


def parse(text: str) -> tuple[dict | None, list[dict]]:
    errors: list[dict] = []
    doc: dict = {"title": None, "thesis": None, "sections": []}
    sec: dict | None = None
    para: list[str] = []
    listing: str | None = None

    def flush() -> None:
        nonlocal para
        if para and sec is not None:
            sec["paragraphs"].append(" ".join(para))
        para = []

    for n, raw in enumerate(text.splitlines(), start=1):
        line = raw.strip()
        if LINK.search(line):
            code = "image" if line.lstrip().startswith("!") else "link"
            errors.append({"line": n, "code": code, "msg": f"{code}s are not accepted"})
            continue
        if line.startswith("## "):
            flush()
            sec = {
                "heading": line[3:].strip(),
                "line": n,
                "purpose": None,
                "key_points": [],
                "claims": [],
                "paragraphs": [],
            }
            doc["sections"].append(sec)
            listing = None
            continue
        if line.startswith("# "):
            if doc["title"] is not None:
                errors.append({"line": n, "code": "duplicate_title", "msg": "a second title"})
            doc["title"] = line[2:].strip()
            continue
        if not line:
            flush()
            listing = None
            continue
        name, rest = _label(line)
        if name == "thesis" and sec is None:
            doc["thesis"] = rest
            continue
        if name == "purpose" and sec is not None:
            sec["purpose"] = rest
            continue
        if name in ("key_points", "claims") and sec is not None:
            listing = name
            if rest:
                sec[name].append(rest)
            continue
        if line.startswith("- ") and listing and sec is not None:
            sec[listing].append(line[2:].strip())
            continue
        if sec is None:
            errors.append({"line": n, "code": "text_outside_section", "msg": "text before a ##"})
            continue
        para.append(line)
    flush()
    if doc["title"] is None:
        errors.append({"line": 0, "code": "missing_title", "msg": "the text needs a # title"})
    elif not 2 <= len(doc["sections"]) <= 40:
        errors.append(
            {"line": 0, "code": "section_count", "msg": "between 2 and 40 sections are needed"}
        )
    for s in doc["sections"]:
        if not s["paragraphs"]:
            errors.append(
                {
                    "line": s["line"],
                    "code": "missing_narration",
                    "msg": f"the section {s['heading']!r} has no narration",
                }
            )
    return (None if errors else doc), errors


def _sha(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _seconds(text: str) -> float:
    return round(max(1.0, len(text.split()) / 2.5), 1)


def _draft_files(doc: dict, inp: dict) -> dict[str, bytes]:
    n = len(doc["sections"])
    roles = ["opening"] + ["development"] * (n - 2) + ["conclusion"]
    o_secs, s_secs, scenes = [], [], []
    for i, (sec, role) in enumerate(zip(doc["sections"], roles, strict=True), start=1):
        narration = "\n\n".join(sec["paragraphs"])
        est = _seconds(narration)
        sid = f"sec-{i:02d}"
        o_secs.append(
            {
                "id": sid,
                "role": role,
                "heading": sec["heading"],
                "purpose": sec["purpose"] or sec["heading"],
                "key_points": sec["key_points"] or [sec["paragraphs"][0].split(".")[0] + "."],
                "claims_to_investigate": sec["claims"],
                "estimated_duration_seconds": est,
            }
        )
        s_secs.append(
            {
                "outline_section_id": sid,
                "heading": sec["heading"],
                "narration": narration,
                "summary": "",
                "target_duration_seconds": est,
                "estimated_duration_seconds": est,
                "spoken_units": max(1, len(narration.split())),
                "editorial_notes": [],
                "review_flags": [],
            }
        )
        for p in sec["paragraphs"]:
            scenes.append(
                {
                    "id": f"scene-{len(scenes) + 1:03d}",
                    "outline_section_id": sid,
                    "narration": p,
                    "estimated_duration_seconds": _seconds(p),
                    "visual_brief": {
                        "description": PLACEHOLDER,
                        "suggested_kind": "generic",
                        "search_keywords": [],
                    },
                    "review_flags": [
                        {"kind": "visual_brief_needed", "note": PLACEHOLDER, "origin": "rule"}
                    ],
                }
            )
    common = {
        "verification": "unverified_draft",
        "notice": NOTICE,
        "generated_by": "human:draft-import",
        "title": doc["title"],
        "language": inp.get("language", "vi"),
        "target_duration_seconds": inp.get("target_duration_seconds", 180),
    }
    outline = {
        "schema_version": "m3-outline-0.1",
        "kind": "outline",
        **common,
        "thesis_or_question": doc["thesis"] or doc["title"],
        "sections": o_secs,
    }
    ob = json.dumps(outline, ensure_ascii=False, indent=2).encode()
    script = {
        "schema_version": "m3-script-0.1",
        "kind": "script",
        **common,
        "outline_sha256": _sha(ob),
        "sections": s_secs,
    }
    sb_ = json.dumps(script, ensure_ascii=False, indent=2).encode()
    sb = {
        "schema_version": "m3-storyboard-draft-0.1",
        "kind": "storyboard_draft",
        **common,
        "outline_sha256": _sha(ob),
        "script_sha256": _sha(sb_),
        "scenes": scenes,
    }
    om = "\n".join([f"# {doc['title']}", ""] + [f"## {s['heading']}\n" for s in o_secs])
    sm = "\n".join(
        [f"# {doc['title']}", ""] + [f"## {s['heading']}\n\n{s['narration']}\n" for s in s_secs]
    )
    return (
        {
            "outline.json": ob,
            "outline.md": om.encode(),
            "script.json": sb_,
            "script.md": sm.encode(),
            "storyboard.draft.json": json.dumps(sb, ensure_ascii=False, indent=2).encode(),
        },
        o_secs,
        s_secs,
        scenes,
    )


def run(root: Path, o: dict, argv: list[str], *, revision, check, json_error, downstream) -> int:
    if "template" in o:
        sys.stdout.write(TEMPLATE)
        return 0
    data = sys.stdin.buffer.read(MAX_BYTES + 1)
    with open(root / "import-calls.jsonl", "a", encoding="utf-8") as fh:
        fh.write(json.dumps({"argv": argv, "stdin": data.decode("utf-8", "replace")}) + "\n")
    mode = o.get("as", "script")
    dry = "dry-run" in o
    if len(data) > MAX_BYTES:
        return json_error(
            "invalid_import",
            2,
            "the text cannot be imported",
            details=[{"line": 0, "code": "too_large", "msg": "over 256 KiB"}],
        )
    text = data.decode("utf-8")
    doc = None
    if mode == "script":
        doc, errors = parse(text)
        if errors:
            msg = "the text cannot be imported; nothing was written:\n" + "\n".join(
                f"  - line {e['line']}: {e['msg']}" for e in errors
            )
            return json_error("invalid_import", 2, msg, details=errors)
    elif not text.strip() or len(text) > MAX_NOTES:
        return json_error(
            "invalid_import",
            2,
            "the notes cannot be imported",
            details=[
                {
                    "line": 0,
                    "code": "too_long" if text.strip() else "empty",
                    "msg": "1-30,000 characters",
                }
            ],
        )
    previous = revision(root)
    if o.get("expect-revision") != previous:
        return json_error(
            "revision_mismatch", 9, "draft revision mismatch", current_revision=previous
        )
    inp = json.loads((root / "input.json").read_text(encoding="utf-8"))
    before = check(root)
    states = {a["path"]: a["state"] for a in before.get("artifacts", [])}
    warnings: list[str] = []
    report: dict = {
        "mode": mode,
        "sections": [],
        "scenes": 0,
        "claims": 0,
        "duration": None,
        "title": None,
        "thesis": None,
        "notes_characters": None,
        "replaced_edits": [],
    }
    if doc is not None:
        found = [p for p in downstream if (root / p).exists()]
        if found:
            return json_error(
                "downstream_artifacts", 9, "later-stage work depends on the draft", paths=found
            )
        files, o_secs, s_secs, scenes = _draft_files(doc, inp)
        est = round(sum(s["estimated_duration_seconds"] for s in s_secs), 1)
        target = inp.get("target_duration_seconds", 180)
        lo, hi, slo, shi = target * 0.9, target * 1.1, target * 0.95, target * 1.05
        verdict = (
            "within_soft_range"
            if slo <= est <= shi
            else "within_range"
            if lo <= est <= hi
            else "out_of_range"
        )
        claims = sum(len(s["claims"]) for s in doc["sections"])
        if claims == 0:
            warnings.append(
                "no Claims: listed: research gets only the statements its rules "
                "detect (dates, figures, quotations) to check from this draft"
            )
        if verdict == "out_of_range":
            warnings.append(
                f"the script's estimated narration is {est:.0f} s, outside the "
                f"{lo:.0f}-{hi:.0f} s accepted for the {target} s target"
            )
        report.update(
            title=doc["title"],
            thesis=doc["thesis"],
            scenes=len(scenes),
            claims=claims,
            replaced_edits=[
                p
                for p in ("outline.json", "script.json", "storyboard.draft.json")
                if states.get(p) == "edited"
            ],
            duration={
                "policy_version": "m7-duration-1",
                "profile": "short",
                "target_seconds": target,
                "acceptable_range_seconds": [lo, hi],
                "soft_range_seconds": [slo, shi],
                "estimated_seconds": est,
                "verdict": verdict,
            },
            sections=[
                {
                    "id": os_["id"],
                    "role": os_["role"],
                    "heading": os_["heading"],
                    "line": d["line"],
                    "purpose": os_["purpose"],
                    "purpose_given": d["purpose"] is not None,
                    "key_points": os_["key_points"],
                    "key_points_given": bool(d["key_points"]),
                    "claims": d["claims"],
                    "paragraphs": len(d["paragraphs"]),
                    "scenes": sum(1 for sc in scenes if sc["outline_section_id"] == os_["id"]),
                    "target_seconds": os_["estimated_duration_seconds"],
                    "estimated_seconds": ss["estimated_duration_seconds"],
                }
                for os_, ss, d in zip(o_secs, s_secs, doc["sections"], strict=True)
            ],
            next={
                "command": "draft",
                "from_stage": "storyboard",
                "reason": "write the scenes' visual briefs (the imported scenes have "
                "placeholders); the narration is kept as imported",
            },
        )
    else:
        notes = (text.strip() + "\n").encode()
        files = {
            "source-notes.md": notes,
            "input.json": json.dumps(
                {**inp, "source_notes_sha256": _sha(notes)}, ensure_ascii=False
            ).encode(),
        }
        edited = [p for p in ("outline.json", "script.json") if states.get(p) == "edited"]
        if edited:
            warnings.append(
                f"{', '.join(edited)} were written or edited by a person: `draft "
                "--from-stage outline` replaces them only with --replace-edits"
            )
        report.update(
            notes_characters=len(text.strip()),
            next={
                "command": "draft",
                "from_stage": "outline",
                "reason": "write the outline and script from the notes",
            },
        )
    changed = [
        p for p, b in files.items() if not (root / p).exists() or (root / p).read_bytes() != b
    ]
    if not dry:
        for p in changed:
            (root / p).write_bytes(files[p])
    after = check(root)
    print(
        json.dumps(
            {
                "ok": True,
                **report,
                "status": "would_publish"
                if dry and changed
                else "published"
                if changed
                else "already_current",
                "dry_run": dry,
                "project_root": str(root),
                "run_id": None if dry else "fake-run",
                "previous_revision": previous,
                "revision": revision(root),
                "changed_files": changed,
                "files": {},
                "warnings": warnings,
                "check": {
                    "ok": after.get("ok", True),
                    "errors": after.get("errors", []),
                    "warnings": [],
                    "review_blockers": [],
                },
                "approval_status": after.get("approval_status", "not_approved"),
                "approval_changed": [],
                "source_notes_sha256": None,
            },
            ensure_ascii=False,
        )
    )
    return 0
