# youtube-agent-ui

Local-only web studio for the separate [`youtube-agent`](https://github.com/levu48/youtube-agent) documentary engine. It lets you create engine projects, generate drafts with your local Ollama model in the background, watch the engine's real output, and read the outline and script. The engine stays the source of truth: the UI only runs its CLI and reads documented artifacts.

**Milestone 1 scope:** a dashboard, project creation, a project workspace (engine stages, next action, draft jobs, live logs, cancel), and a read-only draft viewer.

**Milestone 2:** edit the outline and script in the browser, validate the draft, and record editorial approval (G1). Every save goes through the engine's `draft-edit`, and approval through `draft-approve`; the UI never writes a draft file. It needs `youtube-agent` at the pinned [`ENGINE_REF`](ENGINE_REF) (`573ebdd`, with D-117) or later (see [milestone-2.md](docs/milestones/milestone-2.md)).

**Milestone 3:** research: claims, sources, evidence, review and G2 (see [milestone-3.md](docs/milestones/milestone-3.md)).

**Milestone 4 (in progress), UI-A:** a read-only visuals workspace from the engine's `visuals-state` snapshot (G1, G3, apply states, applied-image facts, pending recovery), the visual plan as a job, an image search on Wikimedia Commons bound to the engine's preview and exact hosts, a gallery of candidate images served only by ID and verified hash, and importing your own image. Choosing images, rights clearances and apply come with UI-B, which needs engine V2 (see [milestone-4.md](docs/milestones/milestone-4.md)). Narration, rendering and publishing are not included.

```
Browser ──► Next.js (127.0.0.1:3000) ──/api proxy──► FastAPI (127.0.0.1:8000) ──► uv run --no-sync ytagent …
                                                    │                               (separate youtube-agent repo)
                                                    └─ SQLite + job logs (UI-owned, ~/Library/Application Support/youtube-agent-ui)
```

## Requirements

- macOS (Apple Silicon), [uv](https://docs.astral.sh/uv/) and Node.js 22+ (tested with Node 26).
- A local checkout of `youtube-agent`, with `uv sync` already run in it.
- Optional for drafting: [Ollama](https://ollama.com) with `qwen3:8b` (`ollama pull qwen3:8b`).

## Setup and run

```bash
cp .env.example .env        # set YTA_ENGINE_REPO to your youtube-agent checkout
./scripts/dev.sh            # installs dependencies on first run, starts both servers
open http://127.0.0.1:3000
```

Both servers bind to `127.0.0.1` only. Press Ctrl-C to stop both.

| Setting | Default | Meaning |
|---|---|---|
| `YTA_ENGINE_REPO` | `~/dev/youtube-agent` | Engine checkout. Commands run with this as their working directory. |
| `YTA_PROJECTS_ROOT` | `~/Documents/YouTubeAgent/projects` | Where engine projects are created. Must be outside source repositories. |
| `YTA_DATA_DIR` | `~/Library/Application Support/youtube-agent-ui` | UI SQLite database (`ui.sqlite3`) and job logs (`logs/<job>.log`). |
| `YTA_OLLAMA_BASE_URL` | `http://127.0.0.1:11434` | Local Ollama. Only loopback addresses are accepted. |
| `YTA_DEFAULT_MODEL` | `qwen3:8b` | Model preselected in the UI. |
| `YTA_ALLOW_FIXTURE_PROVIDER` | `false` | Shows the offline fixture provider, which writes placeholder text. For tests and demos only. |
| `YTA_RESEARCH_NETWORK` | `true` | Allows research searches and live page fetches. Each one still needs you to confirm the exact hosts. `false` refuses them; queueing a URL still works. |
| `YTA_RESEARCH_SEARCH_PROVIDER` | `wikipedia` | `fixture` uses the engine's offline test pages (`*.fixture.invalid`). Honoured only with `YTA_ALLOW_FIXTURE_PROVIDER=true`. |
| `YTA_VISUALS_NETWORK` | `true` | Allows image searches on Wikimedia Commons. Each one still needs you to confirm the engine's exact preview and hosts. `false` refuses them; importing your own image still works. |
| `YTA_VISUALS_SEARCH_PROVIDER` | `wikimedia` | `fixture` uses the engine's offline placeholder images (`*.fixture.invalid`). Honoured only with `YTA_ALLOW_FIXTURE_PROVIDER=true`. |

Projects created in the UI are ordinary engine projects. You can keep using them from the CLI, and edits and approvals made in either place are the same engine records:

```bash
cd ~/dev/youtube-agent
uv run ytagent production-status --project-root ~/Documents/YouTubeAgent/projects/<slug>
uv run ytagent draft-approve --project-root ~/Documents/YouTubeAgent/projects/<slug> --reviewer "Your name"
```

Existing engine projects that sit directly under `YTA_PROJECTS_ROOT` are listed on the dashboard and can be added to the studio with one click.

## Tests

```bash
# Backend: lint, plus unit tests (fake engine) and integration tests (real engine, fixture provider)
cd backend && uv run ruff check . && uv run ruff format --check . && uv run pytest

# Frontend: lint, types, component tests, production build
cd frontend && npm run lint && npm run typecheck && npm test && npm run build

# End-to-end: builds the frontend and starts an isolated backend on ports 8100/3100 with a
# temp projects folder and an unreachable Ollama.
#   E2E_ENGINE=real  the real engine CLI with its offline fixture provider (default if found)
#   E2E_ENGINE=fake  backend/tests/fake_engine.py, which replays captured engine output and
#                    also runs the browser cancel test (slow jobs)
cd frontend && npx playwright install chromium && E2E_ENGINE=real npm run test:e2e && E2E_ENGINE=fake npm run test:e2e
```

None of the automated tests need Ollama, network access or paid services. If the sibling engine checkout is missing, the real-engine tests are skipped and say why. Set `YTA_REQUIRE_ENGINE=1` to make them fail instead. Set `YTA_TEST_ENGINE_REPO`, or `YTA_ENGINE_REPO` for the E2E tests, to point at the engine elsewhere.

**CI** (`.github/workflows/ci.yml`) has four jobs:
- `backend`: lint and unit tests. The real-engine tests are deselected here.
- `frontend`: lint, types, tests and build.
- `e2e`: Playwright against the fake engine.
- `engine`: the **required** real-engine tests.

**Real-engine tests (required).** The pinned engine revision lives in [`ENGINE_REF`](ENGINE_REF). Both CI and you run the same script:

```bash
scripts/test-real-engine.sh                    # clones ../youtube-agent at ENGINE_REF into a temp dir
ENGINE_DIR=/path/to/checkout scripts/test-real-engine.sh   # or verify an existing checkout
```

The script fails in any of these cases:
- the engine is not at `ENGINE_REF`;
- any backend integration test is skipped, fails or is missing;
- real-engine Playwright fails, or skips anything other than the slow-job cancel test, which the fake-engine job covers.

To bump the pinned engine, update `ENGINE_REF`, run the script locally, and record the result in `docs/engine-compatibility.md`.

**Required GitHub secret.** `levu48/youtube-agent` is private, so the `engine` job checks it out with a repository secret named **`ENGINE_REPO_TOKEN`**. Without the secret the job **fails**, so real-engine tests can never pass without running. To create it:
1. On GitHub, go to *Settings → Developer settings → Fine-grained personal access tokens → Generate new token*.
2. Set *Repository access* to *Only select repositories* and choose `levu48/youtube-agent`.
3. Under *Permissions*, set *Repository → Contents* to *Read-only*. No other permissions are needed.
4. In `levu48/youtube-agent-ui`, go to *Settings → Secrets and variables → Actions → New repository secret* and name it `ENGINE_REPO_TOKEN`. Or run `gh secret set ENGINE_REPO_TOKEN -R levu48/youtube-agent-ui` and paste the token.

The checkout uses `persist-credentials: false`, so the token is not left on the runner. Pull requests from forks don't receive secrets, so the job fails for them by design.

## How it behaves

- **Jobs.** A draft request returns `202` with a job ID. Only one job can be queued or running per project. At most one job runs at a time across the studio; any others wait with the status `queued`. The engine's output lines are stored as numbered events and streamed over SSE. The page resumes with `Last-Event-ID` after a disconnect, and falls back to polling if streaming keeps failing. The UI never shows a progress percentage. With Ollama, the engine logs one line per model request, so you see real progress lines followed by the final summary.
- **Cancel and timeouts.** Cancelling asks for confirmation. The backend signals the engine's whole process group: SIGINT (the engine exits cleanly with code 130), then SIGTERM, then SIGKILL after grace periods. The job shows `cancelled` only once every process in the group has exited, including descendants of the `uv` launcher. Short read-only commands that time out are stopped the same way, so nothing keeps writing after the UI reports the timeout.
- **Restart.** If the backend restarts, any job it was running is marked `interrupted`; success is never assumed. If the engine process is still alive and its identity checks out, it is interrupted. Running a new draft lets the engine recover through its own journal.
- **Editing.** **Edit Draft** opens the outline and script editor. Saving sends only the changed fields to `ytagent draft-edit` on its stdin, with the engine revision the editor loaded. The engine checks that revision under its lock, recalculates timing, regenerates `outline.md`/`script.md` and the storyboard scenes, and publishes everything at once.
  - If the draft changed meanwhile (the CLI, a job, another tab), the save is refused, and you can copy your edits and reload. Nothing is overwritten.
  - Unsaved edits survive browser Back/Forward: they are kept for the browser tab and restored when you open the draft again, until you save or discard them. Changes typed while a save is still running are kept as unsaved.
  - Saved files count as human edits, so a later Generate Draft refuses to overwrite them (the job fails with the engine's message). Regenerate from the CLI deliberately if you want new model text.
  - Editing is off when later-stage work (for example `research-plan.json`) depends on the draft.
- **Approval (G1).** The draft page's **Approve Editorial Draft (G1)** runs `ytagent draft-approve --reviewer=<name>`. The backend refuses it while a job is active, or if the reviewed files changed since you last validated. Afterwards the page shows the engine's own state. Approval is editorial acceptance only: it does not verify claims, rights or release readiness, and it starts nothing. Any later change to the input, outline, script or storyboard makes the approval out of date, and the page says so.
- **Research (Milestone 3, in progress).** **Research** in the sidebar, or on the project page, opens the research workspace. It needs a current G1 approval.
  - **Prepare claims** runs `ytagent research-plan --claim-provider=none`.
  - **Search** first asks the engine which hosts a collection may contact (`research-collect --dry-run`, which contacts nothing). The search starts only after you tick a box confirming exactly those hosts. The backend checks the plan again right before starting, and the engine refuses any other host, including redirects.
  - **Add URL** either queues a page (no network) or fetches it now, limited to that page's own host after you confirm it.
  - Snapshots open in a plain-text reader, served only when their SHA-256 matches the engine's record.
  - Every action carries the research revision you loaded. If the CLI or another job changed the research meanwhile, the engine refuses it and nothing is written.
  - **Review a claim** to edit it, see its evidence, and record a decision. No status is preselected, the tool suggestion is never a verdict, and **Verified** asks you to confirm first, listing the engine's rules. A decision made on a claim or evidence that changed since shows "Needs a new decision" and offers **Confirm again**. The history is append-only.
  - **Mark claims as editorial…** records an "editorial / nonfactual" decision for many claims at once, in one `research-edit` (all or nothing): each selected claim's kind becomes editorial (an interpretation keeps its kind), with your name and one rationale. Nothing is preselected, and it asks you to confirm first. Claims whose narration contains numbers or quotation marks can't be selected, because the engine never accepts them as editorial (`editorial_hides_fact`); split them or verify them with evidence. It is your attestation that those spans state no checkable fact: they need no evidence, and the video shows no source label for them.
  - **Link evidence** by selecting a passage in a snapshot: a dry run finds every occurrence, and you choose one. Translations are traced to their original passage.
  - **Import document** adds an offline source with its citation (no network). Imported evidence is labelled as such and counts as primary only once you attest that edition.
  - The Validation tab has the completeness attestation, the source rechecks, the full history and, for older projects, **Upgrade research records**.
  - For fixture-drafted projects, the draft page's **Fixture text** panel lists the sentences that are still fixture text. You attest your rewrites there.
  - **Research approval (G2)** is in the Validation tab. **Validate research** runs the engine's check, and **Approve research (G2)** approves exactly the revision you validated, with your name and an explicit confirmation. If anything changed meanwhile, the engine refuses.
  - **Apply claim IDs to scenes** writes the approved claim IDs into the storyboard. It warns first that the editorial approval (G1) goes out of date, then links to the Draft page to approve it again.
  - **Export research records** writes `output/sources.md`, the citation plan and the research report. These are research records, not publication clearance. A file you edited by hand is never overwritten: resolve it in the CLI.
- **Statuses.** Engine stages (for example `Draft · Awaiting review`) and job statuses (`Succeeded`) are shown separately. Exit code 16 is treated as an expected human-review gate, not a crash.

## Security model

- Loopback-only binding. The backend rejects any `Host` that isn't loopback and any `Origin` other than the UI.
- Every state-changing request needs a per-process CSRF token from `/api/v1/session`. CORS is restricted to the UI origin.
- Engine commands are built as argument lists from an allowlist of eighteen operations: `--version`, `create`, `draft`, `production-status`, `draft-check`, `draft-approve`, `draft-edit`, `research-check`, `research-plan`, `research-collect`, `research-add-url`, `research-edit`, `research-add-document`, `narration-attest`, `narration-provenance-init`, `research-approve`, `research-apply` and `research-export`. Research network use always carries an explicit `--allow-host` per confirmed host; hosts are DNS names, never IP addresses. The only data sent on stdin is a validated `draft-edit` or `research-edit` JSON patch (≤1 MiB) or an imported document's plain text (≤400,000 characters). Every value is passed as a single `--option=value` element, and no shell is ever used. Force, replace and paid options can't be expressed.
- The browser never supplies a filesystem path. Project folders are `<projects root>/<validated slug>` and are re-checked (no symlinks, still inside the root) right before each use. Artifacts are read only under fixed file names, with size limits and UTF-8 checks. Markdown is rendered without raw HTML.
- Diagnostics are redacted (credentials, home directory) and truncated before they are stored or shown.

## Troubleshooting

| Symptom | Fix |
|---|---|
| "Engine unavailable" | Check `YTA_ENGINE_REPO` and run `uv sync` once in the engine repository. The UI uses `uv run --no-sync`, so it never changes the engine's virtualenv. |
| "Ollama is not reachable" | Start the Ollama app or run `ollama serve`. Check `YTA_OLLAMA_BASE_URL`. |
| "The model … is not installed" | `ollama pull qwen3:8b` |
| "A folder with this name already exists" | The engine would reuse an empty folder, so the UI refuses it. Choose another slug, or add the existing engine project from the dashboard. |
| A job stays `interrupted` after a restart | Start the draft again. The engine resumes from its cache and journal. |
| `csrf_failed` | Reload the page. The backend issues a new token each time it starts. |

## Documentation

- [docs/architecture.md](docs/architecture.md): architecture and decisions
- [docs/engine-compatibility.md](docs/engine-compatibility.md): verified engine CLI contract (tested commit, JSON shapes, exit codes)
- [docs/api-contract.md](docs/api-contract.md): HTTP API. The OpenAPI document is served at `/api/openapi.json` (interactive docs at `/api/docs`).
- [docs/ui-design.md](docs/ui-design.md): visual and interaction contract
- [docs/milestones/](docs/milestones/): roadmap and Milestone 1 backlog
- [docs/m1-verification.md](docs/m1-verification.md): Milestone 1 test record and known limitations
- [docs/m2-verification.md](docs/m2-verification.md): Milestone 2 test record
- [docs/m3-verification.md](docs/m3-verification.md): Milestone 3 test record (in progress)
