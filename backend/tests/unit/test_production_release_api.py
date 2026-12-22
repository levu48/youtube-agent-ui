"""M6 UI-B: the release candidate, the final review (G4) and publishing, on the fake engine
(mirrors engine P2, D-129, as captured from the real engine's release path).

The release candidate is built by ``resume --through package --mode release``, which stops
at the package stage (exit 16) until G4 approves that exact candidate; the job reports it
built and waiting. G4 is ``production-review --json --expect-revision --expect-candidate``,
refused first by the backend when the candidate is not the one the reviewer loaded, or when
approving without the engine's whole checklist. Publishing is a separate job, offered only
while the engine reports G4 approved, and refused if the engine would rebuild the candidate.
"""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from app.api import production_routes as R
from app.engine import commands
from tests.conftest import PROJECT, wait_for

API = "/api/v1/projects/hcm-demo"
REL_VIDEO = "render/production/release/final-candidate.mp4"
REL_VTT = "render/production/release/captions.vtt"
REVIEWER = "Nguyễn Thị Lan"


def _root(settings) -> Path:
    return settings.projects_root_real / "hcm-demo"


def _calls(settings, cmd: str) -> list[list[str]]:
    p = _root(settings) / "production-calls.jsonl"
    if not p.exists():
        return []
    rows = [json.loads(line)["argv"] for line in p.read_text().splitlines()]
    return [a for a in rows if a[0] == cmd and "--dry-run" not in a]


def _job(client, resp, status: str = "succeeded") -> dict:
    assert resp.status_code == 202, resp.text
    job_id = resp.json()["job_id"]
    return wait_for(
        lambda: (
            (j := client.get(f"/api/v1/jobs/{job_id}").json())["status"] in (status, "failed") and j
        )
    )


def _view(client) -> dict:
    r = client.get(f"{API}/production")
    assert r.status_code == 200, r.text
    return r.json()


def _release(client, **kw) -> dict:
    return {"mode": "release", "expected_revision": _view(client)["revision"], **kw}


def _review(client, decision: str = "approve", **kw) -> dict:
    v = _view(client)
    body = {
        "expected_revision": v["revision"],
        "expected_candidate": v["candidate"]["manifest_sha256"],
        "decision": decision,
        "reviewer": REVIEWER,
        "confirmed_checklist": v["final_review"]["checklist"] if decision == "approve" else [],
    }
    body.update(kw)
    return body


@pytest.fixture
def ready(client, settings) -> None:
    """A project whose every objective release gate passes (the fake's ``[release]``)."""
    project = {**PROJECT, "idea": PROJECT["idea"] + " [release]"}
    assert client.post("/api/v1/projects", json=project).status_code == 201
    r = client.post(f"{API}/draft-jobs", json={"provider": "fixture"})
    job_id = r.json()["job_id"]
    wait_for(lambda: client.get(f"/api/v1/jobs/{job_id}").json()["status"] == "succeeded")
    (_root(settings) / "review.json").write_text("{}")  # G1, as far as the fake is concerned


@pytest.fixture
def candidate(client, ready) -> dict:
    job = _job(client, client.post(f"{API}/production/build", json=_release(client)))
    assert job["status"] == "succeeded", job
    return job


# --------------------------------------------------------------------------- argv


def test_review_argv_is_fixed_and_allowlisted(tmp_path):
    args = commands.production_review_args(
        tmp_path, expect_revision="a" * 64, expect_candidate="b" * 64, reviewer=" Lan ",
        decision="approve", comment="Tốt.\nHai dòng", confirm_checklist=True,
    )  # fmt: skip
    assert args[0] == "production-review" and args[-1] == "--json"
    assert f"--expect-candidate={'b' * 64}" in args and "--confirm-checklist" in args
    assert "--reviewer=Lan" in args and "--decision=approve" in args
    commands.assert_allowlisted(args)
    with pytest.raises(commands.ArgumentError):
        commands.assert_allowlisted([*args, "--force"])
    with pytest.raises(commands.ArgumentError):
        commands.assert_allowlisted(["production-review", f"--project-root={tmp_path}",
                                     "--replace-output"])  # fmt: skip


