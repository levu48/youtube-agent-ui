"""The research waiver for the fake engine (mirrors engine D-133 at feat/research-waiver,
simplified; no journal, so never ``untrusted``), and its one-click bypass (D-134,
``--bypass``: the reviewer's name only).

``research-waive --reviewer --reason --acknowledge [--revoke] --expect-revision --json``
records ``research-waiver.json`` bound to the input, outline, script, the narration and the
research files (narration lineage included) that exist. Refusals: a changed revision
(``revision_mismatch``), a generic reviewer, a thin reason or the wrong acknowledgement
(``invalid_input``, exit 2), no current G1 (``g1_not_current``, exit 12) and approved, current
research (``research_waiver_refused``, exit 2). ``research-check --json`` reports ``waiver``;
G2 is ``waived`` while it is active and the research is not approved.
"""

from __future__ import annotations

import hashlib
import json
import re
from pathlib import Path

import fake_research as R

WAIVER = "research-waiver.json"
ACKNOWLEDGEMENT = (
    "I am publishing this video without verified research. I take personal responsibility "
    "for its factual claims, which the tool did not check, and I understand that its credits "
    "and report will say that the research was waived."
)
BYPASS_MEANING = (  # the engine's RESEARCH_BYPASS_MEANING (D-134)
    "A named reviewer bypassed the research with one click (D-134): no reason was given, no "
    "statement was made, and no claim was checked against sources, by the tool or by a "
    "recorded review."
)
DRAFT_BINDS = ("input.json", "outline.json", "script.json")
RESEARCH_BINDS = (
    "research-plan.json",
    "evidence.json",
    "research-review.json",
    "research.json",
    "render/research/snapshots.json",
    "research-approval.json",
    "render/llm/narration-provenance.json",
)
GENERIC = ("reviewer", "admin", "user", "test", "unknown")
# The engine's placeholder words (visuals/rights.py ``_PLACEHOLDER_WORDS``).
PLACEHOLDER_WORDS = {
    "x", "xx", "xxx", "n/a", "na", "none", "null", "nil", "test", "tester", "todo", "tbd",
    "fixme", "ok", "okay", "yes", "no", "me", "admin", "user", "reviewer", "unknown", "-", "?",
    "...", "lorem", "ipsum", "placeholder", "asdf", "foo", "bar",
}  # fmt: skip


def _narration(root: Path) -> str | None:
    sb = R._read(root, "storyboard.draft.json", None)
    if not sb:
        return None
    text = json.dumps([s.get("narration") for s in sb.get("scenes", [])], ensure_ascii=False)
    return hashlib.sha256(text.encode()).hexdigest()


def binding(root: Path) -> dict[str, str]:
    out = {rel: R._sha(root / rel) or "" for rel in DRAFT_BINDS}
    out["narration_fingerprint"] = _narration(root) or ""
    out.update({rel: h for rel in RESEARCH_BINDS if (h := R._sha(root / rel))})
    return out


def status(root: Path) -> str:
    rec = R._read(root, WAIVER, None)
    if rec is None:
        return "none"
    if rec.get("status") in ("revoked", "superseded"):
        return rec["status"]
    return "active" if rec.get("bound") == binding(root) else "stale"


def view(root: Path) -> dict:
    return {
        "status": status(root),
        "record": R._read(root, WAIVER, None),
        "acknowledgement": ACKNOWLEDGEMENT,
    }


def supersede(root: Path) -> bool:
    """research-approve: an active or stale waiver is superseded for good."""
    if status(root) not in ("active", "stale"):
        return False
    rec = R._read(root, WAIVER, {})
    R._write(root, WAIVER, {**rec, "status": "superseded", "superseded_at": "2026-11-23T12:00:01Z"})
    return True


def _flat(value: str | None) -> str:
    return " ".join((value or "").split())


WORD = re.compile(r"[^\W\d_]{2,}")  # the engine's word: two or more letters


def _placeholderish(text: str) -> bool:
    words = [w.casefold() for w in WORD.findall(text)]
    return not words or any(w in PLACEHOLDER_WORDS for w in words if len(set(words)) < 4)


