"""Import an author's text (engine D-141 ``draft-import``), on the fake engine.

The text goes to the engine on stdin; the UI never writes a draft file. A script import is
followed by the storyboard step (the scenes' visual descriptions), a notes import by the full
draft from the outline. Regenerating a person's outline or script is never forced.
"""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from app.engine import commands
from tests.conftest import PROJECT, wait_for

API = "/api/v1/projects/hcm-demo"
SCRIPT = """# Thử nghiệm

Thesis: Liệu nhập văn bản có hoạt động?

## Mở đầu
Purpose: Giới thiệu
Claims:
- Sự kiện xảy ra ngày 25/12/2026

Đêm 25/12/2026, một sự kiện quan trọng đã xảy ra.

Đoạn thứ hai của phần mở đầu.

## Kết luận
Tóm lại, mọi thứ đều ổn.
"""


@pytest.fixture
def project(client, fake_cli):
    fake_cli.env["FAKE_REVISION"] = "1"
    assert client.post("/api/v1/projects", json=PROJECT).status_code == 201
    return client


def _root(settings) -> Path:
    return settings.projects_root / "hcm-demo"


def _rev(client) -> str:
    return client.get(f"{API}/draft/import").json()["revision"]


def _calls(settings) -> list[dict]:
    path = _root(settings) / "import-calls.jsonl"
    return [json.loads(x) for x in path.read_text().splitlines()] if path.exists() else []


def _wait(client, job_id: str) -> dict:
    return wait_for(
        lambda: (
            (j := client.get(f"/api/v1/jobs/{job_id}").json())["status"]
            in ("succeeded", "failed", "cancelled")
            and j
        )
    )


def test_import_argv_is_allowlisted(tmp_path: Path):
    rev = "b" * 64
    argv = commands.draft_import_args(tmp_path, mode="notes", expect_revision=rev, dry_run=True)
    assert argv == [
        "draft-import",
        f"--project-root={tmp_path}",
        "--as=notes",
        f"--expect-revision={rev}",
        "--json",
        "--dry-run",
    ]
    commands.assert_allowlisted(argv)
    commands.assert_allowlisted(commands.draft_import_template_args())
    with pytest.raises(commands.ArgumentError, match="not allowed"):
        commands.assert_allowlisted([*argv, "--replace-edits"])
    with pytest.raises(commands.ArgumentError, match="--as"):
        commands.assert_allowlisted(["draft-import", f"--project-root={tmp_path}", "--as=other"])
    with pytest.raises(commands.ArgumentError, match="not allowed for draft-import"):
        commands.assert_allowlisted([*argv, "--provider=ollama"])
    with pytest.raises(commands.ArgumentError, match="mode"):
        commands.draft_import_args(tmp_path, mode="other", expect_revision=rev)
    with pytest.raises(commands.ArgumentError, match="revision"):
        commands.draft_import_args(tmp_path, mode="script", expect_revision="nope")


def test_the_template_comes_from_the_engine(project):
    r = project.get("/api/v1/draft-import/template")
    assert r.status_code == 200, r.text
    assert r.json()["markdown"].startswith("# Title of the video")


def test_import_view_for_a_new_project(project):
    view = project.get(f"{API}/draft/import").json()
    assert view["supported"] is True and view["can_import"] is True
    assert len(view["revision"]) == 64
    assert view["draft_exists"] is False and view["edited"] == []
    assert view["script_blocked"] is None and view["source_notes"] is None
    assert view["limits"]["max_bytes"] == 256 * 1024


def test_preview_writes_nothing_and_reports_the_draft(project, settings):
    r = project.post(
        f"{API}/draft/import/preview",
        json={"expected_revision": _rev(project), "mode": "script", "markdown": SCRIPT},
    )
    assert r.status_code == 200, r.text
    res = r.json()["result"]
    assert res["status"] == "would_publish" and res["dry_run"] is True
    assert res["title"] == "Thử nghiệm" and res["thesis"] == "Liệu nhập văn bản có hoạt động?"
    assert [s["heading"] for s in res["sections"]] == ["Mở đầu", "Kết luận"]
    assert res["sections"][0]["claims"] == ["Sự kiện xảy ra ngày 25/12/2026"]
    assert res["scenes"] == 3 and res["claims"] == 1
    assert res["duration"]["verdict"] == "out_of_range"
    assert any("outside" in w for w in res["warnings"])
    assert res["next"]["from_stage"] == "storyboard"
    assert "project_root" not in res and "files" not in res
    assert not (_root(settings) / "outline.json").exists()
    call = _calls(settings)[-1]
    assert "--dry-run" in call["argv"] and call["stdin"] == SCRIPT
    assert all(SCRIPT not in a for a in call["argv"])  # the text never goes on argv


