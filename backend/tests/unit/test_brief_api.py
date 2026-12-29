"""Edit the project brief (engine D-136 ``input-edit``), on the fake engine.

The brief is input.json: the topic, audience, tone, guidance and duration the drafting prompt
uses. The engine checks the revision and writes it; the UI never writes input.json, and
nothing is regenerated until the person starts a draft job.
"""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from app.engine import commands
from tests.conftest import PROJECT, wait_for
from tests.unit.test_jobs import _start, _terminal

API = "/api/v1/projects/hcm-demo"


@pytest.fixture
def project(client, fake_cli):
    fake_cli.env["FAKE_REVISION"] = "1"
    assert client.post("/api/v1/projects", json=PROJECT).status_code == 201
    return client


def _input(settings) -> dict:
    return json.loads((settings.projects_root / "hcm-demo" / "input.json").read_text())


def _save(client, **fields):
    rev = client.get(f"{API}/brief").json()["revision"]
    return client.post(f"{API}/brief", json={"expected_revision": rev, **fields})


def test_brief_argv_is_allowlisted(tmp_path: Path):
    rev = "a" * 64
    argv = commands.input_edit_args(tmp_path, expect_revision=rev, dry_run=True)
    assert argv == ["input-edit", f"--project-root={tmp_path}", f"--expect-revision={rev}",
                    "--json", "--dry-run"]  # fmt: skip
    commands.assert_allowlisted(argv)
    with pytest.raises(commands.ArgumentError, match="not allowed"):
        commands.assert_allowlisted([*argv, "--replace-edits"])
    with pytest.raises(commands.ArgumentError, match="revision"):
        commands.input_edit_args(tmp_path, expect_revision="nope")


def test_the_brief_is_read_from_input_json(project):
    view = project.get(f"{API}/brief").json()
    assert view["supported"] is True and view["reason"] is None
    assert len(view["revision"]) == 64
    assert view["brief"] == {
        "idea": PROJECT["idea"], "language": "vi", "duration_seconds": 180,
        "audience": PROJECT["audience"], "tone": PROJECT["tone"], "guidance": PROJECT["guidance"],
    }  # fmt: skip
    assert view["input_changed_since_draft"] is None  # no draft yet


def test_saving_changes_only_the_fields_sent(project, settings, tmp_root):
    before = _input(settings)
    r = _save(project, idea="A sharper topic for the film", guidance=None, duration_seconds=240)
    assert r.status_code == 200, r.text
    out = r.json()
    assert sorted(out["result"]["changed"]) == [
        "editorial_guidance", "idea", "target_duration_seconds"]  # fmt: skip
    after = _input(settings)
    assert after["idea"] == "A sharper topic for the film"
    assert after["editorial_guidance"] is None
    assert after["target_duration_seconds"] == 240
    assert after["language"] == before["language"] and after["tone"] == before["tone"]
    assert out["brief"]["brief"]["idea"] == "A sharper topic for the film"
    assert out["brief"]["revision"] == out["result"]["revision"]
    # The patch went on stdin in input.json's names, never on the command line.
    argv = json.loads((settings.projects_root / "hcm-demo" / "argv.json").read_text())
    assert argv[0] == "create"


def test_an_emptied_optional_field_is_cleared(project, settings):
    assert _save(project, audience="  ").status_code == 200
    assert _input(settings)["audience"] is None


def test_a_dry_run_writes_nothing(project, settings):
    before = _input(settings)
    r = _save(project, idea="Only checking this topic", dry_run=True)
    assert r.status_code == 200 and r.json()["result"]["dry_run"] is True
    assert _input(settings) == before


@pytest.mark.parametrize(
    "body",
    [
        {},  # nothing to change
        {"idea": "x"},  # too short
        {"tone": None},
        {"duration_seconds": 30},
        {"duration_seconds": "240"},
        {"language": "en"},  # fixed
        {"unknown": 1},
    ],
)
def test_invalid_briefs_are_refused_before_the_engine(project, settings, body):
    before = _input(settings)
    r = _save(project, **body)
    assert r.status_code == 422, r.text
    assert _input(settings) == before


def test_a_stale_revision_is_refused(project, settings):
    before = _input(settings)
    r = project.post(f"{API}/brief", json={"expected_revision": "b" * 64, "idea": "Another topic"})
    assert r.status_code == 409 and r.json()["error"]["code"] == "revision_conflict"
    assert _input(settings) == before


def test_engine_refusals_are_mapped(project, fake_cli):
    fake_cli.env["FAKE_MODE"] = "brief_conflict"
    r = _save(project, idea="A topic during a draft run")
    assert r.status_code == 409 and r.json()["error"]["code"] == "engine_conflict"


def test_an_engine_without_input_edit_cannot_edit_the_brief(project, fake_cli):
    fake_cli.env["FAKE_MODE"] = "no_input_edit"
    view = project.get(f"{API}/brief").json()
    assert view["supported"] is False and "input-edit" in view["reason"]
    r = project.post(
        f"{API}/brief", json={"expected_revision": view["revision"], "idea": "Topic x"}
    )
    assert r.status_code == 502 and r.json()["error"]["code"] == "engine_unsupported"


def test_after_a_draft_the_brief_change_is_flagged_until_the_next_draft(project):
    job = _start(project)
    wait_for(lambda: _terminal(project, job))
    assert project.get(f"{API}/brief").json()["input_changed_since_draft"] is False
    r = _save(project, tone="Lively and personal")
    assert r.json()["result"]["draft_needs_regeneration"] is True
    assert project.get(f"{API}/brief").json()["input_changed_since_draft"] is True
    job = _start(project)
    wait_for(lambda: _terminal(project, job))
    assert project.get(f"{API}/brief").json()["input_changed_since_draft"] is False


def test_an_archived_brief_is_read_only(project):
    rev = project.get(f"{API}/brief").json()["revision"]
    project.post(f"{API}/archive")
    view = project.get(f"{API}/brief").json()
    assert view["supported"] is False and "archived" in view["reason"]
    r = project.post(f"{API}/brief", json={"expected_revision": rev, "idea": "Archived topic"})
    assert r.status_code == 409 and r.json()["error"]["code"] == "project_archived"


def test_no_brief_edit_while_a_job_runs(project, fake_cli):
    fake_cli.env["FAKE_MODE"] = "slow"
    job = _start(project)
    fake_cli.env["FAKE_MODE"] = "ok"
    r = _save(project, idea="A topic while drafting")
    assert r.status_code == 409 and r.json()["error"]["code"] == "job_conflict"
    project.post(f"/api/v1/jobs/{job}/cancel")
    wait_for(lambda: _terminal(project, job))


def test_the_brief_says_when_a_job_is_running(project, fake_cli):
    fake_cli.env["FAKE_MODE"] = "slow"
    job = _start(project)
    fake_cli.env["FAKE_MODE"] = "ok"
    view = project.get(f"{API}/brief").json()
    assert view["supported"] is False and "job is running" in view["reason"]
    project.post(f"/api/v1/jobs/{job}/cancel")
    wait_for(lambda: _terminal(project, job))


def test_after_a_brief_change_the_draft_is_stale_until_generated_again(project):
    job = _start(project)
    wait_for(lambda: _terminal(project, job))
    _save(project, tone="Lively and personal")
    editing = project.get(f"{API}/draft/editable").json()["editing"]
    assert editing["can_edit"] is False  # as the engine: draft-check fails until regenerated
