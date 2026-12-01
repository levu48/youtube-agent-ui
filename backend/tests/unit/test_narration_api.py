"""M5 UI-A: the narration studio API on the fake engine (mirrors engine D-125 at 32b4979).

Reads come from one engine ``narration-state`` snapshot plus the voice catalogue; audio is
served by scene and expected hash from a snapshot re-validated against the files; every
mutation carries the loaded revision and is refused first while a publication is pending;
the argv never carries a force or replace flag; fixture voices need the explicit setting."""

from __future__ import annotations

import hashlib
import json
from pathlib import Path

import pytest

from app.engine import commands
from tests.conftest import PROJECT, wait_for

API = "/api/v1/projects/hcm-demo"


def _root(settings) -> Path:
    return settings.projects_root_real / "hcm-demo"


def _calls(settings) -> list[list[str]]:
    p = _root(settings) / "narration-calls.jsonl"
    if not p.exists():
        return []
    return [json.loads(line)["argv"] for line in p.read_text().splitlines()]


def _writes(settings) -> list[str]:
    return [
        a[0]
        for a in _calls(settings)
        if a[0] == "narration-settings" or (a[0] == "narrate" and "--dry-run" not in a)
    ]


def _job(client, resp, status: str = "succeeded") -> dict:
    assert resp.status_code == 202, resp.text
    job_id = resp.json()["job_id"]
    return wait_for(
        lambda: (j := client.get(f"/api/v1/jobs/{job_id}").json())["status"] == status and j
    )


def _view(client) -> dict:
    r = client.get(f"{API}/narration")
    assert r.status_code == 200, r.text
    return r.json()


def _rev(client) -> str:
    return _view(client)["revision"]


def _set(client, **settings):
    return client.post(
        f"{API}/narration/settings", json={"expected_revision": _rev(client), "settings": settings}
    )


@pytest.fixture
def drafted(client, settings) -> None:
    assert client.post("/api/v1/projects", json=PROJECT).status_code == 201
    _job(client, client.post(f"{API}/draft-jobs", json={"provider": "fixture"}))
    (_root(settings) / "review.json").write_text("{}")  # G1, as far as the fake is concerned


@pytest.fixture
def fixture_voice(client, drafted) -> None:
    r = _set(client, provider="fixture")
    assert r.status_code == 200, r.text


@pytest.fixture
def narrated(client, fixture_voice) -> dict:
    job = _job(
        client, client.post(f"{API}/narration/narrate", json={"expected_revision": _rev(client)})
    )
    return job


# --------------------------------------------------------------------------- reads


def test_studio_reads_one_snapshot_and_the_catalogue(client, drafted, settings):
    v = _view(client)
    assert v["scheme"] == "m5-narration-state-1" and len(v["revision"]) == 64
    assert v["gates"]["g1"]["status"] == "approved"
    assert {s["state"] for s in v["scenes"]} == {"missing"}
    assert v["publication"]["status"] == "none" and v["publication"]["eligible"] is False
    assert set(v["voices"]) == {"local", "fixture"} and v["fixture_allowed"] is True
    local = {x["id"]: x for x in v["voices"]["local"]["voices"]}
    assert local["vi_VN-vais1000-medium"]["rights"] == "manual_review"
    assert local["vi_VN-vais1000-medium"]["release"]["basis"] == "not_cleared (manual_review)"
    assert _writes(settings) == []


def test_without_fixture_provider_only_local_voices_are_listed(client, drafted, app):
    app.state.ctx.settings.allow_fixture_provider = False
    v = _view(client)
    assert set(v["voices"]) == {"local"} and v["fixture_allowed"] is False


def test_an_engine_without_the_narration_contract_is_refused(client, drafted, fake_cli):
    fake_cli.env["FAKE_MODE"] = "no_narration"
    client.app.state.ctx.engine._subcommands = None
    r = client.get(f"{API}/narration")
    assert r.status_code == 502 and r.json()["error"]["code"] == "engine_unsupported"


def test_a_failed_snapshot_serves_nothing(client, drafted, fake_cli):
    fake_cli.env["FAKE_MODE"] = "narration_state_fail"
    r = client.get(f"{API}/narration")
    assert r.status_code == 503 and r.json()["error"]["code"] == "state_unavailable"


# --------------------------------------------------------------------------- settings


