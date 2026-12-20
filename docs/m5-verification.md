# Milestone 5 — manual verification

Records of checks that CI does not run. Each entry names the date, the UI and engine revisions, who ran it, and what was observed.

## Local Piper run (M5 definition of done)

**Status: passed, run 1 (2026-12-20), with one observation not made: what the page showed before the clearance (step 3).** See Run 1 below. CI never installs Piper or its voices (GPL voices, about 60 MB each). The required real-engine tests use the fixture voice for narration and preview, and a dummy model file for the clearance, which binds only the weights' hash. This run is done by hand, once per M5 release candidate, on a Mac with the engine's `local-tts` extra and `vi_VN-vais1000-medium` installed.

Steps:
1. Start the app with the pinned engine (`ENGINE_REF`). Use `YTA_VOICES_DIR` if the voices are not in the engine's default folder. Do not set `YTA_ALLOW_FIXTURE_PROVIDER`.
2. Create a Vietnamese project, generate a draft with Ollama (`qwen3:8b`), and approve it (G1).
3. On the Narration page, keep the default local voice. Check:
   - the voice rights read "Needs a rights decision";
   - the release reads "Release: not cleared";
   - the weights hash matches `shasum -a 256 <voices>/vi_VN-vais1000-medium.onnx`.
4. **Preview this scene** on one scene, and listen. Change a pause without saving, choose another scene, and **Preview with these settings**; listen for the difference. Check that the settings were not saved and nothing is narrated ("Not narrated").
5. Narrate, and check that the previewed scene is synthesised again (a preview is never reused) and that its audio sounds like the preview.
6. Record a voice clearance with real evidence. Check that the release reads "Release: allowed", and that `ytagent voices --project-root <project> --json` agrees (its `release` for the voice). `production-status` does not report the voice release at `9adbd1d`. Revoke it, and check that the release is "not cleared" again, with both entries in the history.

Record: date, UI commit, engine commit, piper-tts version, voice weights hash, scene durations and loudness### Run 1 — 2026-12-20: passed

