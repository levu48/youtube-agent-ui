"""Text slides (engine D-140), on the fake engine.

The model drafts a scene's slide (``visuals-slide``, a job); a person edits it, places it at
the beginning or end of the scene or for the whole scene, or reviews the model's text, through
``visuals-edit``. The UI never draws or writes a slide itself.
"""

from __future__ import annotations

import json
from pathlib import Path

import pytest
from pydantic import ValidationError

from app.engine import commands
from app.visuals_schemas import SlideJobRequest, VisualsEditRequest
from tests.unit import test_visuals_api as base
from tests.unit.test_visuals_api import API, _job, _rev, _root, _view
from tests.unit.test_visuals_edit_api import _apply, _argv, _edit, _import

settings = base.settings
drafted = base.drafted
planned = base.planned

REV = "a" * 64
MD = "# Hoa Kỳ và Cuba năm 1961\n- Quan hệ hai nước căng thẳng\n- Washington chuẩn bị kế hoạch\n"


def _draft_slide(client, scene: str = "scene-001", **extra) -> dict:
    body = {"expected_revision": _rev(client), "scene_id": scene, "provider": "fixture", **extra}
    job = _job(client, client.post(f"{API}/visuals/slides", json=body))
    assert job["message"].startswith("Slide drafted"), job
    return next(c for c in _view(client)["candidates"][scene] if c["source_type"] == "slide")


def _shots(client, scene: str) -> list[dict]:
    sel = _view(client)["selection"]
    return next(s["shots"] for s in sel["scenes"] if s["scene_id"] == scene)


def _slide_set(**over) -> dict:
    return {"op": "slide.set", "scene_id": "scene-001", "markdown": MD,
            "reviewer": "Lan Nguyen", **over}  # fmt: skip


def test_slide_argv_is_allowlisted(tmp_path: Path):
    argv = commands.visuals_slide_args(
        tmp_path, scene_id="scene-002", provider="ollama", model="qwen3:8b", expect_revision=REV
    )
    assert argv == ["visuals-slide", f"--project-root={tmp_path}", "--scene=scene-002",
                    "--provider=ollama", "--model=qwen3:8b", "--renderer=basic",
                    f"--expect-revision={REV}", "--json"]  # fmt: skip
    commands.assert_allowlisted(argv)
    fixture = commands.visuals_slide_args(
        tmp_path, scene_id="scene-002", provider="fixture", model=None, expect_revision=REV
    )
    assert not any(a.startswith("--model") for a in fixture)
    for bad in (
        {"scene_id": "../x"},
        {"provider": "openai"},
        {"renderer": "/usr/bin/marp"},
        {"provider": "ollama", "model": None},
    ):
        kw = {"scene_id": "scene-001", "provider": "fixture", "model": None, **bad}
        with pytest.raises(commands.ArgumentError):
            commands.visuals_slide_args(tmp_path, expect_revision=REV, **kw)
    assert commands.CANDIDATE_ID_RE.fullmatch("scene-001-slide-0123456789")


@pytest.mark.parametrize(
    "op",
    [
        {"op": "slide.set", "scene_id": "scene-001", "markdown": "", "reviewer": "A"},
        {"op": "slide.set", "scene_id": "scene-001", "markdown": MD, "reviewer": "A",
         "renderer": "marp"},
        {"op": "slide.set", "scene_id": "scene-001", "markdown": "x" * 4001, "reviewer": "A"},
        {"op": "slide.place", "candidate_id": "scene-001-slide-0123456789", "place": "middle"},
        {"op": "slide.place", "candidate_id": "scene-001-slide-0123456789", "place": "end",
         "duration_seconds": 45},
        {"op": "slide.place", "candidate_id": "scene-001-slide-0123456789", "place": "end",
         "duration_seconds": 1},
        {"op": "slide.review", "candidate_id": "scene-001-slide-0123456789",
         "expected_candidate_sha256": "nope", "reviewer": "A"},
        {"op": "slide.review", "candidate_id": "scene-001-slide-0123456789",
         "expected_candidate_sha256": "a" * 64, "reviewer": "A", "extra": 1},
    ],
)  # fmt: skip
def test_malformed_slide_ops_never_reach_the_engine(op):
    with pytest.raises(ValidationError):
        VisualsEditRequest(expected_revision=REV, operations=[op])


