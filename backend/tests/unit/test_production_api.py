"""M6 UI-A: the production studio API on the fake engine (mirrors engine P1, D-127 at bf795b5).

Reads come from one engine ``production-state`` snapshot; the preview video and captions are
served by mode and expected hash from a snapshot re-validated against the files; a build is
one ``resume --through package --mode preview`` job under the loaded revision, refused first
while a publication is pending, a run holds the lease or the engine's own dry run reports a
blocker; the argv never carries a provider, network, quality, output or force flag, and
standalone ``render`` is never allowlisted."""

from __future__ import annotations

import hashlib
import json
from pathlib import Path

import pytest

from app.engine import commands
from tests.conftest import PROJECT, wait_for

API = "/api/v1/projects/hcm-demo"
VIDEO = "render/production/preview/preview.mp4"
VTT = "render/production/preview/captions.vtt"


def _root(settings) -> Path:
    return settings.projects_root_real / "hcm-demo"


def _calls(settings) -> list[list[str]]:
    p = _root(settings) / "production-calls.jsonl"
    if not p.exists():
        return []
    return [json.loads(line)["argv"] for line in p.read_text().splitlines()]


def _builds(settings) -> list[list[str]]:
    return [a for a in _calls(settings) if a[0] == "resume" and "--dry-run" not in a]


def _job(client, resp, status: str = "succeeded") -> dict:
    assert resp.status_code == 202, resp.text
    job_id = resp.json()["job_id"]
    return wait_for(
        lambda: (j := client.get(f"/api/v1/jobs/{job_id}").json())["status"] == status and j
    )


def _view(client) -> dict:
    r = client.get(f"{API}/production")
    assert r.status_code == 200, r.text
    return r.json()


def _body(client, **kw) -> dict:
    return {"mode": "preview", "expected_revision": _view(client)["revision"], **kw}


@pytest.fixture
def drafted(client, settings) -> None:
    assert client.post("/api/v1/projects", json=PROJECT).status_code == 201
    _job(client, client.post(f"{API}/draft-jobs", json={"provider": "fixture"}))
    (_root(settings) / "review.json").write_text("{}")  # G1, as far as the fake is concerned


@pytest.fixture
def built(client, drafted) -> dict:
    return _job(client, client.post(f"{API}/production/build", json=_body(client)))


# --------------------------------------------------------------------------- argv


def test_resume_argv_is_fixed_and_allowlisted(tmp_path):
    args = commands.resume_args(
        tmp_path, mode="preview", expect_revision="a" * 64, chapters=True, render_workers=2,
        max_work_disk_gb=5.0,
    )  # fmt: skip
    assert args[0] == "resume" and "--through=package" in args and "--mode=preview" in args
    assert "--json" in args and "--chapters" in args and "--render-workers=2" in args
    assert "--max-work-disk-gb=5" in args and "--dry-run" not in args
    commands.assert_allowlisted(args)
    for bad in ("--force", "--provider=x", "--network", "--quality=high", "--through=render"):
        with pytest.raises(commands.ArgumentError):
            commands.assert_allowlisted([*args, bad])


def test_resume_argv_refuses_bad_values(tmp_path):
    with pytest.raises(commands.ArgumentError):
        commands.resume_args(tmp_path, mode="final", expect_revision="a" * 64)
    with pytest.raises(commands.ArgumentError):
        commands.resume_args(tmp_path, mode="preview", expect_revision="nope")
    with pytest.raises(commands.ArgumentError):
        commands.resume_args(tmp_path, mode="preview", expect_revision="a" * 64, render_workers=9)
    with pytest.raises(commands.ArgumentError):
        commands.production_metrics_args(tmp_path, run_id="../x")


def test_standalone_render_is_never_allowlisted(tmp_path):
    with pytest.raises(commands.ArgumentError):
        commands.assert_allowlisted(["render", f"--project-root={tmp_path}"])


# --------------------------------------------------------------------------- reads