@pytest.mark.parametrize(
    "kw",
    [
        {"decision": "maybe"},
        {"expect_candidate": "B" * 64},
        {"expect_candidate": "b" * 63},
        {"reviewer": "  "},
        {"reviewer": "Lan\x1b[31m"},
        {"reviewer": "x" * 201},
        {"comment": "x" * 4001},
        {"confirm_checklist": False},
    ],
)
def test_review_argv_refuses_bad_values(tmp_path, kw):
    base = {"expect_revision": "a" * 64, "expect_candidate": "b" * 64, "reviewer": "Lan",
            "decision": "approve", "confirm_checklist": True}  # fmt: skip
    with pytest.raises(commands.ArgumentError):
        commands.production_review_args(tmp_path, **{**base, **kw})


def test_reject_needs_no_checklist(tmp_path):
    args = commands.production_review_args(
        tmp_path, expect_revision="a" * 64, expect_candidate="b" * 64, reviewer="Lan",
        decision="reject",
    )  # fmt: skip
    assert "--confirm-checklist" not in args and not any(a.startswith("--comment") for a in args)


@pytest.mark.parametrize(
    "body",
    [
        {"mode": "preview", "publish": True},
        {"mode": "release", "publish": True, "chapters": True},
        {"mode": "release", "force": True},
    ],
)
def test_build_body_is_strict(client, ready, body):
    r = client.post(f"{API}/production/build", json={**body, "expected_revision": "a" * 64})
    assert r.status_code == 422


# --------------------------------------------------------------------------- the release path


def test_full_release_path(client, ready, settings):
    v = _view(client)
    assert v["review_supported"] is True and v["candidate"] is None
    assert v["final_review"]["status"] == "candidate_missing"
    # the plan: no blocker; the package stage says G4 is judged on the candidate it builds
    plan = client.post(f"{API}/production/plan", json=_release(client)).json()
    assert plan["preflight"] == [] and plan["stops_at"] is None and plan["publish"] is False
    assert [s["stage"] for s in plan["stages"]][0] == "reconcile"
    assert any("G4" in r for r in plan["stages"][-1]["reasons"])
    # publishing is not offered before an approval
    r = client.post(f"{API}/production/build", json=_release(client, publish=True))
    assert r.status_code == 409 and r.json()["error"]["code"] == "not_approved"

    # 1. the candidate: exit 16 at package, reported as built and waiting for G4
    job = _job(client, client.post(f"{API}/production/build", json=_release(client)))
    assert job["status"] == "succeeded" and job["type"] == "production-candidate"
    assert job["error_code"] == "awaiting_final_review"
    assert job["message"].startswith("Release candidate built: it needs the final review")
    (build,) = _calls(settings, "resume")
    assert "--mode=release" in build and "--through=package" in build
    v = _view(client)
    cand = v["candidate"]
    assert cand["current"] is True and v["final_review"]["status"] == "needs_final_review"
    assert v["modes"]["release"]["gates"]["G4 final cut"] == "needs_final_review"
    # the candidate's video and captions are served by its hashes
    video = cand["video"]["sha256"]
    r = client.get(f"{API}/production/video/release", params={"sha256": video})
    assert r.status_code == 200 and r.content[4:8] == b"ftyp"
    assert r.content == (_root(settings) / REL_VIDEO).read_bytes()
    vtt = cand["files"][REL_VTT]["sha256"]
    r = client.get(f"{API}/production/captions/release", params={"sha256": vtt})
    assert r.status_code == 200 and r.text.startswith("WEBVTT")
    r = client.get(f"{API}/production/video/release", params={"sha256": "0" * 64})
    assert r.status_code == 409 and r.json()["error"]["code"] == "video_changed"

    # 2. reject, then approve: each recorded in the history, bound to this candidate
    r = client.post(f"{API}/production/review",
                    json=_review(client, "reject", comment="Tên đọc sai"))  # fmt: skip
    assert r.status_code == 200, r.text
    res = r.json()["result"]
    assert res["decision"] == "reject" and res["history_entry"]["id"] == "fr-00001"
    assert res["candidate_manifest_sha256"] == cand["manifest_sha256"]
    assert r.json()["production"]["final_review"]["status"] == "final_review_rejected"
    r = client.post(f"{API}/production/review", json=_review(client))
    assert r.status_code == 200, r.text
    res = r.json()["result"]
    assert res["decision"] == "approve" and res["checklist_confirmed"] is True
    assert res["history_entry"] == {"id": "fr-00002", "seq": 2, "action": "approve"}
    after = r.json()["production"]
    assert after["final_review"]["status"] == "approved"
    assert after["modes"]["release"]["gates"]["G4 final cut"] == f"approved by {REVIEWER}"
    assert [e["action"] for e in after["final_review"]["history"]["entries"]] == [
        "reject", "approve"]  # fmt: skip
    approve = _calls(settings, "production-review")[-1]
    assert f"--expect-candidate={cand['manifest_sha256']}" in approve
    assert "--confirm-checklist" in approve and f"--reviewer={REVIEWER}" in approve
    assert "--decision=approve" in approve
    # an approval never publishes
    assert not (_root(settings) / "output/video.mp4").exists()

    # 3. building the candidate again would publish: refused; publishing is its own job
    r = client.post(f"{API}/production/build", json=_release(client))
    assert r.status_code == 409 and r.json()["error"]["code"] == "already_approved"
    plan = client.post(f"{API}/production/plan", json=_release(client, publish=True)).json()
    assert plan["publish"] is True and plan["would_rebuild"] is False
    job = _job(client, client.post(f"{API}/production/build", json=_release(client, publish=True)))
    assert job["status"] == "succeeded" and job["type"] == "production-publish"
    assert job["message"] == "Final package published: output/video.mp4 and its files"
    v = _view(client)
    assert v["package"]["mode"] == "release" and v["package"]["qa"]["release_ready"] is True
    check = client.get(f"{API}/production/check", params={"mode": "release"}).json()
    assert check["release_ready"] is True and check["blockers"] == []


