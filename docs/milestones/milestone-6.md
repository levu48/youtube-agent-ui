# Milestone 6 — Production studio: render, captions, metrics, video preview and final review (G4)

**Status: specification (UI-0), drafted 2026-12-20; all nine owner decisions approved by the owner on 2026-12-20, as proposed.** P1 is merged: engine PR #21 (D-127), merge commit `ba810bf`, after seven independent review rounds. `ENGINE_REF` pins `bf795b5`, the engine's `main` with P1 (and D-128); its contract is recorded in `docs/engine-compatibility.md`. UI-A (the preview studio) is implemented on branch `feat/m6-ui-a-production-studio` (draft PR #35, not merged); see "UI-A as implemented". P2 (the G4 contract) is engine draft PR #23 (D-129, not merged). UI-B (the release studio) is implemented on branch `feat/m6-ui-b-release`, stacked on UI-A, against the P2 head `9ef2221`; see "UI-B as implemented". Next: review and merge #35, #23 and UI-B, bump `ENGINE_REF` to the P2 merge, then UI-C.
- The baseline below was surveyed read-only at the pinned engine `9adbd1d` (`ENGINE_REF`). The CLI was run offline in a throwaway folder with fixture providers: a preview build through `package`, `production-status`, `production-check` and `production-metrics`, the G4 refusals, a release refusal, interruption by SIGINT and SIGTERM, and a busy run lease.
- The full release path with G4 was exercised only through the engine's test helpers (an in-process test voice), because no CLI fixture provider can reach it (see "Gaps", last row).
- Numbering: UI M6 covers the engine's Milestone 6 (render, captions, composite, package and G4; `docs/milestone-6-end-to-end-mvp.md`) and the run metrics and chapters of its Milestone 7 (`docs/milestone-7-long-form-scale.md`).

**Goal:** a reviewer can take a project from narration to a final local video package in the browser, with the engine as the only authority:
- build a watermarked **preview** video at any time after G1, and watch it with its captions;
- see each production stage as the engine reports it, with its live log, and stop a build;
- read the engine's QA report: duration against the target, caption timing, blockers, warnings and the human checklist;
- read the engine's run metrics: stage times, cache reuse, resources and cost (always $0 here);
- build the **release candidate** once G1–G3 and the voice clearance allow it, watch exactly that video, and record the final human review (**G4**) bound to it;
- publish the approved candidate as the final package in `output/`, and see the engine confirm it is release ready.

"Publish" in this milestone means the engine writing its local package. Nothing is uploaded anywhere.

## Existing baseline (engine `9adbd1d`, verified read-only)