def test_studio_reads_one_snapshot(client, drafted, settings):
    v = _view(client)
    assert v["schema_version"] == "p1-production-state-1" and len(v["revision"]) == 64
    assert v["modes"]["preview"]["stages"] == [] and v["modes"]["preview"]["video"] is None
    assert v["modes"]["preview"]["gates"]["G1 editorial"] == "approved"
    assert v["run"] is None and v["recovery_required"] is False
    assert v["active_job_id"] is None and v["fixture_allowed"] is True
    assert v["render"] == {"workers": 1, "max_work_disk_gb": None}
    assert "ok" not in v and _builds(settings) == []


def test_an_engine_without_the_production_contract_is_refused(client, drafted, fake_cli):
    fake_cli.env["FAKE_MODE"] = "no_production"
    client.app.state.ctx.engine._subcommands = None
    r = client.get(f"{API}/production")
    assert r.status_code == 502 and r.json()["error"]["code"] == "engine_unsupported"


def test_a_failed_snapshot_serves_nothing(client, drafted, fake_cli):
    fake_cli.env["FAKE_MODE"] = "production_state_fail"
    r = client.get(f"{API}/production")
    assert r.status_code == 503 and r.json()["error"]["code"] == "state_unavailable"


def test_check_reports_blockers_as_a_report(client, drafted):
    r = client.get(f"{API}/production/check?mode=preview")
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["schema_version"] == "m7-qa-1" and body["technical_pass"] is False
    assert [b["code"] for b in body["blockers"]] == ["video_missing"]
    assert client.get(f"{API}/production/check?mode=final").status_code == 400


def test_metrics_and_one_run(client, built):
    r = client.get(f"{API}/production/metrics")
    assert r.status_code == 200, r.text
    m = r.json()
    assert m["runs"] == 1 and m["latest"]["outcome"] == "completed"
    run_id = m["latest"]["run_id"]
    one = client.get(f"{API}/production/metrics", params={"run": run_id}).json()
    assert one["run_id"] == run_id and one["providers"]["network_requests"] == 0
    bad = client.get(f"{API}/production/metrics", params={"run": "../../etc"})
    assert bad.status_code == 400


# --------------------------------------------------------------------------- plan and build


def test_plan_is_a_dry_run(client, drafted, settings):
    r = client.post(f"{API}/production/plan", json=_body(client))
    assert r.status_code == 200, r.text
    plan = r.json()
    assert plan["stops_at"] is None and plan["preflight"] == [] and plan["would_rebuild"]
    assert [s["stage"] for s in plan["stages"]][0] == "narration"
    assert plan["stages"][0]["action"] == "run" and plan["fixture_refused"] is False
    argv = next(a for a in _calls(settings) if a[0] == "resume")
    assert "--dry-run" in argv and _builds(settings) == []


def test_plan_reports_preflight_blockers(client, drafted, settings):
    (_root(settings) / "review.json").unlink()
    plan = client.post(f"{API}/production/plan", json=_body(client)).json()
    assert plan["stops_at"] == "draft" and plan["preflight"][0]["code"] == "g1_not_current"
    assert {s["action"] for s in plan["stages"]} == {"not_reached"}
    assert plan["would_rebuild"] is False  # as the engine: no rebuild is known while blocked


def test_build_runs_resume_and_serves_the_preview(client, built, settings):
    assert built["type"] == "production-build"
    assert built["message"].startswith("Preview built: 5 stage(s) run")
    argv = _builds(settings)[0]
    assert argv[:1] == ["resume"] and "--through=package" in argv and "--mode=preview" in argv
    assert "--render-workers=1" in argv and "--chapters" not in argv
    assert not any(a.startswith("--max-work-disk-gb") for a in argv)
    v = _view(client)
    stages = {s["stage"]: s["status"] for s in v["modes"]["preview"]["stages"]}
    assert set(stages.values()) == {"completed"}
    video = v["modes"]["preview"]["video"]
    want = hashlib.sha256((_root(settings) / VIDEO).read_bytes()).hexdigest()
    assert video["sha256"] == want and video["intact"] is True and v["package"]["intact"]


