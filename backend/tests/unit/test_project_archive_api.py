"""Archive (UI only, read-only) and Delete (engine D-135 ``project-delete``) of a project.

Archive hides a project and refuses every state-changing request on it until it is
unarchived; nothing in the engine project changes. Delete asks the engine to move the folder
to the Trash, then forgets the project; the UI itself never deletes engine files.
"""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from app.engine import commands
from tests.conftest import PROJECT, wait_for
from tests.unit.test_jobs import FIXTURE_JOB, _start, _terminal

API = "/api/v1/projects/hcm-demo"


@pytest.fixture
def project(client):
    assert client.post("/api/v1/projects", json=PROJECT).status_code == 201
    return client


def _trash(tmp_root: Path) -> Path:
    return tmp_root / "projects" / ".fake-trash"


def test_delete_argv_is_allowlisted(tmp_path: Path):
    root = tmp_path / "hcm-demo"
    argv = commands.project_delete_args(root, confirm_name="hcm-demo")
    assert argv == ["project-delete", f"--project-root={root}", "--confirm-name=hcm-demo",
                    "--json"]  # fmt: skip
    commands.assert_allowlisted(argv)
    with pytest.raises(commands.ArgumentError, match="folder name"):
        commands.project_delete_args(root, confirm_name="other")
    with pytest.raises(commands.ArgumentError):
        commands.project_delete_args(root, confirm_name="../x")
    with pytest.raises(commands.ArgumentError, match="not allowed"):
        commands.assert_allowlisted([*argv, "--force"])


# =========================================================================== archive


def test_archive_hides_and_locks_until_unarchived(project, settings):
    client = project
    r = client.post(f"{API}/archive")
    assert r.status_code == 200, r.text
    assert r.json()["archived_at"]
    listed = {p["id"]: p for p in client.get("/api/v1/projects").json()}
    assert listed["hcm-demo"]["archived_at"]
    # Read-only: reading works, every action is refused before any route runs.
    assert client.get(API).status_code == 200
    for path, body in (("draft-jobs", FIXTURE_JOB), ("draft/approve", {}),
                       ("visuals/edit", {}), ("research/plan", {})):  # fmt: skip
        r = client.post(f"{API}/{path}", json=body)
        assert r.status_code == 409, (path, r.text)
        assert r.json()["error"]["code"] == "project_archived"
    # The engine project itself is untouched.
    assert (settings.projects_root / "hcm-demo" / "input.json").is_file()
    r = client.post(f"{API}/unarchive")
    assert r.status_code == 200 and r.json()["archived_at"] is None
    assert client.post(f"{API}/draft-jobs", json=FIXTURE_JOB).status_code == 202


def test_archiving_twice_keeps_the_first_time(project):
    first = project.post(f"{API}/archive").json()["archived_at"]
    assert project.post(f"{API}/archive").json()["archived_at"] == first


def test_archive_is_refused_while_a_job_runs(project, fake_cli):
    fake_cli.env["FAKE_MODE"] = "slow"
    job_id = _start(project)
    r = project.post(f"{API}/archive")
    assert r.status_code == 409 and r.json()["error"]["code"] == "job_conflict"
    project.post(f"/api/v1/jobs/{job_id}/cancel")
    wait_for(lambda: _terminal(project, job_id))
    assert project.post(f"{API}/archive").status_code == 200


def test_a_job_is_never_submitted_on_an_archived_project(project, app):
    project.post(f"{API}/archive")
    from app.errors import ApiError

    with pytest.raises(ApiError) as exc:
        app.state.ctx.jobs.submit("hcm-demo", "draft", ["draft", "--json"], {})
    assert exc.value.code == "project_archived"


def test_archive_of_an_unknown_project_is_404(client):
    assert client.post("/api/v1/projects/nope/archive").status_code == 404
    assert client.post("/api/v1/projects/nope/unarchive").status_code == 404


# =========================================================================== delete


def test_delete_moves_the_folder_to_the_trash_and_forgets_the_project(project, settings, tmp_root):
    client = project
    job_id = _start(client)
    wait_for(lambda: _terminal(client, job_id))
    log = Path(settings.logs_dir) / f"{job_id}.log"
    assert log.exists()
    r = client.post(f"{API}/delete", json={"confirm_name": "hcm-demo"})
    assert r.status_code == 200, r.text
    assert r.json()["id"] == "hcm-demo"
    assert r.json()["trashed_to"].endswith("/.fake-trash/hcm-demo")
    assert not (settings.projects_root / "hcm-demo").exists()
    assert (_trash(tmp_root) / "hcm-demo" / "input.json").is_file()
    assert client.get(API).status_code == 404
    assert "hcm-demo" not in {p["id"] for p in client.get("/api/v1/projects").json()}
    assert client.get(f"/api/v1/jobs/{job_id}").status_code == 404
    assert not log.exists()
    # The slug is free again; a trashed project is not offered for re-adding.
    assert client.get("/api/v1/projects/discoverable").json() == []
    assert client.post("/api/v1/projects", json=PROJECT).status_code == 201


def test_delete_works_on_an_archived_project(project, settings):
    project.post(f"{API}/archive")
    r = project.post(f"{API}/delete", json={"confirm_name": "hcm-demo"})
    assert r.status_code == 200, r.text
    assert not (settings.projects_root / "hcm-demo").exists()


