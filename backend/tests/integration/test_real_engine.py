"""Integration tests against the real youtube-agent CLI using the offline fixture provider.

No Ollama, network or paid services. Skipped (with a reason) if the engine checkout or its
virtualenv is not available. Set YTA_TEST_ENGINE_REPO to point elsewhere.
"""

from __future__ import annotations

import json
import os
import subprocess
from pathlib import Path

import pytest

from app.main import create_app
from tests.conftest import PROJECT, Client, engine_repo, wait_for

REPO = engine_repo()
# In CI the engine is checked out on purpose: YTA_REQUIRE_ENGINE=1 turns a skip into a failure.
REQUIRED = os.environ.get("YTA_REQUIRE_ENGINE") == "1"
pytestmark = [
    pytest.mark.engine,
    pytest.mark.skipif(
        not REQUIRED and (not (REPO / "pyproject.toml").is_file() or not (REPO / ".venv").is_dir()),
        reason=f"engine checkout with .venv not found at {REPO}",
    ),
]


@pytest.fixture
def real_client(settings):
    app = create_app(settings)  # real EngineCLI: uv run --no-sync ytagent
    with Client(app) as c:
        yield c


def test_engine_version(real_client):
    info = real_client.get("/api/v1/system/engine").json()
    assert info["available"], info
    assert info["version"]


def test_create_draft_view_and_cli_interop(real_client, settings):
    r = real_client.post("/api/v1/projects", json=PROJECT)
    assert r.status_code == 201, r.text

    status = real_client.get("/api/v1/projects/hcm-demo/status").json()
    assert status["available"]
    assert [s["stage"] for s in status["stages"]][:2] == ["intake", "draft"]
    assert status["current_stage"]["stage"] == "draft"

    job_id = real_client.post(
        "/api/v1/projects/hcm-demo/draft-jobs", json={"provider": "fixture"}
    ).json()["job_id"]
    job = wait_for(
        lambda: (
            (j := real_client.get(f"/api/v1/jobs/{job_id}").json())["status"]
            in ("succeeded", "failed")
            and j
        ),
        timeout=60,
    )
    assert job["status"] == "succeeded", job
    logs = " ".join(e["data"]["message"] for e in job["events"] if e["type"] == "log")
    assert "draft published" in logs

    draft = real_client.get("/api/v1/projects/hcm-demo/draft").json()
    assert draft["available"]
    assert draft["outline"]["data"]["sections"]
    assert draft["script"]["data"]["sections"][0]["narration"]
    assert draft["draft_check"]["ok"] is True
    assert draft["draft_check"]["approval_status"] == "not_approved"

    status = real_client.get("/api/v1/projects/hcm-demo/status").json()
    assert status["current_stage"]["status"] == "needs_review"

    # The same project works from the original CLI, independently of the UI.
    root = settings.projects_root_real / "hcm-demo"
    out = subprocess.run(
        [
            "uv",
            "run",
            "--no-sync",
            "ytagent",
            "production-status",
            f"--project-root={root}",
            "--json",
        ],
        cwd=REPO,
        capture_output=True,
        text=True,
        timeout=120,
        check=True,
    )
    assert json.loads(out.stdout)["stages"][1]["status"] == "needs_review"


def test_engine_rejects_existing_project_dir_via_ui(real_client):
    assert real_client.post("/api/v1/projects", json=PROJECT).status_code == 201
    assert real_client.post("/api/v1/projects", json=PROJECT).status_code == 409


def test_g1_approval_and_staleness_with_real_engine(real_client, settings):
    """Validate → approve via `draft-approve` → change a bound file → the engine reports stale."""
    assert real_client.post("/api/v1/projects", json=PROJECT).status_code == 201
    api = "/api/v1/projects/hcm-demo"

    early = real_client.get(f"{api}/draft").json()
    assert early["review_token"] is None  # never issued for a draft that fails the check
    # Engines with a draft revision (D-117) check it first, so use the engine's current one.
    early_token = early["draft_check"].get("revision") or "0" * 64
    refused = real_client.post(
        f"{api}/draft/approve",
        json={"reviewer": "Nguyễn Văn A", "confirm": True, "review_token": early_token},
    )
    assert refused.status_code == 422, refused.text
    assert refused.json()["error"]["code"] == "approval_refused"
    assert any("missing" in e for e in refused.json()["error"]["details"]["errors"])

    job_id = real_client.post(f"{api}/draft-jobs", json={"provider": "fixture"}).json()["job_id"]
    wait_for(
        lambda: real_client.get(f"/api/v1/jobs/{job_id}").json()["status"] == "succeeded",
        timeout=60,
    )
    draft = real_client.get(f"{api}/draft").json()
    assert draft["draft_check"]["approval_status"] == "not_approved"
    assert draft["review_token"]
    # Engine-authoritative revision when the installed engine reports one; else the UI token.
    if draft["draft_check"].get("revision"):
        assert draft["review_mode"] == "engine"
        assert draft["review_token"] == draft["draft_check"]["revision"]
    else:
        assert draft["review_mode"] == "ui"

    r = real_client.post(
        f"{api}/draft/approve",
        json={
            "reviewer": "Nguyễn Văn A",
            "comment": "Chấp nhận bản nháp",
            "confirm": True,
            "review_token": draft["review_token"],
        },
    )
    assert r.status_code == 200, r.text
    out = r.json()
    assert out["approved_version_matches"] is True and out["approval_confirmed"] is True
    assert out["draft_check"]["approval_status"] == "approved"
    assert out["approval"]["reviewer"] == "Nguyễn Văn A"
    draft_stage = next(s for s in out["status"]["stages"] if s["stage"] == "draft")
    assert draft_stage["status"] == "completed"

    # The CLI sees the same engine-recorded approval.
    root = settings.projects_root_real / "hcm-demo"
    cli = subprocess.run(
        ["uv", "run", "--no-sync", "ytagent", "draft-check", f"--project-root={root}", "--json"],
        cwd=REPO,
        capture_output=True,
        text=True,
        timeout=120,
        check=True,
    )
    assert json.loads(cli.stdout)["approval_status"] == "approved"

    # A later change to a bound file makes the approval stale (engine rule), and the old
    # review token can no longer be used to approve.
    approved_record = (root / "review.json").read_bytes()
    board = root / "storyboard.draft.json"
    board.write_text(board.read_text(encoding="utf-8") + "\n", encoding="utf-8")
    after = real_client.get(f"{api}/draft").json()
    assert after["draft_check"]["ok"] is True
    assert after["draft_check"]["approval_status"] == "stale"
    assert "storyboard.draft.json" in after["draft_check"]["approval_changed"]
    assert after["approval_confirmed"] is None and after["review_token"] != draft["review_token"]
    again = real_client.post(
        f"{api}/draft/approve",
        json={"reviewer": "Nguyễn Văn A", "confirm": True, "review_token": draft["review_token"]},
    )
    assert again.status_code == 409 and again.json()["error"]["code"] == "draft_changed"

    # Editing the outline also breaks the script's hash link: the draft now has errors, and
    # the engine itself refuses any approval (or, with a revision, the stale revision).
    outline = root / "outline.json"
    data = json.loads(outline.read_text(encoding="utf-8"))
    data["title"] += " (sửa)"
    outline.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    broken = real_client.get(f"{api}/draft").json()
    assert broken["draft_check"]["ok"] is False and broken["review_token"] is None
    assert "outline.json" in broken["draft_check"]["approval_changed"]
    refused = real_client.post(
        f"{api}/draft/approve",
        json={"reviewer": "Nguyễn Văn A", "confirm": True, "review_token": after["review_token"]},
    )
    code = refused.json()["error"]["code"]
    assert (refused.status_code, code) in {(422, "approval_refused"), (409, "draft_changed")}
    assert (root / "review.json").read_bytes() == approved_record  # nothing new was approved


def _cli(*args: str) -> subprocess.CompletedProcess:
    return subprocess.run(
        ["uv", "run", "--no-sync", "ytagent", *args],
        cwd=REPO,
        capture_output=True,
        text=True,
        timeout=180,
    )


def test_browser_edit_with_real_engine(real_client, settings):
    """M2 editing: Vietnamese outline + script edit via draft-edit, stale revision, unknown
    section, approval invalidation, regeneration protection and CLI interop."""
    api = "/api/v1/projects/hcm-demo"
    assert real_client.post("/api/v1/projects", json=PROJECT).status_code == 201
    job_id = real_client.post(f"{api}/draft-jobs", json={"provider": "fixture"}).json()["job_id"]
    wait_for(
        lambda: real_client.get(f"/api/v1/jobs/{job_id}").json()["status"] == "succeeded",
        timeout=60,
    )
    d = real_client.get(f"{api}/draft/editable").json()
    ed = d["editing"]
    if not ed["supported"]:
        assert not REQUIRED, "the pinned engine must support draft-edit (ENGINE_REF)"
        pytest.skip("engine without draft-edit (D-117)")
    assert ed["can_edit"] is True, ed
    rev = ed["revision"]

    # Approve first, so the edit must make the approval stale.
    ok = real_client.post(
        f"{api}/draft/approve",
        json={"reviewer": "Nguyễn Văn A", "confirm": True, "review_token": d["review_token"]},
    )
    assert ok.status_code == 200, ok.text
    rev = real_client.get(f"{api}/draft/editable").json()["editing"]["revision"]

    sec = d["script"]["data"]["sections"][1]["outline_section_id"]
    narration = "Năm 1911, người thanh niên rời bến Nhà Rồng.\n\nÔng đi qua nhiều nước."
    r = real_client.post(
        f"{api}/draft/edit",
        json={
            "expected_revision": rev,
            "outline": {
                "title": "Hành trình (bản sửa)",
                "sections": [{"id": sec, "purpose": "Mục đích mới."}],
            },
            "script": {"sections": [{"outline_section_id": sec, "narration": narration}]},
        },
    )
    assert r.status_code == 200, r.text
    res, draft = r.json()["result"], r.json()["draft"]
    assert res["status"] == "published" and res["previous_revision"] == rev
    assert {"outline.json", "script.json", "script.md"} <= set(res["changed_files"])
    assert set(res["human_edited"]) == {"outline.json", "script.json"}
    assert sec in res["storyboard"]["resplit_sections"]
    assert draft["editing"]["revision"] == res["revision"]
    assert draft["draft_check"]["ok"] is True
    assert draft["draft_check"]["approval_status"] == "stale"
    s = next(x for x in draft["script"]["data"]["sections"] if x["outline_section_id"] == sec)
    assert s["narration"] == narration  # NFC Vietnamese round trip
    assert "Năm 1911" in draft["script"]["markdown"]
    assert draft["outline"]["data"]["title"] == "Hành trình (bản sửa)"

    # The CLI sees the same draft and revision.
    root = settings.projects_root_real / "hcm-demo"
    cli = _cli("draft-check", f"--project-root={root}", "--json")
    report = json.loads(cli.stdout)
    assert report["revision"] == res["revision"] and report["approval_status"] == "stale"

    # The old revision is refused; nothing is written.
    before = (root / "outline.json").read_bytes()
    stale = real_client.post(
        f"{api}/draft/edit", json={"expected_revision": rev, "outline": {"title": "Khác"}}
    )
    assert stale.status_code == 409 and stale.json()["error"]["code"] == "revision_conflict"
    assert stale.json()["error"]["details"]["current_revision"] == res["revision"]
    assert (root / "outline.json").read_bytes() == before

    # Unknown section: rejected by the engine with a location.
    bad = real_client.post(
        f"{api}/draft/edit",
        json={
            "expected_revision": res["revision"],
            "outline": {"sections": [{"id": "sec-99", "heading": "X"}]},
        },
    )
    assert bad.status_code == 422 and bad.json()["error"]["code"] == "invalid_edit"
    assert bad.json()["error"]["details"]["errors"][0]["loc"] == "outline.sections.0.id"

    # Dry run: validated, nothing written.
    dry = real_client.post(
        f"{api}/draft/edit",
        json={"expected_revision": res["revision"], "dry_run": True, "outline": {"title": "Thử"}},
    )
    assert dry.status_code == 200 and dry.json()["result"]["status"] == "would_publish"
    assert (root / "outline.json").read_bytes() == before

    # Regeneration protection: a draft job refuses to overwrite the human edits.
    job_id = real_client.post(f"{api}/draft-jobs", json={"provider": "fixture"}).json()["job_id"]
    job = wait_for(
        lambda: (
            (j := real_client.get(f"/api/v1/jobs/{job_id}").json())["status"]
            in ("succeeded", "failed")
            and j
        ),
        timeout=60,
    )
    assert job["status"] == "failed" and job["exit_code"] == 2, job
    assert (root / "outline.json").read_bytes() == before

    # Re-approve the edited version through the engine revision.
    again = real_client.get(f"{api}/draft/editable").json()
    ok = real_client.post(
        f"{api}/draft/approve",
        json={"reviewer": "Nguyễn Văn A", "confirm": True, "review_token": again["review_token"]},
    )
    assert ok.status_code == 200 and ok.json()["draft_check"]["approval_status"] == "approved"

    # Downstream work blocks in-place editing.
    (root / "research-plan.json").write_text("{}", encoding="utf-8")
    ed = real_client.get(f"{api}/draft/editable").json()["editing"]
    assert ed["can_edit"] is False and ed["reason_code"] == "downstream_artifacts"
    assert ed["paths"] == ["research-plan.json"]


