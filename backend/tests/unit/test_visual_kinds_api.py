"""Scene visual kinds and the project's visual style (engine D-139), on the fake engine.

A person may set a scene's kind to archival, document or chart (none allows generated
images) through ``draft-edit``; the engine allows that even after later-stage work. The
visual style ("archival": prefer real photographs) is recorded in input.json at creation, or
given to one draft run with ``draft --visual-strategy``.
"""

from __future__ import annotations

import json
from pathlib import Path

import pytest
from pydantic import ValidationError

from app.engine import commands
from app.schemas import DraftEditRequest, DraftJobCreate, ProjectCreate
from tests.conftest import PROJECT, wait_for

API = "/api/v1/projects/hcm-demo"


@pytest.fixture(autouse=True)
def revision_engine(fake_cli):
    fake_cli.env["FAKE_REVISION"] = "1"
    return fake_cli


def _root(settings) -> Path:
    return settings.projects_root_real / "hcm-demo"


def _draft(client, **body) -> dict:
    job_id = client.post(f"{API}/draft-jobs", json={"provider": "fixture", **body}).json()["job_id"]
    wait_for(lambda: client.get(f"/api/v1/jobs/{job_id}").json()["status"] == "succeeded")
    return client.get(f"{API}/draft/editable").json()


def _drafted(client) -> dict:
    assert client.post("/api/v1/projects", json=PROJECT).status_code == 201
    return _draft(client)


def _kinds(settings) -> dict[str, str]:
    board = json.loads((_root(settings) / "storyboard.draft.json").read_text("utf-8"))
    return {x["id"]: x["visual_brief"]["suggested_kind"] for x in board["scenes"]}


def _edit(client, revision, scenes, **body):
    return client.post(
        f"{API}/draft/edit",
        json={"expected_revision": revision, "storyboard": {"scenes": scenes}, **body},
    )


def test_argv_carries_the_visual_strategy(tmp_path: Path):
    spec = commands.CreateSpec(idea="An idea here", language="vi", duration_seconds=180,
                               visual_strategy="archival")  # fmt: skip
    argv = commands.create_args(tmp_path, spec)
    assert argv[-2:] == ["--visual-strategy=archival", "--draft-provider=none"]
    commands.assert_allowlisted(argv)
    draft = commands.draft_args(tmp_path, provider="fixture", model=None, from_stage="storyboard",
                                visual_strategy="mixed")  # fmt: skip
    assert draft[-1] == "--visual-strategy=mixed"
    commands.assert_allowlisted(draft)
    assert "--visual-strategy" not in " ".join(
        commands.draft_args(tmp_path, provider="fixture", model=None, from_stage="outline")
    )
    with pytest.raises(commands.ArgumentError):
        commands.draft_args(tmp_path, provider="fixture", model=None, from_stage="outline",
                            visual_strategy="generated")  # fmt: skip
    with pytest.raises(commands.ArgumentError, match="mixed or archival"):
        commands.assert_allowlisted([*draft[:-1], "--visual-strategy=generated"])
    commands.assert_allowlisted(commands.draft_help_args())


@pytest.mark.parametrize(
    "build",
    [
        lambda: ProjectCreate(**PROJECT, visual_strategy="generated"),
        lambda: DraftJobCreate(visual_strategy="illustration"),
        lambda: DraftEditRequest(expected_revision="a" * 64,
                                 storyboard={"scenes": [{"id": "scene-001",
                                                         "visual_kind": "illustration"}]}),
        lambda: DraftEditRequest(expected_revision="a" * 64,
                                 storyboard={"scenes": [{"id": "../x", "visual_kind": "chart"}]}),
        lambda: DraftEditRequest(expected_revision="a" * 64, storyboard={"scenes": []}),
        lambda: DraftEditRequest(expected_revision="a" * 64,
                                 storyboard={"scenes": [{"id": "scene-001", "visual_kind": "chart"},
                                                        {"id": "scene-001",
                                                         "visual_kind": "archival"}]}),
    ],
)  # fmt: skip
def test_invalid_values_are_refused_before_the_engine(build):
    with pytest.raises(ValidationError):
        build()