def test_the_job_request_is_strict():
    with pytest.raises(ValidationError):
        SlideJobRequest(expected_revision=REV, scene_id="scene-001", provider="openai")
    with pytest.raises(ValidationError):
        SlideJobRequest(expected_revision=REV, scene_id="scene 1")


def test_the_view_says_slides_are_supported_with_the_limits(client, planned):
    ed = _view(client)["editing"]
    assert ed["slides"] is True
    assert ed["slide_limits"] == {"heading": 80, "bullet": 90, "bullets": 6,
                                  "seconds": [2.0, 30.0], "default_seconds": 5.0}  # fmt: skip


def test_the_model_drafts_a_slide_as_a_job_and_nothing_is_selected(client, planned, settings):
    c = _draft_slide(client)
    assert c["id"].startswith("scene-001-slide-") and c["kind"] == "slide"
    assert c["slide"]["origin"] == "llm" and c["placeholder"] is True
    assert c["slide"]["heading"] and c["slide"]["bullets"]
    assert _shots(client, "scene-001") == []
    argv = _argv(settings, "visuals-slide")
    assert "--provider=fixture" in argv and "--scene=scene-001" in argv
    # The image is served like any candidate's.
    img = client.get(f"{API}/visuals/candidates/{c['id']}/image", params={"sha256": c["sha256"]})
    assert img.status_code == 200 and img.headers["content-type"] == "image/png"


def test_an_ollama_draft_needs_a_running_ollama(client, planned, settings):
    body = {"expected_revision": _rev(client), "scene_id": "scene-001", "provider": "ollama"}
    r = client.post(f"{API}/visuals/slides", json=body)
    assert r.status_code == 503 and r.json()["error"]["code"] == "ollama_unavailable"
    assert "visuals-slide" not in base._calls(settings)


def test_a_stale_revision_is_refused_before_the_job(client, planned, settings):
    body = {"expected_revision": "b" * 64, "scene_id": "scene-001", "provider": "fixture"}
    r = client.post(f"{API}/visuals/slides", json=body)
    assert r.status_code == 409
    assert "visuals-slide" not in base._calls(settings)


def test_an_engine_without_slides_refuses(client, planned, fake_cli):
    fake_cli.env["FAKE_MODE"] = "no_slides"
    client.app.state.ctx.engine._subcommands = None  # drop the cached list
    assert _view(client)["editing"]["slides"] is False
    body = {"expected_revision": _rev(client), "scene_id": "scene-001", "provider": "fixture"}
    r = client.post(f"{API}/visuals/slides", json=body)
    assert r.status_code == 502 and r.json()["error"]["code"] == "engine_unsupported"


def test_edit_place_and_review_go_through_visuals_edit(client, planned, settings):
    llm = _draft_slide(client)
    # Fixture text cannot be reviewed: it must be edited.
    r = _edit(
        client,
        {
            "op": "slide.review",
            "candidate_id": llm["id"],
            "expected_candidate_sha256": llm["sha256"],
            "reviewer": "Lan Nguyen",
        },
    )
    assert r.status_code == 422
    assert r.json()["error"]["details"]["errors"][0]["code"] == "placeholder"
    # A person's edit, placed for the whole scene.
    r = _edit(client, _slide_set(based_on=llm["id"], place="whole"))
    assert r.status_code == 200, r.text
    res = r.json()["result"]
    new_id = res["slides"][0]["candidate_id"]
    assert new_id != llm["id"]
    stdin = json.loads((_root(settings) / "visuals-edit-stdin.json").read_text())
    assert stdin["operations"][0]["markdown"] == MD and "renderer" not in stdin["operations"][0]
    v = r.json()["visuals"]
    mine = next(c for c in v["candidates"]["scene-001"] if c["id"] == new_id)
    assert mine["slide"]["origin"] == "human" and mine["slide"]["author"] == "Lan Nguyen"
    assert _shots(client, "scene-001") == [
        {"candidate_id": new_id, "motion": "static", "fit": "contain"}
    ]
    # No rights clearance applies to a slide.
    bypass = {
        "op": "clearance.bypass",
        "candidate_id": new_id,
        "expected_candidate_sha256": mine["sha256"],
        "expected_rights_fingerprint": mine["rights_fingerprint"],
        "reviewer": "Lan",
    }
    r = _edit(client, bypass)
    assert r.status_code == 422
    assert r.json()["error"]["details"]["errors"][0]["code"] == "not_applicable"
    # Applied, it is the project's own, verified image.
    assert _apply(client).status_code == 200
    assets = json.loads((_root(settings) / "assets.json").read_text())["assets"]
    rec = next(a for a in assets.values() if a["kind"] == "slide")
    assert rec["rights_verified"] is True and rec["rights_basis"] == "self_authored"