def test_build_again_is_already_current(client, built, settings):
    again = _job(client, client.post(f"{API}/production/build", json=_body(client)))
    assert again["message"] == "Preview already current (5 stage(s) reused)"


def test_build_with_chapters_and_backend_limits(client, drafted, settings, app):
    app.state.ctx.settings.render_workers = 3
    app.state.ctx.settings.max_work_disk_gb = 20.0
    _job(client, client.post(f"{API}/production/build", json=_body(client, chapters=True)))
    argv = _builds(settings)[0]
    assert "--chapters" in argv and "--render-workers=3" in argv
    assert "--max-work-disk-gb=20" in argv


def test_build_with_an_old_revision_is_refused(client, drafted, settings):
    body = {"mode": "preview", "expected_revision": "0" * 64}
    r = client.post(f"{API}/production/build", json=body)
    assert r.status_code == 409 and r.json()["error"]["code"] == "revision_conflict"
    assert r.json()["error"]["details"]["current_revision"] == _view(client)["revision"]
    assert [a for a in _calls(settings) if a[0] == "resume"] == []


def test_build_refused_when_the_engine_plan_has_blockers(client, drafted, settings):
    (_root(settings) / "review.json").unlink()
    r = client.post(f"{API}/production/build", json=_body(client))
    assert r.status_code == 409 and r.json()["error"]["code"] == "not_buildable"
    assert r.json()["error"]["details"]["findings"][0]["code"] == "g1_not_current"
    assert _builds(settings) == []


def test_build_refused_during_recovery(client, drafted, fake_cli, settings):
    body = _body(client)
    fake_cli.env["FAKE_MODE"] = "production_recovery"
    r = client.post(f"{API}/production/build", json=body)
    assert r.status_code == 409 and r.json()["error"]["code"] == "recovery_required"
    assert [a for a in _calls(settings) if a[0] == "resume"] == []


def test_build_refused_while_another_run_holds_the_lease(client, drafted, fake_cli, settings):
    body = _body(client)
    fake_cli.env["FAKE_MODE"] = "production_busy"
    assert _view(client)["run"]["command"] == "narrate"
    r = client.post(f"{API}/production/build", json=body)
    assert r.status_code == 409 and r.json()["error"]["code"] == "engine_busy"
    assert _builds(settings) == []


def test_fixture_voice_refused_without_the_setting(client, drafted, app, settings):
    r = client.post(
        f"{API}/narration/settings",
        json={"expected_revision": client.get(f"{API}/narration").json()["revision"],
              "settings": {"provider": "fixture"}},
    )  # fmt: skip
    assert r.status_code == 200, r.text
    app.state.ctx.settings.allow_fixture_provider = False
    plan = client.post(f"{API}/production/plan", json=_body(client)).json()
    assert plan["fixture_refused"] is True
    r = client.post(f"{API}/production/build", json=_body(client))
    assert r.status_code == 403 and r.json()["error"]["code"] == "fixture_not_allowed"
    assert _builds(settings) == []


def test_a_failed_build_reports_the_engine_error(client, drafted, fake_cli):
    body = _body(client)
    fake_cli.env["FAKE_MODE"] = "production_fail"
    job = _job(client, client.post(f"{API}/production/build", json=body), "failed")
    assert "render failed" in (job["error_message"] or "")
    fake_cli.env["FAKE_MODE"] = "ok"
    v = _view(client)
    assert v["last_failure"] == "render: failed"
    # R7 P2: as the engine, a stage that failed on its first run recorded no output hashes,
    # so it is not intact (the studio must not call that a changed or removed file).
    render = {r["stage"]: r for r in v["modes"]["preview"]["stages"]}["render"]
    assert render["status"] == "failed" and render["outputs"] == {}
    assert render["outputs_intact"] is False


