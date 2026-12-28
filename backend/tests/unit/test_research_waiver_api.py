"""Engine D-133: publish without verified research, on the fake engine. ``research-waive`` and
``research-waive --revoke`` are one engine command each under the loaded revision; the engine
decides, and a refusal records nothing."""

from __future__ import annotations

from pathlib import Path

import pytest

from app.engine import commands
from tests.unit import test_research_api as base
from tests.unit.test_research_api import API, _job, _rev
from tests.unit.test_research_g2_api import REVIEWER, _approve, _err, _ok, approvable, g1  # noqa: F401

settings = base.settings
REASON = "A personal travel diary video: the narration is my own recollection, not history."


def _ack(client) -> str:
    return client.get(f"{API}/research").json()["report"]["waiver"]["acknowledgement"]


def _waive(client, **kw):
    body = {"expected_revision": _rev(client), "reviewer": REVIEWER, "reason": REASON,
            "acknowledgement": _ack(client), "confirm": True, **kw}  # fmt: skip
    return client.post(f"{API}/research/waive", json=body)


def _revoke(client, **kw):
    body = {"expected_revision": _rev(client), "reviewer": "Nguyễn Văn A", "confirm": True, **kw}
    return client.post(f"{API}/research/waive/revoke", json=body)


# --------------------------------------------------------------------------- argv


def test_waive_argv_is_allowlisted(tmp_path: Path):
    rev = "a" * 64
    argv = commands.research_waive_args(
        tmp_path,
        expect_revision=rev,
        reviewer=" Trần Thị B ",
        reason=REASON,
        acknowledgement="I agree.",
    )
    assert argv == [
        "research-waive", f"--project-root={tmp_path}", "--reviewer=Trần Thị B",
        f"--reason={REASON}", "--acknowledge=I agree.", f"--expect-revision={rev}", "--json",
    ]  # fmt: skip
    argv = commands.research_waive_revoke_args(tmp_path, expect_revision=rev, reviewer="Lan")
    assert argv == ["research-waive", f"--project-root={tmp_path}", "--reviewer=Lan", "--revoke",
                    f"--expect-revision={rev}", "--json"]  # fmt: skip
    assert "--acknowledge" not in " ".join(argv)
    argv = commands.research_waive_revoke_args(
        tmp_path, expect_revision=rev, reviewer="Lan", reason="changed"
    )
    assert "--reason=changed" in argv
    with pytest.raises(commands.ArgumentError, match="single line"):
        commands.research_waive_args(
            tmp_path, expect_revision=rev, reviewer="A\nB", reason=REASON, acknowledgement="x"
        )
    with pytest.raises(commands.ArgumentError, match="revision"):
        commands.research_waive_args(
            tmp_path, expect_revision="nope", reviewer="A", reason=REASON, acknowledgement="x"
        )
    with pytest.raises(commands.ArgumentError, match="reason"):
        commands.research_waive_args(
            tmp_path, expect_revision=rev, reviewer="A", reason="x" * 2001, acknowledgement="x"
        )


# --------------------------------------------------------------------------- API


def test_waive_without_any_research_passes_g2(client, g1):  # noqa: F811
    view = client.get(f"{API}/research").json()
    assert view["report"]["waiver"]["status"] == "none"
    assert view["started"] is False
    assert view["gates"]["g2"] == "pending"  # the engine's row once G1 is current
    out = _ok(_waive(client))
    assert out["result"]["status"] == "waived"
    assert out["result"]["waiver"]["reviewer"] == REVIEWER
    assert out["result"]["waiver"]["reason"] == REASON
    assert out["research"]["report"]["waiver"]["status"] == "active"
    assert out["research"]["gates"]["g2"] == "waived"
    assert out["result"]["revision"] == out["research"]["revision"]
    # The same waiver again records nothing new.
    assert _ok(_waive(client))["result"]["status"] == "already_waived"


def test_refusals_record_nothing(client, g1):  # noqa: F811
    err = _err(_waive(client, reason="1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20"), 422,
               "invalid_edit")  # fmt: skip
    assert "explain the decision" in err["message"]  # numbers are not words, as in the engine
    err = _err(_waive(client, reason="too short"), 422, "invalid_edit")
    assert "explain the decision" in err["message"]
    _err(_waive(client, reason="tbd tbd tbd tbd tbd tbd tbd tbd tbd tbd tbd"), 422, "invalid_edit")
    _err(_waive(client, acknowledgement="I agree."), 422, "invalid_edit")
    _err(_waive(client, reviewer="admin"), 422, "invalid_edit")
    body = {"expected_revision": "0" * 64, "reviewer": REVIEWER, "reason": REASON,
            "acknowledgement": _ack(client), "confirm": True}  # fmt: skip
    _err(client.post(f"{API}/research/waive", json=body), 409, "revision_conflict")
    _err(_revoke(client), 409, "research_waiver_refused")  # nothing to revoke
    assert client.get(f"{API}/research").json()["report"]["waiver"]["status"] == "none"


def test_request_shape_is_strict(client, g1):  # noqa: F811
    body = {"expected_revision": _rev(client), "reviewer": REVIEWER, "reason": REASON,
            "acknowledgement": _ack(client)}  # fmt: skip
    assert client.post(f"{API}/research/waive", json=body).status_code == 422  # no confirm
    body |= {"confirm": True, "revoke": True}
    assert client.post(f"{API}/research/waive", json=body).status_code == 422  # unknown field


def test_needs_current_g1(client, settings):
    assert client.post("/api/v1/projects", json=base.PROJECT).status_code == 201
    _job(client, client.post(f"{API}/draft-jobs", json={"provider": "fixture"}))
    _err(_waive(client), 409, "g1_not_current")


def test_revoke_keeps_the_record(client, g1):  # noqa: F811
    _ok(_waive(client))
    out = _ok(_revoke(client, reason="We will research it after all."))
    assert out["result"]["status"] == "revoked"
    w = out["result"]["waiver"]
    assert w["reviewer"] == REVIEWER and w["revoked_by"] == "Nguyễn Văn A"
    assert w["revoke_reason"] == "We will research it after all."
    assert out["research"]["report"]["waiver"]["status"] == "revoked"
    assert out["research"]["gates"]["g2"] != "waived"
    assert _ok(_revoke(client))["result"]["status"] == "already_revoked"


def test_research_work_after_a_waiver_makes_it_stale(client, g1):  # noqa: F811
    _ok(_waive(client))
    _job(client, client.post(f"{API}/research/plan", json={"expected_revision": _rev(client)}))
    view = client.get(f"{API}/research").json()
    assert view["report"]["waiver"]["status"] == "stale"
    assert view["gates"]["g2"] != "waived"


def test_approved_research_refuses_a_waiver_and_supersedes_one(client, approvable):  # noqa: F811
    out = _ok(_waive(client))  # not approved yet: allowed
    assert out["research"]["gates"]["g2"] == "waived"
    out = _ok(_approve(client, _rev(client)))
    assert out["result"]["waiver_superseded"] is True
    assert out["research"]["report"]["waiver"]["status"] == "superseded"
    assert out["research"]["gates"]["g2"] == "approved_not_applied"
    err = _err(_waive(client), 409, "research_waiver_refused")
    assert "nothing to waive" in err["message"]
    _err(_revoke(client), 409, "research_waiver_refused")