def test_settings_are_written_by_the_engine_and_the_view_returned(client, drafted, settings):
    r = _set(client, provider="fixture", speed=1.25, pause_sentence_ms=600)
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["result"]["status"] == "written" and body["result"]["refresh_required"] is False
    assert body["narration"]["settings"]["speed"] == 1.25
    assert body["narration"]["settings_source"] == "file"
    argv = next(a for a in _calls(settings) if a[0] == "narration-settings")
    assert "--provider=fixture" in argv and "--speed=1.25" in argv
    assert "--pause-sentence-ms=600" in argv and any(
        a.startswith("--expect-revision=") for a in argv
    )


def test_fixture_voices_need_the_explicit_setting(client, drafted, app, settings):
    app.state.ctx.settings.allow_fixture_provider = False
    r = _set(client, provider="fixture")
    assert r.status_code == 403 and r.json()["error"]["code"] == "fixture_not_allowed"
    assert _writes(settings) == []


@pytest.mark.parametrize(
    "bad",
    [
        {"speed": 3},
        {"pause_paragraph_ms": 5001},
        {"target_lufs": -3},
        {"voice": "../x"},
        {"provider": "openai"},
        {"replace_modified": True},
        {"speed": "1"},
    ],  # fmt: skip
)
def test_settings_outside_the_engine_ranges_are_refused_early(client, drafted, settings, bad):
    r = _set(client, **bad)
    assert r.status_code == 422
    assert _writes(settings) == []


def test_a_stale_revision_is_refused_before_the_engine(client, drafted, settings):
    rev = _rev(client)
    (_root(settings) / "narration-settings.json").write_text(json.dumps({"speed": 1.5}))  # the CLI
    r = client.post(
        f"{API}/narration/settings", json={"expected_revision": rev, "settings": {"speed": 1.1}}
    )
    assert r.status_code == 409 and r.json()["error"]["code"] == "revision_conflict"
    assert _writes(settings) == []


def test_a_committed_write_whose_refresh_failed_is_still_a_success(client, drafted, fake_cli):
    fake_cli.env["FAKE_MODE"] = "narration_refresh_fails"
    r = _set(client, provider="fixture")
    assert r.status_code == 200 and r.json()["result"]["refresh_required"] is True
    assert r.json()["result"]["revision"] is None


# --------------------------------------------------------------------------- plan and narrate


def test_dry_run_plan_writes_nothing(client, fixture_voice, settings):
    before = sorted(p.name for p in (_root(settings)).rglob("*") if p.is_file())
    r = client.post(f"{API}/narration/plan", json={"expected_revision": _rev(client)})
    assert r.status_code == 200, r.text
    plan = r.json()
    assert plan["would_synthesise"] == len(plan["plan"]) and plan["would_reuse"] == 0
    assert {p["action"] for p in plan["plan"]} == {"synthesise"}
    after = sorted(p.name for p in (_root(settings)).rglob("*") if p.is_file())
    assert [x for x in after if x != "narration-calls.jsonl"] == [
        x for x in before if x != "narration-calls.jsonl"
    ]
    assert "--dry-run" in next(a for a in _calls(settings) if a[0] == "narrate")


def test_narrate_job_publishes_and_the_state_is_current(client, narrated, settings):
    assert narrated["message"] == "Narration published: 8 scene(s) generated, 0 reused"
    v = _view(client)
    assert {s["state"] for s in v["scenes"]} == {"current"}
    assert v["publication"]["status"] == "current" and v["publication"]["eligible"] is True
    argv = next(a for a in _calls(settings) if a[0] == "narrate" and "--dry-run" not in a)
    assert any(a.startswith("--expect-revision=") for a in argv) and "--json" in argv
    for flag in ("--force", "--replace-modified", "--replace-output", "--audio-dir",
                 "--work-dir", "--storyboard", "--output"):  # fmt: skip
        assert not any(a.split("=")[0] == flag for a in argv)


def test_narrate_again_reuses_everything(client, narrated):
    job = _job(
        client, client.post(f"{API}/narration/narrate", json={"expected_revision": _rev(client)})
    )
    assert job["message"] == "Narration published: 0 scene(s) generated, 8 reused"


def test_regenerate_one_scene_passes_scene(client, narrated, settings):
    sid = _view(client)["scenes"][2]["scene_id"]
    r = client.post(
        f"{API}/narration/plan", json={"expected_revision": _rev(client), "scene_ids": [sid]}
    )
    plan = {p["scene_id"]: p for p in r.json()["plan"]}
    assert plan[sid] == {"scene_id": sid, "action": "synthesise", "reasons": ["forced"]}
    job = _job(client, client.post(
        f"{API}/narration/narrate", json={"expected_revision": _rev(client), "scene_ids": [sid]}
    ))  # fmt: skip
    assert job["message"] == "Narration published: 1 scene(s) generated, 7 reused"
    argv = [a for a in _calls(settings) if a[0] == "narrate" and "--dry-run" not in a][-1]
    assert f"--scene={sid}" in argv