def test_research_workspace_with_real_engine(settings):
    """M3 UI-A on the real engine (D-118, fixture search provider, offline): plan, fetch-plan
    preview, a confirmed collection, a queued URL, verified snapshot text, and the same
    revision from the CLI."""
    settings.research_search_provider = "fixture"
    api = "/api/v1/projects/hcm-demo"
    with Client(create_app(settings)) as c:
        assert c.post("/api/v1/projects", json=PROJECT).status_code == 201
        job_id = c.post(f"{api}/draft-jobs", json={"provider": "fixture"}).json()["job_id"]
        wait_for(
            lambda: c.get(f"/api/v1/jobs/{job_id}").json()["status"] == "succeeded", timeout=60
        )
        draft = c.get(f"{api}/draft").json()
        r = c.post(
            f"{api}/draft/approve",
            json={
                "reviewer": "Nguyễn Văn A",
                "confirm": True,
                "review_token": draft["review_token"],
            },
        )
        assert r.status_code == 200, r.text

        def job(resp) -> dict:
            assert resp.status_code == 202, resp.text
            jid = resp.json()["job_id"]
            return wait_for(
                lambda: (
                    (j := c.get(f"/api/v1/jobs/{jid}").json())["status"] in ("succeeded", "failed")
                    and j
                ),
                timeout=90,
            )

        view = c.get(f"{api}/research").json()
        assert view["started"] is False and len(view["revision"]) == 64, view
        done = job(c.post(f"{api}/research/plan", json={"expected_revision": view["revision"]}))
        assert done["status"] == "succeeded", done
        view = c.get(f"{api}/research").json()
        assert view["started"] and view["report"]["claims"]

        rev = view["revision"]
        preview = c.post(f"{api}/research/collect/preview", json={"expected_revision": rev}).json()
        assert preview["search_hosts"] == ["search.fixture.invalid"], preview
        assert preview["hosts"] and preview["revision"] == rev
        done = job(
            c.post(
                f"{api}/research/collect",
                json={
                    "expected_revision": rev,
                    "network": True,
                    "plan_sha256": preview["plan_sha256"],
                    "allow_hosts": preview["hosts"],
                },
            )
        )
        assert done["status"] == "succeeded", done
        logs = " ".join(e["data"].get("message", "") for e in done["events"] if e["type"] == "log")
        assert "search vi" in logs  # engine progress lines reach the job log
        # The placeholder claims match no fixture page, so fetch one the reviewer chose,
        # confined to its own host (the fixture web stands in for the network).
        url = "https://archive.fixture.invalid/tuyen-ngon-1945"
        done = job(
            c.post(
                f"{api}/research/sources",
                json={
                    "expected_revision": c.get(f"{api}/research").json()["revision"],
                    "url": url,
                    "fetch": "live",
                    "network": True,
                    "allow_hosts": ["archive.fixture.invalid"],
                },
            )
        )
        assert done["status"] == "succeeded", done
        view = c.get(f"{api}/research").json()
        assert view["snapshots"] and {s["acquisition"] for s in view["snapshots"]} == {"fixture"}
        page = c.get(f"{api}/research/snapshots/{view['snapshots'][0]['id']}").json()
        assert page["text"]

        done = job(
            c.post(
                f"{api}/research/sources",
                json={
                    "expected_revision": view["revision"],
                    "url": "https://vi.wikipedia.org/wiki/Ba_Đình",
                },
            )
        )
        assert done["status"] == "succeeded", done
        view = c.get(f"{api}/research").json()
        assert any(s["user_supplied"] and s["state"] == "discovered" for s in view["sources"])
        preview = c.post(
            f"{api}/research/collect/preview", json={"expected_revision": view["revision"]}
        ).json()
        assert "vi.wikipedia.org" in preview["hosts"]  # a queued URL is a fetch target too

        stale = c.post(f"{api}/research/collect/preview", json={"expected_revision": rev})
        assert stale.status_code == 409 and stale.json()["error"]["code"] == "revision_conflict"

        # The CLI sees the same research state and revision.
        root = settings.projects_root_real / "hcm-demo"
        out = subprocess.run(
            [
                "uv",
                "run",
                "--no-sync",
                "ytagent",
                "research-check",
                f"--project-root={root}",
                "--json",
            ],
            cwd=REPO,
            capture_output=True,
            text=True,
            timeout=120,
            check=False,
        )
        assert out.returncode == 14, out.stderr
        assert json.loads(out.stdout)["revision"] == view["revision"]


def test_research_review_with_real_engine(settings):
    """M3 UI-B on the real engine (D-119/D-120, offline): narration lineage (fixture segments
    with their text, a refused and an accepted attestation), an imported document, evidence
    after a dry run, a decision that goes outdated and is confirmed again, history,
    completeness, a primary attestation, and the same revision from the CLI."""
    api = "/api/v1/projects/hcm-demo"
    with Client(create_app(settings)) as c:
        assert c.post("/api/v1/projects", json=PROJECT).status_code == 201
        job_id = c.post(f"{api}/draft-jobs", json={"provider": "fixture"}).json()["job_id"]
        wait_for(
            lambda: c.get(f"/api/v1/jobs/{job_id}").json()["status"] == "succeeded", timeout=60
        )

        # Lineage: every fixture sentence is listed with its text (matched by SHA-256).
        nar = c.get(f"{api}/draft/narration").json()
        segs = nar["lineage"]["segments"]
        assert nar["lineage"]["fixture_project"] is True and segs, nar
        assert {s["origin"] for s in segs} == {"fixture"} and all(s["text"] for s in segs)
        assert any(i["code"] == "fixture_narration" for i in nar["items"])
        r = c.post(
            f"{api}/draft/narration/attest",
            json={
                "expected_revision": nar["revision"],
                "reviewer": "Trần Thị B",
                "statement": "Tôi đã viết lại câu này bằng lời của chính tôi.",
                "segment_ids": [segs[0]["segment_id"]],
            },
        )
        assert r.status_code == 422 and r.json()["error"]["code"] == "lineage_refused", r.text

        # Rewrite one section's narration; the new sentences are fixture_derived until attested.
        d = c.get(f"{api}/draft/editable").json()
        sec = d["script"]["data"]["sections"][0]["outline_section_id"]
        rewritten = "Mùa thu năm ấy, quảng trường rợp cờ hoa khi buổi lễ bắt đầu."
        r = c.post(
            f"{api}/draft/edit",
            json={
                "expected_revision": d["editing"]["revision"],
                "script": {"sections": [{"outline_section_id": sec, "narration": rewritten}]},
            },
        )
        assert r.status_code == 200, r.text
        nar = c.get(f"{api}/draft/narration").json()
        derived = [s for s in nar["lineage"]["segments"] if s["origin"] == "fixture_derived"]
        assert [s["text"] for s in derived] == [rewritten], nar["lineage"]["segments"]
        out = c.post(
            f"{api}/draft/narration/attest",
            json={
                "expected_revision": nar["revision"],
                "reviewer": "Trần Thị B",
                "statement": "Tôi viết lại toàn bộ câu mở đầu của phần này.",
                "segment_ids": [derived[0]["segment_id"]],
            },
        )
        assert out.status_code == 200, out.text
        assert out.json()["result"]["status"] == "attested"
        seg = next(
            s
            for s in out.json()["narration"]["lineage"]["segments"]
            if s["segment_id"] == derived[0]["segment_id"]
        )
        assert seg["origin"] == "human"

        # G1, then the claim inventory.
        draft = c.get(f"{api}/draft").json()
        r = c.post(
            f"{api}/draft/approve",
            json={
                "reviewer": "Nguyễn Văn A",
                "confirm": True,
                "review_token": draft["review_token"],
            },
        )
        assert r.status_code == 200, r.text
        rev = c.get(f"{api}/research").json()["revision"]
        jid = c.post(f"{api}/research/plan", json={"expected_revision": rev}).json()["job_id"]
        wait_for(lambda: c.get(f"/api/v1/jobs/{jid}").json()["status"] == "succeeded", timeout=90)
        view = c.get(f"{api}/research").json()
        assert view["editing"]["supported"] and view["plan"]["claims"], view["editing"]
        claim = view["plan"]["claims"][0]
        cid = claim["id"]
        assert claim["anchors"][0]["context"]["excerpt"] == claim["anchors"][0]["excerpt"]

        # An imported document (offline), then evidence located by a dry run.
        text = (
            "Ngày 2 tháng 9 năm 1945, tại Quảng trường Ba Đình ở Hà Nội, Chủ tịch Hồ Chí Minh "
            "đọc bản Tuyên ngôn Độc lập, khai sinh nước Việt Nam Dân chủ Cộng hòa."
        )
        r = c.post(
            f"{api}/research/documents",
            json={
                "expected_revision": view["revision"],
                "title": "Tuyên ngôn Độc lập (trích)",
                "language": "vi",
                "citation": "Hồ Chí Minh, Toàn tập, tập 4, NXB Chính trị quốc gia, 2011, tr. 1",
                "imported_by": "Trần Thị B",
                "text": text,
            },
        )
        assert r.status_code == 200, r.text
        doc = r.json()["result"]
        snap = next(s for s in r.json()["research"]["snapshots"] if s["id"] == doc["snapshot_id"])
        assert snap["acquisition"] == "imported" and snap["document_provenance"]["imported_by"]

        def edit(*ops, dry_run=False):
            body = {
                "expected_revision": c.get(f"{api}/research").json()["revision"],
                "operations": list(ops),
                "dry_run": dry_run,
            }
            return c.post(f"{api}/research/edit", json=body)

        link = {
            "op": "evidence.add",
            "claim_id": cid,
            "snapshot_id": doc["snapshot_id"],
            "quote": "Quảng trường Ba Đình",
            "role": "supports",
            "explanation": "Văn bản nêu địa điểm của sự kiện.",
        }
        dry = edit(link, dry_run=True)
        assert dry.status_code == 200, dry.text
        assert dry.json()["result"]["status"] == "would_publish"
        assert dry.json()["result"]["occurrences"][0]["occurrences"][0]["n"] == 1
        r = edit(link)
        assert r.status_code == 200, r.text
        ev = next(x for x in r.json()["research"]["evidence"] if x["claim_id"] == cid)
        assert ev["id"].startswith("ev-") and ev["quote"] == "Quảng trường Ba Đình"

        # A decision; a changed claim makes it outdated; confirming again records history.
        decide = {
            "op": "reviews.set",
            "claim_id": cid,
            "status": "insufficient",
            "reviewer": "Trần Thị B",
            "rationale": "Chỉ có một nguồn được nhập, chưa đủ để xác minh.",
        }
        r = edit(decide)
        assert r.status_code == 200, r.text
        claims = {x["id"]: x for x in r.json()["research"]["report"]["claims"]}
        assert claims[cid]["status"] == "insufficient"
        r = edit({"op": "claims.update", "id": cid, "flags": [*claim["flags"], "named_subject"]})
        assert r.status_code == 200, r.text
        claims = {x["id"]: x for x in r.json()["research"]["report"]["claims"]}
        assert "claim" in claims[cid]["review_outdated"] and claims[cid]["status"] == "unverified"
        assert edit(decide).status_code == 200
        page = c.get(f"{api}/research/history", params={"kind": "claim_review"}).json()
        assert page["chain_ok"] is True and page["entries"][0]["action"] == "replaced", page

        # Refusals carry the engine's operation code.
        r = edit({**decide, "reviewer": "reviewer"})
        assert r.status_code == 422 and r.json()["error"]["code"] == "invalid_edit", r.text
        assert r.json()["error"]["details"]["errors"][0]["code"] == "invalid_reviewer"

        # Completeness and a primary attestation.
        r = edit(
            {
                "op": "completeness.set",
                "reviewer": "Trần Thị B",
                "statement": "Mọi câu có nội dung sự kiện đều đã có claim tương ứng.",
            }
        )
        assert r.status_code == 200, r.text
        assert r.json()["research"]["review"]["completeness"]["reviewer"] == "Trần Thị B"
        r = edit(
            {
                "op": "documents.attest_primary",
                "snapshot_id": doc["snapshot_id"],
                "reviewer": "Trần Thị B",
                "statement": "Đây là bản in của văn kiện gốc.",
            }
        )
        assert r.status_code == 200, r.text
        assert r.json()["research"]["review"]["primary_source_attestations"]

        # The CLI sees the same research revision.
        root = settings.projects_root_real / "hcm-demo"
        cli = _cli("research-check", f"--project-root={root}", "--json")
        assert json.loads(cli.stdout)["revision"] == c.get(f"{api}/research").json()["revision"]


FIXTURES = Path(__file__).parent.parent / "fixtures" / "research"  # see SOURCE.md there
# Shared with the E2E test: human-written narration whose every claim a document supports.
G2 = json.loads((FIXTURES / "g2-journey.json").read_text("utf-8"))


def g2_operations(claims: list[dict], snapshots: dict[str, str]) -> tuple[list, list]:
    """The journey's research edits for these claims: (evidence and primary attestations,
    decisions and completeness). Claims are matched by the start of their assertion."""

    def ids(prefix: str) -> list[str]:
        return [x["id"] for x in claims if x["assertion"].startswith(prefix)]

    vi, en = snapshots["vi"], snapshots["en"]
    q = G2["quotation"]
    evidence = [
        {"op": "evidence.add", "claim_id": cid, "snapshot_id": vi, "quote": e["quote"],
         "role": "supports", "explanation": e["explanation"], "source_type": "primary"}
        for e in G2["evidence"]
        for cid in ids(e["claim_prefix"])
    ]  # fmt: skip
    trace = {"snapshot_id": en, "quote": q["original_quote"], "language": "en",
             "speaker": q["speaker"], "equivalence_note": q["equivalence_note"]}  # fmt: skip
    for cid in (c for p in q["claim_prefixes"] for c in ids(p)):
        evidence += [
            {"op": "evidence.add", "claim_id": cid, "snapshot_id": en, "quote": q["original"],
             "role": "supports", "source_type": "primary",
             "explanation": q["original_explanation"]},
            {"op": "evidence.add", "claim_id": cid, "snapshot_id": vi, "quote": q["translated"],
             "role": "supports", "source_type": "primary", "is_translation": True,
             "translation_of": trace, "original_language": "en",
             "explanation": q["translated_explanation"]},
        ]  # fmt: skip
    evidence += [
        {"op": "documents.attest_primary", "snapshot_id": snapshots[k], "reviewer": G2["reviewer"],
         "statement": d["primary_statement"]}
        for k, d in G2["documents"].items()
    ]  # fmt: skip
    decisions = [
        {"op": "reviews.set", "claim_id": x["id"], "status": "verified", "reviewer": G2["reviewer"],
         "rationale": G2["rationale"]}
        for x in claims
    ]  # fmt: skip
    decisions.append(
        {"op": "completeness.set", "reviewer": G2["reviewer"], "statement": G2["completeness"]}
    )
    return evidence, decisions


