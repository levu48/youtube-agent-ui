# ruff: noqa: F811 (fixtures shared with test_narration_api)
"""M5 UI-B: single-scene preview and voice clearance on the fake engine (mirrors D-126).

A preview is one allowlisted ``narrate-preview`` under the loaded revision: it publishes
nothing, never changes the revision, and its WAV is served only by a hash the loaded state
lists, verified on the bytes. A clearance is ``voice-clearance set|revoke`` bound to the voice,
provider and weights the reviewer saw, with the engine's statement verbatim; the engine
writes the file and its history and the voice gate stays the judge."""

from __future__ import annotations

import hashlib
import json

import pytest

from app.engine import commands
from app.narration_schemas import VOICE_ACKNOWLEDGEMENT
from tests.unit.test_narration_api import (  # noqa: F401 (fixtures)
    API,
    _calls,
    _pending,
    _rev,
    _root,
    _set,
    _view,
    drafted,
    fixture_voice,
    narrated,
)

RATIONALE = (
    "The VAIS-1000 corpus is licensed CC BY 4.0 and the base model's research licence was "
    "reviewed with counsel, who confirmed publication with attribution is acceptable for us."
)


def _preview(client, scene="scene-001", rev=None, **overrides):
    body = {"expected_revision": rev or _rev(client), "scene_id": scene}
    if overrides:
        body["overrides"] = overrides
    return client.post(f"{API}/narration/preview", json=body)


def _engine_calls(settings, cmd: str) -> list[list[str]]:
    return [a for a in _calls(settings) if a[0] == cmd]


# --------------------------------------------------------------------------- capabilities


def test_the_view_reports_n2_and_the_engine_statement(client, drafted):
    v = _view(client)
    assert v["n2"] == {"preview": True, "clearance": True}
    assert v["voice_acknowledgement"] == VOICE_ACKNOWLEDGEMENT
    assert v["previews"] == [] and v["voice_clearance"]["present"] is False


def test_an_engine_before_d126_offers_neither(client, fixture_voice, fake_cli):
    fake_cli.env["FAKE_MODE"] = "no_narration_n2"
    client.app.state.ctx.engine._subcommands = None
    assert _view(client)["n2"] == {"preview": False, "clearance": False}
    r = _preview(client)
    assert r.status_code == 502 and r.json()["error"]["code"] == "engine_unsupported"
    r = client.post(
        f"{API}/narration/voice-clearance",
        json={"action": "revoke", "expected_revision": _rev(client), "reviewer": "Lê Văn A",
              "reason": "x"},
    )  # fmt: skip
    assert r.status_code == 502 and r.json()["error"]["code"] == "engine_unsupported"


# --------------------------------------------------------------------------- preview


def test_a_preview_publishes_nothing_and_keeps_the_revision(client, fixture_voice, settings):
    before = _view(client)
    r = _preview(client)
    assert r.status_code == 200, r.text
    res = r.json()["result"]
    assert res["status"] == "synthesised" and res["matches_project_settings"] is True
    assert res["preview"]["scene_id"] == "scene-001" and res["preview"]["overrides"] == {}
    after = r.json()["narration"]
    assert after["revision"] == before["revision"]
    assert after["scenes"] == before["scenes"] and after["publication"] == before["publication"]
    assert [p["audio_sha256"] for p in after["previews"]] == [res["preview"]["audio_sha256"]]
    assert after["previews"][0]["current"] is True
    argv = _engine_calls(settings, "narrate-preview")[-1]
    assert "--scene=scene-001" in argv and f"--expect-revision={before['revision']}" in argv
    assert "--json" in argv
    assert not (_root(settings) / "assets/audio").exists()  # nothing narrated


def test_the_same_preview_again_is_answered_from_the_cache(client, fixture_voice):
    first = _preview(client).json()["result"]["preview"]["audio_sha256"]
    again = _preview(client).json()["result"]
    assert again["status"] == "cached" and again["preview"]["audio_sha256"] == first