def test_beginning_and_end_slides_sit_next_to_other_images(client, planned):
    photo = _import(client, "scene-001")
    r = _edit(client, {"op": "shots.set", "scene_id": "scene-001",
                       "shots": [{"candidate_id": photo["id"]}]})  # fmt: skip
    assert r.status_code == 200, r.text
    r = _edit(client, _slide_set(place="beginning", duration_seconds=7),
              _slide_set(markdown="# Kết thúc\n- Hết\n", place="end"))  # fmt: skip
    assert r.status_code == 200, r.text
    first, last = (s["candidate_id"] for s in r.json()["result"]["slides"])
    assert _shots(client, "scene-001") == [
        {"candidate_id": first, "motion": "static", "fit": "contain", "duration_seconds": 7},
        {"candidate_id": photo["id"]},
        {"candidate_id": last, "motion": "static", "fit": "contain", "duration_seconds": 5.0},
    ]
    # Whole scene: the slide is the only image, with no duration.
    r = _edit(client, {"op": "slide.place", "candidate_id": first, "place": "whole"})
    assert r.status_code == 200, r.text
    assert _shots(client, "scene-001") == [
        {"candidate_id": first, "motion": "static", "fit": "contain"}
    ]
    # A slide in the middle is refused by the engine.
    middle = [{"candidate_id": photo["id"]}, {"candidate_id": first},
              {"candidate_id": photo["id"]}]  # fmt: skip
    r = _edit(client, {"op": "shots.set", "scene_id": "scene-001", "shots": middle})
    assert r.status_code == 422
    assert r.json()["error"]["details"]["errors"][0]["code"] == "slide_placement"


def test_model_text_blocks_g3_until_a_person_reviews_it(client, planned, fake_cli, settings):
    # An Ollama draft (the fake needs no Ollama for the engine run; the backend's check is
    # bypassed by writing the candidate the way the engine's job would).
    llm = _draft_slide(client)
    assert llm["placeholder"] is True
    root = _root(settings)
    data = json.loads((root / "render/visuals/candidates.json").read_text())
    for c in data["candidates"]:
        if c["id"] == llm["id"]:
            c["placeholder"] = False
            c["rights"] = {
                "status": "accepted",
                "license_name": "Own text slide",
                "creator": "This project",
                "credit_line": None,
                "reasons": [],
            }
    (root / "render/visuals/candidates.json").write_text(json.dumps(data))
    import hashlib

    man = json.loads((root / "render/visuals/manifest.json").read_text())
    man["files"]["render/visuals/candidates.json"] = hashlib.sha256(
        (root / "render/visuals/candidates.json").read_bytes()
    ).hexdigest()
    (root / "render/visuals/manifest.json").write_text(json.dumps(man))
    assert _edit(client, {"op": "slide.place", "candidate_id": llm["id"],
                          "place": "whole"}).status_code == 200  # fmt: skip
    v = _view(client)
    assert any("no person has reviewed it" in u for u in v["report"]["unpublishable"])
    review = {"op": "slide.review", "candidate_id": llm["id"],
              "expected_candidate_sha256": "0" * 64, "reviewer": "Lan Nguyen"}  # fmt: skip
    r = _edit(client, review)
    assert r.json()["error"]["details"]["errors"][0]["code"] == "target_changed"
    r = _edit(client, {**review, "expected_candidate_sha256": llm["sha256"]})
    assert r.status_code == 200, r.text
    v = r.json()["visuals"]
    assert v["selection"]["slide_reviews"][0]["reviewer"] == "Lan Nguyen"
    assert not any(llm["id"] in u for u in v["report"]["unpublishable"])