def test_g2_success_with_a_genuinely_sourced_document(settings):
    """M3 UI-C, the required G2 success (offline, no fixture evidence): a fixture draft whose
    narration is rewritten and attested, G1, the claim inventory, two public-domain documents
    (tests/fixtures/research/SOURCE.md) with primary attestations, evidence including a
    translated quotation traced to its original, decisions, completeness, then G2, apply, G1
    again and export, all through the UI's API. The CLI then reports G2 approved and applied."""
    project = G2["project"]
    api = f"/api/v1/projects/{project['slug']}"
    texts = {k: (FIXTURES / d["file"]).read_text("utf-8") for k, d in G2["documents"].items()}
    for e in G2["evidence"]:
        assert texts["vi"].count(e["quote"]) == 1, e["quote"]
    assert texts["vi"].count(G2["quotation"]["translated"]) == 1
    assert texts["en"].count(G2["quotation"]["original"]) == 1
    with Client(create_app(settings)) as c:

        def ok(resp) -> dict:
            assert resp.status_code == 200, resp.text
            return resp.json()

        def rev() -> str:
            return c.get(f"{api}/research").json()["revision"]

        def g1() -> None:
            token = c.get(f"{api}/draft").json()["review_token"]
            body = {"reviewer": G2["approver"], "confirm": True, "review_token": token}
            ok(c.post(f"{api}/draft/approve", json=body))

        def edit(ops) -> dict:
            body = {"expected_revision": rev(), "operations": ops}
            return ok(c.post(f"{api}/research/edit", json=body))

        assert c.post("/api/v1/projects", json=project).status_code == 201
        job_id = c.post(f"{api}/draft-jobs", json={"provider": "fixture"}).json()["job_id"]
        wait_for(
            lambda: c.get(f"/api/v1/jobs/{job_id}").json()["status"] == "succeeded", timeout=60
        )

        # Rewrite every scene's narration in our own words, then attest the rewrites.
        d = c.get(f"{api}/draft/editable").json()
        sections = [s["outline_section_id"] for s in d["script"]["data"]["sections"]]
        assert sections == list(G2["narration"]), sections
        script = {"sections": [{"outline_section_id": k, "narration": v}
                               for k, v in G2["narration"].items()]}  # fmt: skip
        body = {"expected_revision": d["editing"]["revision"], "script": script}
        ok(c.post(f"{api}/draft/edit", json=body))
        nar = c.get(f"{api}/draft/narration").json()
        segs = [s["segment_id"] for s in nar["lineage"]["segments"]]
        assert {s["origin"] for s in nar["lineage"]["segments"]} == {"fixture_derived"}
        body = {"expected_revision": nar["revision"], "reviewer": G2["reviewer"],
                "statement": G2["attestation"], "segment_ids": segs}  # fmt: skip
        out = ok(c.post(f"{api}/draft/narration/attest", json=body))
        assert out["result"]["remaining"] == 0, out["result"]

        # G1, then the claim inventory.
        g1()
        jid = c.post(f"{api}/research/plan", json={"expected_revision": rev()}).json()["job_id"]
        wait_for(lambda: c.get(f"/api/v1/jobs/{jid}").json()["status"] == "succeeded", timeout=90)

        # The two documents, imported offline with their provenance.
        snapshots = {}
        for k, meta in G2["documents"].items():
            fields = {f: v for f, v in meta.items() if f not in ("file", "primary_statement")}
            body = {"expected_revision": rev(), "imported_by": G2["reviewer"], "text": texts[k],
                    **fields}  # fmt: skip
            out = ok(c.post(f"{api}/research/documents", json=body))
            snapshots[k] = out["result"]["snapshot_id"]

        claims = c.get(f"{api}/research").json()["report"]["claims"]
        assert len(claims) == 8, [x["assertion"] for x in claims]
        evidence, decisions = g2_operations(claims, snapshots)
        view = edit(evidence)["research"]
        before_decisions = view["revision"]
        traced = [x for x in view["evidence"] if x.get("is_translation")]
        assert len(traced) == 2
        assert all(x["translation_of"]["snapshot_id"] == snapshots["en"] for x in traced)
        view = edit(decisions)["research"]
        report = view["report"]
        assert report["approvable"] is True, report["items"]
        assert not [i for i in report["items"] if i["blocking"]]
        assert view["gates"] == {"g1": "approved", "g2": "needs_review"}

        # G2 with the revision the reviewer validated, apply, G1 again, export. An earlier
        # revision is refused and records nothing.
        body = {"expected_revision": before_decisions, "reviewer": G2["approver"], "confirm": True}
        stale = c.post(f"{api}/research/approve", json=body)
        assert stale.status_code == 409, stale.text
        assert stale.json()["error"]["code"] == "revision_conflict"
        assert c.get(f"{api}/research").json()["report"]["approval_status"] == "not_approved"
        body = {**body, "expected_revision": view["revision"],
                "comment": "Đã đối chiếu từng câu với văn bản."}  # fmt: skip
        out = ok(c.post(f"{api}/research/approve", json=body))
        assert out["result"]["status"] == "approved"
        assert out["research"]["gates"]["g2"] == "approved_not_applied"
        body = {"expected_revision": out["research"]["revision"], "confirm": True}
        out = ok(c.post(f"{api}/research/apply", json=body))
        assert out["result"]["status"] == "published"
        assert out["result"]["scenes_changed"] == [f"scene-00{n}" for n in range(1, 5)]
        assert out["research"]["gates"] == {"g1": "stale_after_apply", "g2": "approved"}
        g1()
        out = ok(c.post(f"{api}/research/export", json={"expected_revision": rev()}))
        assert sorted(out["result"]["written"]) == [
            "output/sources.md",
            "render/research/citation-plan.json",
            "render/research/research-report.json",
            "render/research/research-report.md",
        ]
        assert out["research"]["gates"] == {"g1": "approved", "g2": "approved"}

        # The CLI reports the same: G2 approved and applied, G1 approved.
        root = settings.projects_root_real / project["slug"]
        check = json.loads(_cli("research-check", f"--project-root={root}", "--json").stdout)
        assert check["approval_status"] == "approved" and check["applied"] is True
        assert check["revision"] == rev()
        status = json.loads(_cli("production-status", f"--project-root={root}", "--json").stdout)
        details = {s["stage"]: s["detail"] for s in status["stages"]}
        assert details["draft"] == "G1 editorial: approved"
        assert details["research"] == "G2 research: approved"
        sources = (root / "output/sources.md").read_text("utf-8")
        assert f"Research approval: approved, by {G2['approver']}" in sources

        # A hand-edited export is never overwritten from the UI.
        (root / "output/sources.md").write_text(sources + "\nGhi chú tay.\n", "utf-8")
        r = c.post(f"{api}/research/export", json={"expected_revision": rev()})
        assert r.status_code == 409 and r.json()["error"]["code"] == "human_edit_conflict", r.text
        assert r.json()["error"]["details"]["paths"] == ["output/sources.md"]
        assert (root / "output/sources.md").read_text("utf-8").endswith("Ghi chú tay.\n")


def test_visuals_workspace_with_real_engine(settings):
    """M4 UI-A on the real engine (D-122, fixture search provider, offline): the read-only
    snapshot, the plan job, the engine's acquisition preview, a confirmed search bound to it,
    verified candidate images, an import through stdin, the backend's recovery refusal from
    the engine's own ``recovery_required``, and the same revision from the CLI."""
    from tests.fake_visuals import png

    settings.visuals_search_provider = "fixture"
    api = "/api/v1/projects/hcm-demo"
    root = settings.projects_root_real / "hcm-demo"
    with Client(create_app(settings)) as c:
        assert c.post("/api/v1/projects", json=PROJECT).status_code == 201
        job_id = c.post(f"{api}/draft-jobs", json={"provider": "fixture"}).json()["job_id"]
        wait_for(
            lambda: c.get(f"/api/v1/jobs/{job_id}").json()["status"] == "succeeded", timeout=60
        )
        draft = c.get(f"{api}/draft").json()
        r = c.post(
            f"{api}/draft/approve",
            json={
                "reviewer": "Nguyễn Văn A",
                "confirm": True,
                "review_token": draft["review_token"],
            },
        )
        assert r.status_code == 200, r.text

        def job(resp) -> dict:
            assert resp.status_code == 202, resp.text
            jid = resp.json()["job_id"]
            return wait_for(
                lambda: (
                    (j := c.get(f"/api/v1/jobs/{jid}").json())["status"] in ("succeeded", "failed")
                    and j
                ),
                timeout=120,
            )

        view = c.get(f"{api}/visuals").json()
        assert view["scheme"] == "m4-visuals-state-1" and view["plan"] is None, view
        assert view["gates"]["g1"]["status"] == "approved"
        assert view["recovery_required"] is False and view["narration"]
        done = job(c.post(f"{api}/visuals/plan", json={"expected_revision": view["revision"]}))
        assert done["status"] == "succeeded", done
        view = c.get(f"{api}/visuals").json()
        assert view["plan"]["scenes"] and view["gates"]["g3"]["status"] == "needs_review"

        rev = view["revision"]
        p = c.post(f"{api}/visuals/acquire/preview", json={"expected_revision": rev}).json()
        assert p["preview"]["hosts"] == ["commons.fixture.invalid", "upload.fixture.invalid"], p
        assert p["preview"]["revision"] == rev and p["preview"]["image_provider"] == "none"
        wrong = c.post(
            f"{api}/visuals/acquire",
            json={"expected_revision": rev, "network": True, "preview_sha256": "0" * 64,
                  "allow_hosts": p["preview"]["hosts"]},
        )  # fmt: skip
        assert wrong.status_code == 409 and wrong.json()["error"]["code"] == "preview_mismatch"
        done = job(
            c.post(
                f"{api}/visuals/acquire",
                json={"expected_revision": rev, "network": True,
                      "preview_sha256": p["preview_sha256"], "allow_hosts": p["preview"]["hosts"]},
            )
        )  # fmt: skip
        assert done["status"] == "succeeded", done
        view = c.get(f"{api}/visuals").json()
        assert view["catalog_trusted"] is True
        cands = [x for items in view["candidates"].values() for x in items]
        assert cands and all(x["placeholder"] for x in cands if x["source_type"] == "commons")
        cand = next(x for x in cands if x.get("local_path"))
        img = c.get(f"{api}/visuals/candidates/{cand['id']}/image?sha256={cand['sha256']}")
        assert img.status_code == 200, img.text
        assert img.headers["content-type"] in ("image/jpeg", "image/png")
        assert img.headers["cache-control"] == "private, max-age=31536000, immutable"
        old = c.get(f"{api}/visuals/candidates/{cand['id']}/image?sha256={'0' * 64}")
        assert old.status_code == 409 and old.json()["error"]["code"] == "image_changed"
        stale = c.post(f"{api}/visuals/acquire/preview", json={"expected_revision": rev})
        assert stale.status_code == 409 and stale.json()["error"]["code"] == "revision_conflict"

        # Import through stdin: the engine re-encodes it and records a manual_review candidate.
        r = c.post(
            f"{api}/visuals/import",
            data={"expected_revision": view["revision"], "scene_id": "scene-005",
                  "kind": "chart", "provenance": "A chart I drew myself for this project.",
                  "creator": "Nguyễn Văn A"},
            files={"file": ("chart.png", png(640, 360, (30, 90, 160)), "image/png")},
        )  # fmt: skip
        assert r.status_code == 200, r.text
        res = r.json()["result"]
        assert res["rights_status"] == "manual_review" and res["scene_id"] == "scene-005"
        imp = next(
            x
            for x in r.json()["visuals"]["candidates"]["scene-005"]
            if x["id"] == res["candidate_id"]
        )
        served = c.get(f"{api}/visuals/candidates/{imp['id']}/image?sha256={imp['sha256']}")
        assert served.status_code == 200, served.text
        bad = c.post(
            f"{api}/visuals/import",
            data={"expected_revision": r.json()["visuals"]["revision"], "scene_id": "scene-005",
                  "kind": "chart", "provenance": "A chart I drew myself for this project."},
            files={"file": ("x.png", b"\x89PNG\r\n\x1a\nnot really", "image/png")},
        )  # fmt: skip
        assert bad.status_code == 422 and bad.json()["error"]["code"] == "visuals_refused", bad.text

        # Remove (engine D-130): the engine refuses a search result and an import still chosen,
        # with each use; an unused import leaves the catalogue and its files stay.
        def remove(cand: dict):
            body = {"expected_revision": c.get(f"{api}/visuals").json()["revision"],
                    "expected_sha256": cand["sha256"]}  # fmt: skip
            return c.post(f"{api}/visuals/candidates/{cand['id']}/remove", json=body)

        view = c.get(f"{api}/visuals").json()
        assert view["editing"]["remove"] is True
        search = next(x for xs in view["candidates"].values() for x in xs
                      if x["source_type"] != "import" and x["sha256"])  # fmt: skip
        r = remove(search)
        assert r.status_code == 409 and r.json()["error"]["code"] == "not_removable", r.text
        shots = {"op": "shots.set", "scene_id": "scene-005", "shots": [{"candidate_id": imp["id"]}]}
        r = c.post(f"{api}/visuals/edit",
                   json={"expected_revision": view["revision"], "operations": [shots]})  # fmt: skip
        assert r.status_code == 200, r.text
        r = remove(imp)
        assert r.status_code == 409 and r.json()["error"]["code"] == "candidate_in_use", r.text
        assert [(u["kind"], u["scene_ids"]) for u in r.json()["error"]["details"]["uses"]] == [
            ("shot", ["scene-005"])
        ]
        rev = c.get(f"{api}/visuals").json()["revision"]
        r = c.post(f"{api}/visuals/edit", json={"expected_revision": rev, "operations": [
            {"op": "shots.clear", "scene_id": "scene-005"}]})  # fmt: skip
        assert r.status_code == 200, r.text
        r = remove(imp)
        assert r.status_code == 200, r.text
        # Engine D-131: nothing else uses its files, so they are deleted.
        res = r.json()["result"]
        assert res["deleted_files"] and res["kept_files"] == [] and res["notes"] == []
        assert not any((root / f).exists() for f in res["deleted_files"])
        gone = r.json()["visuals"]["candidates"].get("scene-005") or []
        assert imp["id"] not in [x["id"] for x in gone]
        assert r.json()["visuals"]["catalog_trusted"] is True
        # Importing the same file again brings the same candidate back.
        r = c.post(
            f"{api}/visuals/import",
            data={"expected_revision": r.json()["visuals"]["revision"], "scene_id": "scene-005",
                  "kind": "chart", "provenance": "A chart I drew myself for this project."},
            files={"file": ("chart.png", png(640, 360, (30, 90, 160)), "image/png")},
        )  # fmt: skip
        assert r.status_code == 200 and r.json()["result"]["candidate_id"] == imp["id"], r.text

        # The CLI sees the same visuals state and revision.
        out = _cli("visuals-state", f"--project-root={root}", "--json")
        assert out.returncode == 0, out.stderr
        view = c.get(f"{api}/visuals").json()
        assert json.loads(out.stdout)["revision"] == view["revision"]

        # An interrupted draft/visuals publication (as a crash leaves it): the engine reports
        # recovery_required and the backend refuses every write before any engine command.
        man = root / "render/llm/manifest.json"
        doc = json.loads(man.read_text("utf-8"))
        doc["pending"] = {"run_id": "crash-test", "state": "prepared", "files": {}}
        man.write_text(json.dumps(doc), "utf-8")
        view = c.get(f"{api}/visuals").json()
        assert view["recovery_required"] is True
        assert view["pending_journals"][0]["code"] == "recovery_required"
        r = c.post(f"{api}/visuals/acquire/preview", json={"expected_revision": view["revision"]})
        assert r.status_code == 409 and r.json()["error"]["code"] == "recovery_required"
        assert r.json()["error"]["details"]["checked_by"] == "backend"