def test_review_refused_first_when_the_candidate_changed(client, candidate, settings):
    body = _review(client, expected_candidate="0" * 64)
    r = client.post(f"{API}/production/review", json=body)
    assert r.status_code == 409 and r.json()["error"]["code"] == "candidate_changed"
    assert r.json()["error"]["details"]["checked_by"] == "backend"
    assert not _calls(settings, "production-review")


def test_review_without_a_candidate(client, ready, settings):
    v = _view(client)
    body = {"expected_revision": v["revision"], "expected_candidate": "0" * 64,
            "decision": "reject", "reviewer": REVIEWER}  # fmt: skip
    r = client.post(f"{API}/production/review", json=body)
    assert r.status_code == 409 and r.json()["error"]["code"] == "candidate_missing"
    assert not _calls(settings, "production-review")


@pytest.mark.parametrize("checklist", [[], "drop-last", "reversed"])
def test_approve_needs_the_engines_whole_checklist(client, candidate, settings, checklist):
    body = _review(client)
    full = body["confirmed_checklist"]
    if checklist == "drop-last":
        body["confirmed_checklist"] = full[:-1]
    elif checklist == "reversed":
        assert len(full) > 1
        body["confirmed_checklist"] = full[::-1]
    else:
        body["confirmed_checklist"] = checklist
    r = client.post(f"{API}/production/review", json=body)
    assert r.status_code == 422 and r.json()["error"]["code"] == "checklist_incomplete"
    assert not _calls(settings, "production-review")


def test_approve_refused_when_the_engines_checklist_changed(client, candidate, settings):
    body = _review(client)
    body["confirmed_checklist"] = [*body["confirmed_checklist"][:-1], "An item it no longer has"]
    r = client.post(f"{API}/production/review", json=body)
    assert r.status_code == 409 and r.json()["error"]["code"] == "checklist_changed"
    assert r.json()["error"]["details"]["checklist"] == _view(client)["final_review"]["checklist"]
    assert not _calls(settings, "production-review")


def test_rebuilt_candidate_is_reported_before_the_revision(client, candidate, settings):
    """As the engine (candidate first): a candidate rebuilt since the dialog opened also
    changes the revision, and the refusal names the candidate."""
    body = _review(client, expected_candidate="0" * 64, expected_revision="1" * 64)
    r = client.post(f"{API}/production/review", json=body)
    assert r.status_code == 409 and r.json()["error"]["code"] == "candidate_changed"
    assert not _calls(settings, "production-review")


def test_review_revision_conflict(client, candidate, settings):
    body = _review(client, expected_revision="1" * 64)
    r = client.post(f"{API}/production/review", json=body)
    assert r.status_code == 409 and r.json()["error"]["code"] == "revision_conflict"


