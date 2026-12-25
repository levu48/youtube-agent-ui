"""Edit details of an imported image: the engine imports the original it stored again, for the
same scene, which replaces the candidate (same ID) with the new details (fake engine)."""

from __future__ import annotations

import os

import pytest

from tests.fake_visuals import png
from tests.unit import test_visuals_api as base
from tests.unit.test_visuals_api import API, _calls, _rev, _root, _upload, _view
from tests.unit.test_visuals_edit_api import _argv, _clear_op, _edit

settings = base.settings
drafted = base.drafted
planned = base.planned
acquired = base.acquired

DATA = png(640, 360, (10, 200, 30))


@pytest.fixture
def imported(client, planned) -> dict:
    r = _upload(client, _rev(client), DATA, scene_id="scene-002", kind="archival")
    assert r.status_code == 200, r.text
    cid = r.json()["result"]["candidate_id"]
    return next(c for c in r.json()["visuals"]["candidates"]["scene-002"] if c["id"] == cid)


def _reimport(client, c: dict, **over):
    body = {
        "expected_revision": _rev(client),
        "expected_sha256": c["sha256"],
        "kind": "archival",
        "provenance": "Photographed by the project team in 2024 for this video.",
        "title": "Harbour, edited",
        "creator": "Nguyễn Văn A",
        "source_url": "https://project.example/harbour",
        "license_name": "CC BY 4.0",
        "license_url": "https://creativecommons.org/licenses/by/4.0/",
        "attribution": "Photo: Nguyễn Văn A, CC BY 4.0",
        **over,
    }
    return client.post(f"{API}/visuals/candidates/{c['id']}/reimport", json=body)


def _imports(v: dict) -> list[dict]:
    return [c for cs in v["candidates"].values() for c in cs if c["source_type"] == "import"]


def test_new_details_replace_the_candidate_from_its_stored_original(client, imported, settings):
    assert imported["original_sha256"]
    r = _reimport(client, imported)
    assert r.status_code == 200, r.text
    res = r.json()["result"]
    assert res["candidate_id"] == imported["id"] and res["replaced"] is True
    # the engine got the stored original on stdin (no path from the browser), for the same scene
    assert (_root(settings) / "visuals-import-stdin.bin").read_bytes() == DATA
    argv = _argv(settings, "visuals-import")
    assert "--stdin" in argv and "--scene=scene-002" in argv and "--creator=Nguyễn Văn A" in argv
    imps = _imports(r.json()["visuals"])
    assert [c["id"] for c in imps] == [imported["id"]]  # one entry, not a second
    now = imps[0]
    assert now["title"] == "Harbour, edited" and now["rights"]["creator"] == "Nguyễn Văn A"
    assert now["rights"]["license_url"] == "https://creativecommons.org/licenses/by/4.0/"
    assert now["sha256"] == imported["sha256"]


def test_a_clearance_stops_counting_after_the_details_change(client, imported):
    assert _edit(client, _clear_op(imported)).status_code == 200
    before = next(c for c in _imports(_view(client)) if c["id"] == imported["id"])
    r = _reimport(client, before)
    assert r.status_code == 200, r.text
    after = next(c for c in _imports(r.json()["visuals"]) if c["id"] == imported["id"])
    assert after["rights_fingerprint"] != before["rights_fingerprint"]  # the clearance's binding


def test_an_image_changed_since_it_was_opened_is_refused(client, imported, settings):
    r = _reimport(client, imported, expected_sha256="0" * 64)
    assert r.status_code == 409 and r.json()["error"]["code"] == "image_changed"
    assert _calls(settings).count("visuals-import") == 1  # only the first import


def test_a_stale_revision_is_refused(client, imported, settings):
    r = _reimport(client, imported, expected_revision="0" * 64)
    assert r.status_code == 409 and r.json()["error"]["code"] == "revision_conflict"
    assert _calls(settings).count("visuals-import") == 1


def test_only_an_import_can_be_edited(client, acquired, settings):
    c = next(
        c for cs in _view(client)["candidates"].values() for c in cs if c["source_type"] != "import"
    )
    r = _reimport(client, c)
    assert r.status_code == 409 and r.json()["error"]["code"] == "not_an_import"
    assert "visuals-import" not in _calls(settings)


def test_a_missing_or_altered_original_is_refused(client, imported, settings):
    originals = _root(settings) / "render/visuals/originals"
    f = next(originals.iterdir())
    f.write_bytes(b"\x89PNG other bytes")  # altered: its hash no longer names it
    r = _reimport(client, imported)
    assert r.status_code == 409 and r.json()["error"]["code"] == "image_integrity"
    f.unlink()
    r = _reimport(client, imported)
    assert r.status_code == 409 and r.json()["error"]["code"] == "image_integrity"
    assert "missing" in r.json()["error"]["message"]
    assert _calls(settings).count("visuals-import") == 1


def test_a_symlinked_original_is_never_followed(client, imported, settings, tmp_path):
    originals = _root(settings) / "render/visuals/originals"
    f = next(originals.iterdir())
    outside = tmp_path / "outside.png"
    outside.write_bytes(f.read_bytes())
    f.unlink()
    os.symlink(outside, f)
    r = _reimport(client, imported)
    assert r.status_code == 409 and r.json()["error"]["code"] == "image_integrity"
    assert _calls(settings).count("visuals-import") == 1


def test_fields_are_validated(client, imported, settings):
    r = _reimport(client, imported, provenance="short")
    assert r.status_code == 422
    r = _reimport(client, imported, source_url="http://project.example/x")
    assert r.status_code == 422
    r = client.post(f"{API}/visuals/candidates/..%2Fx/reimport", json={})
    assert r.status_code in (400, 404, 422)
    assert _calls(settings).count("visuals-import") == 1