# --------------------------------------------------------------------------- M4 UI-B: G3

VISUALS = Path(__file__).resolve().parent.parent / "fixtures" / "visuals"
PD = "https://creativecommons.org/publicdomain/mark/1.0/"
IMAGES = {  # by the kind each scene needs (the destination policy)
    "archival": ("earth-apollo17.jpg", "NASA / Apollo 17 crew",
                 "https://commons.wikimedia.org/wiki/File:The_Earth_seen_from_Apollo_17.jpg"),
    "document": ("us-constitution-page1.jpg", "Constitutional Convention",
                 "https://commons.wikimedia.org/wiki/File:Constitution_of_the_United_States_-_DPLA_-_"
                 "9ca804144bd5965e992ae3528bc3c6a3_(page_1).jpg"),
    "chart": ("global-temperature-anomaly.png", "NASA Goddard Institute for Space Studies",
              "https://commons.wikimedia.org/wiki/File:Global_Temperature_Anomaly.svg"),
}  # fmt: skip


def test_g3_success_with_genuinely_licensed_images(settings):
    """M4 UI-B on the real engine, offline: public-domain Commons images imported through
    stdin with full provenance, cleared with ``visuals-edit`` (bound to their bytes, in the
    clearance history), selected, validated and applied at the validated revision, then G1
    again. The CLI reports G3 ready, and release lists no visuals or image blockers."""
    from app.visuals_schemas import CLEARANCE_ACKNOWLEDGEMENT

    settings.visuals_search_provider = "fixture"
    api = "/api/v1/projects/hcm-demo"
    root = settings.projects_root_real / "hcm-demo"
    with Client(create_app(settings)) as c:
        assert c.post("/api/v1/projects", json=PROJECT).status_code == 201
        job_id = c.post(f"{api}/draft-jobs", json={"provider": "fixture"}).json()["job_id"]
        wait_for(
            lambda: c.get(f"/api/v1/jobs/{job_id}").json()["status"] == "succeeded", timeout=60
        )

        def approve() -> None:
            draft = c.get(f"{api}/draft").json()
            r = c.post(
                f"{api}/draft/approve",
                json={"reviewer": "Nguyễn Văn A", "confirm": True,
                      "review_token": draft["review_token"]},
            )  # fmt: skip
            assert r.status_code == 200, r.text

        def view() -> dict:
            r = c.get(f"{api}/visuals")
            assert r.status_code == 200, r.text
            return r.json()

        def edit(*ops: dict) -> dict:
            body = {"expected_revision": view()["revision"], "operations": list(ops)}
            r = c.post(f"{api}/visuals/edit", json=body)
            assert r.status_code == 200, r.text
            return r.json()

        approve()
        jid = c.post(f"{api}/visuals/plan", json={"expected_revision": view()["revision"]})
        jid = jid.json()["job_id"]
        wait_for(lambda: c.get(f"/api/v1/jobs/{jid}").json()["status"] == "succeeded", timeout=120)
        v = view()
        assert v["editing"]["supported"] is True
        assert v["editing"]["acknowledgement"] == CLEARANCE_ACKNOWLEDGEMENT
        kinds = {s["scene_id"]: s["desired_kind"] for s in v["plan"]["scenes"]}

        # 1. Import a genuinely public-domain image for every scene, with full provenance.
        picks: dict[str, dict] = {}
        for sid, want in kinds.items():
            kind = want if want in ("document", "chart") else "archival"
            name, creator, page = IMAGES[kind]
            r = c.post(
                f"{api}/visuals/import",
                data={"expected_revision": view()["revision"], "scene_id": sid, "kind": kind,
                      "provenance": f"Public-domain file from Wikimedia Commons: {page}",
                      "title": name, "source_url": page, "creator": creator,
                      "license_name": "Public domain", "license_url": PD,
                      "attribution": f"{creator}, public domain, via Wikimedia Commons"},
                files={"file": (name, (VISUALS / name).read_bytes(), "application/octet-stream")},
            )  # fmt: skip
            assert r.status_code == 200, r.text
            cid = r.json()["result"]["candidate_id"]
            picks[sid] = next(x for x in r.json()["visuals"]["candidates"][sid] if x["id"] == cid)
            assert picks[sid]["rights"]["status"] == "manual_review"

        # 2. Clear each import's rights, bound to the bytes and evidence seen; 3. select it.
        ops = [
            {"op": "clearance.set", "candidate_id": x["id"],
             "expected_candidate_sha256": x["sha256"],
             "expected_rights_fingerprint": x["rights_fingerprint"],
             "reviewer": "Nguyễn Văn A", "basis": "public_domain_confirmed",
             "justification": "The Commons file page and its source both mark this exact image "
             "as a public-domain work.",
             "evidence": x["source_page_url"], "acknowledgement": CLEARANCE_ACKNOWLEDGEMENT}
            for x in picks.values()
        ]  # fmt: skip
        ops += [{"op": "shots.set", "scene_id": sid, "shots": [{"candidate_id": x["id"]}]}
                for sid, x in picks.items()]  # fmt: skip
        out = edit(*ops)
        assert out["result"]["status"] == "published"
        assert [h["action"] for h in out["result"]["history"]] == ["set"] * len(picks)
        v = out["visuals"]
        assert len(v["clearance_history"]["entries"]) == len(picks)
        assert {s["apply_state"] for s in v["scenes"]} == {"selected_not_applied"}
        assert "visuals_not_applied" in {f["code"] for f in v["gates"]["g3"]["findings"]}

        # 4. Validate, then apply at the validated revision (G1 goes out of date).
        validated = view()
        assert validated["report"]["render_ready"] is True, validated["report"]["errors"]
        assert validated["report"]["unpublishable"] == []
        r = c.post(f"{api}/visuals/apply",
                   json={"expected_revision": validated["revision"], "reviewer": "Nguyễn Văn A",
                         "confirm": True})  # fmt: skip
        assert r.status_code == 200, r.text
        assert r.json()["result"]["status"] == "published"
        assert r.json()["result"]["rights_unverified"] == []
        v = r.json()["visuals"]
        assert {s["apply_state"] for s in v["scenes"]} == {"applied_current"}
        assert v["gates"]["g1"]["status"] == "stale_after_apply"
        assert all(a["rights_current"] and a["problem"] is None for a in v["assets"])
        stale = c.post(f"{api}/visuals/apply",
                       json={"expected_revision": validated["revision"],
                             "reviewer": "Nguyễn Văn A", "confirm": True})  # fmt: skip
        assert stale.status_code == 409 and stale.json()["error"]["code"] == "revision_conflict"

        # 5. G1 again: the engine reports G3 ready and G1 approved.
        approve()
        v = view()
        assert v["gates"]["g1"]["status"] == "approved"
        assert v["gates"]["g3"] == {"status": "ready", "findings": []}, v["gates"]["g3"]
        status = json.loads(_cli("production-status", f"--project-root={root}", "--json").stdout)
        details = {s["stage"]: s["detail"] for s in status["stages"]}
        assert details["draft"] == "G1 editorial: approved"
        assert details["visuals"] == "G3 visuals: ready"

        # An applied image is served at its hash; an outdated hash is image_changed.
        a = v["assets"][0]
        img = c.get(f"{api}/visuals/assets/{a['asset_id']}/image?sha256={a['sha256']}")
        assert img.status_code == 200 and img.headers["etag"] == f'"{a["sha256"]}"', img.text
        old = c.get(f"{api}/visuals/assets/{a['asset_id']}/image?sha256={'0' * 64}")
        assert old.status_code == 409 and old.json()["error"]["code"] == "image_changed"

        # Release: after draft-export, no visuals or image release blockers.
        exported = _cli("draft-export", f"--project-root={root}")
        assert exported.returncode == 0, exported.stderr
        qa = json.loads(
            _cli("production-check", f"--project-root={root}", "--mode", "release",
                 "--json").stdout
        )  # fmt: skip
        image_codes = {"image_not_releasable", "fixture_image", "credit_incomplete"}
        blockers = [
            f for f in qa["blockers"] if f["stage"] == "visuals" or f["code"] in image_codes
        ]
        assert blockers == [], blockers

        # A clearance does not survive a changed image: other bytes under the cleared
        # candidate's name are refused, and G3 is no longer ready.
        x = next(iter(picks.values()))
        other = (
            "global-temperature-anomaly.png"
            if x["local_path"].endswith(".jpg")
            else ("earth-apollo17.jpg")
        )
        (root / x["local_path"]).write_bytes((VISUALS / other).read_bytes())
        v = view()
        assert v["integrity"][x["id"]] == "mismatch"
        assert v["gates"]["g3"]["status"] == "needs_review"
        r = c.post(f"{api}/visuals/edit",
                   json={"expected_revision": v["revision"], "operations": [ops[0]]})  # fmt: skip
        assert r.status_code == 409 and r.json()["error"]["code"] == "image_integrity", r.text


def test_clearance_evidence_lifecycle_with_real_engine(settings):
    """D-123 through the UI, offline: a clearance bound to a local permission document. The
    applied image's rights are current; the document changed -> evidence_changed; removed ->
    clearance_invalid; its original bytes back -> current again, with no new clearance or
    apply. Each state is a fresh engine snapshot seen through the backend (the evidence file is
    a snapshot freshness input)."""
    from app.visuals_schemas import CLEARANCE_ACKNOWLEDGEMENT

    settings.visuals_search_provider = "fixture"
    api = "/api/v1/projects/hcm-demo"
    root = settings.projects_root_real / "hcm-demo"
    with Client(create_app(settings)) as c:
        assert c.post("/api/v1/projects", json=PROJECT).status_code == 201
        job_id = c.post(f"{api}/draft-jobs", json={"provider": "fixture"}).json()["job_id"]
        wait_for(
            lambda: c.get(f"/api/v1/jobs/{job_id}").json()["status"] == "succeeded", timeout=60
        )
        draft = c.get(f"{api}/draft").json()
        r = c.post(f"{api}/draft/approve",
                   json={"reviewer": "Nguyễn Văn A", "confirm": True,
                         "review_token": draft["review_token"]})  # fmt: skip
        assert r.status_code == 200, r.text

        def view() -> dict:
            r = c.get(f"{api}/visuals")
            assert r.status_code == 200, r.text
            return r.json()

        jid = c.post(f"{api}/visuals/plan", json={"expected_revision": view()["revision"]})
        jid = jid.json()["job_id"]
        wait_for(lambda: c.get(f"/api/v1/jobs/{jid}").json()["status"] == "succeeded", timeout=120)
        scene, want = next(
            iter({s["scene_id"]: s["desired_kind"] for s in view()["plan"]["scenes"]}.items())
        )
        kind = want if want in ("document", "chart") else "archival"
        name, creator, page = IMAGES[kind]
        r = c.post(
            f"{api}/visuals/import",
            data={"expected_revision": view()["revision"], "scene_id": scene, "kind": kind,
                  "provenance": f"Public-domain file from Wikimedia Commons: {page}",
                  "title": name, "source_url": page, "creator": creator,
                  "license_name": "Public domain", "license_url": PD,
                  "attribution": f"{creator}, public domain, via Wikimedia Commons"},
            files={"file": (name, (VISUALS / name).read_bytes(), "application/octet-stream")},
        )  # fmt: skip
        assert r.status_code == 200, r.text
        cid = r.json()["result"]["candidate_id"]
        x = next(y for y in r.json()["visuals"]["candidates"][scene] if y["id"] == cid)

        letter = root / "permissions" / "commons-pd.txt"
        letter.parent.mkdir(parents=True, exist_ok=True)
        original = f"Public-domain status checked on {page} on 2026-11-27.\n".encode()
        letter.write_bytes(original)
        r = c.post(f"{api}/visuals/edit", json={
            "expected_revision": view()["revision"],
            "operations": [
                {"op": "clearance.set", "candidate_id": cid,
                 "expected_candidate_sha256": x["sha256"],
                 "expected_rights_fingerprint": x["rights_fingerprint"],
                 "reviewer": "Nguyễn Văn A", "basis": "public_domain_confirmed",
                 "justification": "The Commons file page and its source both mark this exact "
                 "image as a public-domain work.",
                 "evidence": "permissions/commons-pd.txt",
                 "acknowledgement": CLEARANCE_ACKNOWLEDGEMENT},
                {"op": "shots.set", "scene_id": scene, "shots": [{"candidate_id": cid}]},
            ],
        })  # fmt: skip
        assert r.status_code == 200, r.text
        body = {
            "expected_revision": view()["revision"],
            "reviewer": "Nguyễn Văn A",
            "confirm": True,
        }
        r = c.post(f"{api}/visuals/apply", json=body)
        assert r.status_code == 200, r.text

        def asset() -> tuple[bool, str | None, set[str]]:
            v = view()
            a = next(a for a in v["assets"] if cid in a["candidate_ids"])
            codes = {
                f["code"] for f in v["gates"]["g3"]["findings"] if a["asset_id"] in f["detail"]
            }
            assert "permissions/commons-pd.txt" in v["evidence_inputs"]
            return a["rights_current"], a["rights_reason"], codes

        assert asset() == (True, None, set())
        letter.write_bytes(original + b"Edited later by someone else.\n")
        assert asset() == (False, "evidence_changed", {"applied_image_problem"})
        letter.unlink()
        assert asset() == (False, "clearance_invalid", {"applied_image_problem"})
        letter.write_bytes(original)  # the very bytes the clearance bound
        assert asset() == (True, None, set())