def test_overrides_are_for_the_preview_only(client, fixture_voice, settings):
    saved = _view(client)["settings"]
    r = _preview(client, speed=1.5, pause_comma_ms=300)
    assert r.status_code == 200, r.text
    res = r.json()["result"]
    assert res["matches_project_settings"] is False
    assert res["preview"]["overrides"] == {"speed": 1.5, "pause_comma_ms": 300}
    argv = _engine_calls(settings, "narrate-preview")[-1]
    assert "--speed=1.5" in argv and "--pause-comma-ms=300" in argv
    assert r.json()["narration"]["settings"] == saved
    assert not _engine_calls(settings, "narration-settings")[1:]  # only the fixture's


@pytest.mark.parametrize(
    "overrides",
    [{"speed": 3.0}, {"pause_comma_ms": -1}, {"voice": "../x"}, {"provider": "paid"},
     {"output": "x.wav"}],
)  # fmt: skip
def test_invalid_overrides_are_refused_early(client, fixture_voice, settings, overrides):
    r = _preview(client, **overrides)
    assert r.status_code == 422, r.text
    assert not _engine_calls(settings, "narrate-preview")


def test_fixture_overrides_need_the_explicit_setting(client, drafted, app, settings):
    app.state.ctx.settings.allow_fixture_provider = False
    r = _preview(client, provider="fixture")
    assert r.status_code == 403 and r.json()["error"]["code"] == "fixture_not_allowed"
    assert not _engine_calls(settings, "narrate-preview")


def test_a_stale_revision_or_unknown_scene_is_refused_first(client, fixture_voice, settings):
    r = _preview(client, rev="0" * 64)
    assert r.status_code == 409 and r.json()["error"]["code"] == "revision_conflict"
    r = _preview(client, scene="scene-999")
    assert r.status_code == 404
    assert not _engine_calls(settings, "narrate-preview")


def test_a_pending_publication_refuses_a_preview(client, narrated, settings):
    _pending(settings)
    r = _preview(client)
    assert r.status_code == 409 and r.json()["error"]["code"] == "recovery_required"
    assert not _engine_calls(settings, "narrate-preview")


@pytest.mark.parametrize(
    ("mode", "status", "code"),
    [("preview_busy", 409, "preview_running"), ("narration_fail", 409, "tts_failed")],
)
def test_engine_refusals_of_a_preview(client, fixture_voice, fake_cli, mode, status, code):
    fake_cli.env["FAKE_MODE"] = mode
    r = _preview(client)
    assert r.status_code == status and r.json()["error"]["code"] == code, r.text


def test_preview_argv_is_allowlisted():
    argv = commands.narrate_preview_args(
        __import__("pathlib").Path("/p"), scene_id="s1", expect_revision="a" * 64,
        overrides={"speed": 1.1, "voice": "default"},
    )  # fmt: skip
    commands.assert_allowlisted(argv)
    assert argv[0] == "narrate-preview" and all(a.startswith("--") for a in argv[1:])
    with pytest.raises(commands.ArgumentError):
        commands.narrate_preview_args(
            __import__("pathlib").Path("/p"), scene_id="s1", expect_revision="a" * 64,
            overrides={"work_dir": "/tmp"},
        )  # fmt: skip


# --------------------------------------------------------------------------- preview audio


def test_preview_audio_is_served_by_hash_verified(client, fixture_voice, settings):
    res = _preview(client).json()["result"]["preview"]
    sha = res["audio_sha256"]
    a = client.get(f"{API}/narration/preview/{sha}")
    assert a.status_code == 200 and a.content[:4] == b"RIFF"
    assert hashlib.sha256(a.content).hexdigest() == sha
    assert a.headers["content-type"] == "audio/wav"
    assert a.headers["cache-control"].endswith("immutable")
    r = client.get(f"{API}/narration/preview/{sha}", headers={"Range": "bytes=0-11"})
    assert r.status_code == 206 and r.content == a.content[:12]


def test_a_preview_hash_the_state_does_not_list_is_not_served(client, fixture_voice):
    _preview(client)
    r = client.get(f"{API}/narration/preview/{'0' * 64}")
    assert r.status_code == 404
    assert client.get(f"{API}/narration/preview/not-a-hash").status_code == 400