def test_release_build_is_refused_with_the_engines_blockers(client, drafted, settings):
    """A project whose G2 and G3 are open: the dry run shows the engine's preflight blockers,
    and the build is refused before any engine run."""
    body = {"mode": "release", "expected_revision": _view(client)["revision"]}
    plan = client.post(f"{API}/production/plan", json=body)
    assert plan.status_code == 200, plan.text
    codes = [f["code"] for f in plan.json()["preflight"]]
    assert "research_review_needed" in codes and plan.json()["stops_at"] is not None
    r = client.post(f"{API}/production/build", json=body)
    assert r.status_code == 409 and r.json()["error"]["code"] == "not_buildable"
    assert not _builds(settings)


def test_stop_records_interrupted(client, drafted, fake_cli):
    body = _body(client)
    fake_cli.env["FAKE_MODE"] = "production_slow"
    r = client.post(f"{API}/production/build", json=body)
    assert r.status_code == 202
    job_id = r.json()["job_id"]
    wait_for(
        lambda: any(
            "scene 1/" in (e["data"].get("message") or "")
            for e in client.get(f"/api/v1/jobs/{job_id}").json().get("events", [])
        )
    )
    client.post(f"/api/v1/jobs/{job_id}/cancel")
    wait_for(lambda: client.get(f"/api/v1/jobs/{job_id}").json()["status"] == "cancelled")
    fake_cli.env["FAKE_MODE"] = "ok"
    v = _view(client)
    narration = v["modes"]["preview"]["stages"][0]
    assert narration["status"] == "interrupted" and narration["error_code"] == "KeyboardInterrupt"
    assert v["last_failure"] == "narration: interrupted" and v["run"] is None


def test_a_job_in_progress_blocks_another_build(client, drafted, fake_cli):
    body = _body(client)
    fake_cli.env["FAKE_MODE"] = "production_slow"
    first = client.post(f"{API}/production/build", json=body)
    assert first.status_code == 202
    assert _view(client)["active_job_id"] == first.json()["job_id"]
    r = client.post(f"{API}/production/build", json=body)
    assert r.status_code == 409 and r.json()["error"]["code"] in ("job_conflict", "engine_busy")
    _job(client, first)


# --------------------------------------------------------------------------- media


def test_video_and_captions_by_hash(client, built, settings):
    v = _view(client)
    vid = v["modes"]["preview"]["video"]["sha256"]
    r = client.get(f"{API}/production/video/preview", params={"sha256": vid})
    assert r.status_code == 200 and r.headers["content-type"] == "video/mp4"
    assert r.content == (_root(settings) / VIDEO).read_bytes()
    assert r.headers["etag"] == f'"{vid}"' and "immutable" in r.headers["cache-control"]
    part = client.get(
        f"{API}/production/video/preview", params={"sha256": vid}, headers={"Range": "bytes=4-7"}
    )
    assert part.status_code == 206 and part.content == b"ftyp"
    bad = client.get(
        f"{API}/production/video/preview",
        params={"sha256": vid},
        headers={"Range": "bytes=9999999-"},
    )
    assert bad.status_code == 416
    vtt = v["modes"]["preview"]["captions"]["files"]["vtt"]["sha256"]
    c = client.get(f"{API}/production/captions/preview", params={"sha256": vtt})
    assert c.status_code == 200 and c.headers["content-type"].startswith("text/vtt")
    assert c.content.startswith(b"WEBVTT")


def test_an_outdated_hash_is_refused(client, built):
    r = client.get(f"{API}/production/video/preview", params={"sha256": "0" * 64})
    assert r.status_code == 409 and r.json()["error"]["code"] == "video_changed"
    r = client.get(f"{API}/production/captions/preview", params={"sha256": "0" * 64})
    assert r.status_code == 409 and r.json()["error"]["code"] == "captions_changed"
    r = client.get(f"{API}/production/video/preview", params={"sha256": "nope"})
    assert r.status_code == 400
    r = client.get(f"{API}/production/video/release", params={"sha256": "0" * 64})
    assert r.status_code == 404