def test_clearance_evidence_waiver_with_real_engine(settings):
    """D-132 through the UI, offline: an import with no licence details is cleared under a
    reasoned waiver, with no evidence and the engine's stronger acknowledgement (proving the
    UI's copy is the engine's). Applied, its rights are current with the basis
    ``human_attestation_waived``, and the engine's report warns about it."""
    from app.visuals_schemas import CLEARANCE_ACKNOWLEDGEMENT, CLEARANCE_WAIVER_ACKNOWLEDGEMENT

    settings.visuals_search_provider = "fixture"
    api = "/api/v1/projects/hcm-demo"
    root = settings.projects_root_real / "hcm-demo"
    reason = "The scan came from a family album; no licence record or document survives for it."
    with Client(create_app(settings)) as c:
        assert c.post("/api/v1/projects", json=PROJECT).status_code == 201
        job_id = c.post(f"{api}/draft-jobs", json={"provider": "fixture"}).json()["job_id"]
        wait_for(
            lambda: c.get(f"/api/v1/jobs/{job_id}").json()["status"] == "succeeded", timeout=60
        )
        draft = c.get(f"{api}/draft").json()
        r = c.post(f"{api}/draft/approve",
                   json={"reviewer": "Nguyễn Văn A", "confirm": True,
                         "review_token": draft["review_token"]})  # fmt: skip
        assert r.status_code == 200, r.text

        def view() -> dict:
            r = c.get(f"{api}/visuals")
            assert r.status_code == 200, r.text
            return r.json()

        jid = c.post(f"{api}/visuals/plan", json={"expected_revision": view()["revision"]})
        jid = jid.json()["job_id"]
        wait_for(lambda: c.get(f"/api/v1/jobs/{jid}").json()["status"] == "succeeded", timeout=120)
        v = view()
        assert v["editing"]["waiver_acknowledgement"] == CLEARANCE_WAIVER_ACKNOWLEDGEMENT
        scene, want = next(
            iter({s["scene_id"]: s["desired_kind"] for s in v["plan"]["scenes"]}.items())
        )
        kind = want if want in ("document", "chart") else "archival"
        name = IMAGES[kind][0]
        r = c.post(
            f"{api}/visuals/import",
            data={"expected_revision": v["revision"], "scene_id": scene, "kind": kind,
                  "provenance": "Scanned from a family album print; no licence record survives.",
                  "title": name},
            files={"file": (name, (VISUALS / name).read_bytes(), "application/octet-stream")},
        )  # fmt: skip
        assert r.status_code == 200, r.text
        cid = r.json()["result"]["candidate_id"]
        x = next(y for y in r.json()["visuals"]["candidates"][scene] if y["id"] == cid)
        waive = {"op": "clearance.set", "candidate_id": cid,
                 "expected_candidate_sha256": x["sha256"],
                 "expected_rights_fingerprint": x["rights_fingerprint"],
                 "reviewer": "Nguyễn Văn A", "basis": "permission_obtained",
                 "justification": "The owner of the album gave me this print and its use in "
                 "this video in person.",
                 "evidence_waiver": reason,
                 "acknowledgement": CLEARANCE_WAIVER_ACKNOWLEDGEMENT}  # fmt: skip
        # The ordinary acknowledgement is refused for a waiver, in the engine's words.
        r = c.post(f"{api}/visuals/edit", json={
            "expected_revision": view()["revision"],
            "operations": [{**waive, "acknowledgement": CLEARANCE_ACKNOWLEDGEMENT}],
        })  # fmt: skip
        assert r.status_code == 422, r.text
        assert "waiver text" in json.dumps(r.json()["error"])
        r = c.post(f"{api}/visuals/edit", json={
            "expected_revision": view()["revision"],
            "operations": [
                waive, {"op": "shots.set", "scene_id": scene, "shots": [{"candidate_id": cid}]},
            ],
        })  # fmt: skip
        assert r.status_code == 200, r.text
        v = r.json()["visuals"]
        [rec] = v["selection"]["rights_clearances"]
        assert rec["evidence_waiver"] == reason and rec.get("evidence", "") == ""
        warning = (f"{cid}: rights attested by Nguyễn Văn A without complete evidence "
                   f"(evidence waived: {reason})")  # fmt: skip
        assert warning in v["report"]["warnings"]
        r = c.post(f"{api}/visuals/apply", json={
            "expected_revision": v["revision"], "reviewer": "Nguyễn Văn A", "confirm": True,
        })  # fmt: skip
        assert r.status_code == 200, r.text
        assert r.json()["result"]["rights_unverified"] == []
        a = next(a for a in view()["assets"] if cid in a["candidate_ids"])
        assert a["rights_current"] and a["rights_reason"] is None
        assets = json.loads((root / "assets.json").read_text())["assets"]
        [rec] = [y for y in assets if y["id"] == a["asset_id"]]
        assert rec["rights_basis"] == "human_attestation_waived"


def test_research_waiver_with_real_engine(settings):
    """D-133 through the UI, offline: with no research at all, a named reviewer waives it with
    the engine's own acknowledgement (proving the fake's copy is the engine's). G2 is then
    ``waived`` in the UI and the CLI; revoking blocks it again; research work after a new
    waiver makes it stale."""
    import sys

    sys.path.insert(0, str(Path(__file__).resolve().parent.parent))  # the fake's modules
    import fake_research_waiver as FW

    api = "/api/v1/projects/hcm-demo"
    root = settings.projects_root_real / "hcm-demo"
    reason = "A personal travel diary video: the narration is my own recollection, not history."
    with Client(create_app(settings)) as c:
        assert c.post("/api/v1/projects", json=PROJECT).status_code == 201
        job_id = c.post(f"{api}/draft-jobs", json={"provider": "fixture"}).json()["job_id"]
        wait_for(
            lambda: c.get(f"/api/v1/jobs/{job_id}").json()["status"] == "succeeded", timeout=60
        )
        draft = c.get(f"{api}/draft").json()
        r = c.post(f"{api}/draft/approve",
                   json={"reviewer": "Nguyễn Văn A", "confirm": True,
                         "review_token": draft["review_token"]})  # fmt: skip
        assert r.status_code == 200, r.text

        view = c.get(f"{api}/research").json()
        waiver = view["report"]["waiver"]
        assert waiver["status"] == "none" and waiver["record"] is None
        assert waiver["acknowledgement"] == FW.ACKNOWLEDGEMENT

        def waive(**kw):
            ack = waiver["acknowledgement"]
            body = {"expected_revision": c.get(f"{api}/research").json()["revision"],
                    "reviewer": "Trần Thị B", "reason": reason, "acknowledgement": ack,
                    "confirm": True, **kw}  # fmt: skip
            return c.post(f"{api}/research/waive", json=body)

        def revoke(**kw):
            body = {"expected_revision": c.get(f"{api}/research").json()["revision"],
                    "reviewer": "Nguyễn Văn A", "confirm": True, **kw}  # fmt: skip
            return c.post(f"{api}/research/waive/revoke", json=body)

        r = waive(reason="because")
        assert r.status_code == 422 and r.json()["error"]["code"] == "invalid_edit", r.text
        r = waive(acknowledgement="I agree.")
        assert r.status_code == 422 and r.json()["error"]["code"] == "invalid_edit", r.text
        r = revoke()
        assert r.status_code == 409, r.text
        assert r.json()["error"]["code"] == "research_waiver_refused"
        assert not (root / "research-waiver.json").exists()

        r = waive()
        assert r.status_code == 200, r.text
        out = r.json()
        assert out["result"]["status"] == "waived"
        assert out["result"]["waiver"]["reviewer"] == "Trần Thị B"
        assert out["research"]["report"]["waiver"]["status"] == "active"
        assert out["research"]["gates"]["g2"] == "waived"
        assert out["result"]["revision"] == out["research"]["revision"]
        assert waive().json()["result"]["status"] == "already_waived"
        check = json.loads(_cli("research-check", f"--project-root={root}", "--json").stdout)
        assert (
            check["waiver"]["status"] == "active" and check["revision"] == out["result"]["revision"]
        )
        status = json.loads(_cli("production-status", f"--project-root={root}", "--json").stdout)
        details = {s["stage"]: s["detail"] for s in status["stages"]}
        assert details["research"] == "G2 research: waived"

        r = revoke(reason="We will research it after all.")
        assert r.status_code == 200, r.text
        out = r.json()
        assert out["result"]["status"] == "revoked"
        assert out["result"]["waiver"]["revoke_reason"] == "We will research it after all."
        assert out["research"]["report"]["waiver"]["status"] == "revoked"
        assert out["research"]["gates"]["g2"] != "waived"

        # Research work after a new waiver makes it stale.
        assert waive().status_code == 200
        rev = c.get(f"{api}/research").json()["revision"]
        jid = c.post(f"{api}/research/plan", json={"expected_revision": rev}).json()["job_id"]
        wait_for(
            lambda: c.get(f"/api/v1/jobs/{jid}").json()["status"] in ("succeeded", "failed"),
            timeout=90,
        )
        view = c.get(f"{api}/research").json()
        assert view["report"]["waiver"]["status"] == "stale"
        assert view["gates"]["g2"] != "waived"


def test_one_click_bypasses_with_real_engine(settings):
    """D-134 through the UI, offline: with no research at all, a research bypass with only a
    name passes G2 (and the engine refuses a reason with it); an import with no licence
    details is bypassed with only a name, applied as ``human_bypass``, and the engine's
    report warns in the words the fake engine uses."""
    settings.visuals_search_provider = "fixture"
    api = "/api/v1/projects/hcm-demo"
    root = settings.projects_root_real / "hcm-demo"
    with Client(create_app(settings)) as c:
        assert c.post("/api/v1/projects", json=PROJECT).status_code == 201
        job_id = c.post(f"{api}/draft-jobs", json={"provider": "fixture"}).json()["job_id"]
        wait_for(
            lambda: c.get(f"/api/v1/jobs/{job_id}").json()["status"] == "succeeded", timeout=60
        )
        draft = c.get(f"{api}/draft").json()
        r = c.post(f"{api}/draft/approve",
                   json={"reviewer": "Nguyễn Văn A", "confirm": True,
                         "review_token": draft["review_token"]})  # fmt: skip
        assert r.status_code == 200, r.text

        # Research: the name only.
        rev = c.get(f"{api}/research").json()["revision"]
        r = c.post(
            f"{api}/research/bypass",
            json={"expected_revision": rev, "reviewer": "Trần Thị B", "confirm": True},
        )
        assert r.status_code == 200, r.text
        out = r.json()
        assert out["result"]["status"] == "waived" and out["result"]["waiver"]["bypass"] is True
        assert out["research"]["report"]["waiver"]["record"]["bypass"] is True
        assert out["research"]["gates"]["g2"] == "waived"
        text = _cli("research-check", f"--project-root={root}").stdout
        assert "bypassed by Trần Thị B with one click, no reason given" in text
        # The engine refuses a reason with --bypass (the fake engine's refusal is the same).
        res = _cli("research-waive", f"--project-root={root}", "--reviewer=Trần Thị B",
                   "--bypass", "--reason=Some reason for this.", "--json")  # fmt: skip
        assert res.returncode == 2 and "--bypass takes only --reviewer" in res.stdout + res.stderr

        # Images: the name only.
        def view() -> dict:
            r = c.get(f"{api}/visuals")
            assert r.status_code == 200, r.text
            return r.json()

        jid = c.post(f"{api}/visuals/plan", json={"expected_revision": view()["revision"]})
        jid = jid.json()["job_id"]
        wait_for(lambda: c.get(f"/api/v1/jobs/{jid}").json()["status"] == "succeeded", timeout=120)
        v = view()
        scene, want = next(
            iter({s["scene_id"]: s["desired_kind"] for s in v["plan"]["scenes"]}.items())
        )
        kind = want if want in ("document", "chart") else "archival"
        name = IMAGES[kind][0]
        r = c.post(
            f"{api}/visuals/import",
            data={"expected_revision": v["revision"], "scene_id": scene, "kind": kind,
                  "provenance": "Scanned from a family album print; no licence record survives.",
                  "title": name},
            files={"file": (name, (VISUALS / name).read_bytes(), "application/octet-stream")},
        )  # fmt: skip
        assert r.status_code == 200, r.text
        cid = r.json()["result"]["candidate_id"]
        x = next(y for y in r.json()["visuals"]["candidates"][scene] if y["id"] == cid)
        bypass = {"op": "clearance.bypass", "candidate_id": cid,
                  "expected_candidate_sha256": x["sha256"],
                  "expected_rights_fingerprint": x["rights_fingerprint"],
                  "reviewer": "Nguyễn Văn A"}  # fmt: skip
        r = c.post(f"{api}/visuals/edit", json={
            "expected_revision": view()["revision"],
            "operations": [
                bypass, {"op": "shots.set", "scene_id": scene, "shots": [{"candidate_id": cid}]},
            ],
        })  # fmt: skip
        assert r.status_code == 200, r.text
        v = r.json()["visuals"]
        [rec] = v["selection"]["rights_clearances"]
        assert rec["bypass"] is True and rec["basis"] == "" and rec["justification"] == ""
        warning = (f"{cid}: rights NOT reviewed: bypassed with one click by Nguyễn Văn A "
                   "(no reason, evidence or licence check)")  # fmt: skip
        assert warning in v["report"]["warnings"]
        r = c.post(f"{api}/visuals/apply", json={
            "expected_revision": v["revision"], "reviewer": "Nguyễn Văn A", "confirm": True,
        })  # fmt: skip
        assert r.status_code == 200, r.text
        assert r.json()["result"]["rights_unverified"] == []
        a = next(a for a in view()["assets"] if cid in a["candidate_ids"])
        assert a["rights_current"] and a["rights_reason"] is None
        assets = json.loads((root / "assets.json").read_text())["assets"]
        [rec] = [y for y in assets if y["id"] == a["asset_id"]]
        assert rec["rights_basis"] == "human_bypass"


