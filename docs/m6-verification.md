# Milestone 6 — manual verification

Records of checks that CI does not run (decision 9). Each entry names the date, the UI and engine revisions, who ran it, and what was observed.

CI covers the preview build on the real engine (fixture providers, offline) and the whole release path on the fake engine. No offline provider can reach a releasable candidate, by design: the engine blocks fixture text, fixture images and an uncleared voice in release mode. So the full release with real providers is checked here by hand, once per M6 release candidate.

## Full release with real providers (M6 definition of done)

**Status: not run yet.**

### Before you start
- **Engine:** a clone at `ENGINE_REF` (`c26267d`), with the `local-tts` extra and `vi_VN-vais1000-medium` installed (as for the M5 Piper run). Ollama running with `qwen3:8b`.
- **App:** started with that engine. Use `YTA_VOICES_DIR` if the voices are not in the engine's default folder. Do **not** set `YTA_ALLOW_FIXTURE_PROVIDER`: release refuses fixture text and images, so a fixture project can never pass.
- **Network:** research collection (Wikipedia) and image search (Wikimedia Commons) use the network in their own studios, each with its confirmed hosts. Production builds never do.
- **Voice clearance evidence:** a release needs a clearance for the installed voice with real licence and lineage evidence. The M5 run's clearance used a placeholder URL and was revoked. The engine checks the form of the evidence, not its truth, so this is your own rights decision. If you are not prepared to make it for this voice, stop after step 6 and record the run as "release not attempted".
- **Duration (read this first).** In release mode the engine **blocks** a video whose measured length is outside ±10% of the project's target (`duration_out_of_range`; targets under 20 minutes). The M5 Piper project measured 138.7 s for a 180 s target, which would be blocked. Check the length right after the first narration (step 3) and fix it then, before research and images are approved: a draft edit after that makes G1 stale and may make the research approval stale too.

### Steps
1. **Create** a new Vietnamese project in the browser, with Ollama (`qwen3:8b`). Pick a target you can meet (for example 120 s or 180 s).
2. **G1.** In the Draft studio, read the outline and script, edit if needed, and approve.
3. **Narrate and check the length.** In the Narration studio, keep the local voice and narrate. Add up the scene durations (or build a preview in the Production studio and read the QA report's duration). If the total is outside ±10% of the target, edit the script in the Draft studio (longer or shorter text), approve again and narrate again, until it fits.
4. **G2, research.** In the Research studio: build the plan, collect sources (Wikipedia), link passages, record the decisions and the completeness attestation, approve. Then apply the claims and export `sources.md`.
5. **G3, images.** In the Visuals studio: acquire images (Wikimedia Commons), select one per scene, record a rights clearance for each, apply. The engine requires every shown image to be applied, intact, cleared, non-fixture and credited (licence name and URL; creator and attribution for CC BY).
6. **Approve the draft again** after both applies (the applies change the draft, so G1 reads `stale_after_apply` until then). Check that the Production studio's gates panel shows G1, G2 and G3 approved and the voice not cleared.
7. **Preview.** In the Production studio, **Build preview…**, read the plan, build. Watch the preview with captions, open the transcript, read the QA report and the metrics. Check `network_requests` and paid calls are 0.
8. **Release refused.** Open **Build release candidate…** before the voice clearance. Check that the engine's blockers include `voice_rights_not_cleared` and that nothing is built. Record every blocker shown: the voice should be the only one about rights, research or images.
9. **Voice clearance.** In the Narration studio, record the clearance with your real evidence. Check "Release: allowed".
10. **Candidate.** **Build release candidate…**, read the plan, build. Check the job ends "Release candidate built: it needs the final review (G4) before it can be published", the candidate player plays it with captions, and its hashes are shown.
11. **G4 reject.** Watch the whole candidate. **Review the final cut…**, confirm the checklist, **Reject** with a comment. Check G4 reads rejected, the history has one entry, and **Publish final package…** is not offered.
12. **G4 approve.** **Review the final cut…** again, confirm the checklist, **Approve**. Check the dialog said approving does not publish, G4 reads approved by you, and the history has two entries, newest first.
13. **Publish.** **Publish final package…**, read the plan, publish. Check the job ends "Final package published: output/video.mp4 and its files", the package section lists the files with SHA-256 and reads "Release ready", and the Publish button is then disabled.
14. **CLI agrees.** In the engine folder:
    - `uv run ytagent production-check --project-root <project> --mode release --json`: `release_ready: true`, no blockers;
    - `<project>/production-review-history.json`: two entries (reject, then approve), both for the candidate hash the page showed;
    - `shasum -a 256 <project>/output/video.mp4` equals the hash the package section showed;
    - `uv run ytagent production-metrics --project-root <project> --json`: `network_requests` and `paid_calls` 0 for every production run.
15. **Watch the published video** (`output/video.mp4`) once: no preview banner, captions present, the on-screen source labels match `sources.md`, the credits list every image and the voice.

Record: date, UI commit, engine commit, piper-tts version, voice weights hash, target and measured duration, candidate manifest and video SHA-256, the G4 history entry ids, `output/video.mp4` SHA-256, `production-check` result, and anything that differed from the steps.

## Manual accessibility acceptance (M6 definition of done)

**Status: not run yet.** Automated axe scans (WCAG 2.2 AA) pass on the Production studio, the plan dialogs, the release section and the G4 dialog at 1440, 768 and 375 px and at 200% zoom (fake-engine E2E), but axe cannot establish full conformance. This pass is done by hand on the Production studio, ideally on the project from the release run above (so the candidate, history and package are all present).

Checks:
1. **Keyboard only:** **Build preview…**, **Build release candidate…**, **Review the final cut…** and **Publish final package…** with their dialogs; the plan tables; the job's **Stop job** confirmation; both video players and their transcripts; the stage, package and last-run tables (scrollable regions). Every control is reachable, focus order follows the layout, focus is visible, and focus returns to the opener when a dialog closes.
2. **Screen reader (VoiceOver, Safari or Chrome):**
   - video labels: "Preview video player" and "Release candidate video player"; the "Captions" track; the "Transcript" list;
   - the plan dialog titles ("Build the preview", "Build the release candidate", "Publish the final package") and the "Build plan" table;
   - the G4 dialog ("Review the final cut (G4)"): the candidate hashes, every checklist item, and the statement that approving does not publish;
   - the history list "Final-review decisions, newest first";
   - job progress announced politely (not per scene), and refusals announced as alerts.
3. **Reflow:** 200% and 400% browser zoom with no loss of content or two-dimensional page scrolling (the tables scroll inside their own regions).
4. **No autoplay** on either video. Stage, gate and G4 states are never conveyed by colour alone.

Record: date, UI commit, browser and assistive technology versions, issues found (with WCAG criterion), and the outcome.
