"""Engine D-132: a rights clearance may waive incomplete evidence, with a reason and the
stronger acknowledgement, on the fake engine. The engine decides; the UI forwards the waiver
only when the reviewer gives one (never a null), and shows the engine's warning.
"""

from __future__ import annotations

import json

from app.visuals_schemas import CLEARANCE_ACKNOWLEDGEMENT, CLEARANCE_WAIVER_ACKNOWLEDGEMENT
from tests.fake_visuals import png
from tests.unit import test_visuals_api as base
from tests.unit import test_visuals_edit_api as edit
from tests.unit.test_visuals_api import _rev, _root, _upload, _view, _writes

settings = base.settings
drafted = base.drafted
planned = base.planned
imported = edit.imported
_edit, _apply, _clear_op = edit._edit, edit._apply, edit._clear_op

REASON = "The archive lost the licence record, but I hold the purchase receipt of this print."


def _bare_import(client, rgb=(200, 40, 40), **fields) -> dict:
    """An import with no licence details at all: nothing to verify it by."""
    r = _upload(client, _rev(client), png(64, 36, rgb), scene_id="scene-001", **fields)
    assert r.status_code == 200, r.text
    cid = r.json()["result"]["candidate_id"]
    return next(c for c in r.json()["visuals"]["candidates"]["scene-001"] if c["id"] == cid)


def _waive(c: dict, **over) -> dict:
    op = _clear_op(c, evidence_waiver=REASON, acknowledgement=CLEARANCE_WAIVER_ACKNOWLEDGEMENT)
    del op["evidence"]
    return {**op, **over}


def _errors(r) -> list[dict]:
    assert r.status_code == 422, r.text
    return r.json()["error"]["details"]["errors"]


def test_the_view_offers_the_engines_waiver_acknowledgement(client, planned):
    editing = _view(client)["editing"]
    assert editing["waiver_acknowledgement"] == CLEARANCE_WAIVER_ACKNOWLEDGEMENT
    assert editing["acknowledgement"] == CLEARANCE_ACKNOWLEDGEMENT


def test_a_waived_clearance_needs_no_evidence_and_is_forwarded_without_nulls(
    client, planned, settings
):
    c = _bare_import(client)
    r = _edit(client, _waive(c))
    assert r.status_code == 200, r.text
    sent = json.loads((_root(settings) / "visuals-edit-stdin.json").read_text())["operations"][0]
    assert sent["evidence_waiver"] == REASON and "evidence" not in sent
    assert None not in sent.values()
    rec = r.json()["visuals"]["selection"]["rights_clearances"][0]
    assert rec["evidence_waiver"] == REASON and rec["evidence"] == ""
    # Selected, the engine warns about it (never silent) and apply records the waived basis.
    r = _edit(client, {"op": "shots.set", "scene_id": "scene-001",
                       "shots": [{"candidate_id": c["id"]}]})  # fmt: skip
    warnings = r.json()["visuals"]["report"]["warnings"]
    assert warnings == [
        f"{c['id']}: rights attested by Lan Nguyen without complete evidence "
        f"(evidence waived: {REASON})"
    ]
    a = _apply(client)
    assert a.status_code == 200, a.text
    assets = json.loads((_root(settings) / "assets.json").read_text())["assets"]
    assert {x["rights_basis"] for x in assets.values()} == {"human_attestation_waived"}


def test_a_clearance_with_no_evidence_and_no_waiver_is_refused_before_the_engine(
    client, planned, settings
):
    c = _bare_import(client)
    before = _writes(settings)
    for op in (_clear_op(c, evidence=""), _clear_op(c, evidence="  "),
               _waive(c, evidence_waiver=None), _waive(c, evidence_waiver="")):  # fmt: skip
        assert _edit(client, op).status_code == 422
    assert _writes(settings) == before


def test_a_waiver_needs_the_stronger_acknowledgement_and_a_reason(client, planned):
    c = _bare_import(client)
    [e] = _errors(_edit(client, _waive(c, acknowledgement=CLEARANCE_ACKNOWLEDGEMENT)))
    assert "waiver text" in e["msg"]
    [e] = _errors(_edit(client, _waive(c, evidence_waiver="No licence.")))
    assert e["msg"].startswith("evidence_waiver must explain the decision")
    # Without a waiver, the ordinary text is still the only one accepted.
    plain = _clear_op(c, acknowledgement=CLEARANCE_WAIVER_ACKNOWLEDGEMENT)
    assert "exactly the text" in _errors(_edit(client, plain))[0]["msg"]


def test_nothing_to_waive_when_the_details_are_complete_and_evidence_is_given(client, imported):
    c = imported["scene-001"]  # licence, its URL, creator, source and attribution
    [e] = _errors(_edit(client, _waive(c, evidence="https://project.example/card")))
    assert e["msg"].startswith("nothing to waive")


def test_a_waiver_never_replaces_a_cc_by_credit(client, planned):
    # As the engine, an import always has a credit line, so only its creator can be missing.
    c = _bare_import(client, license_name="CC BY 4.0", creator="")
    assert c["rights"]["creator"] is None and c["rights"]["credit_line"]
    [e] = _errors(_edit(client, _waive(c)))
    assert e["msg"] == (
        "the stated licence (CC BY 4.0) requires creator for its credit, which a waiver cannot "
        "replace: import the same file again with its creator and attribution "
        "(visuals-import --creator/--attribution)"
    )


def test_a_generated_image_cannot_waive_the_evidence(client, planned):
    c = _bare_import(client, kind="generated")
    [e] = _errors(_edit(client, _waive(c, basis="provider_terms_reviewed")))
    assert e["msg"].startswith("an AI-generated image")


def test_without_a_waiver_an_attestation_of_incomplete_details_does_not_verify(
    client, planned, settings
):
    # As the engine's _rights_decision: the clearance is recorded, but the rights stay
    # unverified until the details are complete, or the evidence is waived.
    c = _bare_import(client)
    plain = _clear_op(c, evidence="https://project.example/receipt")
    shot = {"op": "shots.set", "scene_id": "scene-001", "shots": [{"candidate_id": c["id"]}]}
    assert _edit(client, plain, shot).status_code == 200
    a = _apply(client)
    assert a.status_code == 200, a.text
    assert a.json()["result"]["rights_unverified"]
    assert _edit(client, _waive(c)).status_code == 200
    a = _apply(client)
    assert a.status_code == 200, a.text
    assert a.json()["result"]["rights_unverified"] == []


def test_a_waived_clearance_that_no_longer_holds_is_an_error_not_a_warning(client, planned):
    c = _bare_import(client)
    shot = {"op": "shots.set", "scene_id": "scene-001", "shots": [{"candidate_id": c["id"]}]}
    assert _edit(client, _waive(c), shot).status_code == 200
    # New details change the rights fingerprint the clearance was bound to.
    r = client.post(
        f"{base.API}/visuals/candidates/{c['id']}/reimport",
        json={"expected_revision": _rev(client), "expected_sha256": c["sha256"],
              "kind": "archival", "provenance": "Scanned from my own print, bought in 2019.",
              "creator": "Someone Else", "title": "Harbour"},
    )  # fmt: skip
    assert r.status_code == 200, r.text
    report = r.json()["visuals"]["report"]
    assert report["warnings"] == []
    assert any(e.startswith(f"visual-selection.json: rights clearance for {c['id']}: ")
               for e in report["errors"])  # fmt: skip
    # The clearance is still recorded with its waiver: only the engine's report says it fails.
    [rec] = r.json()["visuals"]["selection"]["rights_clearances"]
    assert rec["evidence_waiver"] == REASON