def test_a_project_that_cannot_be_narrated_starts_no_job(client, fixture_voice, settings):
    (_root(settings) / "review.json").unlink()
    r = client.post(f"{API}/narration/narrate", json={"expected_revision": _rev(client)})
    assert r.status_code == 409 and r.json()["error"]["code"] == "not_narratable"
    assert r.json()["error"]["details"]["first"] == "g1_not_current"
    assert _writes(settings) == ["narration-settings"]


def test_a_settings_file_naming_fixture_is_refused_without_the_setting(
    client, fixture_voice, app, settings
):
    app.state.ctx.settings.allow_fixture_provider = False
    r = client.post(f"{API}/narration/narrate", json={"expected_revision": _rev(client)})
    assert r.status_code == 403 and r.json()["error"]["code"] == "fixture_not_allowed"
    r = client.post(f"{API}/narration/plan", json={"expected_revision": _rev(client)})
    assert r.status_code == 403


def test_a_fixture_project_can_move_to_local_after_fixture_mode_is_disabled(
    client, fixture_voice, app, settings
):
    """UI27-03: the configuration changes under a project saved with the fixture engine. Every
    fixture operation is refused (narrate, plan, any settings change that stays on fixture);
    the one way out, switching to Local, is accepted and written by the engine."""
    app.state.ctx.settings.allow_fixture_provider = False
    v = _view(client)
    assert v["settings"]["provider"] == "fixture" and v["fixture_allowed"] is False
    assert list(v["voices"]) == ["local"]
    writes = _writes(settings)
    r = _set(client, pause_sentence_ms=600)  # still fixture: refused, nothing written
    assert r.status_code == 403 and r.json()["error"]["code"] == "fixture_not_allowed"
    r = _set(client, provider="fixture", speed=1.1)
    assert r.status_code == 403
    assert _writes(settings) == writes
    r = _set(client, provider="local", voice="default")
    assert r.status_code == 200, r.text
    assert r.json()["narration"]["settings"]["provider"] == "local"
    assert _writes(settings) == [*writes, "narration-settings"]
    r = client.post(f"{API}/narration/plan", json={"expected_revision": _rev(client)})
    assert r.status_code != 403


@pytest.mark.parametrize(
    ("mode", "code"),
    [("narration_fail", "tts_failed"), ("narration_superseded", "narration_superseded")],
)
def test_engine_refusals_are_job_error_codes(client, fixture_voice, fake_cli, mode, code):
    fake_cli.env["FAKE_MODE"] = mode
    job = _job(
        client, client.post(f"{API}/narration/narrate", json={"expected_revision": _rev(client)}),
        status="failed",
    )  # fmt: skip
    assert job["error_code"] == code


def test_progress_lines_reach_the_job_log(client, narrated):
    page = client.get(f"/api/v1/jobs/{narrated['id']}/events/page").json()
    lines = [str(e["data"].get("message", "")) for e in page["events"] if e["type"] == "log"]
    assert any("scene 1/8" in line for line in lines), lines[:5]


def test_a_voice_model_replaced_outside_the_project_is_refused_before_the_engine(
    client, fixture_voice, fake_cli, settings
):
    """UI27-02: the revision covers the voice model's identity, which no project file shows.
    The kept snapshot cannot see it change, so every mutation pre-check reads the engine's
    state afresh: the stale revision is refused by the backend and no job is started."""
    rev = _rev(client)
    client.get(f"{API}/narration/scenes/scene-001/audio?sha256={'0' * 64}")  # keep a snapshot
    fake_cli.env["FAKE_VOICE_WEIGHTS"] = "9" * 64
    for path in ("plan", "narrate"):
        r = client.post(f"{API}/narration/{path}", json={"expected_revision": rev})
        assert r.status_code == 409 and r.json()["error"]["code"] == "revision_conflict", path
    r = client.post(
        f"{API}/narration/settings", json={"expected_revision": rev, "settings": {"speed": 1.1}}
    )
    assert r.status_code == 409 and r.json()["error"]["code"] == "revision_conflict"
    assert _writes(settings) == ["narration-settings"]  # only the fixture's
    assert not [a for a in _calls(settings) if a[0] == "narrate" and "--dry-run" in a]