def test_invalid_text_is_refused_with_line_numbers(project, settings):
    text = "# T\n\n## A\nSee [x](http://e.com)\n\n## B\ntext\n"
    r = project.post(
        f"{API}/draft/import/preview", json={"expected_revision": _rev(project), "markdown": text}
    )
    assert r.status_code == 422
    err = r.json()["error"]
    assert err["code"] == "invalid_import"
    assert err["details"]["errors"][0] == {
        "line": 4,
        "code": "link",
        "msg": "links are not accepted",
    }
    one = "# T\n\n## Only\ntext\n"
    r = project.post(
        f"{API}/draft/import", json={"expected_revision": _rev(project), "markdown": one}
    )
    assert r.status_code == 422
    assert r.json()["error"]["details"]["errors"][0]["code"] == "section_count"
    assert not (_root(settings) / "outline.json").exists()


def test_script_import_then_the_storyboard_job(project, settings):
    r = project.post(
        f"{API}/draft/import",
        json={
            "expected_revision": _rev(project),
            "mode": "script",
            "markdown": SCRIPT,
            "follow_up": {"provider": "fixture"},
        },
    )
    assert r.status_code == 200, r.text
    out = r.json()
    assert out["result"]["status"] == "published"
    assert out["follow_up_error"] is None
    assert out["follow_up"]["from_stage"] == "storyboard"
    job = _wait(project, out["follow_up"]["job_id"])
    assert job["status"] == "succeeded", job
    argv = json.loads((_root(settings) / "draft-argv.json").read_text())
    assert "--from-stage=storyboard" in argv and "--provider=fixture" in argv
    script = json.loads((_root(settings) / "script.json").read_text())
    assert script["generated_by"] == "human:draft-import"
    assert script["sections"][0]["narration"].startswith("Đêm 25/12/2026")
    sb = json.loads((_root(settings) / "storyboard.draft.json").read_text())
    assert sb["scenes"][0]["visual_brief"]["suggested_kind"] == "archival"
    view = project.get(f"{API}/draft/import").json()
    assert view["draft_exists"] is True
    assert sorted(view["edited"]) == ["outline.json", "script.json"]


def test_replacing_a_draft_needs_confirmation(project, settings):
    job = project.post(f"{API}/draft-jobs", json={"provider": "fixture"}).json()["job_id"]
    assert _wait(project, job)["status"] == "succeeded"
    body = {"expected_revision": _rev(project), "mode": "script", "markdown": SCRIPT}
    r = project.post(f"{API}/draft/import", json=body)
    assert r.status_code == 409 and r.json()["error"]["code"] == "confirm_required"
    assert _calls(settings) == [] or all("--dry-run" in c["argv"] for c in _calls(settings))
    r = project.post(f"{API}/draft/import", json={**body, "confirm_replace": True})
    assert r.status_code == 200, r.text
    assert r.json()["follow_up"] is None  # none was asked for


def test_a_stale_revision_is_a_conflict(project, settings):
    r = project.post(
        f"{API}/draft/import", json={"expected_revision": "c" * 64, "markdown": SCRIPT}
    )
    assert r.status_code == 409
    assert r.json()["error"]["code"] == "revision_conflict"
    assert not (_root(settings) / "outline.json").exists()


def test_downstream_work_blocks_a_script_but_not_notes(project, settings):
    job = project.post(f"{API}/draft-jobs", json={"provider": "fixture"}).json()["job_id"]
    assert _wait(project, job)["status"] == "succeeded"
    (_root(settings) / "visuals.json").write_text("{}")
    view = project.get(f"{API}/draft/import").json()
    assert view["script_blocked"]["reason_code"] == "downstream_artifacts"
    assert view["script_blocked"]["paths"] == ["visuals.json"]
    r = project.post(
        f"{API}/draft/import",
        json={"expected_revision": view["revision"], "markdown": SCRIPT, "confirm_replace": True},
    )
    assert r.status_code == 409 and r.json()["error"]["code"] == "downstream_artifacts"
    assert r.json()["error"]["details"]["paths"] == ["visuals.json"]
    r = project.post(
        f"{API}/draft/import",
        json={
            "expected_revision": view["revision"],
            "mode": "notes",
            "markdown": "Ghi chú của tác giả.",
        },
    )
    assert r.status_code == 200, r.text