def test_changed_preview_bytes_are_never_served(client, fixture_voice, settings):
    sha = _preview(client).json()["result"]["preview"]["audio_sha256"]
    p = _root(settings) / f"render/tts/preview/{sha}.wav"
    p.write_bytes(p.read_bytes()[:-2] + b"xx")
    r = client.get(f"{API}/narration/preview/{sha}")
    assert r.status_code == 409 and r.json()["error"]["code"] == "audio_integrity"


def test_a_preview_index_naming_another_file_is_not_followed(client, fixture_voice, settings):
    """The index is informative only: an entry whose path is not ``<its hash>.wav`` in the
    cache is never opened, even if that file exists with the right bytes."""
    sha = _preview(client).json()["result"]["preview"]["audio_sha256"]
    root = _root(settings)
    (root / "assets").mkdir(exist_ok=True)
    data = (root / f"render/tts/preview/{sha}.wav").read_bytes()
    (root / "assets/elsewhere.wav").write_bytes(data)
    idx = root / "render/tts/preview/index.json"
    doc = json.loads(idx.read_text())
    doc["entries"][0]["audio_path"] = "assets/elsewhere.wav"
    idx.write_text(json.dumps(doc))
    _view(client)  # read the state again
    r = client.get(f"{API}/narration/preview/{sha}")
    assert r.status_code == 409 and r.json()["error"]["code"] == "audio_integrity"


def test_preview_symlink_is_refused(client, fixture_voice, settings, tmp_path):
    sha = _preview(client).json()["result"]["preview"]["audio_sha256"]
    p = _root(settings) / f"render/tts/preview/{sha}.wav"
    outside = tmp_path / "outside.wav"
    outside.write_bytes(p.read_bytes())
    p.unlink()
    p.symlink_to(outside)
    r = client.get(f"{API}/narration/preview/{sha}")
    assert r.status_code == 409 and r.json()["error"]["code"] == "audio_integrity"


# --------------------------------------------------------------------------- clearance


def _local_vi(client, settings) -> dict:
    """The project on its default local Vietnamese voice (manual_review, installed)."""
    v = _view(client)
    assert v["voice"]["id"] == "vi_VN-vais1000-medium" and v["voice"]["rights"] == "manual_review"
    return v


def _set_body(v: dict, **kw) -> dict:
    voice = v["voice"]
    return {
        "action": "set",
        "expected_revision": v["revision"],
        "voice_id": voice["id"],
        "provider": voice["provider"],
        "expected_weights_sha256": voice["model_weights_sha256"],
        "reviewer": "Nguyễn Thị B",
        "evidence": ["https://huggingface.co/rhasspy/piper-voices/blob/main/MODEL_CARD"],
        "rationale": RATIONALE,
        "acknowledgement": VOICE_ACKNOWLEDGEMENT,
        **kw,
    }


def _clear(client, body):
    return client.post(f"{API}/narration/voice-clearance", json=body)


def test_set_records_a_clearance_the_gate_accepts(client, drafted, settings):
    v = _local_vi(client, settings)
    assert v["voice"]["release"]["ok"] is False
    r = _clear(client, _set_body(v, expires_at="2030-01-31"))
    assert r.status_code == 200, r.text
    res = r.json()["result"]
    assert res["status"] == "recorded" and res["action"] == "set"
    assert res["history_committed"] is True and res["reconcile_required"] is False
    assert res["release"] == {"basis": "human_attestation (voice-clearance.json)", "ok": True}
    after = r.json()["narration"]
    assert after["voice"]["release"]["ok"] is True
    assert after["voice_clearance"]["source"] == "voice_clearance"
    assert [e["action"] for e in after["voice_clearance"]["history"]] == ["set"]
    argv = _engine_calls(settings, "voice-clearance")[-1]
    assert argv[:2] == ["voice-clearance", "set"]
    assert f"--expected-weights-sha256={v['voice']['model_weights_sha256']}" in argv
    assert f"--acknowledgement={VOICE_ACKNOWLEDGEMENT}" in argv
    assert "--expires-at=2030-01-31T23:59:59Z" in argv
    commands.assert_allowlisted(argv)


