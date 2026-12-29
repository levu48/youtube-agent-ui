"""Engine D-134: one-click bypasses with only the reviewer's name, on the fake engine.

Research: ``research-waive --bypass`` (the D-133 waiver, labelled "bypassed"). Images: the
``visuals-edit`` op ``clearance.bypass`` (rights basis ``human_bypass``). The engine decides
and labels; the UI forwards the name and never adds a reason or statement.
"""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from app.engine import commands
from tests.unit import test_research_api as rbase
from tests.unit import test_visuals_api as vbase
from tests.unit import test_visuals_edit_api as vedit
from tests.unit.test_research_api import API, _rev
from tests.unit.test_research_g2_api import REVIEWER, _err, _ok, g1  # noqa: F401
from tests.unit.test_research_waiver_api import _revoke, _waive
from tests.unit.test_visuals_api import _root, _view, _writes
from tests.unit.test_visuals_waiver_api import _bare_import, _errors

settings = rbase.settings
planned = vbase.planned
drafted = vbase.drafted
imported = vedit.imported
_edit, _apply = vedit._edit, vedit._apply


def _bypass(client, **kw):
    body = {"expected_revision": _rev(client), "reviewer": REVIEWER, "confirm": True, **kw}
    return client.post(f"{API}/research/bypass", json=body)


def _bypass_op(c: dict, **over) -> dict:
    return {"op": "clearance.bypass", "candidate_id": c["id"],
            "expected_candidate_sha256": c["sha256"],
            "expected_rights_fingerprint": c["rights_fingerprint"],
            "reviewer": "Lan Nguyen", **over}  # fmt: skip


# =========================================================================== research


def test_bypass_argv_is_allowlisted(tmp_path: Path):
    rev = "a" * 64
    argv = commands.research_bypass_args(tmp_path, expect_revision=rev, reviewer=" Trần Thị B ")
    assert argv == ["research-waive", f"--project-root={tmp_path}", "--reviewer=Trần Thị B",
                    "--bypass", f"--expect-revision={rev}", "--json"]  # fmt: skip
    with pytest.raises(commands.ArgumentError, match="single line"):
        commands.research_bypass_args(tmp_path, expect_revision=rev, reviewer="A\nB")
    with pytest.raises(commands.ArgumentError, match="revision"):
        commands.research_bypass_args(tmp_path, expect_revision="nope", reviewer="A")


def test_a_research_bypass_needs_only_a_name(client, g1):  # noqa: F811
    out = _ok(_bypass(client))
    assert out["result"]["status"] == "waived"
    w = out["result"]["waiver"]
    assert w["bypass"] is True and w["reviewer"] == REVIEWER and w["reason"] == ""
    report = out["research"]["report"]["waiver"]
    assert report["status"] == "active" and report["record"]["bypass"] is True
    assert out["research"]["gates"]["g2"] == "waived"
    assert _ok(_bypass(client))["result"]["status"] == "already_waived"
    # A reasoned waiver is a new decision that replaces it, and is not a bypass.
    out = _ok(_waive(client))
    assert out["result"]["status"] == "waived" and out["result"]["waiver"]["bypass"] is False
    # Revoked like any waiver.
    out = _ok(_revoke(client))
    assert out["result"]["status"] == "revoked"
    assert out["research"]["gates"]["g2"] != "waived"


def test_a_bypass_request_takes_only_the_name(client, g1):  # noqa: F811
    for extra in ({"reason": "why"}, {"acknowledgement": "I agree."}, {"revoke": True}):
        assert _bypass(client, **extra).status_code == 422
    body = {"expected_revision": _rev(client), "reviewer": REVIEWER}
    assert client.post(f"{API}/research/bypass", json=body).status_code == 422  # no confirm
    _err(_bypass(client, reviewer="admin"), 422, "invalid_edit")
    _err(_bypass(client, expected_revision="0" * 64), 409, "revision_conflict")
    assert client.get(f"{API}/research").json()["report"]["waiver"]["status"] == "none"


def test_a_bypass_needs_current_g1(client, settings):
    assert client.post("/api/v1/projects", json=rbase.PROJECT).status_code == 201
    rbase._job(client, client.post(f"{API}/draft-jobs", json={"provider": "fixture"}))
    _err(_bypass(client), 409, "g1_not_current")