def test_a_changed_video_file_is_never_served(client, built, settings):
    vid = _view(client)["modes"]["preview"]["video"]["sha256"]
    p = _root(settings) / VIDEO
    p.write_bytes(p.read_bytes() + b"x")
    r = client.get(f"{API}/production/video/preview", params={"sha256": vid})
    assert r.status_code in (404, 409)
    assert r.json()["error"]["code"] in ("video_integrity", "video_changed", "not_found")


def test_a_symlinked_video_is_never_served(client, built, settings, tmp_path):
    vid = _view(client)["modes"]["preview"]["video"]["sha256"]
    p = _root(settings) / VIDEO
    outside = tmp_path / "outside.mp4"
    outside.write_bytes(p.read_bytes())
    p.unlink()
    p.symlink_to(outside)
    r = client.get(f"{API}/production/video/preview", params={"sha256": vid})
    assert r.status_code in (404, 409)


def test_no_video_before_a_build(client, drafted):
    r = client.get(f"{API}/production/video/preview", params={"sha256": "0" * 64})
    assert r.status_code == 404


# --------------------------------------------------------------------------- review round 1


def test_a_terminated_build_is_interrupted_not_failed(client, drafted, fake_cli):
    """R1 P2-1: resume turns SIGTERM (the backend stopping) into exit 143 ``terminated``."""
    body = _body(client)
    fake_cli.env["FAKE_MODE"] = "production_terminated"
    job = _job(client, client.post(f"{API}/production/build", json=body), "interrupted")
    assert job["error_code"] == "interrupted"


def test_a_long_refusal_keeps_its_reason(client, drafted, fake_cli):
    """R1 P3: an indented exit-16 refusal longer than the kept stdout tail."""
    body = _body(client)
    fake_cli.env["FAKE_MODE"] = "production_blocked_long"
    job = _job(client, client.post(f"{API}/production/build", json=body), "failed")
    assert job["error_code"] == "production_blocked"
    assert job["message"].startswith("The engine found a blocker before building anything")


def _rewrite(settings, rel: str, key: str, data: bytes) -> str:
    """Replace a built file and make the fake engine report the new bytes as intact."""
    root = _root(settings)
    (root / rel).write_bytes(data)
    sha = hashlib.sha256(data).hexdigest()
    man_p = root / "render/production/manifest.json"
    man = json.loads(man_p.read_text())
    man["modes"]["preview"][key] = sha
    man_p.write_text(json.dumps(man))
    return sha


def test_a_video_over_the_size_cap_is_never_served(client, built, settings, app):
    vid = _view(client)["modes"]["preview"]["video"]["sha256"]
    app.state.ctx.production.max_video_bytes = 1024  # the fake's video is about 2 KB
    r = client.get(f"{API}/production/video/preview", params={"sha256": vid})
    assert r.status_code == 409 and r.json()["error"]["code"] == "video_integrity"


def test_a_video_without_an_ftyp_box_is_never_served(client, built, settings):
    sha = _rewrite(settings, VIDEO, "video_sha256", b"\0" * 64 + b"not an mp4")
    rec = _view(client)["modes"]["preview"]["video"]
    assert rec["sha256"] == sha and rec["intact"] is True  # the engine judges it intact
    r = client.get(f"{API}/production/video/preview", params={"sha256": sha})
    assert r.status_code == 409 and r.json()["error"]["code"] == "video_integrity"


def test_captions_that_are_not_webvtt_are_never_served(client, built, settings):
    sha = _rewrite(settings, VTT, "vtt_sha256", b"1\n00:00:00,000 --> 00:00:04,000\nSRT\n")
    r = client.get(f"{API}/production/captions/preview", params={"sha256": sha})
    assert r.status_code == 409 and r.json()["error"]["code"] == "captions_integrity"


