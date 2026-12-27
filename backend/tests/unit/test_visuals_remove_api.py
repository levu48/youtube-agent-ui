"""Remove an unused import (engine D-130, ``visuals-remove``), against the fake engine."""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from app.engine import commands
from app.engine.runner import EngineResult
from tests.fake_visuals import png
from tests.unit import test_visuals_api as base
from tests.unit.test_visuals_api import API, _rev, _root, _upload, _view
from tests.unit.test_visuals_edit_api import _apply, _argv, _clear_op, _edit

settings = base.settings
drafted = base.drafted
planned = base.planned
acquired = base.acquired


def _import(client, rgb=(10, 200, 30), scene: str = "scene-002") -> dict:
    r = _upload(client, _rev(client), png(640, 360, rgb), scene_id=scene, kind="archival")
    assert r.status_code == 200, r.text
    cid = r.json()["result"]["candidate_id"]
    return next(c for c in r.json()["visuals"]["candidates"][scene] if c["id"] == cid)


def _remove(client, c: dict, **over):
    body = {"expected_revision": _rev(client), "expected_sha256": c["sha256"], **over}
    return client.post(f"{API}/visuals/candidates/{c['id']}/remove", json=body)


def _ids(v: dict) -> set[str]:
    return {c["id"] for cs in v["candidates"].values() for c in cs}


def _removes(settings) -> int:
    path = _root(settings) / "visuals-calls.jsonl"
    return path.read_text().count('"visuals-remove"') if path.exists() else 0


def test_an_unused_import_is_removed_and_its_files_deleted(client, planned, settings):
    c = _import(client)
    assert _view(client)["editing"]["remove"] is True
    r = _remove(client, c)
    assert r.status_code == 200, r.text
    res = r.json()["result"]
    assert res["candidate_id"] == c["id"] and res["scene_id"] == "scene-002"
    assert c["id"] not in _ids(r.json()["visuals"])
    # Engine D-131: nothing else uses them, so the image and its original are deleted.
    assert res["deleted_files"][0] == c["local_path"]
    assert res["deleted_files"][1].startswith("render/visuals/originals/")
    assert not any((_root(settings) / f).exists() for f in res["deleted_files"])
    assert res["kept_files"] == [] and res["notes"] == []
    argv = _argv(settings, "visuals-remove")
    assert f"--candidate={c['id']}" in argv and "--json" in argv
    assert any(a.startswith("--expect-revision=") for a in argv)


def test_a_chosen_import_is_refused_with_its_use(client, planned):
    c = _import(client)
    ops = {"op": "shots.set", "scene_id": "scene-002", "shots": [{"candidate_id": c["id"]}]}
    assert _edit(client, ops).status_code == 200
    r = _remove(client, c)
    assert r.status_code == 409 and r.json()["error"]["code"] == "candidate_in_use"
    [use] = r.json()["error"]["details"]["uses"]
    assert use["kind"] == "shot" and use["scene_ids"] == ["scene-002"] and use["message"]
    assert c["id"] in _ids(_view(client))


def test_a_cleared_import_is_refused_until_revoked(client, planned):
    c = _import(client)
    assert _edit(client, _clear_op(c)).status_code == 200
    r = _remove(client, c)
    assert r.status_code == 409
    assert [u["kind"] for u in r.json()["error"]["details"]["uses"]] == ["clearance"]
    why = "Imported by mistake; this image will not be used in the video."
    revoke = {"op": "clearance.revoke", "candidate_id": c["id"], "reviewer": "Lan Nguyen",
              "reason": why}  # fmt: skip
    assert _edit(client, revoke).status_code == 200
    assert _remove(client, c).status_code == 200


def test_an_applied_import_is_removable_once_a_later_apply_replaced_it(client, planned):
    a, b = _import(client), _import(client, (200, 30, 10))
    shots = {"op": "shots.set", "scene_id": "scene-002", "shots": [{"candidate_id": a["id"]}]}
    assert _edit(client, shots).status_code == 200
    assert _apply(client).status_code == 200
    # No longer chosen: the draft still shows it.
    assert _edit(client, {"op": "shots.clear", "scene_id": "scene-002"}).status_code == 200
    r = _remove(client, a)
    assert r.status_code == 409
    [use] = r.json()["error"]["details"]["uses"]
    assert use["kind"] == "applied" and use["scene_ids"] == ["scene-002"]
    # A later apply shows another image instead.
    shots["shots"] = [{"candidate_id": b["id"]}]
    assert _edit(client, shots).status_code == 200
    assert _apply(client).status_code == 200
    assert _remove(client, a).status_code == 200


def test_a_search_result_is_not_removable(client, acquired):
    c = next(c for cs in _view(client)["candidates"].values() for c in cs
             if c["source_type"] != "import" and c["sha256"])  # fmt: skip
    r = _remove(client, c)
    assert r.status_code == 409 and r.json()["error"]["code"] == "not_removable"


def test_backend_refusals_run_no_engine_command(client, planned, settings):
    c = _import(client)
    r = _remove(client, c, expected_sha256="0" * 64)
    assert r.status_code == 409 and r.json()["error"]["code"] == "image_changed"
    r = _remove(client, c, expected_revision="f" * 64)
    assert r.status_code == 409 and r.json()["error"]["code"] == "revision_conflict"
    body = {"expected_revision": _rev(client), "expected_sha256": c["sha256"]}
    r = client.post(f"{API}/visuals/candidates/..%2Fx/remove", json=body)
    assert r.status_code in (400, 404)
    r = _remove(client, {**c, "id": "scene-002-imp-0000000000"})
    assert r.status_code == 404
    r = _remove(client, c, expected_sha256="not-a-hash")
    assert r.status_code == 422
    assert _removes(settings) == 0 and c["id"] in _ids(_view(client))