def _cli_json(*args: str) -> dict:
    out = subprocess.run(
        ["uv", "run", "--no-sync", "ytagent", *args],
        cwd=REPO,
        capture_output=True,
        text=True,
        timeout=300,
        check=False,
    )
    assert out.returncode == 0, out.stderr[-2000:]
    return json.loads(out.stdout) if out.stdout.strip().startswith("{") else {}


def _cli_err(*args: str) -> dict:
    """A refused engine command's ``--json`` error envelope (``error``)."""
    out = subprocess.run(
        ["uv", "run", "--no-sync", "ytagent", *args],
        cwd=REPO,
        capture_output=True,
        text=True,
        timeout=300,
        check=False,
    )
    assert out.returncode != 0, out.stdout[-2000:]
    return json.loads(out.stdout)["error"]


def test_narration_studio_with_real_engine(settings):
    """M5 UI-A on the real engine (D-125, fixture voice, offline): the read-only snapshot and
    catalogue, settings written by the engine, the dry-run plan, narration as a job with
    progress lines, every scene current, one pause changed and only the scenes that use it
    stale, narrating again with the others reused, audio served by scene and hash (an
    outdated hash refused), and the same state and revision from the CLI, whose ``resume``
    reuses the browser's narration."""
    import hashlib

    settings.allow_fixture_provider = True
    api = "/api/v1/projects/hcm-demo"
    root = settings.projects_root_real / "hcm-demo"
    with Client(create_app(settings)) as c:
        assert (
            c.post("/api/v1/projects", json={**PROJECT, "duration_seconds": 60}).status_code == 201
        )
        job_id = c.post(f"{api}/draft-jobs", json={"provider": "fixture"}).json()["job_id"]
        wait_for(
            lambda: c.get(f"/api/v1/jobs/{job_id}").json()["status"] == "succeeded", timeout=60
        )
        draft = c.get(f"{api}/draft").json()
        r = c.post(
            f"{api}/draft/approve",
            json={
                "reviewer": "Nguyễn Văn A",
                "confirm": True,
                "review_token": draft["review_token"],
            },
        )
        assert r.status_code == 200, r.text

        def job(resp) -> dict:
            assert resp.status_code == 202, resp.text
            jid = resp.json()["job_id"]
            return wait_for(
                lambda: (
                    (j := c.get(f"/api/v1/jobs/{jid}").json())["status"] in ("succeeded", "failed")
                    and j
                ),
                timeout=300,
            )

        view = c.get(f"{api}/narration").json()
        assert view["scheme"] == "m5-narration-state-1", view
        assert view["gates"]["g1"]["status"] == "approved"
        # The default local voice: "unknown" where no Piper voice is installed (CI), else
        # "missing"; never narrated either way.
        assert {s["state"] for s in view["scenes"]} <= {"missing", "unknown"}
        assert view["publication"]["status"] == "none" and not view["publication"]["eligible"]
        local = {v["id"]: v for v in view["voices"]["local"]["voices"]}
        assert local["vi_VN-vais1000-medium"]["rights"] == "manual_review"
        assert "fixture" in view["voices"]

        r = c.post(
            f"{api}/narration/settings",
            json={"expected_revision": view["revision"], "settings": {"provider": "fixture"}},
        )
        assert r.status_code == 200, r.text
        view = r.json()["narration"]
        assert view["settings"]["provider"] == "fixture" and view["settings_source"] == "file"
        assert view["voice"]["id"] == "fixture-vi-low" and view["narratable"], view["blockers"]
        assert {s["state"] for s in view["scenes"]} == {"missing"}

        plan = c.post(f"{api}/narration/plan", json={"expected_revision": view["revision"]}).json()
        n = len(view["scenes"])
        assert plan["would_synthesise"] == n and plan["would_reuse"] == 0, plan

        done = job(c.post(f"{api}/narration/narrate", json={"expected_revision": view["revision"]}))
        assert done["status"] == "succeeded", done
        assert done["message"] == f"Narration published: {n} scene(s) generated, 0 reused"
        page = c.get(f"/api/v1/jobs/{done['id']}/events/page", params={"limit": 1000}).json()
        logs = " ".join(e["data"]["message"] for e in page["events"] if e["type"] == "log")
        assert f"scene 1/{n}" in logs and f"scene {n}/{n}" in logs
        view = c.get(f"{api}/narration").json()
        assert {s["state"] for s in view["scenes"]} == {"current"}
        assert view["publication"]["status"] == "current" and view["publication"]["eligible"]
        assert view["timing"]["measured_narration_seconds"] is not None

        # One pause: only the scenes whose text uses it become stale (D-116).
        r = c.post(
            f"{api}/narration/settings",
            json={"expected_revision": view["revision"], "settings": {"pause_comma_ms": 400}},
        )
        assert r.status_code == 200, r.text
        view = r.json()["narration"]
        uses = {s["scene_id"] for s in view["scenes"]
                if "comma" in ((s["pause_plan"] or {}).get("boundaries") or [])}  # fmt: skip
        stale = {s["scene_id"] for s in view["scenes"] if s["state"] == "stale"}
        assert stale == uses, (stale, uses)
        assert all(s["reasons"] == ["pauses"] for s in view["scenes"] if s["state"] == "stale")
        done = job(c.post(f"{api}/narration/narrate", json={"expected_revision": view["revision"]}))
        assert done["status"] == "succeeded", done
        assert done["message"] == (
            f"Narration published: {len(uses)} scene(s) generated, {n - len(uses)} reused"
        )
        view = c.get(f"{api}/narration").json()
        assert {s["state"] for s in view["scenes"]} == {"current"}

        # Audio by scene and hash, verified on the bytes served; an outdated hash is refused.
        sc = view["scenes"][0]
        rec = sc["published"]
        url = f"{api}/narration/scenes/{sc['scene_id']}/audio?sha256={rec['audio_sha256']}"
        a = c.get(url)
        assert a.status_code == 200 and a.content[:4] == b"RIFF"
        assert hashlib.sha256(a.content).hexdigest() == rec["audio_sha256"]
        assert c.get(url, headers={"Range": "bytes=0-43"}).status_code == 206
        old = c.get(f"{api}/narration/scenes/{sc['scene_id']}/audio?sha256={'0' * 64}")
        assert old.status_code == 409 and old.json()["error"]["code"] == "audio_changed"

        # The CLI reports the same state, and resume (provider from the settings) reuses it.
        cli = _cli_json("narration-state", f"--project-root={root}", "--json")
        assert cli["revision"] == view["revision"]
        assert {s["state"] for s in cli["scenes"]} == {"current"}
        subprocess.run(
            ["uv", "run", "--no-sync", "ytagent", "resume", f"--project-root={root}",
             "--through", "narration", "--mode", "preview"],
            cwd=REPO, capture_output=True, text=True, timeout=300, check=True,
        )  # fmt: skip
        after = c.get(f"{api}/narration").json()
        assert {s["state"] for s in after["scenes"]} == {"current"}
        assert after["publication"]["status"] == "current"


def test_preview_and_voice_clearance_with_real_engine(settings, tmp_path):
    """M5 UI-B on the real engine (D-126, offline). A fixture-voice preview publishes nothing,
    keeps the revision, is cached on repeat and is served by its hash. A clearance of the
    Vietnamese default voice (a dummy installed model: the engine binds the weights' hash and
    loads no model) is recorded with the backend's copy of the engine's statement, the voice
    gate accepts it (as the CLI reports too), and a revocation withdraws it, with history."""
    import hashlib

    from app.narration_schemas import VOICE_ACKNOWLEDGEMENT

    voices = tmp_path / "voices"
    voices.mkdir()
    model = voices / "vi_VN-vais1000-medium.onnx"
    model.write_bytes(b"not a real onnx model, only its bytes are hashed\n" * 64)
    (voices / "vi_VN-vais1000-medium.onnx.json").write_text(
        json.dumps({"language": {"code": "vi_VN"}}), "utf-8"
    )
    weights = hashlib.sha256(model.read_bytes()).hexdigest()
    settings.allow_fixture_provider = True
    settings.voices_dir = voices
    api = "/api/v1/projects/hcm-demo"
    root = settings.projects_root_real / "hcm-demo"
    with Client(create_app(settings)) as c:
        assert (
            c.post("/api/v1/projects", json={**PROJECT, "duration_seconds": 60}).status_code == 201
        )
        job_id = c.post(f"{api}/draft-jobs", json={"provider": "fixture"}).json()["job_id"]
        wait_for(
            lambda: c.get(f"/api/v1/jobs/{job_id}").json()["status"] == "succeeded", timeout=60
        )
        draft = c.get(f"{api}/draft").json()
        r = c.post(
            f"{api}/draft/approve",
            json={
                "reviewer": "Nguyễn Văn A",
                "confirm": True,
                "review_token": draft["review_token"],
            },
        )
        assert r.status_code == 200, r.text

        # ---- clearance: the default local voice, manual_review, its exact weights
        view = c.get(f"{api}/narration").json()
        assert view["n2"] == {"preview": True, "clearance": True}
        voice = view["voice"]
        assert (voice["id"], voice["rights"], voice["installed"]) == (
            "vi_VN-vais1000-medium", "manual_review", True,
        )  # fmt: skip
        assert voice["model_weights_sha256"] == weights
        assert voice["release"]["ok"] is False
        assert view["voice_clearance"]["present"] is False
        body = {
            "action": "set",
            "expected_revision": view["revision"],
            "voice_id": voice["id"],
            "provider": "local",
            "expected_weights_sha256": weights,
            "reviewer": "Nguyễn Thị B",
            "evidence": ["https://huggingface.co/rhasspy/piper-voices/blob/main/vi/MODEL_CARD"],
            "rationale": (
                "The VAIS-1000 corpus is licensed CC BY 4.0 and the base model's research "
                "licence was reviewed with counsel, who confirmed publication with attribution."
            ),
            "acknowledgement": VOICE_ACKNOWLEDGEMENT,
        }
        weak = c.post(f"{api}/narration/voice-clearance", json={**body, "rationale": "Fine."})
        assert weak.status_code == 422 and weak.json()["error"]["code"] == "clearance_invalid"
        assert weak.json()["error"]["details"]["problems"]
        r = c.post(f"{api}/narration/voice-clearance", json=body)
        assert r.status_code == 200, r.text
        res = r.json()["result"]
        assert res["status"] == "recorded" and res["action"] == "set", res
        assert res["history_committed"] is True and res["release"]["ok"] is True
        view = r.json()["narration"]
        assert view["voice"]["release"]["ok"] is True
        assert view["voice_clearance"]["source"] == "voice_clearance"
        assert [e["action"] for e in view["voice_clearance"]["history"]] == ["set"]
        cli = _cli_json(
            "narration-state", f"--project-root={root}", f"--voices-dir={voices}", "--json"
        )
        assert cli["revision"] == view["revision"] and cli["voice"]["release"]["ok"] is True

        # The model replaced after the page loaded: refused (the revision binds the weights).
        model.write_bytes(model.read_bytes() + b"changed")
        stale = c.post(
            f"{api}/narration/voice-clearance",
            json={"action": "revoke", "expected_revision": view["revision"],
                  "reviewer": "Nguyễn Thị B", "reason": "x"},
        )  # fmt: skip
        assert stale.status_code == 409 and stale.json()["error"]["code"] == "revision_conflict"
        view = c.get(f"{api}/narration").json()
        assert view["voice"]["release"]["ok"] is False  # bound to the old weights
        r = c.post(
            f"{api}/narration/voice-clearance",
            json={
                "action": "revoke",
                "expected_revision": view["revision"],
                "reviewer": "Nguyễn Thị B",
                "reason": "The installed model changed, so the earlier review no longer applies.",
            },
        )
        assert r.status_code == 200, r.text
        view = r.json()["narration"]
        assert view["voice_clearance"]["present"] is False
        assert [e["action"] for e in view["voice_clearance"]["history"]] == ["set", "revoked"]

        # ---- preview: fixture voice (as an override, then saved), nothing published
        r = c.post(
            f"{api}/narration/settings",
            json={"expected_revision": view["revision"], "settings": {"provider": "fixture"}},
        )
        assert r.status_code == 200, r.text
        view = r.json()["narration"]
        sid = view["scenes"][0]["scene_id"]
        r = c.post(
            f"{api}/narration/preview",
            json={"expected_revision": view["revision"], "scene_id": sid,
                  "overrides": {"pause_comma_ms": 300}},
        )  # fmt: skip
        assert r.status_code == 200, r.text
        res = r.json()["result"]
        assert res["status"] == "synthesised" and res["preview"]["overrides"] == {
            "pause_comma_ms": 300
        }
        after = r.json()["narration"]
        assert after["revision"] == view["revision"]
        assert after["publication"]["status"] == "none"
        assert after["settings"]["pause_comma_ms"] == view["settings"]["pause_comma_ms"]
        assert {s["state"] for s in after["scenes"]} == {"missing"}
        sha = res["preview"]["audio_sha256"]
        assert [p["audio_sha256"] for p in after["previews"]] == [sha]
        a = c.get(f"{api}/narration/preview/{sha}")
        assert a.status_code == 200 and a.content[:4] == b"RIFF"
        assert hashlib.sha256(a.content).hexdigest() == sha
        again = c.post(
            f"{api}/narration/preview",
            json={"expected_revision": after["revision"], "scene_id": sid,
                  "overrides": {"pause_comma_ms": 300}},
        )  # fmt: skip
        assert again.json()["result"]["status"] == "cached"
        assert c.get(f"{api}/narration/preview/{'0' * 64}").status_code == 404
        cli = _cli_json(
            "narration-state", f"--project-root={root}", f"--voices-dir={voices}", "--json"
        )
        assert cli["revision"] == after["revision"]
        assert [p["audio_sha256"] for p in cli["previews"]] == [sha]


