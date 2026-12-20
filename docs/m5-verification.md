# Milestone 5 — manual verification

Records of checks that CI does not run. Each entry names the date, the UI and engine revisions, who ran it, and what was observed.

## Local Piper run (M5 definition of done)

**Status: run 1 partly completed (2026-12-20); not yet passed.** Steps 4 (unsaved-settings preview), 5 and 6 (revocation) remain; see Run 1 below. CI never installs Piper or its voices (GPL voices, about 60 MB each). The required real-engine tests use the fixture voice for narration and preview, and a dummy model file for the clearance, which binds only the weights' hash. This run is done by hand, once per M5 release candidate, on a Mac with the engine's `local-tts` extra and `vi_VN-vais1000-medium` installed.

Steps:
1. Start the app with the pinned engine (`ENGINE_REF`). Use `YTA_VOICES_DIR` if the voices are not in the engine's default folder. Do not set `YTA_ALLOW_FIXTURE_PROVIDER`.
2. Create a Vietnamese project, generate a draft with Ollama (`qwen3:8b`), and approve it (G1).
3. On the Narration page, keep the default local voice. Check:
   - the voice rights read "Needs a rights decision";
   - the release reads "Release: not cleared";
   - the weights hash matches `shasum -a 256 <voices>/vi_VN-vais1000-medium.onnx`.
4. **Preview this scene** on one scene, and listen. Change a pause without saving, choose another scene, and **Preview with these settings**; listen for the difference. Check that the settings were not saved and nothing is narrated ("Not narrated").
5. Narrate, and check that the previewed scene is synthesised again (a preview is never reused) and that its audio sounds like the preview.
6. Record a voice clearance with real evidence. Check that the release reads "Release: allowed", and that `ytagent production-status --project-root <project>` agrees. Revoke it, and check that the release is "not cleared" again, with both entries in the history.

Record: date, UI commit, engine commit, piper-tts version, voice weights hash, scene durations and loudness, preview synthesis time, and the outcome.

### Run 1 — 2026-12-20, partly completed

| | |
|---|---|
| Ran by | the project owner, in the browser |
| UI | `main` at `4352da3` (PR #29 merged) |
| Engine | `9adbd1d` (`ENGINE_REF`), a separate clone with the `local-tts` extra |
| piper-tts | 1.8.0 |
| Voice | `vi_VN-vais1000-medium`, default engine folder; weights `ec7c89e2c85f4d1edc24b6120c18aaf1bda614f06b511567eb9c7c0de15e2dab` (matches `shasum -a 256`) |
| Fixture provider | off |
| Project | Vietnamese, 6 scenes, draft from Ollama `qwen3:8b`, G1 approved |

Read from the project's files and the engine CLI (`narration-state`, `voices --project-root`) after the run. Times are UTC.

| Step | Observed | Result |
|---|---|---|
| 2. Draft and G1 | `production-status`: draft completed, "G1 editorial: approved" | done |
| 3. Voice before clearance | weights hash as above; that the page read "Needs a rights decision" and "Release: not cleared" was not reported | not recorded |
| 4a. **Preview this scene** (saved settings) | one preview, `scene-001`, at 12:58:55: 17.27 s, −16.0 LUFS, true peak −3.42 dBTP, no overrides, not a placeholder; listed by `narration-state` as `current` | made; the listening result was not reported |
| 4b. **Preview with these settings** (unsaved change, another scene) | no such preview in the preview index | **not done** |
| 5. Narrate, and the previewed scene synthesised again | narration ran at 12:54 (run `7e4db44ffab5`, published) and again at 12:58:26 (run `ec40088436c7`, every scene cached), both **before** the preview, so whether narrating re-synthesises a previewed scene was not tested | **not tested** |
| 6a. Record a clearance | recorded at 13:04:27 (history `vc-00001`); `narration-state` and `ytagent voices --project-root` both give release basis "human_attestation (voice-clearance.json)", ok | done (see note) |
| 6b. Revoke | no revocation: `voice-clearance.json` is present and the history has one entry | **not done** |

Published narration (6 scenes, Piper, −16 LUFS target):

| Scene | Duration (s) | LUFS | True peak (dBTP) | Inserted pauses (s) |
|---|---|---|---|---|
| scene-001 | 17.23 | −15.98 | −3.55 | 1.70 |
| scene-002 | 23.37 | −15.99 | −3.19 | 1.80 |
| scene-003 | 20.99 | −16.00 | −2.84 | 1.75 |
| scene-004 | 18.60 | −16.01 | −2.33 | 1.70 |
| scene-005 | 31.22 | −16.00 | −2.96 | 3.30 |
| scene-006 | 27.70 | −16.01 | −2.88 | 2.55 |

Total measured narration 139.1 s against a 180 s target: the engine's timing verdict is `out_of_range`. That is a property of the draft's length, not a narration defect.

Notes:
- **Preview synthesis time** was not recorded: previews are not jobs and the backend ran without an access log.
- **The `production-status` comparison in step 6 cannot be made as written.** At `9adbd1d` it reports only the intake, draft, research and visuals stages, with nothing on narration or the voice release. `ytagent voices --project-root` reports the release basis and was used instead. The step should name that command.
- **The recorded clearance is not real evidence.** Its evidence is `https://127.9.9.1:3000/rights.html`, a loopback address, and its rationale calls the voice public domain. The engine's catalogue gives the voice's licence as "VAIS-1000 corpus, CC BY 4.0; model fine-tuned from en_US-lessac-medium, whose data is research-only". This only affects this throwaway verification project, and step 6b revokes it. Its audio must not be published on the strength of this clearance.

To complete the run, in the same project:
1. **Preview with these settings**: change a pause without saving, pick another scene, preview, and listen for the difference. Check the settings were not saved.
2. Change something that makes `scene-001` stale (or preview a scene first and then make it stale), narrate, and check that the previewed scene is synthesised again, not reused from the preview, and sounds like it.
3. Revoke the clearance. Check "Release: not cleared", and that the history shows both entries.
4. Record what was heard and seen in steps 3–5.

## Manual accessibility acceptance (M5 definition of done)

**Status: not run yet.** Automated axe scans (WCAG 2.2 AA) pass on the studio (with a kept preview) and the plan dialog at 1440, 768 and 375 px and at 200% zoom, and on both clearance dialogs at the default width, but axe cannot establish full conformance. This pass is done by hand on the narration studio.

Checks:
1. **Keyboard only:** the settings form, **Narrate…** and its plan, **Preview this scene**, **Preview with these settings**, the audio controls, and the clearance and revoke dialogs. Every control is reachable, the focus order follows the layout, focus is visible, and focus returns to the opener when a dialog closes.
2. **Screen reader (VoiceOver, Safari or Chrome):**
   - audio labels: "Published narration of …", and "Preview of … (not published)";
   - scene states and the "Synthesising…" status;
   - refusals announced as alerts;
   - the clearance statement read in full.
3. **Reflow:** 200% and 400% browser zoom with no loss of content or two-dimensional scrolling.
4. **No autoplay** anywhere. Status colours are never the only cue.

Record: date, UI commit, browser and assistive technology versions, issues found (with WCAG criterion), and the outcome.