def test_review_refused_while_a_run_holds_the_lease(client, candidate, fake_cli):
    body = _review(client)
    fake_cli.env["FAKE_MODE"] = "production_busy"
    r = client.post(f"{API}/production/review", json=body)
    assert r.status_code == 409 and r.json()["error"]["code"] == "engine_busy"


def test_reviewer_name_refused_by_the_engine(client, candidate):
    r = client.post(f"{API}/production/review", json=_review(client, reviewer="test"))
    assert r.status_code == 422 and r.json()["error"]["code"] == "production_refused"
    assert "reviewer" in r.json()["error"]["message"]


def test_approve_refused_when_release_checks_fail(client, candidate, fake_cli):
    body = _review(client)
    fake_cli.env["FAKE_MODE"] = "production_release_fail"
    r = client.post(f"{API}/production/review", json=body)
    err = r.json()["error"]
    assert r.status_code == 409 and err["code"] == "release_blocked"
    assert err["details"]["findings"][0]["code"] == "research_gate_open"
    fake_cli.env["FAKE_MODE"] = "ok"
    assert _view(client)["final_review"]["status"] == "needs_final_review"


def test_approve_refused_on_a_damaged_history(client, candidate, fake_cli):
    fake_cli.env["FAKE_MODE"] = "production_history_damaged"
    v = _view(client)
    assert v["final_review"]["history"]["intact"] is False
    r = client.post(f"{API}/production/review", json=_review(client))
    assert r.status_code == 409 and r.json()["error"]["code"] == "history_tampered"
    assert r.json()["error"]["details"]["problems"]
    # a rejection is still recorded (the engine starts a new history)
    r = client.post(f"{API}/production/review", json=_review(client, "reject"))
    assert r.status_code == 200, r.text


def test_lost_answer_is_an_unknown_outcome(client, candidate, fake_cli):
    """The engine recorded the decision but its answer came too late: 504, and the next read
    reports what the engine did."""
    body = _review(client)
    client.app.state.ctx.engine.read_timeout = 2.5
    fake_cli.env["FAKE_MODE"] = "production_review_hang"
    r = client.post(f"{API}/production/review", json=body)
    assert r.status_code == 504 and r.json()["error"]["code"] == "engine_timeout"
    assert "unknown" in r.json()["error"]["message"]
    fake_cli.env["FAKE_MODE"] = "ok"
    assert _view(client)["final_review"]["status"] == "approved"


def test_engine_without_p2(client, candidate, fake_cli, settings):
    fake_cli.env["FAKE_MODE"] = "production_no_p2"
    assert _view(client)["review_supported"] is False
    r = client.post(f"{API}/production/review", json=_review(client, "reject"))
    assert r.status_code == 502 and r.json()["error"]["code"] == "engine_unsupported"
    assert not _calls(settings, "production-review")


def test_engine_candidate_changed_is_mapped():
    class Res:
        exit_code = 9
        stdout = json.dumps({"ok": False, "error": {
            "code": "candidate_changed", "exit_code": 9, "message": "not the one reviewed",
            "details": {"expected": "0" * 64, "current": "4" * 64}}})  # fmt: skip

    err = R._production_failure(Res(), "record the final review")
    assert err.status == 409 and err.code == "candidate_changed"
    assert err.details == {"current_candidate": "4" * 64}


# --------------------------------------------------------------------------- publishing


def test_publish_uses_the_candidates_chapters(client, ready, settings):
    _job(client, client.post(f"{API}/production/build", json=_release(client, chapters=True)))
    assert "--chapters" in _calls(settings, "resume")[-1]
    assert client.post(f"{API}/production/review", json=_review(client)).status_code == 200
    job = _job(client, client.post(f"{API}/production/build", json=_release(client, publish=True)))
    assert job["status"] == "succeeded", job
    assert "--chapters" in _calls(settings, "resume")[-1]


def test_publish_refused_when_the_engine_would_rebuild(client, candidate, settings):
    assert client.post(f"{API}/production/review", json=_review(client)).status_code == 200
    # the narration settings change after the approval: the engine would narrate again
    (_root(settings) / "narration-settings.json").write_text('{"provider": "local", "speed": 1.1}')
    v = _view(client)
    assert v["final_review"]["status"] == "approved"
    r = client.post(f"{API}/production/build", json=_release(client, publish=True))
    assert r.status_code == 409 and r.json()["error"]["code"] == "would_rebuild"
    assert len(_calls(settings, "resume")) == 1  # the candidate build only