def test_delete_needs_the_exact_name_and_runs_nothing_otherwise(project, settings):
    for name in ("HCM-DEMO", "hcm-dem", "hcm-demo2"):
        r = project.post(f"{API}/delete", json={"confirm_name": name})
        assert r.status_code == 422, name
        assert r.json()["error"]["code"] == "confirm_mismatch"
    assert project.post(f"{API}/delete", json={}).status_code == 422
    assert (settings.projects_root / "hcm-demo" / "input.json").is_file()
    assert project.get(API).status_code == 200


def test_delete_is_refused_while_a_job_runs(project, fake_cli, settings):
    fake_cli.env["FAKE_MODE"] = "slow"
    job_id = _start(project)
    r = project.post(f"{API}/delete", json={"confirm_name": "hcm-demo"})
    assert r.status_code == 409 and r.json()["error"]["code"] == "job_conflict"
    assert (settings.projects_root / "hcm-demo").is_dir()
    project.post(f"/api/v1/jobs/{job_id}/cancel")
    wait_for(lambda: _terminal(project, job_id))


@pytest.mark.parametrize(
    ("mode", "status", "code"),
    [("delete_busy", 409, "project_busy"), ("trash_unavailable", 409, "trash_unavailable")],
)
def test_engine_refusals_keep_the_project(project, fake_cli, settings, mode, status, code):
    fake_cli.env["FAKE_MODE"] = mode
    r = project.post(f"{API}/delete", json={"confirm_name": "hcm-demo"})
    assert r.status_code == status and r.json()["error"]["code"] == code, r.text
    assert r.json()["error"]["message"]
    assert (settings.projects_root / "hcm-demo" / "input.json").is_file()
    assert project.get(API).status_code == 200


def test_an_engine_without_project_delete_is_unsupported(project, fake_cli, settings):
    fake_cli.env["FAKE_MODE"] = "no_project_delete"
    r = project.post(f"{API}/delete", json={"confirm_name": "hcm-demo"})
    assert r.status_code == 502 and r.json()["error"]["code"] == "engine_unsupported"
    assert (settings.projects_root / "hcm-demo").is_dir()
    caps = project.get("/api/v1/system/engine").json()["capabilities"]
    assert "project-delete" not in caps


def test_capabilities_list_project_delete(client):
    assert "project-delete" in client.get("/api/v1/system/engine").json()["capabilities"]


def test_a_missing_folder_is_only_forgotten(project, settings):
    root = settings.projects_root / "hcm-demo"
    for f in root.iterdir():
        f.unlink()
    root.rmdir()
    r = project.post(f"{API}/delete", json={"confirm_name": "hcm-demo"})
    assert r.status_code == 200, r.text
    assert r.json()["trashed_to"] is None
    assert project.get(API).status_code == 404


def test_delete_runs_the_engine_with_the_confirmed_name(project, settings, tmp_root):
    project.post(f"{API}/delete", json={"confirm_name": "hcm-demo"})
    argv = json.loads((_trash(tmp_root) / "hcm-demo" / "argv.json").read_text())
    assert argv[0] == "create"  # the project's own files moved intact


def test_an_archive_landing_mid_request_still_stops_the_write(project, app):
    """The guard checks when a request arrives; a write that takes the project's reservation
    later (an upload received first, then imported) is checked again under it."""
    from app.errors import ApiError

    jobs = app.state.ctx.jobs
    project.post(f"{API}/archive")
    with pytest.raises(ApiError) as exc, jobs.exclusive("hcm-demo"):
        pass
    assert exc.value.code == "project_archived"
    with jobs.exclusive("hcm-demo", allow_archived=True):  # archive and delete themselves
        pass


def test_a_visuals_import_archived_mid_upload_is_refused(project, app, monkeypatch):
    from app.api import visuals_routes

    async def no_precheck(s, row, root, expected):  # the revision is not under test here
        return None

    original = visuals_routes._import_now

    async def archive_then_import(s, row, *a, **kw):
        app.state.ctx.projects.archive(row.id)  # a concurrent POST /archive, mid-upload
        return await original(s, row, *a, **kw)

    monkeypatch.setattr(visuals_routes, "_precheck", no_precheck)
    monkeypatch.setattr(visuals_routes, "_import_now", archive_then_import)
    r = project.post(
        f"{API}/visuals/import",
        data={
            "expected_revision": "a" * 64,
            "scene_id": "scene-001",
            "kind": "archival",
            "provenance": "My own photograph of the place",
        },  # fmt: skip
        files={"file": ("x.png", b"\x89PNG\r\n\x1a\n" + b"0" * 32, "image/png")},
    )
    assert r.status_code == 409, r.text
    assert r.json()["error"]["code"] == "project_archived"


def test_an_archived_draft_says_why_it_cannot_be_edited(project):
    job_id = _start(project)
    wait_for(lambda: _terminal(project, job_id))
    project.post(f"{API}/archive")
    editing = project.get(f"{API}/draft/editable").json()["editing"]
    assert editing["can_edit"] is False
    assert editing["reason_code"] == "project_archived"
    assert "archived" in editing["reason"]