def test_revoke_withdraws_it_with_history(client, drafted, settings):
    v = _local_vi(client, settings)
    assert _clear(client, _set_body(v)).status_code == 200
    reason = "The base model's licence terms changed and need review again."
    body = {"action": "revoke", "reviewer": "Nguyễn Thị B", "reason": reason}
    r = _clear(client, {**body, "expected_revision": _rev(client)})
    assert r.status_code == 200, r.text
    assert r.json()["result"]["status"] == "revoked"
    after = r.json()["narration"]
    assert after["voice"]["release"]["ok"] is False
    assert [e["action"] for e in after["voice_clearance"]["history"]] == ["set", "revoked"]
    again = _clear(client, {**body, "expected_revision": after["revision"]})
    assert again.status_code == 409 and again.json()["error"]["code"] == "unknown_clearance"


def test_a_clearance_for_another_voice_or_model_is_refused_before_the_engine(
    client, drafted, settings, fake_cli
):
    v = _local_vi(client, settings)
    for change in ({"voice_id": "en_US-ljspeech-high"}, {"expected_weights_sha256": "9" * 64},
                   {"provider": "fixture"}):  # fmt: skip
        r = _clear(client, _set_body(v, **change))
        assert r.status_code == 409 and r.json()["error"]["code"] == "voice_changed", change
    # The installed model replaced after the page loaded: the revision changes with it.
    fake_cli.env["FAKE_VOICE_WEIGHTS"] = "8" * 64
    r = _clear(client, _set_body(v))
    assert r.status_code == 409 and r.json()["error"]["code"] == "revision_conflict"
    assert not _engine_calls(settings, "voice-clearance")


def test_the_statement_must_be_the_engines_sentence(client, drafted, settings):
    v = _local_vi(client, settings)
    r = _clear(client, _set_body(v, acknowledgement="I agree."))
    assert r.status_code == 422
    assert not _engine_calls(settings, "voice-clearance")


@pytest.mark.parametrize(
    "change",
    [{"evidence": []}, {"evidence": ["a\nb"]}, {"reviewer": ""}, {"rationale": "  "},
     {"expires_at": "2030-01-31T00:00:00"}, {"voice_id": "../x"}, {"force": True}],
)  # fmt: skip
def test_malformed_clearances_are_refused_early(client, drafted, settings, change):
    r = _clear(client, _set_body(_local_vi(client, settings), **change))
    assert r.status_code == 422, r.text
    assert not _engine_calls(settings, "voice-clearance")


def test_engine_rule_failures_are_reported_with_its_problems(client, drafted, settings):
    v = _local_vi(client, settings)
    r = _clear(client, _set_body(v, rationale="Looks fine to me."))
    assert r.status_code == 422 and r.json()["error"]["code"] == "clearance_invalid"
    assert r.json()["error"]["details"]["problems"] == [
        "rationale must be a specific rights analysis"
    ]


def test_a_voice_that_needs_no_clearance_is_not_clearable(client, fixture_voice):
    v = _view(client)  # fixture voice: test tones
    body = _set_body(v)
    r = _clear(client, body)
    assert r.status_code == 409 and r.json()["error"]["code"] == "not_clearable"
    assert r.json()["error"]["details"]["reason"] == "placeholder"


def test_a_partial_commit_is_a_success_with_the_reconcile_note(client, drafted, settings, fake_cli):
    v = _local_vi(client, settings)
    fake_cli.env["FAKE_MODE"] = "clearance_partial"
    r = _clear(client, _set_body(v))
    assert r.status_code == 200, r.text
    res = r.json()["result"]
    assert res["history_committed"] is False and res["reconcile_required"] is True
    assert res["reconcile_problem"] == "history write refused"


def test_a_pending_publication_refuses_a_clearance(client, narrated, settings):
    _pending(settings)
    r = _clear(client, {"action": "revoke", "expected_revision": _rev(client),
                        "reviewer": "Nguyễn Thị B", "reason": "Pending check."})  # fmt: skip
    assert r.status_code == 409 and r.json()["error"]["code"] == "recovery_required"
    assert not _engine_calls(settings, "voice-clearance")


def test_clearance_argv_shapes():
    from pathlib import Path

    argv = commands.voice_clearance_revoke_args(
        Path("/p"), expect_revision="a" * 64, reviewer="Lê A", reason="why\nbecause"
    )
    commands.assert_allowlisted(argv)
    for bad in (["voice-clearance"], ["voice-clearance", "delete", "--json"],
                ["voice-clearance", "--json", "set"]):  # fmt: skip
        with pytest.raises(commands.ArgumentError):
            commands.assert_allowlisted(bad)
    with pytest.raises(commands.ArgumentError):
        commands.assert_allowlisted(["narrate", "set", "--json"])