def test_production_preview_with_real_engine(settings):
    """M6 UI-A on the real engine (P1, D-127, fixture voice, offline): the production snapshot
    after G1, the engine's dry run, a preview build as a job with progress lines, stopped
    (the engine records the stage ``interrupted``), built again to completion, the video and
    captions served by hash (an outdated hash refused), the QA report and metrics (no network,
    no cost), and the same revision from the CLI. UI-B: a release refused with the engine's
    blockers, and G4 with no candidate (decision 9)."""
    import hashlib

    settings.allow_fixture_provider = True
    api = "/api/v1/projects/hcm-demo"
    root = settings.projects_root_real / "hcm-demo"
    with Client(create_app(settings)) as c:
        assert (
            c.post("/api/v1/projects", json={**PROJECT, "duration_seconds": 60}).status_code == 201
        )
        job_id = c.post(f"{api}/draft-jobs", json={"provider": "fixture"}).json()["job_id"]
        wait_for(
            lambda: c.get(f"/api/v1/jobs/{job_id}").json()["status"] == "succeeded", timeout=60
        )
        draft = c.get(f"{api}/draft").json()
        r = c.post(
            f"{api}/draft/approve",
            json={"reviewer": "Nguyễn Văn A", "confirm": True,
                  "review_token": draft["review_token"]},
        )  # fmt: skip
        assert r.status_code == 200, r.text
        nar = c.get(f"{api}/narration").json()
        r = c.post(
            f"{api}/narration/settings",
            json={"expected_revision": nar["revision"], "settings": {"provider": "fixture"}},
        )
        assert r.status_code == 200, r.text

        def logs(jid: str) -> str:
            page = c.get(f"/api/v1/jobs/{jid}/events/page", params={"limit": 1000}).json()
            return "\n".join(e["data"]["message"] for e in page["events"] if e["type"] == "log")

        def finished(jid: str) -> dict:
            return wait_for(
                lambda: (
                    (j := c.get(f"/api/v1/jobs/{jid}").json())["status"]
                    in ("succeeded", "failed", "cancelled", "interrupted")
                    and j
                ),
                timeout=300,
            )

        view = c.get(f"{api}/production").json()
        assert view["schema_version"] == "p1-production-state-1", view
        assert view["modes"]["preview"]["gates"]["G1 editorial"] == "approved"
        assert view["modes"]["preview"]["video"] is None and view["run"] is None

        body = {"mode": "preview", "expected_revision": view["revision"]}
        plan = c.post(f"{api}/production/plan", json=body).json()
        assert plan["stops_at"] is None and plan["would_rebuild"], plan
        assert plan["stages"][0] == {**plan["stages"][0], "stage": "narration", "action": "run"}
        assert plan["voice"]["provider"] == "fixture"

        # Stopped while narrating: the engine records the stage interrupted.
        r = c.post(f"{api}/production/build", json=body)
        assert r.status_code == 202, r.text
        jid = r.json()["job_id"]
        wait_for(lambda: "narration (preview): scene 1/" in logs(jid), timeout=120)
        assert c.post(f"/api/v1/jobs/{jid}/cancel").status_code in (200, 202)
        assert finished(jid)["status"] == "cancelled"
        view = c.get(f"{api}/production").json()
        statuses = {s["stage"]: s["status"] for s in view["modes"]["preview"]["stages"]}
        assert statuses.get("narration") == "interrupted", statuses
        assert view["last_failure"] == "narration: interrupted" and view["run"] is None

        # Built again: it continues and completes, with every stage completed.
        body = {"mode": "preview", "expected_revision": view["revision"]}
        r = c.post(f"{api}/production/build", json=body)
        done = finished(r.json()["job_id"])
        assert done["status"] == "succeeded", done
        assert done["message"].startswith("Preview built:"), done["message"]
        text = logs(done["id"])
        assert "stage render (preview): started" in text and "stage package (preview)" in text
        view = c.get(f"{api}/production").json()
        stages = view["modes"]["preview"]["stages"]
        assert [s["stage"] for s in stages] == ["narration", "render", "captions", "composite",
                                                "package"]  # fmt: skip
        assert {s["status"] for s in stages} == {"completed"}, stages
        assert view["last_failure"] is None and view["package"]["mode"] == "preview"

        # The video and its captions by hash, verified on the bytes served.
        video = view["modes"]["preview"]["video"]
        url = f"{api}/production/video/preview?sha256={video['sha256']}"
        v = c.get(url)
        assert v.status_code == 200 and v.headers["content-type"] == "video/mp4"
        assert v.content[4:8] == b"ftyp"
        assert hashlib.sha256(v.content).hexdigest() == video["sha256"]
        part = c.get(url, headers={"Range": "bytes=0-1023"})
        assert part.status_code == 206 and len(part.content) == 1024
        old = c.get(f"{api}/production/video/preview?sha256={'0' * 64}")
        assert old.status_code == 409 and old.json()["error"]["code"] == "video_changed"
        vtt = view["modes"]["preview"]["captions"]["files"]["vtt"]
        cap = c.get(f"{api}/production/captions/preview?sha256={vtt['sha256']}")
        assert cap.status_code == 200 and cap.content.lstrip(b"\xef\xbb\xbf").startswith(b"WEBVTT")

        # The engine's QA report and metrics: no network request, no paid call.
        qa = c.get(f"{api}/production/check?mode=preview").json()
        assert qa["schema_version"] == "m7-qa-1" and qa["technical_pass"] is True, qa
        assert qa["release_ready"] is False
        metrics = c.get(f"{api}/production/metrics").json()
        latest = metrics["latest"]
        assert latest["outcome"] == "completed" and metrics["runs"] >= 2
        assert latest["providers"]["network_requests"] == 0
        assert latest["providers"]["paid_calls"] == 0
        assert "interrupted" in {h["outcome"] for h in metrics["history"]}

        # The CLI reports the same state and revision.
        cli = _cli_json("production-state", f"--project-root={root}", "--json")
        assert cli["revision"] == view["revision"]
        assert cli["modes"]["preview"]["video"]["sha256"] == video["sha256"]

        # M6 UI-B: a release is refused with the engine's own blockers (G2, G3 open on a
        # fixture project), and G4 has no candidate to review.
        rel = {"mode": "release", "expected_revision": view["revision"]}
        plan = c.post(f"{api}/production/plan", json=rel)
        assert plan.status_code == 200, plan.text
        plan = plan.json()
        assert plan["stops_at"] is not None and plan["preflight"], plan
        assert {f["severity"] for f in plan["preflight"]} == {"blocker"}
        r = c.post(f"{api}/production/build", json=rel)
        assert r.status_code == 409 and r.json()["error"]["code"] == "not_buildable", r.text
        assert r.json()["error"]["details"]["findings"]
        r = c.post(f"{api}/production/build", json={**rel, "publish": True})
        assert r.status_code == 409 and r.json()["error"]["code"] == "not_approved", r.text
        view = c.get(f"{api}/production").json()
        assert view["candidate"] is None
        assert view["final_review"]["status"] == "candidate_missing"
        assert view["modes"]["release"]["gates"]["G4 final cut"] == "candidate_missing"
        review = {"expected_revision": view["revision"], "expected_candidate": "0" * 64,
                  "decision": "reject", "reviewer": "Nguyễn Văn A"}  # fmt: skip
        r = c.post(f"{api}/production/review", json=review)
        if view["review_supported"]:  # the engine has P2 (D-129)
            assert view["final_review"]["history"]["entries"] == []
            assert r.status_code == 409 and r.json()["error"]["code"] == "candidate_missing"
            # the engine itself refuses a review without a candidate
            cli = _cli_err("production-review", f"--project-root={root}", "--reviewer=Nguyễn Văn A",
                           "--decision=reject", "--json")  # fmt: skip
            assert cli["code"] == "production_blocked"
            assert cli["details"]["findings"][0]["code"] == "candidate_missing"
        else:  # an engine before P2: no G4 from the browser
            assert r.status_code == 502 and r.json()["error"]["code"] == "engine_unsupported"


def test_archive_and_delete_with_real_engine(settings, monkeypatch, tmp_root):
    """Archive is UI only (read-only, the engine project untouched); Delete runs the engine's
    ``project-delete`` (D-135), which moves the folder to the Trash: here a test folder on the
    same volume, never the user's Trash."""
    trash = tmp_root / "trash"
    trash.mkdir()
    monkeypatch.setenv("YTAGENT_TRASH_DIR", str(trash))
    app = create_app(settings)  # the engine's environment is read now
    with Client(app) as c:
        assert c.post("/api/v1/projects", json=PROJECT).status_code == 201
        assert "project-delete" in c.get("/api/v1/system/engine").json()["capabilities"]
        root = settings.projects_root / "hcm-demo"
        before = sorted(p.name for p in root.iterdir())
        assert c.post("/api/v1/projects/hcm-demo/archive").status_code == 200
        r = c.post("/api/v1/projects/hcm-demo/draft-jobs", json={"provider": "fixture"})
        assert r.status_code == 409 and r.json()["error"]["code"] == "project_archived"
        assert sorted(p.name for p in root.iterdir()) == before
        # The engine checks the name too; a mismatch never reaches it.
        r = c.post("/api/v1/projects/hcm-demo/delete", json={"confirm_name": "other"})
        assert r.status_code == 422
        r = c.post("/api/v1/projects/hcm-demo/delete", json={"confirm_name": "hcm-demo"})
        assert r.status_code == 200, r.text
        assert not root.exists()
        assert (trash / "hcm-demo" / "input.json").is_file()
        assert (trash / "hcm-demo" / "state.json").is_file()
        assert r.json()["trashed_to"].endswith("trash/hcm-demo")
        assert c.get("/api/v1/projects/hcm-demo").status_code == 404
        # A second project of the same name goes to the Trash beside the first.
        assert c.post("/api/v1/projects", json=PROJECT).status_code == 201
        r = c.post("/api/v1/projects/hcm-demo/delete", json={"confirm_name": "hcm-demo"})
        assert r.status_code == 200, r.text
        assert r.json()["trashed_to"] != str(trash / "hcm-demo")
        assert len(list(trash.iterdir())) == 2


def test_edit_brief_with_real_engine(real_client, settings):
    """Engine D-136 ``input-edit``: the brief changes, the draft is flagged as written from an
    earlier brief until it is generated again, and a hand-edited script is never overwritten."""
    api = "/api/v1/projects/hcm-demo"
    root = settings.projects_root / "hcm-demo"
    assert real_client.post("/api/v1/projects", json=PROJECT).status_code == 201

    def draft(from_stage: str = "outline") -> dict:
        job = real_client.post(
            f"{api}/draft-jobs", json={"provider": "fixture", "from_stage": from_stage}
        ).json()["job_id"]
        return wait_for(
            lambda: (
                (j := real_client.get(f"/api/v1/jobs/{job}").json())["status"]
                in ("succeeded", "failed")
                and j
            ),
            timeout=120,
        )

    assert draft()["status"] == "succeeded"
    view = real_client.get(f"{api}/brief").json()
    assert view["supported"] is True, view
    assert view["input_changed_since_draft"] is False
    others = {p: (root / p).read_bytes() for p in ("outline.json", "script.json")}

    r = real_client.post(
        f"{api}/brief",
        json={
            "expected_revision": view["revision"],
            "idea": "Hồ Chí Minh và năm 1945",
            "guidance": None,
            "duration_seconds": 240,
        },  # fmt: skip
    )
    assert r.status_code == 200, r.text
    res = r.json()["result"]
    assert set(res["changed"]) == {"idea", "editorial_guidance", "target_duration_seconds"}
    assert res["draft_needs_regeneration"] is True
    data = json.loads((root / "input.json").read_text(encoding="utf-8"))
    assert data["idea"] == "Hồ Chí Minh và năm 1945" and data["editorial_guidance"] is None
    assert data["target_duration_seconds"] == 240 and data["language"] == "vi"
    assert {p: (root / p).read_bytes() for p in others} == others  # nothing else written
    assert r.json()["brief"]["input_changed_since_draft"] is True
    # A stale revision and the language are refused; nothing changes.
    stale = view["revision"]
    r = real_client.post(f"{api}/brief", json={"expected_revision": stale, "tone": "Calm"})
    assert r.status_code == 409 and r.json()["error"]["code"] == "revision_conflict"
    rev = real_client.get(f"{api}/brief").json()["revision"]
    r = real_client.post(f"{api}/brief", json={"expected_revision": rev, "language": "en"})
    assert r.status_code == 422

    # Generated again from the outline: the draft is from the new brief.
    assert draft()["status"] == "succeeded"
    assert real_client.get(f"{api}/brief").json()["input_changed_since_draft"] is False

    # A hand-edited script is never overwritten by a later brief change.
    d = real_client.get(f"{api}/draft/editable").json()
    sec = d["script"]["data"]["sections"][0]["outline_section_id"]
    hand = {"outline_section_id": sec, "narration": "Một câu viết tay."}
    r = real_client.post(
        f"{api}/draft/edit",
        json={"expected_revision": d["editing"]["revision"], "script": {"sections": [hand]}},
    )
    assert r.status_code == 200, r.text
    rev = real_client.get(f"{api}/brief").json()["revision"]
    r = real_client.post(f"{api}/brief", json={"expected_revision": rev, "tone": "Calm"})
    assert r.status_code == 200, r.text
    edited = (root / "script.json").read_bytes()
    assert draft("script")["status"] == "failed"
    assert (root / "script.json").read_bytes() == edited