# --------------------------------------------------------------------------- recovery


def _pending(settings) -> None:
    p = _root(settings) / "render/tts/manifest.json"
    m = json.loads(p.read_text())
    m["pending"] = ["run-x"]
    p.write_text(json.dumps(m))


def test_a_pending_publication_refuses_every_write_and_reads_continue(client, narrated, settings):
    _pending(settings)
    v = _view(client)
    assert v["recovery_required"] is True
    rev = v["revision"]
    for path, body in (("settings", {"settings": {"speed": 1.2}}), ("plan", {}), ("narrate", {})):
        r = client.post(f"{API}/narration/{path}", json={"expected_revision": rev, **body})
        assert r.status_code == 409 and r.json()["error"]["code"] == "recovery_required", path
    assert _writes(settings) == ["narration-settings", "narrate"]  # only the fixtures' writes


# --------------------------------------------------------------------------- audio


def _audio_url(client) -> tuple[str, dict]:
    sc = _view(client)["scenes"][0]
    rec = sc["published"]
    return f"{API}/narration/scenes/{sc['scene_id']}/audio?sha256={rec['audio_sha256']}", rec


def test_audio_is_served_by_scene_and_hash(client, narrated, settings):
    url, rec = _audio_url(client)
    r = client.get(url)
    assert r.status_code == 200 and r.headers["content-type"] == "audio/wav"
    assert hashlib.sha256(r.content).hexdigest() == rec["audio_sha256"]
    assert r.content[:4] == b"RIFF" and r.content[8:12] == b"WAVE"
    assert "immutable" in r.headers["cache-control"] and r.headers["accept-ranges"] == "bytes"
    assert r.headers["x-content-type-options"] == "nosniff"


def test_audio_ranges(client, narrated):
    url, _rec = _audio_url(client)
    full = client.get(url).content
    r = client.get(url, headers={"Range": "bytes=0-11"})
    assert r.status_code == 206 and r.content == full[:12]
    assert r.headers["content-range"] == f"bytes 0-11/{len(full)}"
    r = client.get(url, headers={"Range": "bytes=-4"})
    assert r.status_code == 206 and r.content == full[-4:]
    r = client.get(url, headers={"Range": f"bytes={len(full)}-"})
    assert r.status_code == 416 and r.headers["cache-control"] == "no-store"


def test_an_outdated_hash_is_audio_changed(client, narrated):
    sc = _view(client)["scenes"][0]
    r = client.get(f"{API}/narration/scenes/{sc['scene_id']}/audio?sha256={'0' * 64}")
    assert r.status_code == 409 and r.json()["error"]["code"] == "audio_changed"
    assert r.headers["cache-control"] == "no-store"


@pytest.mark.parametrize("sha", ["", "abc", "A" * 64])
def test_a_malformed_hash_is_refused(client, narrated, sha):
    sc = _view(client)["scenes"][0]
    r = client.get(f"{API}/narration/scenes/{sc['scene_id']}/audio?sha256={sha}")
    assert r.status_code == 400


def test_a_scene_without_audio_is_not_found(client, fixture_voice):
    sc = _view(client)["scenes"][0]
    r = client.get(f"{API}/narration/scenes/{sc['scene_id']}/audio?sha256={'0' * 64}")
    assert r.status_code == 404


def test_a_hand_changed_wav_is_never_served_and_blocks_narration(client, narrated, settings):
    url, rec = _audio_url(client)
    wav = _root(settings) / rec["audio_path"]
    wav.write_bytes(wav.read_bytes() + b"x")
    r = client.get(url)  # the snapshot is re-validated: the engine now says modified
    assert r.status_code == 409 and r.json()["error"]["code"] == "audio_integrity"
    v = _view(client)
    assert v["scenes"][0]["state"] == "modified"
    r = client.post(f"{API}/narration/narrate", json={"expected_revision": v["revision"]})
    assert r.status_code == 409 and r.json()["error"]["details"]["first"] == "audio_modified"


def test_a_symlinked_wav_is_refused(client, narrated, settings, tmp_path):
    from app import narration as N

    _url, rec = _audio_url(client)
    root = _root(settings)
    wav = root / rec["audio_path"]
    outside = tmp_path / "outside.wav"
    outside.write_bytes(wav.read_bytes())
    wav.unlink()
    wav.symlink_to(outside)
    with pytest.raises(N.NarrationError) as e:
        N.open_audio(root, rec["audio_path"], rec["audio_sha256"], rec["scene_id"], N._StatCache())
    assert e.value.code == "audio_integrity"