# --------------------------------------------------------------------------- round 1 (UI-B-01..04)


def _revoke(client, rev=None):
    reason = "The licence terms changed, so the review is withdrawn."
    body = {"action": "revoke", "reviewer": "Nguyễn Thị B", "reason": reason}
    return _clear(client, {**body, "expected_revision": rev or _rev(client)})


def test_reconciliation_then_unknown_clearance_leaves_the_state_reread(
    client, drafted, settings, fake_cli
):
    """UI-B-02: the engine completes an earlier interrupted revocation (the clearance goes),
    then refuses this one (unknown_clearance). The refusal is not "nothing changed": the next
    read shows the engine's state after the reconciliation, not the kept snapshot."""
    v = _local_vi(client, settings)
    assert _clear(client, _set_body(v)).status_code == 200
    before = _view(client)
    assert before["voice"]["release"]["ok"] is True
    client.get(f"{API}/narration/scenes/scene-001/audio?sha256={'0' * 64}")  # keep a snapshot
    fake_cli.env["FAKE_MODE"] = "clearance_reconcile_unknown"
    r = _revoke(client, before["revision"])
    assert r.status_code == 409 and r.json()["error"]["code"] == "unknown_clearance"
    after = _view(client)
    assert after["voice_clearance"]["present"] is False
    assert after["voice"]["release"]["ok"] is False
    assert after["revision"] != before["revision"]


def test_a_clearance_that_outlives_the_timeout_is_ambiguous_and_reread(
    client, drafted, settings, fake_cli
):
    """UI-B-02: the engine wrote the clearance but the backend stopped waiting: 504
    engine_timeout (outcome unknown), and the next read reports what the engine did."""
    v = _local_vi(client, settings)
    client.app.state.ctx.engine.read_timeout = 2.5
    fake_cli.env.update(FAKE_MODE="clearance_slow", FAKE_SLOW_SECONDS="5")
    r = _clear(client, _set_body(v))
    assert r.status_code == 504 and r.json()["error"]["code"] == "engine_timeout"
    fake_cli.env["FAKE_MODE"] = "ok"
    after = _view(client)
    assert after["voice_clearance"]["present"] is True  # it was recorded after all


def test_a_preview_that_outlives_the_timeout_is_ambiguous_and_listed_after(
    client, fixture_voice, settings, fake_cli
):
    """UI-B-04: the engine kept the preview but the response was lost to the timeout."""
    client.app.state.ctx.engine.preview_timeout = 1.0
    fake_cli.env.update(FAKE_MODE="preview_slow", FAKE_SLOW_SECONDS="4")
    r = _preview(client)
    assert r.status_code == 504 and r.json()["error"]["code"] == "engine_timeout"
    fake_cli.env["FAKE_MODE"] = "ok"
    assert [p["scene_id"] for p in _view(client)["previews"]] == ["scene-001"]


def test_recovery_outcomes_are_passed_on(client, drafted, settings, fake_cli):
    """UI-B-03: a revocation that set an unrecoverable journal aside and replaced a damaged
    history, with its history step still pending, is reported field by field."""
    v = _local_vi(client, settings)
    assert _clear(client, _set_body(v)).status_code == 200
    fake_cli.env["FAKE_MODE"] = "clearance_superseded"
    r = _revoke(client)
    assert r.status_code == 200, r.text
    res = r.json()["result"]
    assert res["superseded_pending"] is True
    assert res["history_reset"]["damaged_file"].startswith(
        "render/tts/voice-clearance-history.damaged-"
    )
    assert res["history_committed"] is False and res["reconcile_required"] is True


def test_a_pending_journal_is_reported_as_pending_only(client, drafted, settings, fake_cli):
    fake_cli.env["FAKE_MODE"] = "clearance_pending"
    v = _view(client)
    assert v["voice_clearance"]["pending"] is True
    assert v["voice"]["release"]["ok"] is False  # the gate's judgement, not the journal's