# =========================================================================== images


def test_an_image_bypass_needs_only_a_name_and_is_forwarded_as_given(client, planned, settings):
    c = _bare_import(client)
    r = _edit(client, _bypass_op(c))
    assert r.status_code == 200, r.text
    sent = json.loads((_root(settings) / "visuals-edit-stdin.json").read_text())["operations"][0]
    assert sent == _bypass_op(c)
    [rec] = r.json()["visuals"]["selection"]["rights_clearances"]
    assert rec["bypass"] is True and rec["basis"] == rec["justification"] == rec["evidence"] == ""
    r = _edit(client, {"op": "shots.set", "scene_id": "scene-001",
                       "shots": [{"candidate_id": c["id"]}]})  # fmt: skip
    assert r.json()["visuals"]["report"]["warnings"] == [
        f"{c['id']}: rights NOT reviewed: bypassed with one click by Lan Nguyen "
        "(no reason, evidence or licence check)"
    ]
    a = _apply(client)
    assert a.status_code == 200, a.text
    assert a.json()["result"]["rights_unverified"] == []
    assets = json.loads((_root(settings) / "assets.json").read_text())["assets"]
    assert {x["rights_basis"] for x in assets.values()} == {"human_bypass"}


def test_an_image_bypass_op_is_strict_before_the_engine(client, planned, settings):
    c = _bare_import(client)
    before = _writes(settings)
    for op in (_bypass_op(c, justification="extra words"), _bypass_op(c, basis="own_work"),
               _bypass_op(c, reviewer=""), {k: v for k, v in _bypass_op(c).items()
                                            if k != "expected_rights_fingerprint"}):  # fmt: skip
        assert _edit(client, op).status_code == 422
    assert _writes(settings) == before


def test_an_image_bypass_is_refused_where_a_waiver_is(client, planned):
    c = _bare_import(client, license_name="CC BY 4.0", creator="")
    [e] = _errors(_edit(client, _bypass_op(c)))
    assert "which a bypass cannot replace" in e["msg"]
    g = _bare_import(client, rgb=(10, 200, 10), kind="generated")
    [e] = _errors(_edit(client, _bypass_op(g)))
    assert e["msg"].startswith("an AI-generated image") and "cleared by a bypass" in e["msg"]
    [e] = _errors(_edit(client, _bypass_op(_bare_import(client, rgb=(1, 2, 3)),
                                           expected_candidate_sha256="0" * 64)))  # fmt: skip
    assert e["code"] == "target_changed"


def test_an_image_with_complete_details_can_be_bypassed(client, imported):
    # Unlike a waiver ("nothing to waive"), a bypass is never refused for complete details.
    c = imported["scene-001"]
    assert _edit(client, _bypass_op(c)).status_code == 200
    assert _view(client)["selection"]["rights_clearances"][0]["bypass"] is True


def test_a_bypass_replacing_an_applied_waiver_asks_for_a_new_apply(client, planned):
    from tests.unit.test_visuals_waiver_api import _waive

    c = _bare_import(client)
    shot = {"op": "shots.set", "scene_id": "scene-001", "shots": [{"candidate_id": c["id"]}]}
    assert _edit(client, _waive(c), shot).status_code == 200
    assert _apply(client).status_code == 200
    revoke = {"op": "clearance.revoke", "candidate_id": c["id"], "reviewer": "Lan Nguyen",
              "reason": "The receipt turned out to be for a different print."}  # fmt: skip
    assert _edit(client, revoke, _bypass_op(c)).status_code == 200
    [a] = [a for a in _view(client)["assets"] if c["id"] in a["candidate_ids"]]
    assert (a["rights_current"], a["rights_reason"]) == (False, "rights_basis_changed")
    [f] = [f for f in _view(client)["gates"]["g3"]["findings"] if "bypass or waiver" in f["detail"]]
    assert "visuals-apply" in f["next_action"]
    assert _apply(client).status_code == 200
    [a] = [a for a in _view(client)["assets"] if c["id"] in a["candidate_ids"]]
    assert a["rights_current"]