def test_open_audio_checks_the_path_names_the_scene_and_hash(client, narrated, settings):
    from app import narration as N

    _url, rec = _audio_url(client)
    root, cache = _root(settings), N._StatCache()
    with pytest.raises(N.NarrationError):
        N.open_audio(root, rec["audio_path"], rec["audio_sha256"], "scene-999", cache)
    with pytest.raises(N.NarrationError):
        N.open_audio(root, rec["audio_path"], "f" * 64, rec["scene_id"], cache)
    with pytest.raises(N.NarrationError):
        N.open_audio(
            root, "assets/audio/../../etc/passwd", rec["audio_sha256"], rec["scene_id"], cache
        )


def _big_wav(path: Path, size: int) -> str:
    """A RIFF/WAVE file of ``size`` bytes, written in pieces; returns its SHA-256."""
    h = hashlib.sha256()
    with path.open("wb") as f:
        head = b"RIFF" + (size - 8).to_bytes(4, "little") + b"WAVE"
        f.write(head)
        h.update(head)
        piece = bytes(range(256)) * 4096  # 1 MiB
        left = size - len(head)
        while left > 0:
            b = piece[: min(left, len(piece))]
            f.write(b)
            h.update(b)
            left -= len(b)
    return h.hexdigest()


def test_a_large_wav_is_streamed_in_bounded_chunks_and_hashed_once(tmp_path, monkeypatch):
    """UI27-04: a 64 MiB WAV. The first open hashes it (streaming); every later open of the
    unchanged file (each range request) hashes nothing; a range reads only its own bytes, at
    most one chunk at a time."""
    from app import narration as N

    size = 64 * 1024 * 1024
    rel = "assets/audio/scene-001-{}.wav"
    (tmp_path / "assets/audio").mkdir(parents=True)
    tmp = tmp_path / "assets/audio/tmp.wav"
    sha = _big_wav(tmp, size)
    rel = rel.format(sha[:12])
    tmp.rename(tmp_path / rel)

    reads: list[int] = []
    real_pread = N.os.pread
    monkeypatch.setattr(N.os, "pread", lambda fd, n, off: reads.append(n) or real_pread(fd, n, off))
    cache = N._StatCache()

    audio = N.open_audio(tmp_path, rel, sha, "scene-001", cache)
    first = sum(reads)
    assert first >= size and max(reads) <= N.AUDIO_CHUNK  # one streaming hash pass
    audio.close()

    for start, end in ((0, 11), (size // 2, size // 2 + 3 * N.AUDIO_CHUNK), (size - 4, size - 1)):
        reads.clear()
        audio = N.open_audio(tmp_path, rel, sha, "scene-001", cache)
        assert sum(reads) == 12  # the RIFF header only: the identity is already verified
        reads.clear()
        got = b"".join(audio.chunks(start, end))
        assert len(got) == end - start + 1 and audio.fd == -1
        assert sum(reads) == end - start + 1 and max(reads) <= N.AUDIO_CHUNK
        with (tmp_path / rel).open("rb") as f:
            f.seek(start)
            assert got == f.read(end - start + 1)


def test_a_wav_written_while_streaming_stops_the_stream(tmp_path):
    from app import narration as N

    (tmp_path / "assets/audio").mkdir(parents=True)
    tmp = tmp_path / "assets/audio/tmp.wav"
    sha = _big_wav(tmp, 3 * N.AUDIO_CHUNK)
    rel = f"assets/audio/scene-001-{sha[:12]}.wav"
    tmp.rename(tmp_path / rel)
    audio = N.open_audio(tmp_path, rel, sha, "scene-001", N._StatCache())
    stream = audio.chunks(0, audio.size - 1)
    assert len(next(stream)) == N.AUDIO_CHUNK
    with (tmp_path / rel).open("r+b") as f:  # same inode, same size: only mtime/ctime change
        f.seek(N.AUDIO_CHUNK + 10)
        f.write(b"\0")
    with pytest.raises(N.NarrationError):
        next(stream)
    assert audio.fd == -1


def test_full_and_range_responses_are_streamed_with_their_length(client, narrated):
    url, rec = _audio_url(client)
    r = client.get(url)
    assert r.headers["content-length"] == str(len(r.content))
    r = client.get(url, headers={"Range": "bytes=4-7"})
    assert r.status_code == 206 and r.headers["content-length"] == "4"


def test_an_unchanged_project_is_not_read_again(client, narrated):
    snaps = client.app.state.ctx.narration
    url, _rec = _audio_url(client)
    runs = snaps.runs
    assert client.get(url).status_code == 200 and client.get(url).status_code == 200
    assert snaps.runs == runs  # re-validated against the files, not re-run


def test_a_changed_input_re_runs_the_snapshot(client, narrated, settings):
    snaps = client.app.state.ctx.narration
    url, _rec = _audio_url(client)
    runs = snaps.runs
    p = _root(settings) / "narration-settings.json"
    p.write_text(p.read_text() + "\n")
    client.get(url)
    assert snaps.runs == runs + 1


# --------------------------------------------------------------------------- argv


def test_narrate_argv_is_allowlisted(tmp_path):
    root = tmp_path.resolve()
    argv = commands.narrate_args(root, expect_revision="a" * 64, scene_ids=["scene-001"])
    commands.assert_allowlisted(argv)
    assert argv[:2] == ["narrate", f"--project-root={root}"]
    for flag in ("--replace-modified", "--force", "--replace-output", "--audio-dir=x",
                 "--work-dir=x", "--storyboard=x", "--output=x", "--reset"):  # fmt: skip
        with pytest.raises(commands.ArgumentError):
            commands.assert_allowlisted([*argv, flag])


@pytest.mark.parametrize(
    ("changes", "ok"),
    [
        ({"speed": 1.0}, True),
        ({"speed": 2.5}, False),
        ({"pause_paragraph_ms": 5000}, True),
        ({"pause_sentence_ms": 3001}, False),
        ({"pause_comma_ms": 1.5}, False),
        ({"voice": "--force"}, False),
        ({"provider": "openai"}, False),
        ({"bogus": 1}, False),
        ({}, False),
        ({"speed": True}, False),
    ],  # fmt: skip
)
def test_settings_argv_validation(tmp_path, changes, ok):
    root = tmp_path.resolve()
    if ok:
        argv = commands.narration_settings_args(root, changes, expect_revision="a" * 64)
        commands.assert_allowlisted(argv)
    else:
        with pytest.raises(commands.ArgumentError):
            commands.narration_settings_args(root, changes, expect_revision="a" * 64)


def test_voices_dir_comes_from_configuration_only(tmp_path):
    root = tmp_path.resolve()
    argv = commands.narration_state_args(root, voices_dir=Path("/opt/voices"))
    assert "--voices-dir=/opt/voices" in argv
    with pytest.raises(commands.ArgumentError):
        commands.narration_state_args(root, voices_dir=Path("relative"))
    assert all(not a.startswith("--voices-dir") for a in commands.narrate_args(
        root, expect_revision="a" * 64))  # fmt: skip


@pytest.mark.parametrize("sid", ["../x", "a b", "", "x" * 81])
def test_scene_ids_are_validated(tmp_path, sid):
    with pytest.raises(commands.ArgumentError):
        commands.narrate_args(tmp_path.resolve(), expect_revision="a" * 64, scene_ids=[sid])


def test_ffmpeg_is_passed_to_the_engine_as_absolute_paths(tmp_path):
    """The engine runs with a minimal PATH; the backend resolves ffmpeg and ffprobe from its
    own environment and passes FFMPEG_PATH / FFPROBE_PATH (the engine honours both)."""
    from app.engine.runner import media_tools

    bin_dir = tmp_path / "homebrew-bin"
    bin_dir.mkdir()
    for name in ("ffmpeg", "ffprobe"):
        exe = bin_dir / name
        exe.write_text("#!/bin/sh\n")
        exe.chmod(0o755)
    found = media_tools({"PATH": str(bin_dir)})
    assert found == {
        "FFMPEG_PATH": str(bin_dir / "ffmpeg"),
        "FFPROBE_PATH": str(bin_dir / "ffprobe"),
    }
    explicit = media_tools({"PATH": "", "FFMPEG_PATH": str(bin_dir / "ffmpeg")})
    assert explicit == {"FFMPEG_PATH": str(bin_dir / "ffmpeg")}  # ffprobe not found: left out
    assert media_tools({"PATH": str(tmp_path / "nothing"), "FFMPEG_PATH": "relative/ffmpeg"}) == {}


# --------------------------------------------------------------------------- descriptor lifecycle
# UI27-R2-01: at 2ee048c a send failure (ASGI 2.4), a cancelled response task and a request
# cancelled during the threaded open left the WAV descriptor open (reproduced with GC off on
# Starlette 1.10). The response now owns it. GC stays off in these tests so nothing passes by
# collection.


@pytest.fixture
def wav(tmp_path):
    from app import narration as N

    (tmp_path / "assets/audio").mkdir(parents=True)
    tmp = tmp_path / "assets/audio/tmp.wav"
    sha = _big_wav(tmp, 3 * N.AUDIO_CHUNK)
    rel = f"assets/audio/scene-001-{sha[:12]}.wav"
    tmp.rename(tmp_path / rel)
    return tmp_path, rel, sha


@pytest.fixture
def no_gc():
    import gc

    gc.disable()
    yield
    gc.enable()


def _is_open(fd: int) -> bool:
    import os

    try:
        os.fstat(fd)
    except OSError:
        return False
    return True


def _opened(wav):
    from app import narration as N

    root, rel, sha = wav
    audio = N.open_audio(root, rel, sha, "scene-001", N._StatCache())
    return audio, audio.fd


def _response(audio):
    from app.api.narration_routes import AudioResponse

    return AudioResponse(audio, 0, audio.size - 1, headers={})


async def _forever(*_a):
    import asyncio

    await asyncio.sleep(3600)


@pytest.mark.parametrize("spec", ["2.4", "2.3"])
def test_a_failed_send_closes_the_audio_descriptor(wav, no_gc, spec):
    import asyncio

    audio, fd = _opened(wav)
    sent = 0

    async def send(_msg):
        nonlocal sent
        sent += 1
        if sent == 3:  # the start, one chunk, then the client is gone
            raise OSError("broken pipe")

    async def run():
        with pytest.raises(Exception):  # noqa: B017 - ClientDisconnect (2.4) or the OSError
            await _response(audio)({"type": "http", "asgi": {"spec_version": spec}}, _forever, send)

    asyncio.run(run())
    assert audio.fd == -1 and not _is_open(fd)


def test_a_client_disconnect_closes_the_audio_descriptor(wav, no_gc):
    import asyncio

    audio, fd = _opened(wav)

    async def receive():
        return {"type": "http.disconnect"}

    async def run():
        await _response(audio)({"type": "http", "asgi": {"spec_version": "2.3"}}, receive, _forever)

    asyncio.run(run())
    assert audio.fd == -1 and not _is_open(fd)


@pytest.mark.parametrize("spec", ["2.4", "2.3"])  # uvicorn 0.54 reports 2.3 for HTTP
def test_a_cancelled_response_closes_the_audio_descriptor(wav, no_gc, spec):
    import asyncio

    audio, fd = _opened(wav)

    async def run():
        task = asyncio.ensure_future(
            _response(audio)({"type": "http", "asgi": {"spec_version": spec}}, _forever, _forever)
        )
        await asyncio.sleep(0.1)
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task

    asyncio.run(run())
    assert audio.fd == -1 and not _is_open(fd)


@pytest.mark.parametrize("spec", ["2.4", "2.3"])
def test_a_completed_response_closes_the_audio_descriptor(wav, no_gc, spec):
    import asyncio

    audio, fd = _opened(wav)
    body = []

    async def send(msg):
        body.append(msg.get("body", b""))

    asyncio.run(_response(audio)({"type": "http", "asgi": {"spec_version": spec}}, _forever, send))
    assert sum(map(len, body)) == audio.size and audio.fd == -1 and not _is_open(fd)


def test_a_response_never_called_closes_the_descriptor_when_dropped(wav, no_gc):
    audio, fd = _opened(wav)
    resp = _response(audio)
    del resp, audio  # no cycle: reference counting finalises it even with GC off
    assert not _is_open(fd)


def test_a_request_cancelled_during_the_open_closes_the_late_result(wav, no_gc, monkeypatch):
    import asyncio
    import threading

    from app import narration as N
    from app.api import narration_routes as R

    gate, got = threading.Event(), []
    real = N.open_audio

    def slow(*args):
        gate.wait(5)
        got.append(real(*args))
        return got[-1]

    monkeypatch.setattr(N, "open_audio", slow)
    root, rel, sha = wav

    async def run():
        task = asyncio.ensure_future(
            R.open_audio_owned(asyncio.Semaphore(2), root, rel, sha, "scene-001", N._StatCache())
        )
        await asyncio.sleep(0.05)
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task
        gate.set()  # the thread finishes after the request is gone
        for _ in range(100):
            if got and got[0].fd == -1:
                break
            await asyncio.sleep(0.02)

    asyncio.run(run())
    assert got and got[0].fd == -1


def test_a_read_after_close_never_touches_the_descriptor_number(wav):
    from app import narration as N

    audio, _fd = _opened(wav)
    stream = audio.chunks(0, audio.size - 1)
    audio.close()
    with pytest.raises(N.NarrationError):
        next(stream)


# --------------------------------------------------------------------------- stat cache


def test_a_file_written_during_its_hash_is_hashed_again_before_caching(tmp_path, monkeypatch):
    """UI27-R2-02: the identity is read again after the hash; a digest is cached only for an
    identity that held during the whole read."""
    from app import visuals as V

    f = tmp_path / "inputs.json"
    f.write_bytes(b"old")
    real, calls = V._hash_fd, []

    def hash_then_write(fd, limit):
        digest = real(fd, limit)
        if not calls:
            f.write_bytes(b"new bytes")  # lands during the first hash, after its read
        calls.append(digest)
        return digest

    monkeypatch.setattr(V, "_hash_fd", hash_then_write)
    cache = V._StatCache()
    digest = cache.sha(tmp_path, "inputs.json")
    assert len(calls) == 2 and calls[0] == hashlib.sha256(b"old").hexdigest()
    assert digest == hashlib.sha256(b"new bytes").hexdigest()
    key, cached = cache.entries[(str(tmp_path), "inputs.json")]
    assert cached == digest and key == V.stat_key(f.stat())


def test_a_file_always_written_during_its_hash_is_refused_and_not_cached(tmp_path, monkeypatch):
    from app import visuals as V

    f = tmp_path / "inputs.json"
    f.write_bytes(b"0")
    real, n = V._hash_fd, [0]

    def hash_then_write(fd, limit):
        digest = real(fd, limit)
        n[0] += 1
        f.write_bytes(b"x" * n[0])
        return digest

    monkeypatch.setattr(V, "_hash_fd", hash_then_write)
    cache = V._StatCache()
    assert cache.sha(tmp_path, "inputs.json") == V._UNREADABLE
    assert n[0] == V.HASH_ATTEMPTS and not cache.entries


# --------------------------------------------------------------------------- verification limit


def test_a_cancellation_storm_never_exceeds_the_verification_limit(client, narrated, monkeypatch):
    """Round 4: the permit belongs to the verification, not the request. Requests for one WAV
    are cancelled in waves while their verifications block; at most AUDIO_VERIFICATIONS (2)
    verifications ever run at once, every late result is closed, and the route then serves
    normally. Through the real route and app loop. (At 5dd74fd the request's permit was
    released on cancellation while its thread kept hashing: every wave added two.)"""
    import asyncio
    import threading

    import httpx

    from app import narration as N

    gate, lock = threading.Event(), threading.Lock()
    state = {"now": 0, "max": 0, "calls": 0}
    results: list = []
    real = N.open_audio

    def slow(*args):
        with lock:
            state["now"] += 1
            state["calls"] += 1
            state["max"] = max(state["max"], state["now"])
        try:
            gate.wait(10)
            results.append(real(*args))
            return results[-1]
        finally:
            with lock:
                state["now"] -= 1

    url, _rec = _audio_url(client)
    monkeypatch.setattr(N, "open_audio", slow)

    async def storm() -> int:
        transport = httpx.ASGITransport(app=client.app)
        async with httpx.AsyncClient(
            transport=transport, base_url=str(client.base_url), headers=dict(client.headers)
        ) as ac:
            for _wave in range(5):
                tasks = [asyncio.ensure_future(ac.get(url)) for _ in range(3)]
                await asyncio.sleep(0.15)
                for t in tasks:
                    t.cancel()
                await asyncio.gather(*tasks, return_exceptions=True)
            gate.set()
            for _ in range(250):
                if state["now"] == 0 and all(r.fd == -1 for r in results):
                    break
                await asyncio.sleep(0.02)
            r = await ac.get(url)
            return r.status_code

    status = client.portal.call(storm)
    assert state["max"] <= 2, state
    # Requests cancelled while waiting for a permit never start a hash: at most the two of the
    # first wave, plus the final request.
    assert state["calls"] <= 3, state
    assert status == 200
    assert results and all(r.fd == -1 for r in results)  # late results closed, served one too