| Area | What exists | Where |
|---|---|---|
| `resume` | The project orchestrator. `--through {intake,draft,research,visuals,reconcile,narration,render,captions,composite,package}` and `--mode {preview,release}` (required past `reconcile`). Provider flags for every upstream stage (draft, search, images, TTS, all `none` by default), TTS settings, `--preset`, `--crf`, `--render-workers 1–4`, `--ffmpeg-threads`, `--max-work-disk-gb`, `--chapters`. With `--tts-provider` omitted it uses `narration-settings.json` (M5). **No** `--json`, `--expect-revision` or `--dry-run`: text lines per stage on stdout | `cli.py`, `production/orchestrator.py` |
| Preview mode | Narrates and renders a private adapter storyboard from the approved draft (`render/production/preview/`). Scenes without applied, rights-verified images get a "PREVIEW PLACEHOLDER" still. Does **not** wait for G2 or G3, and accepts G1 `stale_after_apply`. The video always carries the watermark "BẢN NHÁP — CHƯA KIỂM CHỨNG / KHÔNG ĐƯỢC XUẤT BẢN" | `orchestrator.py`, `production/preview.py`, `models.py` |
| Release mode | `reconcile` (draft-export, release narration of `storyboard.json`), then render. Preflight before any synthesis needs: G1 `approved`, G2 and G3 passed, `storyboard.json` equal to the export, a cleared voice (`gates.voice`), no fixture text or voice, and the duration within the engine's tolerance of the target | `orchestrator.py` (`release_findings`), `gates.py` |
| Media stages | `narration` → `render` (base video) → `captions` → `composite` (overlays; frame count verified) → `package`. Each stage records `input_fingerprint` and `output_hashes`; reuse needs both | `orchestrator.py`, `models.py` |
| Video | H.264 yuv420p 1920×1080 30 fps, AAC 48 kHz stereo 192k, CRF 20 `medium` (ffprobe on the survey output). About 6 MB a minute | `models.py` |
| Captions | SRT only, UTF-8 NFC, one track in the narration language, never burned in. `captions-report.json` records the timing method: `narration_segment_aligned` (from M5's pause segments) or `approximate_scene_weighted`. No WebVTT anywhere | `production/captions.py` |
| Package | `output/{preview.mp4 \| video.mp4}`, `captions.srt`, `credits.md`, `report.json` (QA `m7-qa-1`), `report.md`, `package.json` (`m6-package-1`), and optional `chapters.{json,txt}`. Published as one journalled generation; a crash leaves the previous package. **Preview and release share `output/`**: the report, captions, credits and `package.json` belong to whichever mode was published last (`package.json.mode`) | `orchestrator.py`, D-89 |
| Candidate (release) | `render/production/release/final-candidate.mp4` and `candidate-manifest.json` (`m6-candidate-1`): the video, every file and every approval it binds, content-addressed | `models.py`, D-97 |
| G4 | `production-review --reviewer N --decision approve\|reject [--comment]` writes `production-review.json` (`m6-final-review-1`): decision, reviewer, time, comment, the candidate manifest and video SHA-256, a fixed 7-item checklist. Bound to **whichever candidate exists when it runs**. Approve is refused while any objective release gate fails. Each call overwrites the file: **no history**. Text output only; `--json` is rejected | `cli.py`, `orchestrator.py` |
| Publication after G4 | A **second** `resume --mode release --through package` with the same TTS settings re-checks everything and publishes `output/video.mp4`. Approving does not change `state.json` | D-97, D-102 |
| `production-status --json` | `{project_id, stages[{stage, mode, status, detail, next_action}]}`. Read-only, no lock | `cli.py` |
| `production-check --mode M --json` | The QA report: `technical_pass`, `release_ready`, target and measured duration, caption timing method, `blockers`, `warnings`, `info` (findings `{severity, stage, code, artifact, detail, next_action}`), `deliverables {path: sha256}`, duration and coverage views, the human checklist. Exit 16 with blockers. Read-only, no lock | `cli.py`, `orchestrator.py` |
| `production-metrics [--run ID] --json` | `{runs, latest, history}`; a run (`m7-metrics-1`) has outcome, wall and active seconds, per-stage times and reuse, scene cache hits, TTS counts, resources, providers (`network_requests`, `paid_calls`, cost) and environment. Written only when a run ends | `production/metrics.py` |
| Locks | The run lease `render/production/run.lock` (0 s try-lock, exit 9 when busy) for `resume`, `production-review`, `narrate` and `narration-settings`; then the draft lock, then the TTS lock. Read-only commands take none | `production/state.py`, D-98 |
| Progress | INFO log lines on stderr only: per scene synthesised, "rendering scene", "reusing cached clip", "concatenating". Nothing for captions, composite or package. No percentages | `renderer.py`, `narration.py` |
| Interruption | SIGINT: `KeyboardInterrupt`, exit 130, metrics `interrupted`, but `state.json` keeps the stage `running`. SIGTERM: no handler; nothing recorded, and FFmpeg children not in the signalled group are orphaned. The next `resume` recovers | `orchestrator.py` (no `signal` use in `src/`) |
| Exit codes | 0 (including "stopped at an upstream checkpoint"), 2 invalid input, 3 media, 4 ffmpeg, 9 concurrency, 16 release target or check blocked, 130 interrupted. No JSON error envelope on any production command | `errors.py`, `cli.py` |
| Standalone `render` | The M1 renderer: arbitrary `--storyboard`, `--output` (default `output/video.mp4`), `--assets`, `--work-dir`, `--force`. **No gate, no lock.** The survey wrote `output/video.mp4` with it, with no G4. The UI must never call it | `cli.py` |
| Network and cost | Media stages and every `production-*` command are offline. Network or paid providers need `--allow-network` / `--allow-paid` and are only for upstream stages | `cli.py` |

## Gaps for a browser studio

| Need | Today |
|---|---|
| One read-only snapshot of production: per mode, per stage status, whether it is current, error, blockers, detail; the package (mode, outputs with full SHA-256); the candidate (manifest and video SHA-256); G4 with its status and history; gates G1–G4 and voice; captions summary; a pending package journal; whether a run holds the lease; a revision token | **missing** (`production-status` has stage rows only, no digests, no gate map, no revision) |
| `--json` results and an error envelope with stable codes on `resume` and `production-review` | **missing** (text; `error:` on stderr) |
| `--expect-revision` on `resume` and `production-review` | **missing** |
| G4 bound to the video the reviewer watched (an expected candidate digest) | **missing** (binds to whatever exists at call time) |
| G4 history and its place in the revision | **missing** (overwritten) |
| A dry run of a build: the stages that would run and why, and the release preflight blockers, before anything is written | **missing** |
| Machine-readable progress per stage and per scene | **partial** (stderr INFO lines, nothing after render) |
| A truthful state after a stop: `interrupted`, not `running`; downstream stages not `completed` when their inputs changed | **missing** (SIGINT leaves `running`; status checks output bytes only) |
| SIGTERM handled like SIGINT | **missing** (the UI signals SIGINT first, to the whole group, so this matters only after the grace period) |
| `production-check --json` with its gate map, and preview warnings equal to `output/report.json` | **partial** (`gates` is always `{}`; preview warnings differ) |
| Browser-playable captions (WebVTT) | **missing** (SRT only) |
| An offline path to a releasable candidate for real-engine CI | **missing** (the fixture voice and fixture drafts are permanent release blockers) |

## Owner decisions (approved 2026-12-20, as proposed)
1. **What builds video.** **Approved:** only `resume --through package --mode preview|release`, never standalone `render`, never a partial `--through`. The UI passes no provider flags, so upstream stages only check (no draft, search or image provider runs), and narration uses `narration-settings.json` (M5). *Alternative:* expose `--through render|captions|composite` for faster iteration; rejected for now, because a package is what the reviewer watches and the shared `output/` folder makes partial states confusing.
2. **Render settings.** **Approved:** the engine's defaults (`medium`, CRF 20, 1 worker); `--render-workers` and `--max-work-disk-gb` are backend configuration (`YTA_RENDER_WORKERS`, `YTA_MAX_WORK_DISK_GB`), never request fields. `--chapters` is a per-build checkbox (decision 8). *Alternative:* preset and CRF in the browser; rejected, because they change every cache key and the video the reviewer approved.
3. **Preview any time after G1.** **Approved:** a preview build is offered whenever G1 is approved (or `stale_after_apply`), whatever G2, G3 and the voice say, and is labelled "Preview: watermarked, placeholders for unapproved images, never publishable". *Alternative:* require G2 and G3 first; rejected, because the engine deliberately allows it (D-91) and it is the reviewer's main check of pacing.
4. **G4 is bound to the watched candidate.** **Approved:** an engine prerequisite (P2): `production-review --json --expect-revision R --expect-candidate <manifest sha256>`, refused with `candidate_changed` if the candidate is not that one; a hash-chained history of every decision (as for voice clearance, D-126), part of the revision. The UI shows the reviewer the candidate video served by that hash, the engine's checklist, and requires every item to be confirmed. *Alternative:* call today's command after a fresh state read; rejected, because a build finishing between the read and the call would be approved unseen.
5. **Publishing after G4 is a separate, explicit action.** **Approved:** **Publish final package…** runs the second `resume --mode release --through package` as a job, offered only while the engine reports G4 approved for the current candidate. *Clarified in UI-B review rounds 2–3 (accepted by the owner on 2026-12-22):* offered while the decision the engine will act on (a pending one included) is an approval, of the current candidate or of one a rebuild would reproduce; once an approval is recorded, every release build goes through it, since a rebuild of the same inputs reproduces the approved candidate and the engine publishes it. It is never started automatically after approval. *Alternative:* publish in the same request as approval; rejected, because publication can still fail (disk, changed inputs) and its outcome must be a job with logs.
6. **Captions in the browser.** **Approved:** the engine writes `captions.vtt` beside `captions.srt` (P1), with the same cues; the UI serves it by hash for the video's `<track>` and lists the cues as a transcript. *Alternative:* the backend converts the verified SRT bytes to WebVTT in memory; smaller, but it is a UI-side transform of an engine artifact, which this project avoids.
7. **Progress and stopping.** **Approved:** the job's live log shows the engine's progress lines (P1), one per stage start and end and per scene rendered or reused, with no percentage. **Stop** sends SIGINT to the process group, as for every job; the engine records the run as `interrupted` (P1). *Alternative:* no stop for builds; rejected, because a long-form render can take many minutes.
8. **Chapters.** **Approved:** a checkbox on each build (`--chapters`), off by default, with the engine's chapter warnings shown in the QA report. In release, chapters are part of the candidate, so changing it makes G4 stale; the dialog says so. *Alternative:* leave chapters to the CLI.
9. **How the release path is tested.** **Approved:** real-engine CI covers the preview build, playback by hash, the QA report, metrics, a release refusal with the engine's blockers, a G4 refusal with no candidate, and a stopped build. The full release path (candidate, G4 reject and approve, publish, "release ready") is covered against the fake engine in CI and recorded by hand once per release candidate in `docs/m6-verification.md`, with Ollama, the research and visuals approvals, Piper and a real voice clearance. *Alternative:* an engine test-only release profile reachable from the CLI; rejected, because a release path that accepts placeholder content is the wrong thing to ship, even behind a flag.

## Critical dependency — engine prerequisites
### P1 — production CLI contract (reports and stopping; no gate or policy change)
- **`production-state --json`:** one consistent, read-only snapshot, with no lock, recovery or write, read and retried like `narration-state` (D-125). It reports:
  - per mode (`preview`, `release`), per media stage: `status` (including `running` only while the lease holder is alive, and `interrupted`), whether it is current against its input fingerprint, `error_code`, `blockers`, `next_action`, and the stage `detail` the orchestrator already records (render scenes and frames, black and silent segments);
  - the published package: `mode`, `built_at`, `outputs {path: sha256}` with sizes, `qa` (`technical_pass`, `release_ready`, blockers), and whether its files are intact;
  - the release candidate: full manifest and video SHA-256, the files it binds, and whether it is still current;
  - G4: the engine's status (`candidate_missing`, `needs_final_review`, `approved`, `rejected`, `stale`, `invalid`, `changed`), the recorded review, and the history (P2);
  - the gate map G1–G4 and voice, as `output/report.json` gives it;
  - the captions report summary (timing method, cue count, coverage, problems) and caption files with SHA-256;
  - whether a run holds the lease (without taking it), and a pending package journal (`recovery_required`);
  - a `revision` over every input above.
- **`resume --json --expect-revision R [--dry-run]`:** the JSON result (stages run, reused, stopped at, findings, deliverables actually written) or the error envelope, with stable codes:
  - `revision_mismatch`, `concurrency` (lease busy), `recovery_required`;
  - `release_blocked` (with the findings), `needs_final_review`, `final_review_rejected`, `candidate_changed`;
  - `ffmpeg_missing`, `provider_unavailable`, `voice_not_installed`, `disk_budget`, `media_failed`, `interrupted`, `invalid_input`.
  - `--dry-run` lists, per stage, whether it would run or be reused and why, and the release preflight findings, and writes nothing.
- **Progress:** one line per stage start and end, and per scene rendered, reused or synthesised, on a `youtube_agent.production.progress` logger, including captions, composite and package.
- **Truthful stop:** `state.json` records `interrupted` (not `running`) after SIGINT; SIGTERM is handled like SIGINT; `production-status` and `production-state` report a downstream stage as stale when its inputs changed, not `completed` because its bytes exist.
- **`production-check --json`** fills `gates`, and its preview warnings match `output/report.json`.
- **`captions.vtt`** (decision 6), published in the package with the SRT and bound like it.

### P2 — G4 contract (decision 4)
- **`production-review --json --expect-revision R --expect-candidate SHA --reviewer N --decision approve|reject [--comment C] [--confirm-checklist]`:** refused with `candidate_changed` when the candidate manifest is not `SHA`, with `release_blocked` (and the findings) when approving against a failed gate, and with `revision_mismatch`. The reviewer must be a real name, as today.
- **History:** `production-review-history.json`, hash-chained, every decision kept (approve, reject), part of the revision; `production-review.json` stays the current decision, so `production-check` and the package are unchanged.
- **After a decision,** `production-state` reports the G4 status at once (today `production-status` keeps "no final human review" until the next `resume`).

Not requested: changing standalone `render`. The UI never calls it. Its unguarded default output (`output/video.mp4`) is reported to the engine as a hazard for CLI users, outside this milestone.

## Delivery plan (independently reviewable PRs; none merged automatically)
| PR | Repository | Depends on | Content |
|---|---|---|---|
| UI-0 | UI | none | this specification and the roadmap update |
| P1 (**merged**, engine PR #21, `ba810bf`) | engine | UI-0 approved | the production CLI contract above, with engine tests |
| UI-A | UI | P1 | the production studio, preview only: `production-state`; **Build preview…** with the dry-run plan; the build as a job with progress, stop and live logs; the preview video and captions served by hash; the QA report; metrics; the recovery banner; `ENGINE_REF` bump |
| P2 | engine | P1 | the G4 contract and its history |
| UI-B | UI | P2 | **Build release candidate…** with the engine's preflight blockers; the candidate player; the G4 review dialog bound to the candidate hash, with the checklist and history; **Publish final package…**; "release ready" from `production-check`; the real-engine tests |
| UI-C | UI | UI-B | the manual verification record (`docs/m6-verification.md`): a full release with real providers, and the manual accessibility pass |

## UI design (summary; details in UI-A and UI-B)
- **Route:** `/projects/[projectId]/production`. The sidebar's **Production** entry becomes live. The project page's next step leads here once narration is published.
- **Layout:**
  - **Gates:** G1, G2, G3, voice and G4, each with the engine's status and a link to the studio that changes it.
  - **Preview:** **Build preview…**, the stage list for the preview mode, the watermarked video with its captions, and the QA findings for that build.
  - **Release:** the engine's preflight blockers, or **Build release candidate…**; then the candidate video, **Review the final cut…** (G4), the G4 history, and **Publish final package…** once approved.
  - **Package:** what `output/` currently holds, which mode it belongs to, its files with SHA-256, and "Release ready" or "Not release ready" as `production-check` says.
  - **Metrics:** the last run and the history, as the engine records them (wall time per stage, reused or not, scenes rendered and cached, `network_requests` and cost, which are 0 here).
- **States are displayed, not derived.** Stage states, gate states, the QA verdict, caption timing, durations and metrics are the engine's, in fixed wording. No percentage, no estimated time remaining.
- **One build at a time.** Build actions are disabled while any job runs on the project or the engine reports the lease held; the engine's `concurrency` refusal is shown if one starts elsewhere.
- **Video** is served by mode and expected SHA-256 from a record in a snapshot verified current, as M4 serves images and M5 serves audio:
  - read with `O_NOFOLLOW`, size-capped (configurable, default 4 GiB), hashed once per unchanged file (device, inode, size, mtime), an ISO base media `ftyp` check, then served;
  - range requests answered in chunks of at most 1 MiB from the verified descriptor; immutable cache headers; `video_changed` for an outdated hash.
  - Captions are served the same way (`captions_changed`), as `text/vtt`.
- **The G4 dialog** shows the candidate's hashes (first 12 characters, full on request), the engine's checklist (all must be confirmed), the reviewer's name, a comment, and **Approve** or **Reject**. It is bound to the candidate and revision at opening and locks if either changes. It states that approving does not publish.
- **Accessibility:** WCAG 2.2 AA, as in M5. The video has captions and a text transcript of the cues. Every media control has a text label. No autoplay. Stage and gate states are never conveyed by colour alone. Progress is announced politely, not per scene.

## API (sketch; finalised in UI-A and UI-B)
| Method and path | Engine command |
|---|---|
| `GET /projects/{id}/production` | `production-state --json` |
| `GET /projects/{id}/production/check?mode=M` | `production-check --mode M --json` |
| `GET /projects/{id}/production/metrics[?run=ID]` | `production-metrics [--run ID] --json` |
| `GET /projects/{id}/production/video/{mode}?sha256=H` | read, verified (`output/preview.mp4`, the candidate, or `output/video.mp4`) |
| `GET /projects/{id}/production/captions/{mode}?sha256=H` | read, verified (`captions.vtt`) |
| `POST /projects/{id}/production/plan` | `resume --through package --mode M --dry-run --expect-revision --json [--chapters]` |
| `POST /projects/{id}/production/build` | `resume --through package --mode M --expect-revision --json [--chapters]`, as a job (preview, candidate or publish) |
| `POST /projects/{id}/production/review` | `production-review --expect-candidate --expect-revision --json …` (P2) |

Every write holds the project, needs CSRF and origin, carries `expected_revision`, and is refused first by the backend while recovery is pending, as in M4 and M5. A lost answer to a review is an unknown outcome, and the page reads the state again (as in M5 UI-B).

## Security
- **Argv:** allowlisted only.
  - Never standalone `render`. On `resume`, only `--project-root` (from the project), `--through package`, `--mode`, `--chapters`, `--json`, `--expect-revision`, `--dry-run`, and `--render-workers` / `--max-work-disk-gb` from backend configuration.
  - Never a provider flag, `--allow-network`, `--allow-paid`, `--voices-dir`, `--preset`, `--crf`, `--ffmpeg-threads`, `--output`, `--work-dir`, `--force`, `--replace-output` or `--replace-modified` from the browser.
  - `production-review`: the reviewer, decision and comment as single argv items, length-capped; the candidate hash validated as 64 hex characters.
- **Network and cost:** none. A build never runs a network or paid provider; the metrics' `network_requests` and `paid_calls` are shown, and a non-zero value is shown as an error.
- **Untrusted content:** caption text, finding text, reviewer names and engine messages are rendered as text. Video and captions are served only as verified bytes, never by path.
- **Disk:** the engine's disk budget applies. Every package generation keeps a full copy of the video (engine D-106 defers pruning); the studio shows the engine's disk findings and does not delete anything.

## Tests (summary)
- **Backend:**
  - argv builders and every excluded flag; `render` never callable;
  - the snapshot freshness check; the video and captions endpoints (outdated hash, symlink, size, `ftyp`, range, a large file hashed once);
  - every error code; recovery refusals; one build at a time;
  - the fake engine extended with P1 and P2, including the full release path.
- **Frontend:**
  - every stage and gate state; the dry-run plan; progress lines without percentages; stop;
  - the video and captions controls with labels and no autoplay; the transcript;
  - the QA report and metrics;
  - the G4 dialog bound to the candidate (UI-B), and an unknown outcome on a lost answer.
- **E2E (fake and real engine):** the preview journey, and on the fake engine the release journey, with axe at 1440, 768 and 375 px and at 200% zoom, the G4 dialog included at every width.
- **Real-engine integration (fixture providers, offline):** build a preview after G1, play it and its captions by hash, read the QA report and metrics, see the CLI report the same state; stop a build and see `interrupted`; ask for a release and see the engine's blockers; ask for G4 and see `candidate_missing`.
- **Not in CI:** the full release with real providers and the manual accessibility pass, recorded in `docs/m6-verification.md` (decision 9).

## Non-goals
- Uploading or publishing anywhere outside the project folder. YouTube metadata, thumbnails, scheduling.
- Editing video, captions or overlays in the browser. Crossfades and local caption alignment (deferred in the engine, D-111).
- Render presets and quality settings in the browser. Pruning old package generations.
- Running upstream providers (draft, research, images, TTS) from the production studio; each has its own studio.
- Changing the engine's release rules, its duration tolerance or its checklist.

## UI-A as implemented (against `bf795b5`)
- **Route** `/projects/[projectId]/production`. The sidebar's **Production** entry is live inside a project (disabled elsewhere), and the project page links to it.
- **Layout:**
  - the recovery banner (pending publication: every build disabled, the CLI command to recover);
  - a lease banner when another engine command holds the project (`run`), unless it is the build started here;
  - the job card (the backend's active job first, else the build started here, kept for its outcome and logs); the engine's `last_failure` ("narration: interrupted") with a note that the next build continues;
  - **Gates:** each gate's string as the engine words it, with an icon and text (never colour alone), linked to the studio that changes it (G4 has none yet);
  - **Build preview…**, disabled with its reason during recovery, while a job runs, while another run holds the lease, or without G1 (`approved` or `stale_after_apply`);
  - **Preview video:** the engine's composite and captions stage statuses next to it; the captions are paired with the video only when render, captions and composite are all `completed` and both were made after render finished (the composite started, and the captions finished, at or after it), so both come from the same render (otherwise either file may be from an earlier build, and the page says so and points to the engine's build plan); a line when the video cannot be loaded; the watermarked video by hash, `preload="metadata"`, no autoplay, the browser's labelled controls, a WebVTT captions track (on by default, `srclang` from the project language), the engine's caption timing method and note, and a **Transcript** (the cues as text, never markup, in a focusable scrolling list). A video the engine reports as changed is not played;
  - **Preview stages:** stage, status, the engine's `why` and error code, and when it finished;
  - **Preview QA report** (`production-check --mode preview`): technical checks, release ready (never, for a preview), measured duration against the target and the accepted range, caption timing, and the blockers, warnings and information as findings with the engine's next action;
  - **Package (output/):** its mode, notice, build time, and each file with size, SHA-256 (12 characters, full on hover) and whether it is intact;
  - **Run metrics:** the last run (outcome, wall time, scenes rendered and cached, narration synthesised and cached, network requests, paid calls and estimated cost), its per-stage wall times and reuse, and earlier runs. A non-zero network request or paid call is shown as an error.
- **Build preview…** opens the engine's dry run: each media stage with its action (run, reuse, decided after an earlier stage, …) and reasons, the preflight findings, `stops_at`, the voice, and a **chapter markers** box (re-planned when changed). **Build preview** is disabled while the plan is loading, failed, stops, has a blocker, or uses a fixture voice this app does not allow. Confirming builds under the plan's revision.
- **Progress** is the engine's stderr lines in the job log ("stage render (preview): started", "narration (preview): scene 1/6 …: generated (29.5s)"). No percentage, no estimate.
- **Stop** uses the job card's confirmation ("the engine records the stage as interrupted; the next build continues, reusing every stage still current"). Verified on the real engine: the stopped build's narration stage is `interrupted`, `last_failure` is "narration: interrupted", the metrics record an `interrupted` run, and the next build completes.
- **Backend:** see `docs/api-contract.md`, "Milestone 6, UI-A". The kept snapshot authorises media reads only; plan and build always re-read the state, then the engine's dry run.
- **Also changed:** the app's sticky header is now opaque. At 95% opacity, a primary button scrolled beneath it lowered its text contrast below 4.5:1 (found by axe on this page at 768 px).
- **Tests:**
  - backend: 27 API tests on the fake engine (`tests/fake_production.py`, mirroring P1's shapes as captured from `bf795b5`): argv and every excluded flag, `render` never allowlisted, reads, refusals, build, already current, chapters and limits, failure, stop and `interrupted`, one build at a time, video and captions by hash (range, 416, outdated, changed, symlinked);
  - real engine (offline, fixture voice): `test_production_preview_with_real_engine`, the stop included;
  - frontend: stage and gate states in words, the player (hash URLs, captions track, no autoplay), the QA report, metrics with a non-zero network count as an error, the dry-run dialog and chapters, a plan that stops, every disabled reason, the lease and last failure, the transcript parser, the sidebar;
  - E2E: the preview journey on the fake and the real engine; axe on the studio (transcript open) and the dialog at 1440, 768 and 375 px and at 200% zoom.
- **Review round 1** (REQUEST CHANGES, no P1): exit 143 is `interrupted`; every engine gate value has an explicit tone; an unknown cost is "unknown", not $0.00; video and captions are paired only when composite and captions are both completed (round 2: and the composite started after the captions finished, since a CLI `resume --through captions` leaves both completed across builds); a failed video load is shown; video and captions tests for the size cap, the head checks and hashing once; the kept snapshot is not kept if a record changed during the engine run, and no longer hashes the package outputs; the build message reads the engine's `status`; a long exit-16 refusal keeps its code; `run.command` is redacted; the dialog refuses on any preflight finding, as the backend does; the chapters choice survives a revision conflict; the transcript fetch is abortable and shows the backend's message; caption entities are decoded; the fake engine's dry run and stage judgements match the real engine's.
- **Review round 2** (REQUEST CHANGES, one P2): the pairing rule above; a voice whose rights are `rejected` and the G4 codes `final_review_rejected` and `final_review_invalid` are shown as errors; one source for the video size cap; an HTTP test of the captions cap; the fake engine marks a stage after one never run `stale`, and reproduces a CLI `--through captions` build.
- **Review round 3** (REQUEST CHANGES, one P2): a reused composite keeps its old times, so captions rebuilt after it were withheld for good, with advice that could not help. The rule now compares captions and composite with the render they came from (the composite's `started_at` and the captions' `finished_at`, since the engine records no `started_at` for captions), and the note points to the engine's build plan. A voice whose rights are `not_applicable` is shown as an error, as the engine blocks it. The fake engine's CLI `--through captions` re-runs render and stops before composite, and a new mode rebuilds captions with a reused composite (a genuine pair).
- **Left for UI-B:** release mode (preflight blockers, the candidate, G4, publishing the final package), "release ready" for a release, and the G4 history.

## UI-B as implemented (against P2 at `9ef2221`; still works on `bf795b5`)
- **Release section** (below the preview's QA report):
  - G4's status in words (`final_review.status`: "Needs the final review", "Rejected", "Review is for another candidate", …) with the engine's findings and next action;
  - **Build release candidate…**, **Review the final cut…** and **Publish final package…**, each disabled with its reason (recovery, a job running, another run holding the lease; no candidate, a candidate whose files changed, an engine without P2; publish only while the engine reports G4 `approved`);
  - the **release candidate**: its manifest and video hashes (12 characters, full on request), the candidate video by hash with its captions and transcript (the candidate manifest binds the captions to the video, so UI-A's pairing rule is not needed), the current decision (and whether it is for this candidate), and the **final-review history** (newest first; a damaged history, a pending decision and a file changed outside the tool are shown as the engine reports them);
  - the release stages and the **release QA report** (`production-check --mode release`: "Release ready" or "Not release ready", the blockers with the engine's next action).
- **Gates:** G4 now shows the release map's value (the preview map says "not applicable (preview)"), linked to the release section.
- **Package (output/)** shows "Release ready" / "Not release ready" as the engine recorded it, the final reviewer and the candidate.
- **Build release candidate…** opens the engine's dry run for the release (reconcile first, then the media stages; the preflight blockers G1–G3 and voice as the engine words them) with a chapter-markers box ("part of the candidate: changing it needs a new final review"). A plan that could publish the approved candidate is refused there ("use Publish final package…"): once an approval is recorded, any release build that reproduces the approved candidate publishes it (review round 2). The job stops at the package stage for G4 (exit 16), and the job card says so in the engine's terms ("Release candidate built: it needs the final review (G4) before it can be published").
- **Review the final cut… (G4 dialog):** bound to the candidate and the revision as they were when it opened; if either changes, it locks and says why. It shows the hashes, the engine's checklist (every item must be ticked to approve; a rejection needs none), the reviewer's name, a comment, **Approve** and **Reject**, and states that approving does not publish. A lost answer (`engine_timeout`) is an unknown outcome: the page reads the state again and asks the reviewer to check the history. The engine's `release_blocked` findings are listed in the dialog.
- **Publish final package…** opens the dry run for publishing (the approved candidate's own chapters setting, or the reviewer's choice when the approval is for an earlier candidate; if the engine would rebuild, it says that the engine publishes only the approved candidate and otherwise stops for a new review) and runs it as its own job ("Final package published: output/video.mp4 and its files"). It is never started by an approval.
- **Backend:** see `docs/api-contract.md`, "Milestone 6, UI-B". The fake engine (`tests/fake_production.py`) now has the release path and `production-review` with its history, shaped as captured from the real engine at `9ef2221` (a project whose idea contains `[release]` passes every objective release gate).
- **Tests:**
  - backend: API tests (`tests/unit/test_production_release_api.py`; 46 after review round 3): the review argv and its allowlist, every refused value, the strict build body, the full release path (plan, candidate job, candidate video and captions by hash, reject then approve, publishing refused before the approval and as a candidate build after it, publish, release ready), the backend's own refusals (candidate changed or missing, incomplete checklist, revision, lease), the engine's refusals (a reviewer it does not accept, `release_blocked`, `history_tampered`), the unknown outcome, a recorded decision reported when the state cannot be read again, an engine without P2, chapters kept on publishing, and (review rounds 2–3) the candidate build refused once an approval is recorded, Publish rebuilding the identical approved candidate or stopping for a new review, a pending approval or rejection, the way back to the approved candidate's chapters, and the engine's `final_review_changed` after a re-approval;
  - real engine (offline, fixture voice): the UI-A test now also asks for a release (the engine's blockers, `not_buildable`; publishing `not_approved`) and G4 (`candidate_missing`; with P2 the engine's own `production_blocked` / `candidate_missing`, without it `engine_unsupported`). Passed on `9ef2221` and on `bf795b5`;
  - frontend: tests in `production-release.test.tsx` (20 after review round 3): states without a candidate, the engine's release blockers in the dialog, the candidate build body with chapters, the candidate player by hash with its captions, the G4 dialog (name and every checklist item to approve, the body bound to the candidate, the recorded result, the history), the lock on a changed candidate, the unknown outcome, `release_blocked` findings, publishing and a plan that would rebuild (allowed, explained), a candidate build that could publish, a pending decision, the chapters choice when the approval is for an earlier candidate, a damaged history, an engine without P2, G4 tones;
  - E2E (fake engine): the release journey (blockers, the candidate by hash, reject then approve, publish, release ready, axe); axe on the release section and the G4 dialog at 1440, 768 and 375 px and at 200% zoom. On the real engine the release path is not reachable offline (decision 9); its refusals are covered by the integration test.
- **Verified locally** (2026-12-21, macOS): backend unit 616 passed; vitest 248 passed; tsc and eslint clean; E2E on the fake engine 23 passed; E2E on the real engine 21 passed, 2 skipped (the allowed slow-job cancel test, and the fake-only release journey), both on P2 `9ef2221` and on `bf795b5`; the real-engine production integration test passed on both.
- **Review round 1** (REQUEST CHANGES, two P2): the engine reports a rejection before it compares candidates, so a new candidate built after a rejection is still `final_review_rejected`; the job's message no longer says it is the rejected candidate, the release section says when the rejection was for an earlier one, and the fake engine checks in the engine's order. The required real-engine gate (`scripts/test-real-engine.sh`) now allows the fake-only release journey to skip, as it allows the slow-job cancel test; "21 passed, 2 skipped" had been reported as a pass while that gate failed in CI. Also: `ruff format`; a second publish of the same candidate reports "already published … nothing changed" (the engine's `already_current`), and **Publish final package…** is disabled while the package is the intact, release-ready package of the current candidate; the candidate job's fallback message says a candidate may have been built; the review checks the candidate before the revision, as the engine, and a changed engine checklist is `checklist_changed`. Verified: backend unit 620 passed, vitest 251, tsc and eslint clean, `ruff check` and `ruff format --check` clean, E2E on the fake engine 23 passed, and `scripts/test-real-engine.sh` passed on `bf795b5` (integration 14, E2E 21 passed and 2 allowed skips).
- **Review round 2** (REQUEST CHANGES, two P2): (1) a release build after a G4 approval can reproduce the approved candidate byte for byte (content-addressed manifest, bit-exact renders) even when the dry run says it rebuilds, and the engine then publishes it, so a candidate build could publish; now, once an approval is recorded, every release build goes through **Publish final package…**, which the engine completes only for the approved candidate (else it stops for a new review, nothing published, job `needs_new_review`). This clarifies decision 5: Publish is offered while the engine's current decision is an approval (of the current candidate, or of one a rebuild would reproduce), not only while G4 reports `approved`; it is still a separate, explicit action, never started by an approval. Accepted by the owner on 2026-12-22. (2) The Publish button's disabled state now follows the engine's own release check, so a re-approval after publishing can be published. Also: `checklist_changed` uses the checklist the dialog showed, and the open dialog locks when the engine's checklist changes; the docs state the order of the review checks exactly. The fake engine runs a release composite whose output was lost, as the engine does.
- **Review round 3** (REQUEST CHANGES, two P2): (1) a decision interrupted after the history's commit point (pending) is completed by the next run before G4 is judged, so the backend now acts on that effective decision (`effective_decision` in the view): a pending approval refuses the candidate build and allows Publish, a pending rejection the opposite; the fake engine has the pending marker, completes it in `resume` and `production-review`, and a crash mode. (2) After a chapters change, the advice "use Publish" could not work, since Publish used the current candidate's setting; when the approval is for an earlier candidate, the Publish dialog now lets the reviewer choose the chapter-markers setting (the engine publishes only the approved candidate). Also: the candidate panel points to Publish when an approval is recorded; the stopped-publish message is worded by the G4 code; the engine's exit 9 "release inputs changed while the candidate was checked" (an engine behaviour on the first run back to an earlier chapters setting, worth an engine issue) is reported as `release_inputs_moved`; the fake engine's release check is as strict as the engine's (G4, `candidate_mismatch`, `final_review_changed`); decision 5's text carries the clarification.
- **Review round 4** (REQUEST CHANGES, one P2): while a decision was pending, the release section showed the review file's decision as current, contradicting the engine (and the Publish button). It now shows the pending decision as current, with its entry id, and labels the review file "not the current decision"; the history's note names the pending action. Also: the Publish dialog has its own chapters choice and says whether the current candidate was built with chapter markers; the fake engine fails the first run back to an earlier chapters setting with exit 9, as the engine does at P2 `9ef2221` (the test follows that sequence); both of the engine's exit-9 "release inputs changed while …" errors are `release_inputs_moved`; the fake reports no pending decision on a damaged history and checks the marker's digest; its release check uses the engine's `package_missing`; stale comments corrected.
- **Not done here:** the full release with real providers and the manual accessibility pass (UI-C, `docs/m6-verification.md`).

## Definition of done
- [ ] P1 and P2 merged in the engine, recorded in `engine-compatibility.md`, with `ENGINE_REF` pinning them.
- [ ] The browser builds video only through `resume --through package` with allowlisted arguments; never standalone `render`; no engine file is written by the UI; no network or paid provider is reachable.
- [ ] Stage states, gates, the QA verdict, caption timing, durations and metrics are the engine's, from its snapshot and reports. No fabricated progress.
- [ ] A preview can be built after G1, watched with captions, and its QA report read, entirely in the browser.
- [ ] Every production write is checked against the loaded revision. G4 is bound to the exact candidate the reviewer could watch, needs the full checklist, and is kept in a history. Publishing is a separate job.
- [ ] Video and captions are served only by mode and expected hash, from a verified current snapshot, on verified bytes.
- [ ] A build can be stopped; the engine then reports it as interrupted, and the next build recovers.
- [ ] The required real-engine test passes offline with fixture providers (CI's `engine` job). The full release with real providers is recorded in `docs/m6-verification.md`.
- [ ] WCAG 2.2 AA by axe on the studio and the G4 dialog at all three widths and at 200% zoom, and a manual accessibility pass recorded.
- [ ] Each PR is reviewed, with no automatic merge.