def test_notes_import_then_the_full_draft(project, settings):
    notes = "Ghi chú: sự kiện xảy ra ngày 25/12/2026.\n\n- Nguồn A\n- Nguồn B"
    r = project.post(
        f"{API}/draft/import",
        json={
            "expected_revision": _rev(project),
            "mode": "notes",
            "markdown": notes,
            "follow_up": {"provider": "fixture"},
        },
    )
    assert r.status_code == 200, r.text
    out = r.json()
    assert out["result"]["mode"] == "notes"
    assert out["result"]["notes_characters"] == len(notes)
    assert out["follow_up"]["from_stage"] == "outline"
    assert _wait(project, out["follow_up"]["job_id"])["status"] == "succeeded"
    assert "--from-stage=outline" in json.loads((_root(settings) / "draft-argv.json").read_text())
    assert (_root(settings) / "source-notes.md").read_text().startswith("Ghi chú")
    view = project.get(f"{API}/draft/import").json()
    assert view["source_notes"] == {"state": "ok", "characters": len(notes)}


def test_notes_over_a_persons_script_need_confirmation(project, settings):
    r = project.post(
        f"{API}/draft/import", json={"expected_revision": _rev(project), "markdown": SCRIPT}
    )
    assert r.status_code == 200, r.text
    body = {
        "expected_revision": _rev(project),
        "mode": "notes",
        "markdown": "Ghi chú.",
        "follow_up": {"provider": "fixture"},
    }
    r = project.post(f"{API}/draft/import", json=body)
    assert r.status_code == 200, r.text
    out = r.json()
    assert out["follow_up"] is None
    assert out["follow_up_error"]["code"] == "edits_protected"
    files = out["follow_up_error"]["files"]
    assert {"outline.json", "script.json"} <= set(files)
    assert not (_root(settings) / "draft-argv.json").exists()  # no draft job ran
    assert set(out["import"]["protected"]) == set(files)

    # Confirmed: the same import queues draft from the outline with --replace-edits.
    r = project.post(
        f"{API}/draft/import",
        json={**body, "expected_revision": _rev(project), "confirm_replace_edits": True},
    )
    assert r.status_code == 200, r.text
    out = r.json()
    assert out["follow_up_error"] is None
    assert out["follow_up"]["from_stage"] == "outline"
    assert set(out["follow_up"]["replaced_edits"]) == set(files)
    assert _wait(project, out["follow_up"]["job_id"])["status"] == "succeeded"
    argv = json.loads((_root(settings) / "draft-argv.json").read_text())
    assert argv[-1] == "--replace-edits" and "--from-stage=outline" in argv
    script = json.loads((_root(settings) / "script.json").read_text())
    assert script["generated_by"].startswith("fixture:")


def test_confirmation_is_not_used_without_protected_edits(project, settings):
    r = project.post(
        f"{API}/draft/import",
        json={
            "expected_revision": _rev(project),
            "mode": "notes",
            "markdown": "Ghi chú.",
            "follow_up": {"provider": "fixture"},
            "confirm_replace_edits": True,
        },
    )
    assert r.status_code == 200, r.text
    out = r.json()
    assert out["follow_up"]["replaced_edits"] == []
    _wait(project, out["follow_up"]["job_id"])
    argv = json.loads((_root(settings) / "draft-argv.json").read_text())
    assert "--replace-edits" not in argv


def test_regenerate_from_notes(project, settings):
    rev = _rev(project)
    body = {"provider": "fixture", "expected_revision": rev}
    r = project.post(f"{API}/draft/regenerate-from-notes", json=body)
    assert r.status_code == 409 and r.json()["error"]["code"] == "no_source_notes"
    r = project.post(f"{API}/draft/import", json={"expected_revision": rev, "markdown": SCRIPT})
    assert r.status_code == 200
    r = project.post(
        f"{API}/draft/import",
        json={"expected_revision": _rev(project), "mode": "notes", "markdown": "Ghi chú."},
    )
    assert r.status_code == 200 and r.json()["follow_up"] is None
    rev = _rev(project)
    r = project.post(
        f"{API}/draft/regenerate-from-notes", json={**body, "expected_revision": "d" * 64}
    )
    assert r.status_code == 409 and r.json()["error"]["code"] == "revision_conflict"
    r = project.post(f"{API}/draft/regenerate-from-notes", json={**body, "expected_revision": rev})
    assert r.status_code == 409 and r.json()["error"]["code"] == "edits_protected"
    assert "script.json" in r.json()["error"]["details"]["files"]
    assert not (_root(settings) / "draft-argv.json").exists()
    r = project.post(
        f"{API}/draft/regenerate-from-notes",
        json={**body, "expected_revision": rev, "confirm_replace_edits": True},
    )
    assert r.status_code == 200, r.text
    assert "script.json" in r.json()["replaced_edits"]
    assert _wait(project, r.json()["job_id"])["status"] == "succeeded"
    assert json.loads((_root(settings) / "draft-argv.json").read_text())[-1] == "--replace-edits"