def test_create_records_the_visual_style(client, settings):
    r = client.post("/api/v1/projects", json={**PROJECT, "visual_strategy": "archival"})
    assert r.status_code == 201
    inp = json.loads((_root(settings) / "input.json").read_text("utf-8"))
    assert inp["visual_strategy"] == "archival"
    view = client.get(f"{API}/brief").json()
    assert view["visual_strategy"] == "archival" and view["visual_kinds_supported"] is True


def test_a_project_without_a_style_is_mixed(client):
    assert client.post("/api/v1/projects", json=PROJECT).status_code == 201
    assert client.get(f"{API}/brief").json()["visual_strategy"] == "mixed"


def test_a_draft_run_passes_its_style(client, settings):
    _drafted(client)
    _draft(client, from_stage="storyboard", visual_strategy="archival")
    argv = json.loads((_root(settings) / "draft-argv.json").read_text("utf-8"))
    assert "--visual-strategy=archival" in argv and "--from-stage=storyboard" in argv


def test_a_kind_change_goes_through_draft_edit(client, settings):
    d = _drafted(client)
    before = _kinds(settings)
    r = _edit(client, d["editing"]["revision"], [{"id": "scene-001", "visual_kind": "archival"}])
    assert r.status_code == 200, r.text
    body = r.json()["result"]
    assert body["storyboard"]["kinds_changed"] == ["scene-001"]
    view = r.json()["draft"]
    assert view["visual_kinds_supported"] is True
    assert {x["id"]: x["visual_kind"] for x in view["scenes"]} == {
        **before,
        "scene-001": "archival",
    }
    assert _kinds(settings) == {**before, "scene-001": "archival"}
    calls = [
        json.loads(ln) for ln in (_root(settings) / "edit-calls.jsonl").read_text().splitlines()
    ]
    saves = [c for c in calls if "--dry-run" not in c["argv"]]
    assert json.loads(saves[-1]["stdin"]) == {
        "storyboard": {"scenes": [{"id": "scene-001", "visual_kind": "archival"}]}
    }


def test_a_kind_change_is_allowed_after_later_work(client, settings):
    d = _drafted(client)
    (_root(settings) / "research-plan.json").write_text("{}", encoding="utf-8")
    r = _edit(client, d["editing"]["revision"], [{"id": "scene-001", "visual_kind": "chart"}])
    assert r.status_code == 200, r.text
    assert _kinds(settings)["scene-001"] == "chart"


def test_an_unknown_scene_is_refused_by_the_engine(client, settings):
    d = _drafted(client)
    before = _kinds(settings)
    r = _edit(client, d["editing"]["revision"], [{"id": "scene-999", "visual_kind": "chart"}])
    assert r.status_code == 422
    err = r.json()["error"]
    assert err["code"] == "invalid_edit"
    assert err["details"]["errors"] == [
        {"loc": "storyboard.scenes.0.id", "msg": "no scene 'scene-999'"}
    ]
    assert _kinds(settings) == before


def test_an_engine_without_kinds_refuses(client, settings, fake_cli):
    d = _drafted(client)
    fake_cli.env["FAKE_MODE"] = "no_visual_kinds"
    client.app.state.ctx.engine._visual_kinds = None  # drop the cached probe
    view = client.get(f"{API}/brief").json()
    assert view["visual_kinds_supported"] is False
    r = _edit(client, d["editing"]["revision"], [{"id": "scene-001", "visual_kind": "chart"}])
    assert r.status_code == 502 and r.json()["error"]["code"] == "engine_unsupported"
    r = client.post(f"{API}/draft-jobs", json={"provider": "fixture", "visual_strategy": "mixed"})
    assert r.status_code == 502
    assert not (_root(settings) / "edit-calls.jsonl").exists() or all(
        "storyboard" not in ln
        for ln in (_root(settings) / "edit-calls.jsonl").read_text().splitlines()
    )