def _reason_problem(reason: str) -> str | None:
    """The engine's ``explanation_problem`` for ``--reason``, in its words."""
    if len(reason) < 40 or len(WORD.findall(reason)) < 6 or _placeholderish(reason):
        return (
            "--reason must explain the decision (at least ~6 real words): say why this video "
            "is published without verified research"
        )
    if len(reason) > 2000:
        return "--reason must be at most 2000 characters"
    return None


def _ok(status_: str, rec: dict, root: Path) -> int:
    out = {"ok": True, "status": status_, "waiver": rec, "revision": R.revision(root)}
    print(json.dumps(out, ensure_ascii=False))
    return 0


def waive(root: Path, o: dict, argv: list[str]) -> int:
    import fake_research_g2 as G

    if (err := R._expect(root, o)) is not None:
        return err
    who = _flat(o.get("reviewer"))
    if not who or who.casefold() in GENERIC:
        return R._error("invalid_input", 2, "--reviewer must name a real person")
    revoke = "--revoke" in argv
    if revoke and "--bypass" in argv:
        return R._error("invalid_input", 2, "--bypass records a waiver; not with --revoke")
    if revoke:
        if "acknowledge" in o:
            return R._error("invalid_input", 2, "--acknowledge cannot be used with --revoke")
        st = status(root)
        if st == "none":
            return R._error("research_waiver_refused", 2, "there is no research waiver to revoke")
        if st == "superseded":
            msg = "the research waiver was already superseded by a research approval"
            return R._error("research_waiver_refused", 2, msg)
        rec = R._read(root, WAIVER, {})
        if st == "revoked":
            return _ok("already_revoked", rec, root)
        why = _flat(o.get("reason")) or None
        rec = {**rec, "status": "revoked", "revoked_by": who,
               "revoked_at": "2026-11-23T12:00:02Z", "revoke_reason": why}  # fmt: skip
        R._write(root, WAIVER, rec)
        return _ok("revoked", rec, root)
    bypass = "--bypass" in argv  # D-134: the reviewer's name only
    reason = _flat(o.get("reason"))
    if bypass:
        if _flat(o.get("reason")) or _flat(o.get("acknowledge")):  # blank is accepted
            msg = ("--bypass takes only --reviewer: leave out --reason and --acknowledge (or "
                   "record a reasoned waiver without --bypass)")  # fmt: skip
            return R._error("invalid_input", 2, msg)
        reason = ""
    else:
        if (problem := _reason_problem(reason)) is not None:
            return R._error("invalid_input", 2, problem)
        if _flat(o.get("acknowledge")) != ACKNOWLEDGEMENT:
            msg = f'--acknowledge must be exactly: "{ACKNOWLEDGEMENT}"'
            return R._error("invalid_input", 2, msg)
    if G.g1(root) not in ("approved", "stale_after_apply"):
        msg = f"research-waive needs current M3 editorial approval: {G.g1(root)}"
        return R._error("g1_not_current", 12, msg)
    approval, _ = G.state(root)
    if approval == "approved":
        msg = "the research is approved and current: there is nothing to waive"
        return R._error("research_waiver_refused", 2, msg)
    rec = R._read(root, WAIVER, None)
    if (status(root) == "active" and rec["reviewer"] == who and rec["reason"] == reason
            and (rec.get("bypass") is True) == bypass):  # fmt: skip
        return _ok("already_waived", rec, root)
    rec = {
        "status": "active",
        "reviewer": who,
        "waived_at": "2026-11-23T12:00:00Z",
        "reason": reason,
        "acknowledgement": "" if bypass else ACKNOWLEDGEMENT,
        "bound": binding(root),
        "revoked_by": None,
        "revoked_at": None,
        "revoke_reason": None,
        "superseded_at": None,
        "meaning": BYPASS_MEANING if bypass else "G2 waived: the research was not verified.",
        **({"bypass": True} if bypass else {}),
    }
    R._write(root, WAIVER, rec)
    return _ok("waived", rec, root)
