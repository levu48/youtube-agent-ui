# Milestone Roadmap

| Milestone | Scope | Status |
|---|---|---|
| M1 | Local foundation, projects, engine adapter, draft jobs, read-only viewer | Done |
| M2 | Script/outline editing, validation and editorial approval (G1) | Done (UI PRs #3 and #4; engine `draft-edit`, youtube-agent PR #11) |
| M3 | Research claims, sources, evidence review and approval (G2) | Done (UI PRs #7–#11; engine PRs #12–#14, [milestone-3.md](milestone-3.md)) |
| M4 | Visual planning, candidate gallery, licensing and selection (G3) | Done except two manual checks (UI PRs #16–#23; engine PRs #16–#18; [milestone-4.md](milestone-4.md)): the live Wikimedia smoke test and the manual accessibility pass |
| M5 | Narration studio: voices, pauses, per-scene preview, timing | Done (UI PRs #26–#31; engine PRs #19 and #20; [milestone-5.md](milestone-5.md)), including the manual Piper run and accessibility pass ([m5-verification.md](../m5-verification.md)); follow-ups listed in milestone-5.md |
| M6 | Rendering, captions, production metrics, video preview and final G4 review | Specification (UI-0) drafted; owner decisions approved 2026-12-20 ([milestone-6.md](milestone-6.md)); next: engine P1 |
| M7 | Reliability, packaging, optional secure remote deployment evaluation | Future |

## Rules for milestone progression
- Every milestone gets its own detailed `milestone-N.md`, tests and acceptance criteria before implementation.
- Preserve engine authority and approvals; never replace engine logic with UI logic.
- Complete and verify M1 before expanding into research or rendering features.
- Each milestone is delivered through a reviewed PR; do not merge automatically.

See `milestone-1.md` for the complete M1 backlog.