def test_an_engine_without_visuals_remove_offers_nothing(client, planned, fake_cli, settings):
    c = _import(client)
    fake_cli.env["FAKE_MODE"] = "no_visuals_remove"
    client.app.state.ctx.engine._subcommands = None  # read the engine's commands again
    assert _view(client)["editing"]["remove"] is False
    r = _remove(client, c)
    assert r.status_code == 502 and r.json()["error"]["code"] == "engine_unsupported"
    assert _removes(settings) == 0


@pytest.mark.parametrize("cid", ["", "../x", "scene-002-imp-x;rm", "a" * 300])
def test_the_argv_builder_refuses_anything_but_a_candidate_id(cid):
    with pytest.raises(commands.ArgumentError):
        commands.visuals_remove_args(Path("/tmp/p"), expect_revision="a" * 64, candidate_id=cid)


def test_the_argv_is_one_element_per_option():
    argv = commands.visuals_remove_args(
        Path("/tmp/p"), expect_revision="a" * 64, candidate_id="scene-002-imp-0123456789"
    )
    assert argv[0] == "visuals-remove" and "--candidate=scene-002-imp-0123456789" in argv
    assert argv[-1] == "--json" and f"--expect-revision={'a' * 64}" in argv


def test_the_result_keeps_only_safe_paths_and_short_notes(client, planned, monkeypatch):
    """The engine's file lists and notes are untrusted output: only image-store paths pass,
    and notes are redacted and capped."""
    c = _import(client)
    eng = client.app.state.ctx.engine

    async def fake_remove(root, *, candidate_id, expect_revision):
        out = {"ok": True, "candidate_id": candidate_id, "scene_id": "scene-002",
               "revision": "a" * 64,
               "deleted_files": [f"render/visuals/candidates/{'b' * 64}.png", "/etc/passwd",
                                 "render/visuals/../../x.png", 7],
               "kept_files": [f"render/visuals/originals/{'c' * 64}.jpg", "assets/images/x.png"],
               "notes": ["x" * 900, "", 3, *[f"note {i}" for i in range(20)]]}  # fmt: skip
        return EngineResult(argv=["ytagent"], exit_code=0, stdout=json.dumps(out), stderr="",
                            elapsed=0.1)  # fmt: skip

    monkeypatch.setattr(eng, "visuals_remove", fake_remove)
    r = _remove(client, c)
    assert r.status_code == 200, r.text
    res = r.json()["result"]
    assert res["deleted_files"] == [f"render/visuals/candidates/{'b' * 64}.png"]
    assert res["kept_files"] == [f"render/visuals/originals/{'c' * 64}.jpg"]
    assert len(res["notes"]) == 10 and len(res["notes"][0]) == 500


def test_an_altered_original_is_left_and_the_engine_says_why(client, planned, settings):
    """As the engine (D-131): a file whose bytes no longer match its name is never deleted and
    is reported only in ``notes``, which the route passes through."""
    c = _import(client)
    originals = _root(settings) / "render/visuals/originals"
    original = next(originals.glob(f"{c['original_sha256']}.*"))
    original.write_bytes(b"not the original any more")
    r = _remove(client, c)
    assert r.status_code == 200, r.text
    res = r.json()["result"]
    rel = original.relative_to(_root(settings)).as_posix()
    assert res["deleted_files"] == [c["local_path"]] and res["kept_files"] == []
    assert res["notes"] == [
        f"{rel}: left untouched (not a regular file with the bytes its name says)"
    ]
    assert original.read_bytes() == b"not the original any more"


def test_a_symlinked_image_is_never_deleted(client, planned, settings, tmp_path):
    c = _import(client)
    image = _root(settings) / c["local_path"]
    outside = tmp_path / "outside.png"
    outside.write_bytes(image.read_bytes())
    image.unlink()
    image.symlink_to(outside)
    r = _remove(client, c)
    assert r.status_code == 200, r.text
    res = r.json()["result"]
    assert image.is_symlink() and outside.is_file()
    assert c["local_path"] not in res["deleted_files"]
    assert res["notes"][0].startswith(f"{c['local_path']}: left untouched")


def test_an_engine_before_d131_reports_no_deletions(client, planned, monkeypatch):
    """An engine without D-131 keeps every file and has no ``deleted_files``: the route says
    so with ``null``, never an empty list the page would read as "nothing to delete"."""
    c = _import(client)
    eng = client.app.state.ctx.engine
    kept = [f"render/visuals/candidates/{'b' * 64}.png", f"render/visuals/originals/{'c' * 64}.png"]

    async def old_remove(root, *, candidate_id, expect_revision):
        out = {"ok": True, "candidate_id": candidate_id, "scene_id": "scene-002",
               "sha256": "d" * 64, "revision": "a" * 64, "kept_files": kept}  # fmt: skip
        return EngineResult(argv=["ytagent"], exit_code=0, stdout=json.dumps(out), stderr="",
                            elapsed=0.1)  # fmt: skip

    monkeypatch.setattr(eng, "visuals_remove", old_remove)
    r = _remove(client, c)
    assert r.status_code == 200, r.text
    res = r.json()["result"]
    assert res["deleted_files"] is None and res["kept_files"] == kept and res["notes"] == []