def test_replace_edits_only_in_a_draft_from_the_outline(tmp_path: Path):
    root = tmp_path
    argv = commands.draft_args(
        root, provider="fixture", model=None, from_stage="outline", replace_edits=True
    )
    assert argv == [
        "draft",
        f"--project-root={root}",
        "--provider=fixture",
        "--from-stage=outline",
        "--replace-edits",
    ]
    commands.assert_allowlisted(argv)
    assert "--replace-edits" not in commands.draft_args(
        root, provider="fixture", model=None, from_stage="outline"
    )
    for stage in ("script", "storyboard"):
        with pytest.raises(commands.ArgumentError, match="outline"):
            commands.draft_args(
                root, provider="fixture", model=None, from_stage=stage, replace_edits=True
            )
        with pytest.raises(commands.ArgumentError, match="not allowed"):
            commands.assert_allowlisted(
                ["draft", f"--project-root={root}", f"--from-stage={stage}", "--replace-edits"]
            )
    with pytest.raises(commands.ArgumentError, match="not allowed"):
        commands.assert_allowlisted(["draft", f"--project-root={root}", "--replace-edits"])
    with pytest.raises(commands.ArgumentError, match="not allowed"):
        commands.assert_allowlisted(
            ["draft", f"--project-root={root}", "--from-stage=outline", "--replace-edits=1"]
        )
    rev = "e" * 64
    for other in (
        commands.draft_import_args(root, mode="notes", expect_revision=rev),
        commands.input_edit_args(root, expect_revision=rev),
        commands.draft_edit_args(root, expect_revision=rev),
    ):
        with pytest.raises(commands.ArgumentError, match="not allowed"):
            commands.assert_allowlisted([*other, "--from-stage=outline", "--replace-edits"])
    with pytest.raises(commands.ArgumentError, match="boolean"):
        commands.draft_args(
            root, provider="fixture", model=None, from_stage="outline", replace_edits="yes"
        )  # type: ignore[arg-type]


def test_draft_jobs_never_replace_edits(project):
    r = project.post(f"{API}/draft-jobs", json={"provider": "fixture", "replace_edits": True})
    assert r.status_code == 422  # not a field of the Generate Draft request


def test_a_follow_up_that_cannot_start_leaves_the_import(project, settings):
    settings.allow_fixture_provider = False
    r = project.post(
        f"{API}/draft/import",
        json={
            "expected_revision": _rev(project),
            "markdown": SCRIPT,
            "follow_up": {"provider": "fixture"},
        },
    )
    assert r.status_code == 200, r.text
    assert r.json()["follow_up"] is None
    assert r.json()["follow_up_error"]["code"] == "provider_disabled"
    assert (_root(settings) / "script.json").exists()


def test_oversized_text_is_refused_before_the_engine(project, settings):
    big = "# T\n\n## A\n" + "x" * (256 * 1024) + "\n\n## B\ny\n"
    r = project.post(
        f"{API}/draft/import/preview", json={"expected_revision": _rev(project), "markdown": big}
    )
    assert r.status_code == 422
    assert _calls(settings) == []


def test_multibyte_text_over_the_byte_limit_is_refused(project, settings):
    big = "# T\n\n## A\n" + "đ" * (200 * 1024) + "\n\n## B\ny\n"  # < 256k chars, > 256 KiB
    r = project.post(
        f"{API}/draft/import/preview", json={"expected_revision": _rev(project), "markdown": big}
    )
    assert r.status_code == 422
    assert r.json()["error"]["code"] == "validation_error"
    assert _calls(settings) == []


def test_an_engine_without_draft_import(project, fake_cli):
    fake_cli.env["FAKE_MODE"] = "no_draft_import"
    view = project.get(f"{API}/draft/import").json()
    assert view["supported"] is False and view["reason_code"] == "engine_unsupported"
    r = project.post(
        f"{API}/draft/import/preview", json={"expected_revision": "a" * 64, "markdown": SCRIPT}
    )
    assert r.status_code == 502 and r.json()["error"]["code"] == "engine_unsupported"
    assert "draft-import" not in project.get("/api/v1/system/engine").json()["capabilities"]


def test_an_engine_conflict_is_reported(project, fake_cli):
    rev = _rev(project)
    fake_cli.env["FAKE_MODE"] = "import_conflict"
    r = project.post(f"{API}/draft/import", json={"expected_revision": rev, "markdown": SCRIPT})
    assert r.status_code == 409 and r.json()["error"]["code"] == "engine_conflict"


def test_an_archived_project_cannot_import(project):
    assert project.post(f"{API}/archive").status_code == 200
    view = project.get(f"{API}/draft/import").json()
    assert view["can_import"] is False and view["reason_code"] == "project_archived"
    r = project.post(
        f"{API}/draft/import", json={"expected_revision": "a" * 64, "markdown": SCRIPT}
    )
    assert r.status_code == 409