| | |
|---|---|
| Ran by | the project owner, in the browser, in three sittings |
| UI | `main` at `4352da3` (PR #29 merged) |
| Engine | `9adbd1d` (`ENGINE_REF`), a separate clone with the `local-tts` extra |
| piper-tts | 1.8.0 |
| Voice | `vi_VN-vais1000-medium`, default engine folder; weights `ec7c89e2c85f4d1edc24b6120c18aaf1bda614f06b511567eb9c7c0de15e2dab` (matches `shasum -a 256`) |
| Fixture provider | off |
| Project | Vietnamese, 6 scenes, draft from Ollama `qwen3:8b`, G1 approved |

Read from the project's files and the engine CLI (`narration-state`, `voices --project-root`) after each sitting. Times are UTC.

| Step | Observed | Result |
|---|---|---|
| 2. Draft and G1 | `production-status`: draft completed, "G1 editorial: approved" | pass |
| 3. Voice before clearance | weights hash as above. The engine's basis before the clearance and after the revocation is `not_cleared (manual_review)`. The owner does not remember what the page showed. That wording is covered by the narration-view unit test ("Needs a rights decision", "Release: not cleared") and by the real-engine Playwright journey ("Release: not cleared"), not by this run | hash and engine: pass; page: not observed |
| 4a. **Preview this scene** | `scene-001` at 12:58:55 (saved settings): 17.27 s, −16.0 LUFS, −3.42 dBTP, not a placeholder. The owner reports the speech is acceptable overall | pass |
| 4b. **Preview with these settings** (unsaved change) | first sitting: the comma pause was changed from 50 to 100 ms and **saved** at 13:09:33, so the `scene-003` preview at 13:10:00 used the saved settings (no overrides). Third sitting: `scene-003` previewed at 13:18:57 with the unsaved override `pause_comma_ms: 200`: 21.63 s, −16.0 LUFS, −2.73 dBTP, inserted pauses 2.2 s (1.9 s at 100 ms), i.e. three comma pauses each 0.1 s longer, 0.3 s over a 21 s scene. The owner reports it sounds the same as before: the change was applied but is too small to hear. Afterwards `narration-settings.json` is unchanged (comma 100 ms, last written 13:09:33), no narration job ran, every scene is still `current`, and `narration-state` lists the preview as not current (it differs from the saved settings) | pass (the override was applied and nothing was saved; no audible difference at this step size) |
| 5. Narrate; a previewed scene is synthesised again | after the save, every scene was stale. The UI's narration job at 13:11:12 (`narrate --scene=scene-003`; engine run `fa838e751c3f`) **generated** all 6 scenes (0 cached, 0 failed) and published. `scene-003`, whose preview matched the settings in force (`current: true`), was synthesised again, not taken from the preview: preview 21.21 s / −2.98 dBTP, narration 21.24 s / −2.89 dBTP. Third sitting: `scene-005` was previewed at 13:16:42 (saved settings), then `narrate --scene=scene-003` at 13:17:36 (run `cc54b6eb3266`) generated `scene-003` again and took the other 5 from cache: 21.07 s, −16.0 LUFS, −2.88 dBTP. The owner reports the previews and the narration sound alike | pass |
| 6a. Record a clearance | 13:04:27, history `vc-00001`; both `narration-state` and `ytagent voices --project-root` gave `human_attestation (voice-clearance.json)`, ok | pass (see note on evidence) |
| 6b. Revoke | 13:13:14, history `vc-00002` (`revoked`); `voice-clearance.json` removed; both commands give `not_cleared (manual_review)` with the blocker `voice_rights_not_cleared`; the history has 2 entries and no problems | pass |

Narration measurements (−16 LUFS target):

| Scene | Run 1a, 12:54, comma 50 ms: s / LUFS / dBTP | Run 1b, 13:11, comma 100 ms: s / LUFS / dBTP | Inserted pauses 1a → 1b (s) |
|---|---|---|---|
| scene-001 | 17.23 / −15.98 / −3.55 | 17.19 / −16.00 / −3.31 | 1.70 → 1.80 |
| scene-002 | 23.37 / −15.99 / −3.19 | 23.33 / −16.01 / −2.96 | 1.80 → 2.00 |
| scene-003 | 20.99 / −16.00 / −2.84 | 21.24 / −15.99 / −2.89 | 1.75 → 1.90 |
| scene-004 | 18.60 / −16.01 / −2.33 | 18.37 / −16.00 / −2.49 | 1.70 → 1.80 |
| scene-005 | 31.22 / −16.00 / −2.96 | 31.53 / −16.00 / −3.02 | 3.30 → 3.40 |
| scene-006 | 27.70 / −16.01 / −2.88 | 27.01 / −16.00 / −3.04 | 2.55 → 2.70 |

Every scene is within 0.02 LU of the target, with true peak at or below −2.3 dBTP. Total measured narration is 138.7 s against a 180 s target, so the engine's timing verdict is `out_of_range`. That reflects the draft's length, not a narration defect. A second run at 12:58:26 (`ec40088436c7`) reused all 6 scenes from cache, as expected with nothing changed. The third run (13:17, `scene-003` only) gave 21.07 s for the same text and settings that gave 21.24 s at 13:11: Piper's output varies slightly between syntheses, so a re-synthesised scene sounds like its preview but is not bit-identical. The engine's report for that run repeats "NOT CLEARED FOR PUBLICATION" for the voice, as the clearance had been revoked.

Notes:
- **Listening.** The owner reports that the speech is acceptable overall, and that the previews and the narration sound alike. The revocation reason records one more observation: "the comma pause is not acceptable. If it sounds smoother, it would be acceptable." That is a judgement of audio quality, not of rights. It is kept here as a listening note. The owner also heard no difference between 100 ms and 200 ms comma pauses (0.3 s over the scene). Comma-pause tuning, and whether that control's step is large enough to matter, is a possible M5 follow-up.
- **Preview synthesis time** was not recorded: previews are not jobs and the backend ran without an access log.
- **`production-status` cannot do the step-6 comparison.** At `9adbd1d` it reports only intake, draft, research and visuals, with nothing on narration or the voice release. `ytagent voices --project-root` reports the release basis and was used instead. Step 6 should name that command.
- **The recorded clearance was not real evidence.** Its evidence was `https://127.9.9.1:3000/rights.html`, a loopback placeholder. Its rationale called the voice public domain, but the engine's catalogue gives "VAIS-1000 corpus, CC BY 4.0; model fine-tuned from en_US-lessac-medium, whose data is research-only". It was revoked in step 6b. It shows the dialog accepts whatever the reviewer attests: the engine checks the form of the evidence, not its truth.

Outcome: **passed.** Preview (with saved and with unsaved settings), narration with the real Piper voice, re-synthesis of a previewed scene, and the clearance and its revocation all behave as specified against engine `9adbd1d`. Follow-ups, none blocking:
- comma-pause tuning: the owner found the comma pause not acceptable, and could not hear a 100 ms change;
- step 6 should name `ytagent voices --project-root`, not `production-status`;
- a `narrate --scene` job synthesised every stale scene, not only the chosen one (13:11). Confirm with the engine that this is intended.

## Manual accessibility acceptance (M5 definition of done)

**Status: passed, run 1 (2026-12-20), except the revoke dialog, which was not exercised by hand.** See Run 1 below. Automated axe scans (WCAG 2.2 AA) pass on the studio (with a kept preview) and the plan dialog at 1440, 768 and 375 px and at 200% zoom, and on both clearance dialogs at the default width, but axe cannot establish full conformance. This pass is done by hand on the narration studio.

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

### Run 1 — 2026-12-20: passed, revoke dialog not exercised

| | |
|---|---|
| Ran by | the project owner |
| UI | `main` at `2ac21e8` |
| Engine | `9adbd1d` (`ENGINE_REF`), with Piper and `vi_VN-vais1000-medium`, as in the Piper run |
| Browsers | Safari 27.0 and Chrome 159.0.8154.108, on macOS 27.0 |
| Assistive technology | VoiceOver (built into macOS 27.0) |
| Page | the Narration studio of the Piper-run project: 6 narrated scenes, kept previews, voice not cleared |

The owner ran the checks in both browsers and reports no issues: keyboard only, VoiceOver, reflow at 200% and 400%, no autoplay, and colour never the only cue. No WCAG failures were found.

From the project's files and the UI's job database:
- **A narration job ran during the pass** (14:03:25 UTC, all scenes, `succeeded`), so the "Synthesising…" status was shown. The job took 1.5 s, because every scene came from cache, so that status was on screen only briefly.
- **The revoke dialog was not exercised.** No clearance was recorded during the pass: the clearance history still has only its two entries from the Piper run, and the revoke dialog opens only while a clearance exists. The clearance dialog was there to open, and its statement to read. The revoke dialog is covered by the automated axe scan and by the real-engine Playwright journey, but not by hand.

Not recorded: per-check notes, the browser for each check, and the zoom levels used in Safari (whose zoom stops at 300%; the 400% check is possible only in Chrome).

Outcome: **passed**, with one gap, the revoke dialog by hand. To close it, record a clearance in a test project, check the revoke dialog with the keyboard and VoiceOver, then revoke.
