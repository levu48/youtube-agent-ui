# Milestone 5 — manual verification

Records of checks that CI does not run. Each entry names the date, the UI and engine revisions, who ran it, and what was observed.

## Local Piper run (M5 definition of done)

**Status: not run yet.** CI never installs Piper or its voices (GPL voices, about 60 MB each). The required real-engine tests use the fixture voice for narration and preview, and a dummy model file for the clearance, which binds only the weights' hash. This run is done by hand, once per M5 release candidate, on a Mac with the engine's `local-tts` extra and `vi_VN-vais1000-medium` installed.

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