@pytest.mark.parametrize("kind", ["video", "captions"])
def test_media_is_hashed_once_then_read_by_range(tmp_path, monkeypatch, kind):
    """A 3 MiB file: the first open hashes it in bounded chunks; later opens of the unchanged
    file read only its head; a range reads only its bytes."""
    from app import narration as N
    from app import production as P

    rel = P.VIDEO_PATHS["preview"] if kind == "video" else P.CAPTIONS_PATHS["preview"]
    head = b"\0\0\0\x18ftypisom" if kind == "video" else b"WEBVTT\n\n"
    data = head + bytes(range(256)) * (3 * 4096)
    (tmp_path / rel).parent.mkdir(parents=True)
    (tmp_path / rel).write_bytes(data)
    sha = hashlib.sha256(data).hexdigest()
    reads: list[int] = []
    real = N.os.pread
    monkeypatch.setattr(N.os, "pread", lambda fd, n, off: reads.append(n) or real(fd, n, off))
    cache = N._StatCache()

    def open_() -> N.VerifiedFile:
        if kind == "video":
            return P.open_video(tmp_path, "preview", rel, sha, cache, limit=len(data))
        return P.open_captions(tmp_path, "preview", rel, sha, cache)

    f = open_()
    assert sum(reads) >= len(data) and max(reads) <= N.AUDIO_CHUNK
    f.close()
    reads.clear()
    f = open_()
    assert sum(reads) <= 12  # the head only
    reads.clear()
    got = b"".join(f.chunks(100, 199))
    assert got == data[100:200] and sum(reads) == 100
    if kind == "video":  # one byte over the cap
        with pytest.raises(N.MediaError):
            P.open_video(tmp_path, "preview", rel, sha, N._StatCache(), limit=len(data) - 1)
    with pytest.raises(N.MediaError):  # a record naming any other path
        P.open_captions(tmp_path, "preview", "render/other.vtt", sha, cache)


def test_a_held_lease_is_shown_redacted_and_blocks_the_build(client, drafted, fake_cli):
    body = _body(client)
    fake_cli.env["FAKE_MODE"] = "production_busy"
    v = _view(client)
    assert v["run"]["command"] == "narrate" and isinstance(v["run"]["pid"], int)
    r = client.post(f"{API}/production/build", json=body)
    assert r.status_code == 409 and r.json()["error"]["code"] == "engine_busy"


# --------------------------------------------------------------------------- review round 2


def test_captions_over_the_size_cap_are_never_served(client, built, monkeypatch):
    from app import production as P

    vtt = _view(client)["modes"]["preview"]["captions"]["files"]["vtt"]["sha256"]
    monkeypatch.setattr(P, "MAX_CAPTIONS_BYTES", 16)
    r = client.get(f"{API}/production/captions/preview", params={"sha256": vtt})
    assert r.status_code == 409 and r.json()["error"]["code"] == "captions_integrity"


def test_a_cli_partial_build_leaves_composite_older_than_render(client, built, fake_cli):
    """R2/R3 P2: `resume --through captions` from the CLI after render changed re-runs render
    and captions; composite keeps its old completed record. All three read completed; only
    the times show the video is from an older render (the studio withholds the captions)."""
    fake_cli.env["FAKE_MODE"] = "production_cli_captions"
    _job(client, client.post(f"{API}/production/build", json=_body(client)))
    fake_cli.env["FAKE_MODE"] = "ok"
    stages = {s["stage"]: s for s in _view(client)["modes"]["preview"]["stages"]}
    assert {stages[n]["status"] for n in ("render", "captions", "composite")} == {"completed"}
    assert stages["composite"]["started_at"] < stages["render"]["finished_at"]
    assert stages["captions"]["finished_at"] >= stages["render"]["finished_at"]
    # R5 P2: the engine's dry run then reuses narration, render and captions and checks
    # composite and package at run time, so it reports no known rebuild, though a real build
    # rebuilds the composite (its key includes the render's outputs).
    plan = client.post(f"{API}/production/plan", json=_body(client)).json()
    actions = {s["stage"]: s["action"] for s in plan["stages"]}
    later = "checked_at_run_time"
    assert actions == {"narration": "reuse", "render": "reuse", "captions": "reuse",
                       "composite": later, "package": later}  # fmt: skip
    assert plan["would_rebuild"] is False and plan["stops_at"] is None