def test_visual_kinds_with_real_engine(real_client, settings):
    """Engine D-139: the visual style is recorded at creation and given to a draft run, and a
    scene's image kind is changed through ``draft-edit`` (allowed after later work)."""
    api = "/api/v1/projects/hcm-demo"
    root = settings.projects_root / "hcm-demo"
    body = {**PROJECT, "visual_strategy": "archival"}
    assert real_client.post("/api/v1/projects", json=body).status_code == 201
    data = json.loads((root / "input.json").read_text(encoding="utf-8"))
    assert data["visual_strategy"] == "archival"
    view = real_client.get(f"{api}/brief").json()
    assert view["visual_strategy"] == "archival" and view["visual_kinds_supported"] is True
    assert "visual-strategy" in real_client.get("/api/v1/system/engine").json()["capabilities"]

    for stage, strategy in (("outline", None), ("storyboard", "mixed")):
        job = real_client.post(
            f"{api}/draft-jobs",
            json={"provider": "fixture", "from_stage": stage, "visual_strategy": strategy},
        ).json()["job_id"]
        done = wait_for(
            lambda job=job: (
                (j := real_client.get(f"/api/v1/jobs/{job}").json())["status"]
                in ("succeeded", "failed")
                and j
            ),
            timeout=120,
        )
        assert done["status"] == "succeeded", done

    d = real_client.get(f"{api}/draft/editable").json()
    assert d["visual_kinds_supported"] is True and d["scenes"], d.get("scenes")
    first = d["scenes"][0]
    kind = "document" if first["visual_kind"] == "archival" else "archival"
    others = {s["id"]: s["visual_kind"] for s in d["scenes"][1:]}
    outline = (root / "outline.json").read_bytes()
    r = real_client.post(
        f"{api}/draft/edit",
        json={
            "expected_revision": d["editing"]["revision"],
            "storyboard": {"scenes": [{"id": first["id"], "visual_kind": kind}]},
        },
    )
    assert r.status_code == 200, r.text
    assert r.json()["result"]["storyboard"]["kinds_changed"] == [first["id"]]
    after = {s["id"]: s["visual_kind"] for s in r.json()["draft"]["scenes"]}
    assert after == {**others, first["id"]: kind}
    assert (root / "outline.json").read_bytes() == outline
    # An unknown scene and a kind that allows generated images are refused.
    rev = r.json()["draft"]["editing"]["revision"]
    bad = {"id": "scene-999", "visual_kind": "chart"}
    r = real_client.post(
        f"{api}/draft/edit", json={"expected_revision": rev, "storyboard": {"scenes": [bad]}}
    )
    assert r.status_code == 422, r.text
    gen = {"id": first["id"], "visual_kind": "illustration"}
    r = real_client.post(
        f"{api}/draft/edit", json={"expected_revision": rev, "storyboard": {"scenes": [gen]}}
    )
    assert r.status_code == 422


def test_slides_with_real_engine(settings):
    """Engine D-140: the model's slide (fixture provider, offline) as a job, a person's edit
    placed for the whole scene through ``visuals-edit``, and slides placed at the beginning
    and end; the engine draws every slide and records a person's text as reviewed."""
    api = "/api/v1/projects/hcm-demo"
    root = settings.projects_root_real / "hcm-demo"
    with Client(create_app(settings)) as c:
        assert c.post("/api/v1/projects", json=PROJECT).status_code == 201
        job_id = c.post(f"{api}/draft-jobs", json={"provider": "fixture"}).json()["job_id"]
        wait_for(
            lambda: c.get(f"/api/v1/jobs/{job_id}").json()["status"] == "succeeded", timeout=60
        )
        draft = c.get(f"{api}/draft").json()
        r = c.post(
            f"{api}/draft/approve",
            json={"reviewer": "Nguyễn Văn A", "confirm": True,
                  "review_token": draft["review_token"]},
        )  # fmt: skip
        assert r.status_code == 200, r.text

        def job(resp) -> dict:
            assert resp.status_code == 202, resp.text
            jid = resp.json()["job_id"]
            return wait_for(
                lambda: (
                    (j := c.get(f"/api/v1/jobs/{jid}").json())["status"] in ("succeeded", "failed")
                    and j
                ),
                timeout=120,
            )

        view = c.get(f"{api}/visuals").json()
        assert view["editing"]["slides"] is True
        assert "visuals-slide" in c.get("/api/v1/system/engine").json()["capabilities"]
        done = job(c.post(f"{api}/visuals/plan", json={"expected_revision": view["revision"]}))
        assert done["status"] == "succeeded", done
        view = c.get(f"{api}/visuals").json()
        scene = view["plan"]["scenes"][0]["scene_id"]
        body = {"expected_revision": view["revision"], "scene_id": scene, "provider": "fixture"}
        done = job(c.post(f"{api}/visuals/slides", json=body))
        assert done["status"] == "succeeded", done
        view = c.get(f"{api}/visuals").json()
        llm = next(x for x in view["candidates"][scene] if x["source_type"] == "slide")
        assert llm["kind"] == "slide" and llm["placeholder"] is True
        assert llm["slide"]["origin"] == "llm" and llm["slide"]["bullets"]
        img = c.get(f"{api}/visuals/candidates/{llm['id']}/image", params={"sha256": llm["sha256"]})
        assert img.status_code == 200 and img.content[:8] == b"\x89PNG\r\n\x1a\n"

        def edit(*ops: dict):
            rev = c.get(f"{api}/visuals").json()["revision"]
            return c.post(
                f"{api}/visuals/edit", json={"expected_revision": rev, "operations": list(ops)}
            )

        r = edit(
            {
                "op": "slide.review",
                "candidate_id": llm["id"],
                "expected_candidate_sha256": llm["sha256"],
                "reviewer": "Lan Nguyen",
            }
        )
        assert r.status_code == 422, r.text
        assert r.json()["error"]["details"]["errors"][0]["code"] == "placeholder"
        md = "# Hồ Chí Minh năm 1911\n- Rời bến Nhà Rồng\n- Đi qua nhiều nước\n"
        r = edit({"op": "slide.set", "scene_id": scene, "markdown": md, "reviewer": "Lan Nguyen",
                  "based_on": llm["id"], "place": "whole"})  # fmt: skip
        assert r.status_code == 200, r.text
        new_id = r.json()["result"]["slides"][0]["candidate_id"]
        v = r.json()["visuals"]
        mine = next(x for x in v["candidates"][scene] if x["id"] == new_id)
        assert mine["slide"]["origin"] == "human" and mine["slide"]["author"] == "Lan Nguyen"
        assert mine["slide"]["heading"] == "Hồ Chí Minh năm 1911"
        shots = next(x["shots"] for x in v["selection"]["scenes"] if x["scene_id"] == scene)
        assert [x["candidate_id"] for x in shots] == [new_id]
        assert not any(new_id in u for u in v["report"]["unpublishable"])
        # Another slide at the end replaces the slide shown there; alone, it takes the whole
        # scene, and a duration for a slide alone is refused.
        end = "# Kết thúc\n- Hết phần một\n"
        r = edit(
            {"op": "slide.set", "scene_id": scene, "markdown": end, "reviewer": "Lan Nguyen",
             "place": "end"}
        )  # fmt: skip
        assert r.status_code == 200, r.text
        end_id = r.json()["result"]["slides"][0]["candidate_id"]
        v = r.json()["visuals"]
        shots = next(x["shots"] for x in v["selection"]["scenes"] if x["scene_id"] == scene)
        assert [x["candidate_id"] for x in shots] == [end_id], shots
        assert "duration_seconds" not in shots[0] or shots[0]["duration_seconds"] is None
        r = edit({"op": "slide.place", "candidate_id": new_id, "place": "beginning",
                  "duration_seconds": 6})  # fmt: skip
        assert r.status_code == 422, r.text
        assert r.json()["error"]["details"]["errors"][0]["code"] == "slide_placement"
        # No clearance applies to a slide.
        r = edit({"op": "clearance.bypass", "candidate_id": new_id,
                  "expected_candidate_sha256": mine["sha256"],
                  "expected_rights_fingerprint": mine["rights_fingerprint"],
                  "reviewer": "Lan Nguyen"})  # fmt: skip
        assert r.status_code == 422, r.text
        assert r.json()["error"]["details"]["errors"][0]["code"] == "not_applicable"
        assert (root / "visual-selection.json").is_file()


IMPORTED_SCRIPT = """# Thử nghiệm nhập văn bản

Luận điểm: Liệu một kịch bản viết tay có đi trọn quy trình?

## Mở đầu
Mục đích: Giới thiệu sự kiện
Cần kiểm chứng:
- Sự kiện xảy ra ngày 25/12/2026

Đêm 25/12/2026, một sự kiện **quan trọng** đã xảy ra. Đây là đoạn mở đầu của kịch bản.

Đoạn thứ hai của phần mở đầu kể thêm về bối cảnh.

## Kết luận
Tóm lại, kịch bản này do một người viết và được nhập nguyên văn.
"""


def test_draft_import_with_real_engine(real_client, settings):
    """Engine D-141 ``draft-import``: an invalid text is refused with its line, a script is
    imported word for word and the storyboard step (fixture) keeps it; notes are recorded and
    never regenerate a person's script; replacing a draft needs confirmation."""
    api = "/api/v1/projects/hcm-demo"
    root = settings.projects_root / "hcm-demo"
    assert real_client.post("/api/v1/projects", json=PROJECT).status_code == 201
    view = real_client.get(f"{api}/draft/import").json()
    assert view["supported"] is True and view["can_import"] is True, view
    assert view["draft_exists"] is False and view["script_blocked"] is None
    template = real_client.get("/api/v1/draft-import/template").json()["markdown"]
    assert template.startswith("# ")

    # Refused with the line, nothing written.
    bad = "# T\n\n## A\nXem [liên kết](http://example.com)\n\n## B\nhai\n"
    r = real_client.post(
        f"{api}/draft/import/preview", json={"expected_revision": view["revision"], "markdown": bad}
    )
    assert r.status_code == 422, r.text
    errors = r.json()["error"]["details"]["errors"]
    assert {"line": 4, "code": "link"}.items() <= errors[0].items()
    assert not (root / "outline.json").exists()

    # A dry run, then the import with the storyboard step as a fixture job.
    r = real_client.post(
        f"{api}/draft/import/preview",
        json={"expected_revision": view["revision"], "markdown": IMPORTED_SCRIPT},
    )
    assert r.status_code == 200, r.text
    pre = r.json()["result"]
    assert pre["status"] == "would_publish" and pre["claims"] == 1
    assert [s["heading"] for s in pre["sections"]] == ["Mở đầu", "Kết luận"]
    assert pre["duration"]["verdict"] == "out_of_range"  # a short text for a 180 s target
    assert not (root / "outline.json").exists()
    r = real_client.post(
        f"{api}/draft/import",
        json={
            "expected_revision": view["revision"],
            "markdown": IMPORTED_SCRIPT,
            "follow_up": {"provider": "fixture"},
        },
    )
    assert r.status_code == 200, r.text
    out = r.json()
    assert out["result"]["status"] == "published" and out["follow_up_error"] is None
    assert out["follow_up"]["from_stage"] == "storyboard"
    job = wait_for(
        lambda: (
            (j := real_client.get(f"/api/v1/jobs/{out['follow_up']['job_id']}").json())["status"]
            in ("succeeded", "failed")
            and j
        ),
        timeout=120,
    )
    assert job["status"] == "succeeded", job
    script = json.loads((root / "script.json").read_text(encoding="utf-8"))
    assert script["generated_by"] == "human:draft-import"
    narration = script["sections"][0]["narration"]
    assert narration.startswith("Đêm 25/12/2026, một sự kiện quan trọng đã xảy ra.")
    outline = json.loads((root / "outline.json").read_text(encoding="utf-8"))
    assert outline["sections"][0]["claims_to_investigate"] == ["Sự kiện xảy ra ngày 25/12/2026"]
    draft = real_client.get(f"{api}/draft").json()
    assert draft["draft_check"]["ok"] is True, draft["draft_check"]
    sb = json.loads((root / "storyboard.draft.json").read_text(encoding="utf-8"))
    assert all(sc["narration"] in narration or sc["outline_section_id"] != "sec-01"
               for sc in sb["scenes"])  # fmt: skip

    # Replacing it needs confirmation; notes never regenerate a person's script here.
    view = real_client.get(f"{api}/draft/import").json()
    assert view["draft_exists"] is True and set(view["edited"]) >= {"outline.json", "script.json"}
    r = real_client.post(
        f"{api}/draft/import",
        json={"expected_revision": view["revision"], "markdown": IMPORTED_SCRIPT},
    )
    assert r.status_code == 409 and r.json()["error"]["code"] == "confirm_required"
    before = (root / "script.json").read_bytes()
    r = real_client.post(
        f"{api}/draft/import",
        json={
            "expected_revision": view["revision"],
            "mode": "notes",
            "markdown": "Ghi chú của tác giả: nguồn A, nguồn B.",
            "follow_up": {"provider": "fixture"},
        },
    )
    assert r.status_code == 200, r.text
    out = r.json()
    assert out["follow_up"] is None and out["follow_up_error"]["code"] == "edits_protected"
    assert (root / "source-notes.md").read_text(encoding="utf-8").startswith("Ghi chú")
    assert (root / "script.json").read_bytes() == before
    assert out["import"]["source_notes"]["state"] == "ok"

    assert {"outline.json", "script.json"} <= set(out["follow_up_error"]["files"])

    # The same project works from the original CLI.
    res = _cli("draft-check", f"--project-root={root}", "--json")
    assert json.loads(res.stdout)["source_notes"]["state"] == "ok"

    # Confirmed (owner decision 2026-12-31): the model writes the draft from the notes over
    # the person's script, through draft --from-stage outline --replace-edits.
    rev = real_client.get(f"{api}/draft/import").json()["revision"]
    r = real_client.post(
        f"{api}/draft/regenerate-from-notes",
        json={"expected_revision": rev, "provider": "fixture"},
    )
    assert r.status_code == 409 and r.json()["error"]["code"] == "edits_protected"
    assert (root / "script.json").read_bytes() == before
    r = real_client.post(
        f"{api}/draft/regenerate-from-notes",
        json={"expected_revision": rev, "provider": "fixture", "confirm_replace_edits": True},
    )
    assert r.status_code == 200, r.text
    assert "script.json" in r.json()["replaced_edits"]
    job = wait_for(
        lambda: (
            (j := real_client.get(f"/api/v1/jobs/{r.json()['job_id']}").json())["status"]
            in ("succeeded", "failed")
            and j
        ),
        timeout=120,
    )
    assert job["status"] == "succeeded", job
    script = json.loads((root / "script.json").read_text(encoding="utf-8"))
    assert script["generated_by"].startswith("fixture:")
    assert real_client.get(f"{api}/draft").json()["draft_check"]["ok"] is True