def test_candidate_rebuilt_after_an_approval_needs_a_new_review(client, candidate, settings):
    """G4 approves the candidate, then an input changes: publishing is refused (the engine
    would rebuild), and building the candidate is allowed; the engine judges G4 stale."""
    assert client.post(f"{API}/production/review", json=_review(client)).status_code == 200
    first = _view(client)["candidate"]["manifest_sha256"]
    (_root(settings) / "narration-settings.json").write_text('{"provider": "local", "speed": 1.1}')
    plan = client.post(f"{API}/production/plan", json=_release(client)).json()
    assert plan["would_rebuild"] is True and plan["would_publish"] is False
    job = _job(client, client.post(f"{API}/production/build", json=_release(client)))
    assert job["status"] == "succeeded" and job["error_code"] == "awaiting_final_review"
    assert "earlier review was for another candidate" in job["message"]
    v = _view(client)
    assert v["candidate"]["manifest_sha256"] != first
    assert v["final_review"]["status"] == "final_review_stale"
    assert not (_root(settings) / "output/video.mp4").exists()


def test_new_candidate_after_a_rejection_is_reported_as_the_engine_does(client, candidate):
    """The engine reports a rejection before it compares candidates (P2), so a new candidate
    built after a rejection is still ``final_review_rejected``: the job's message must not say
    that it is the rejected candidate. Reviewing the new candidate then works."""
    first = _view(client)["candidate"]["manifest_sha256"]
    assert client.post(f"{API}/production/review",
                       json=_review(client, "reject", comment="x")).status_code == 200  # fmt: skip
    job = _job(client, client.post(f"{API}/production/build", json=_release(client, chapters=True)))
    assert job["error_code"] == "awaiting_final_review"
    assert "current decision is a rejection" in job["message"]
    assert "the candidate the final review rejected" not in job["message"]
    v = _view(client)
    assert v["candidate"]["manifest_sha256"] != first
    assert v["final_review"]["status"] == "final_review_rejected"
    assert v["final_review"]["review"]["candidate_manifest_sha256"] == first
    r = client.post(f"{API}/production/review", json=_review(client))
    assert r.status_code == 200, r.text
    assert r.json()["production"]["final_review"]["status"] == "approved"


def test_publishing_again_reports_nothing_changed(client, candidate, settings):
    assert client.post(f"{API}/production/review", json=_review(client)).status_code == 200
    job = _job(client, client.post(f"{API}/production/build", json=_release(client, publish=True)))
    assert job["message"] == "Final package published: output/video.mp4 and its files"
    published = (_root(settings) / "output/video.mp4").stat().st_mtime_ns
    job = _job(client, client.post(f"{API}/production/build", json=_release(client, publish=True)))
    assert job["status"] == "succeeded", job
    assert job["message"] == "Final package already published for this candidate: nothing changed"
    assert (_root(settings) / "output/video.mp4").stat().st_mtime_ns == published


def test_chapters_changed_after_an_approval_builds_a_new_candidate(client, candidate):
    assert client.post(f"{API}/production/review", json=_review(client)).status_code == 200
    plan = client.post(f"{API}/production/plan", json=_release(client)).json()
    assert plan["would_publish"] is True  # same candidate: Publish instead
    plan = client.post(f"{API}/production/plan", json=_release(client, chapters=True)).json()
    assert plan["would_publish"] is False
    job = _job(client, client.post(f"{API}/production/build", json=_release(client, chapters=True)))
    assert job["error_code"] == "awaiting_final_review"
    assert _view(client)["final_review"]["status"] == "final_review_stale"


def test_recorded_review_is_reported_when_the_state_cannot_be_read_again(client, candidate):
    """The engine recorded the decision; reading the state afterwards fails: the result is
    still returned (``production: null``) so the page reads the state itself."""
    body = _review(client, "reject")
    prod = client.app.state.ctx.production
    real, calls = prod.fresh, {"n": 0}

    async def flaky(project_id, root):
        calls["n"] += 1
        if calls["n"] > 1:  # the pre-check reads it; the read after the decision fails
            raise RuntimeError("boom")
        return await real(project_id, root)

    prod.fresh = flaky
    r = client.post(f"{API}/production/review", json=body)
    assert r.status_code == 200, r.text
    assert r.json()["result"]["decision"] == "reject" and r.json()["production"] is None