def test_plan_judges_composite_by_an_intact_video_not_its_status(client, built, settings):
    """R6 P3: as the engine, a composite whose rebuild failed or was stopped keeps its old,
    intact video's hashes and is checked at run time; only a missing video makes it run."""
    root = _root(settings)
    man_p = root / "render/production/manifest.json"
    man = json.loads(man_p.read_text())
    comp = man["modes"]["preview"]["stages"]["composite"]
    comp.update(status="failed", error_code="internal_error")
    man_p.write_text(json.dumps(man))
    plan = client.post(f"{API}/production/plan", json=_body(client)).json()
    actions = {s["stage"]: s["action"] for s in plan["stages"]}
    assert actions["composite"] == "checked_at_run_time" and plan["would_rebuild"] is False
    for rel in comp["outputs"]:
        (root / rel).unlink()
    plan = client.post(f"{API}/production/plan", json=_body(client)).json()
    actions = {s["stage"]: s["action"] for s in plan["stages"]}
    assert actions["composite"] == "run" and actions["package"] == "after_upstream"
    assert plan["would_rebuild"] is True


def test_a_failed_composite_rebuild_keeps_the_intact_video(client, built, fake_cli):
    """R7 P3: a composite rebuild that fails after a completed build keeps the old video's
    hashes (the engine updates the record in place), so the plan checks it at run time."""
    before = {s["stage"]: s for s in _view(client)["modes"]["preview"]["stages"]}["composite"]
    fake_cli.env["FAKE_MODE"] = "production_composite_fail"
    _job(client, client.post(f"{API}/production/build", json=_body(client)), "failed")
    fake_cli.env["FAKE_MODE"] = "ok"
    comp = {s["stage"]: s for s in _view(client)["modes"]["preview"]["stages"]}["composite"]
    assert comp["status"] == "failed" and comp["outputs"] == before["outputs"] != {}
    assert comp["outputs_intact"] is True
    plan = client.post(f"{API}/production/plan", json=_body(client)).json()
    actions = {s["stage"]: s["action"] for s in plan["stages"]}
    assert actions["composite"] == "checked_at_run_time" and plan["would_rebuild"] is False


def test_captions_rebuilt_with_a_reused_composite_stay_a_pair(client, built, fake_cli):
    """R3 P2: captions rebuilt while render and composite are reused (a genuine pair): the
    composite keeps its old times, older than the captions, but both started after the
    render they came from finished."""
    before = {s["stage"]: s for s in _view(client)["modes"]["preview"]["stages"]}
    fake_cli.env["FAKE_MODE"] = "production_captions_rebuilt"
    _job(client, client.post(f"{API}/production/build", json=_body(client)))
    fake_cli.env["FAKE_MODE"] = "ok"
    stages = {s["stage"]: s for s in _view(client)["modes"]["preview"]["stages"]}
    assert {stages[n]["status"] for n in ("render", "captions", "composite")} == {"completed"}
    for name in ("render", "composite"):
        assert stages[name]["started_at"] == before[name]["started_at"]  # reused
    assert stages["captions"]["finished_at"] > before["captions"]["finished_at"]
    assert stages["composite"]["started_at"] < stages["captions"]["finished_at"]
    assert stages["composite"]["started_at"] >= stages["render"]["finished_at"]
    assert stages["captions"]["finished_at"] >= stages["render"]["finished_at"]


def test_a_stage_after_one_never_run_is_stale(client, built, settings):
    root = _root(settings)
    man_p = root / "render/production/manifest.json"
    man = json.loads(man_p.read_text())
    del man["modes"]["preview"]["stages"]["render"]
    man_p.write_text(json.dumps(man))
    stages = {s["stage"]: s for s in _view(client)["modes"]["preview"]["stages"]}
    assert stages["captions"]["status"] == "stale"
    assert stages["captions"]["why"] == "the earlier render stage is not run"
