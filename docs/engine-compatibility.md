# Engine Integration Contract and Verification Checklist

**Engine:** separate `levu48/youtube-agent` repository. **Preferred CLI:** `ytagent`; alias `youtube-agent`. Python >=3.12, `uv`. **Important:** verify current local checkout before implementing; branches/PRs may differ.

## Commands needed in M1
```bash
cd "$YTA_ENGINE_REPO"
uv run ytagent --version
uv run ytagent create --help
uv run ytagent draft --help
uv run ytagent production-status --help
uv run ytagent draft-check --help
```

Target operations:
```bash
uv run ytagent create --project-root "$PROJECT" --idea "$IDEA" --language vi --duration 180 --draft-provider none
uv run ytagent draft --project-root "$PROJECT" --provider ollama --model qwen3:8b
uv run ytagent production-status --project-root "$PROJECT" --json
uv run ytagent draft-check --project-root "$PROJECT" --json
```
Do not use a shell to substitute variables; build argv in Python. Use `--provider fixture` for offline draft integration tests.

## Exit code mapping from engine CLI documentation
| Exit | Meaning |
|---|---|
| 0 | Success |
| 1 | Unexpected failure |
| 2 | Invalid input or protected human edits |
| 7 | Provider/model unavailable |
| 9 | Concurrent-run conflict |
| 10 | LLM generation failure |
| 11 | Needs visuals |
| 12 | Approval missing/stale |
| 14 | Research not ready |
| 16 | Human gate or release requirements unmet |
| 130 | Interrupted |

Other engine codes exist (3–6, 8, 13, 15); preserve raw code and stderr in safe diagnostics. For M1, exit 16 is an expected workflow blocker where applicable, not necessarily an application error.

## Verification before implementation
- [ ] Check exact `create` and `draft` flags and behavior; create without draft then draft separately.
- [ ] Capture real JSON output schemas for `production-status --json` and `draft-check --json` using fixture projects; document them here with examples.
- [ ] Inspect exact file names/locations of outline and script (e.g. `outline.md`, `script.md`, JSON counterparts) and their availability during incomplete jobs.
- [ ] Check whether CLI prints JSON to stdout cleanly or mixes logs on stderr; parse accordingly.
- [ ] Confirm `create` collision behavior and project root canonicalization.
- [ ] Confirm draft cancellation/retry/journal recovery semantics and project locking.
- [ ] Record engine version/commit tested and the minimum compatible capabilities.
- [ ] Add fixture integration tests using the real engine, not mocks only.

## Adapter behavior
- Explicit allowlist: version, create, draft, production-status, draft-check. No arbitrary CLI subcommands.
- Use absolute `cwd` engine repo; `asyncio.create_subprocess_exec`, no shell; bounded output and timeouts for read-only commands.
- Return typed results with stdout, stderr, exit code, elapsed time and redacted error classification.
- Do not write directly to engine-owned JSON, draft, approval or state files.
- No `--force`, `--replace-edits`, paid generation or publication in M1.
- If CLI interface mismatches, report incompatibility and document required engine revision rather than silently altering engine repo.

---

## Verified findings (2026-11-20)

**Tested engine:** `levu48/youtube-agent` `main` @ `d1325c4` (`ytagent 0.1.0`). This revision was pinned in [`ENGINE_REF`](../ENGINE_REF) for M1. The pin moved to `573ebdd` for Milestone 2, `fb6bffc` for Milestone 3, `65c5f52` for M4 UI-A, `c089089` for engine V2a, and is now `26c608f` (engine V2b; see Milestone 4 below). The pin is checked by `scripts/test-real-engine.sh` and CI. Python venv at `<engine>/.venv`, uv 0.13.6, macOS arm64. Ollama 11434 with `qwen3:8b` present.

**Invocation.** The UI runs `uv run --no-sync ytagent …` with `cwd=YTA_ENGINE_REPO`. `--no-sync` guarantees the UI never re-syncs/modifies the engine's virtualenv. `PYTHONUNBUFFERED=1` is set so output streams line by line.

### Checklist
- [x] **create**: `create --project-root P --idea I --language vi|en [--duration N] [--tone] [--audience] [--guidance] --draft-provider none`. Exit 0. Writes `input.json`, `state.json`, `render/`. Stdout is a human summary (`created P`, stage lines, `BLOCKER [draft_provider_needed]`). Creates missing parent directories.
  - Existing project → exit 2, stderr `error: P is already a project; use ytagent resume …`.
  - **Existing *empty* directory is accepted** (exit 0). The UI therefore enforces "path must not exist" itself before calling `create`.
  - Idea shorter than 5 characters → exit 2 (`idea: String should have at least 5 characters`). UI validates `idea` length 5–2000.
- [x] **draft**: `draft --project-root P --provider ollama|fixture [--model M] [--from-stage outline|script|storyboard]`. `--provider` defaults to `$LLM_PROVIDER`, so the UI always passes it. Fixture draft completes in ~0.2 s and writes `outline.json/.md`, `script.json/.md`, `storyboard.draft.json`. A second run reports `draft already up to date … (nothing was written)` with exit 0 (cache).
  - Ollama unreachable → exit 7 with `error: cannot reach Ollama at …`.
  - Excluded flags: `--force`, `--replace-edits`, `--section`, `--think`, `--seed`, `--temperature`, `--max-repairs`, `--timeout`, `--idea`/`--language`/… (input overrides).
- [x] **Output streams**: commands write their result to **stdout**; errors as `error: …` to **stderr**; Python `logging` at INFO goes to **stderr** (`%(asctime)s LEVEL name: msg`). With the fixture provider a draft prints nothing until its final summary. With Ollama, the provider logs one INFO line per LLM request (`ollama qwen3:8b section_script: N tokens in, M out, 6.7s`), which the UI streams live. Nothing is synthesized and there is no percentage.
- [x] **production-status --json** (exit 0) — clean JSON on stdout:
  ```json
  {"project_id": "prj-…", "stages": [
    {"stage": "intake", "mode": null, "status": "completed", "detail": "input.json present", "next_action": null},
    {"stage": "draft", "mode": null, "status": "needs_review", "detail": "G1 editorial: not_approved",
     "next_action": "read outline.md/script.md, then ytagent draft-approve --reviewer 'Your name'"}]}
  ```
  Observed draft statuses: `blocked` (before drafting, detail `G1 editorial: missing`) and `needs_review`. Later milestones add stages; the UI renders whatever stages are returned.
- [x] **draft-check --json** — clean JSON on stdout. **Exit 2 when `ok` is false** (artifacts missing), 0 when ok. Keys: `ok`, `artifacts[{path, sha256, state: missing|generated|…}]`, `errors[]`, `warnings[]`, `review_blockers[]`, `approval_status`, `approval_changed[]`, `needs_visuals[]`, `flag_counts{}`, `timing{…, sections[]}|null`, `scenes`. Full examples in `backend/tests/fixtures/engine/`.
- [x] **Artifacts** (fixed names at the project root): `outline.json` (`schema_version: m3-outline-0.1`, `title`, `thesis_or_question`, `language`, `target_duration_seconds`, `sections[{id, role, heading, purpose, key_points[], claims_to_investigate[], estimated_duration_seconds}]`), `script.json` (`m3-script-0.1`, `sections[{outline_section_id, heading, narration, summary, review_flags[], …}]`), `outline.md`, `script.md` (start with an HTML comment; rendered with raw HTML disabled). Drafts are published atomically through the engine's journal, so partial files are not expected; the UI still handles missing/malformed files.
- [x] **Locking/recovery**: the engine takes an exclusive `flock` around short transactions (`storage/locking.py`); contention surfaces as `ConcurrencyError`, exit 9. Every `draft` recovers the publication journal at start (`storage/draft_cache.py`), so an interrupted draft is retried simply by running `draft` again.
- [x] **Cancellation**: `KeyboardInterrupt` is handled in `main()` → prints `interrupted`, exit 130. The UI cancels with **SIGINT** to the process group, then SIGTERM, then SIGKILL after grace periods.
- [x] Exit codes in `src/youtube_agent/errors.py` match the table above.
- [x] Fixture integration tests use the real engine (`backend/tests/integration/`), skipped with a reason when the engine checkout is absent.

### Minimum compatible capabilities
`ytagent --version`; `create … --draft-provider none`; `draft --provider {ollama,fixture} --model --from-stage`; `production-status --json`; `draft-check --json`. The backend checks `--version` at startup and reports `available: false` with a reason if the CLI cannot run.

## Milestone 3: research (engine M5), verified at `573ebdd`

**Status:** verified, read-only, 2026-11-22. This covers the CLI help, the source and the decision log at `573ebdd` (`ytagent 0.1.0`). The engine calls this stage M5 (`docs/milestone-5-research-evidence.md`, D-76…D-87, D-90). The UI calls it M3. The browser workflow needs the engine additions E1–E3 listed at the end of this section; the full contract is in [milestone-3.md](milestones/milestone-3.md).

### Commands at `573ebdd`

| Command | Flags (relevant) | Output | Network | Writes | Job? |
|---|---|---|---|---|---|
| `research-plan` | `--replace-plan`, `--claim-provider {none,ollama,fixture}` (default none), `--model` | text: `research plan {written\|already_current\|kept_edited}: …` | none, unless `ollama` (localhost) | `research-plan.json`; creates the `evidence.json` and `research-review.json` templates | short (≤ the 60 s lock wait); with an LLM, long |
| `research-collect` | `--search-provider {none,fixture,wikipedia}` (default none), `--fetch {auto,none,live,fixture}`, `--languages`, `--claim`, `--max-queries` 0–50, `--max-results-per-query` 0–20, `--max-pages` 0–100, `--concurrency` 1–3, `--timeout`, `--max-seconds`, `--force` | text summary only | wikipedia or live fetch | `research.json`, `snapshots.json`, `pages/*.txt` | long |
| `research-add-url` | `--url`, `--claim`, `--fetch {live,fixture,queue}` (**default live**), `--timeout` | text: `<source_id> <url>: <outcome>[ -> <snapshot_id>]` | live by default | `research.json`, `snapshots.json`, page | short to medium |
| `research-link` | `--claim`, `--snapshot`, `--quote`, `--role`, `--explanation`, `--occurrence`, `--source-type`, `--evidence-root`, translation flags | text: `linked <claim> <role> <snapshot>[start:end]` | none | appends to `evidence.json` | short |
| `research-check` | `--json`, `--write-report` | **JSON** `ResearchReport` (no `revision`) | none | takes the lock, may recover, rewrites both manifests; reports only with `--write-report` | short |
| `research-approve` | `--reviewer`, `--comment` | text | none | `research-approval.json` | short |
| `research-apply` | (none) | text | none | `scenes[].claim_ids` in `storyboard.draft.json` (draft journal) | short |
| `research-export` | `--replace-output` | text | none | `output/sources.md`, `render/research/citation-plan.json`, reports | short |

**Shared behaviour**
- **Errors and stdin.** Every error is `error: <message>` on stderr with an exit code; no research command uses the JSON error envelope. No command reads stdin.
- **Locking and publishing.**
  - All commands take the shared project lock `render/llm/manifest.lock` (60 s timeout, then exit 9). They recover both journals (`render/llm`, `render/research`).
  - They publish through `_publish_research`, which checks hashes taken when the command started and refuses on change (exit 9).
  - No command accepts an expected revision.
- **Exit codes:**
  - 2: invalid input, **and also** a human-edit conflict (`HumanEditConflictError`);
  - 7: provider unavailable; 9: concurrency or recovery; 10: LLM; 12: approval stale or G1 not current;
  - 14: not approvable (`research-check` still prints JSON); 15: partial search failure (results saved);
  - 130: interrupted.
- **Progress.** `research-collect` logs nothing per request; there is only the final summary.

### Files and ownership (D-77)
- **Human-edited:** `research-plan.json` (claims, anchors, leads), `evidence.json` (links), `research-review.json` (per-claim reviews, the completeness attestation, source rechecks). Today they are edited by hand. Only `research-link`, which appends, and `research-plan --replace-plan` write them through the CLI.
- **Tool-owned:** `research.json`, `render/research/snapshots.json`, `render/research/pages/<sha256>.txt` (immutable, content-addressed, NFC), `research-approval.json`, the reports, and `output/sources.md`. A hand-edited tool file is untrusted (`invalid_file`).
- **Schemas** (`research/models.py`, policy `m5-research-2`):

  | Item | Format |
  |---|---|
  | Claim IDs | `^clm-[a-z0-9-]{3,40}$` |
  | Claim kinds | factual, quotation, quantitative, interpretation, editorial |
  | Statuses | unverified, supported_pending_review, verified, disputed, insufficient, editorial_nonfactual |
  | Roles | supports, contradicts, context, mentions_only |
  | Anchors | NFC code-point offsets, plus `excerpt` and `narration_sha256` |
  | Evidence links | `claim_id`, `snapshot_id`, `start`, `end`, `quote`, `role`, `explanation`, `source_type`, `evidence_root`, translation fields. **Links have no ID.** |
  | Snapshots | no licence or permission field |

### Verification, G2 and G1
- **Status is human-only.**
  - No code writes a `ClaimReview`. A missing review means `unverified`, and `suggested_status` is report-only.
  - `verified` requires:
    - a `real_person` reviewer, a timezone-aware time, and a rationale of ≥30 characters and 6 words;
    - a non-fixture `supports` passage;
    - a contradiction resolution;
    - for contested or interpretive claims, two independent roots (encyclopedia, user_supplied and unknown do not count) or an exceptional primary basis, plus a counter-search and a counterargument;
    - for quotations, a verbatim primary passage or a traced translation (D-83).
- **Fixture data.** `fixture_evidence` blocks. So does `fixture_narration`: it blocks when the storyboard's `generated_by` starts with `fixture:`. `draft-edit` does not change that, so a fixture-drafted project can never pass G2 today.
- **Evidence check.**
  - `text[start:end] == nfc(quote)` exactly; snapshot text is re-hashed before use (`snapshot_tampered`).
  - `research-link` finds the quote itself and requires `--occurrence` when it appears more than once.
- **What G2 binds.** The sha256 of input, outline and script; the exact bytes of the three human files; the narration fingerprint; the used snapshot records; the source versions; and `policy_version`.
  - Any change makes G2 `stale`, a non-blocking item.
  - `research-apply` and `research-export` then refuse (exit 12).
  - `storyboard.draft.json` is not bound.
- **G1.** `research-plan`, `research-approve`, `research-apply` and `research-export` need a current G1 (`review.json` hashes of input, outline and script).
  - `research-apply` changes the storyboard, so G1 becomes `stale_after_apply`.
  - `draft-edit` refuses once any research file exists (`downstream_artifacts`, D-117).

### Network (D-80, D-82, D-87)
- **Search.** Wikipedia via the MediaWiki Action API on `vi.`/`en.wikipedia.org`: ≥0.5 s between requests, `maxlag`, retries. No key and no payment.
- **Fetcher.** Any public https URL:
  - all resolved IPs public and pinned; ≤5 redirects;
  - robots.txt checked for every redirect destination;
  - size caps (2 MiB on the wire, 8 MiB decompressed, 400k characters);
  - HTML and plain text only, PDFs metadata-only;
  - 401/403/429 and paywalls recorded, never bypassed.
- **Which URLs `research-collect` fetches.** It fetches every unfetched source relevant to the selected claims (`agents/research.py:682-692`). That includes queued `research-add-url` sources on **any host**, not only Wikipedia results. There is no per-host control.
- **`YTA_HTTP_CONTACT`** adds a contact to the User-Agent. The UI never sets it.
- **`production-status --json`** shows a research row only once G1 is approved: `completed`, `pending` or `needs_review`, with `detail` `G2 research: <gate>`. The gate (`production/gates.py`) is `recovery_required`, `pending`, `needs_review`, `approved_not_applied` or `approved`.

### Gaps for a browser workflow, and the required engine additions
1. **Edits.** There is no structured way to record decisions, edit claims, or edit or remove links. **E2 `research-edit`** brings:
   - the persistent IDs `ev-…` and `rc-…`, `migrate_ids`, and translation operations;
   - recheck update and remove, with rechecks keyed by (source, **cited** snapshot, current snapshot), as the engine already matches them (`checks.py:425`);
   - an explicit `migrate_review_file` upgrade from `m5-review-0.1`, keeping every decision, outdated until confirmed again.
2. **Revisions.** No expected revision; no revision reported. **E1:** `revision` in `research-check --json`, over the G2-bound files, the tool records and the storyboard's narration fingerprint (not the storyboard's bytes, so claim IDs from `research-apply` and shots do not change it). `--expect-revision` on every mutating command; collect and add-url re-check it after the network phase, and the dry-run preview checks it too.
3. **JSON.** Only `research-check` prints it, and exit 2 is ambiguous. **E1:** `--json` everywhere and the error envelope with distinct codes.
4. **Network control.** `research-collect` reaches any queued host, and the Wikipedia client accepts both language wikis, so an API redirect between them would be followed. **E1:** a `--dry-run` fetch-plan preview with `plan_sha256` (hosts as a conservative permission scope), and `--allow-host` enforced on every request and redirect, including Wikipedia API and `robots.txt` redirects (`host_not_allowed`).
5. **Review invalidation.** A review survives changes to its claim and evidence. **E2:**
   - a component review `basis` (claim including flags, anchors, per-link content, snapshots) and blocking `review_outdated`;
   - completeness bound to both the narration and the claim inventory;
   - append-only, hash-chained, retained review history;
   - policy `m5-research-3`.
6. **No offline source; fixture narration is all-or-nothing.** `Source.url` is required and is the identity, and snapshots require `requested_url`/`final_url`. **E3:**
   - **Imported documents.** `research-add-document` creates `doc-` sources without a URL (schemas `m5-research-0.2` and `m5-snapshots-0.2`, with `acquisition: imported`). Provenance is immutable per edition (`document_provenance` on each snapshot; corrected editions via `--new-version-of`), and cited provenance is bound by G2. These sources are excluded from every network path. Imported evidence never counts as an independent root, and counts as primary only with an attestation.
   - **Narration lineage.** Sentence-level lineage with replacement ancestry and tombstones. Nothing in a fixture-drafted project becomes human without `narration-attest`. Lineage is preserved across scene restructuring, fails closed, and is bound by the revision and G2.
   - **Legacy fixture projects.** `narration-provenance-init` initialises fail-closed lineage for projects drafted before E3.
7. **Progress.** Collect is silent. **E1:** a stderr line per search and fetch.
8. **Read contract.** **E1** documents `snapshots.json` and `pages/<sha256>.txt` as stable reads with hash verification.

**Engine status.** All three additions are merged: E1 is engine PR #12 (D-118, `8b1a766`), E2 is PR #13 (D-119, `de1e876`), and E3 is PR #14 (D-120, `fb6bffc`). UI-A pins `ENGINE_REF` to `fb6bffc9b087bbf1782690ade9dc5e050d3d2c99`, the E3 merge, so that UI-B can build on the same engine. UI-A itself uses only E1.

### Verified at `fb6bffc` (UI-A, 2026-11-22)

These facts were checked against the CLI and by the real-engine integration test `test_research_workspace_with_real_engine`.

- **`research-check --json`** prints the report plus `revision`, with no `ok` field. It exits 0 when the research is approvable and 14 when it is not; the report is printed either way. An engine without `revision` predates D-118, and the UI reports `engine_unsupported`.
- **`research-plan --claim-provider=none --expect-revision=R --json`** prints `{"ok": true, "status", "claims", "uncovered", "leads", "revision"}`. It needs a current G1: otherwise the report has the blocking item `editorial_not_current`.
- **`research-collect --dry-run --json`** contacts nothing and prints `{revision, search_hosts, provider_result_hosts, known_targets, hosts, plan_sha256}`. `hosts` is the permission scope: every host the run may contact. URLs queued with `research-add-url --fetch=queue` appear in `known_targets` and in `hosts`.
- **`research-collect` live** needs one `--allow-host=H` per host; without one it exits 2 before contacting anything. Every request and redirect, including `robots.txt`, is checked against the list, and refusals are recorded as `host_not_allowed`. It writes one progress line per search and fetch to stderr (for example `search vi …`). Exit 15 is `partial_search_failure`: some searches failed and the rest was saved.
- **`research-add-url --fetch=queue|live`**: live needs `--allow-host` equal to the URL's host. With the fixture search provider, the UI passes `--fetch=fixture` instead, which serves the engine's `.fixture.invalid` pages offline.
- **Errors** under `--json` are `{"ok": false, "error": {"code", "message", ...}}`. The UI maps `revision_mismatch` (exit 9, with `current_revision`) to `409 revision_conflict`; it also handles `invalid_input`, `concurrency`, `g1_not_current`, `provider_unavailable` and `partial_search_failure`.
- **Reads.** `research.json` (sources), `render/research/snapshots.json` and `render/research/pages/<sha256>.txt`, and `evidence.json` are read only. Snapshot text is served only when its SHA-256 matches the record.
- **CLI interoperability.** After UI jobs, the CLI's `research-check` reports the same revision as the UI.

### Verified at `fb6bffc` (UI-B, 2026-11-22)

These facts were checked against the CLI, the source and the real-engine integration test `test_research_review_with_real_engine`.

- **`research-edit --project-root=P --expect-revision=R --json [--dry-run]`.** The patch `{"operations": [...]}` goes on stdin (≤1 MiB, ≤200 operations, strict: no nulls, no unknown fields).
  - The result is `{"ok": true, status, dry_run, previous_revision, revision, changed_files, created[{op_index, kind, id}], occurrences[{op_index, field, occurrences[{n, start, end, context}]}], check, approval_status}`.
  - A dry run lists every occurrence of a quote, an original quote or an excerpt, and an ambiguous quote is not an error. A real run needs `occurrence` when a quote occurs more than once (`ambiguous_quote`).
- **Refusals** are `invalid_patch` (exit 2), with `details[{loc: "operations.i", msg, code}]`.
  - `code` is the operation's own: `unknown_claim`, `unknown_link`, `unknown_snapshot`, `quote_not_found`, `ambiguous_quote`, `bad_occurrence`, `invalid_reviewer`, `claim_exists`, `duplicate_link`, `recheck_exists`, `not_imported`, `unknown_attestation`, …
  - A broken history is `invalid_patch` with the code `history_tampered`.
  - A `m5-review-0.1` file is `migration_required` for every operation except `migrate_review_file` and `migrate_ids`.
- **`research-check` per claim** reports `status` (an outdated review counts as `unverified`), `review_outdated` (components such as `claim`, `evidence.changed:ev-…`, `basis_missing`) and `outdated_review {status, reviewer, reviewed_at}`.
  - Link references carry `acquisition`, but no link ID, quote or explanation. The UI joins them with `evidence.json`.
  - Items may carry `refs`: `components` for `review_outdated`, and `source_id`, `cited_snapshot_id` and `current_snapshot_id` for rechecks.
- **Text minimums** (`substantive`):
  - a rationale, a contradiction resolution, an exceptional primary basis, an equivalence note and a recheck rationale need 6 words and 30 characters;
  - an explanation, a counterargument, a completeness statement and an attestation statement need 5 words and 25 characters.

  They are applied by `research-check`, not at save time. `narration-attest` alone refuses a statement below 5/25 (`invalid_input`).
- **`research-add-document`** (provenance as flags, text on stdin) prints `{"ok": true, source_id, snapshot_id, supersedes_snapshot_id, chars, revision}`. A duplicate is `document_exists`, with `details {source_id, snapshot_id}`.
- **Narration lineage.** `render/llm/narration-provenance.json` (`m3-narration-provenance-1`) is written by every fixture `draft` and updated by `draft-edit`.
  - Segments store `text_sha256` and a normalised form, not the sentence. The UI recovers the text by splitting the script narration with the engine's sentence pattern and matching SHA-256.
  - `narration-attest` and `narration-provenance-init` print `{"ok": true, status, segments, remaining, recovered, revision}`.
  - Refusals are `lineage_refused` with `details.reason` (`unchanged_fixture_text`, `still_close`, `not_fixture_derived`, `unknown_segment`, `already_initialized`, `not_fixture_project`, `narration_provenance_invalid`).
- **History.** The engine chains entries by `sha256` of its own model dump (`ensure_ascii` JSON). The UI does not re-implement this: `chain_ok` is the absence of the engine's `history_tampered` item.

### Verified at `fb6bffc` (UI-C, 2026-11-23)

Checked against the CLI, the source (`agents/research.py`, `research/checks.py`, `production/gates.py`) and the real-engine integration test `test_g2_success_with_a_genuinely_sourced_document`. `fb6bffc` is still the engine's `main`, so `ENGINE_REF` is unchanged.

- **`research-approve --project-root=P --reviewer=NAME [--comment=…] --expect-revision=R --json`** prints `{"ok": true, status: approved | already_approved, approval {schema_version m5-approval-0.1, reviewer, approved_at, comment, policy_version m5-research-3, bound, snapshot_hashes, claim_statuses, scene_claims, meaning}, revision}`.
  - The revision is checked on the same locked snapshot that is approved. A file changing during the approval is a `concurrency` refusal (exit 9).
  - A placeholder reviewer is `invalid_input` (exit 2), from the engine's `real_person` check.
  - A non-current G1 is `g1_not_current` (exit 12).
  - Blocking items are `not_approvable` (exit 14); the message has one `  - [code] detail` line per item, at most 25.
- **`research-apply --expect-revision=R --json`** prints `{"ok": true, status: published | already_current, scenes_changed, written: ["storyboard.draft.json"], revision}`. Only the scenes' `claim_ids` change, so the research revision is unchanged. Without a current approval it is `approval_stale` (exit 12).
- **`research-export --expect-revision=R --json`** prints `{"ok": true, written, unchanged, revision}`. The paths are `output/sources.md`, `render/research/citation-plan.json`, `render/research/research-report.json` and `render/research/research-report.md`.
  - Before apply it is `not_approvable` (exit 14, "claim IDs are not applied to the scenes").
  - A hand-edited output is `human_edit_conflict` (exit 2), unless `--replace-output` is passed, which the UI never does.
- **After apply:**
  - `production-status` reports the draft stage `needs_review` with `G1 editorial: stale_after_apply`, and the research stage `completed` with `G2 research: approved`.
  - `draft-check` reports `approval_status: stale` and still passes, so `draft-approve` records G1 again.
  - `research-check` adds only the non-blocking note `editorial_storyboard_changed`, and export already succeeds before the G1 re-approval.
- **Before apply,** the research stage is `needs_review` with `G2 research: approved_not_applied`.
- **A G2 from imported documents alone works.** A non-contested factual claim is verified with one real supporting passage; imported documents never count as independent roots, so a contested claim cannot rely on them. A quotation needs a supporting primary passage containing the quoted words or a translation traced to a primary original that is also linked to the claim; for an imported document "primary" needs an attestation of that edition.

## Milestone 4: visuals V1 (engine D-122), verified at `65c5f52` (2026-11-24)

**Pinned engine (for UI-A):** `65c5f52b4428ead00fa01b104ebb69816036d033`, the merge of `youtube-agent` PR #16 (D-122, the visuals CLI contract, with its three review rounds). This is the minimum engine for the M4 UI-A work. The pin has since moved to `c089089` (V2a, next section). The full contract is in [milestone-4.md](milestones/milestone-4.md) (V1); this section records what was checked against the merged engine.

**Required real-engine script.** `ENGINE_SOURCE=https://github.com/levu48/youtube-agent.git scripts/test-real-engine.sh` against a fresh clone at `65c5f52`: integration 8 tests, 0 skipped, 0 failed; E2E 17 passed, 1 allowed skip. Nothing in the UI uses the visuals commands yet, so this shows that M1–M3 still work at the new pin.

**Offline CLI probe** (fresh clone at `65c5f52`, `ytagent 0.1.0`, a fixture-drafted English project, fixture search provider, no network):
- **`visuals-state --project-root=P --json`** exits 0 and prints `{ok, scheme: m4-visuals-state-1, revision, revision_scheme: m4-visuals-revision-1, inputs, evidence_inputs, pending_journals, recovery_required, catalog_trusted, catalog_problems, plan, candidates, selection, clearance_history, applied, integrity, scenes, assets, report, gates: {g1, g3}}`. It writes nothing. Before a plan, G1 is `approved` and G3 `pending`; `evidence_inputs` is `{}` and `recovery_required` false.
- **`visuals-plan --expect-revision=R --json`** prints `{ok, status: written, scenes, by_kind, requires_manual, revision}`. Repeating it with the old revision gives `{ok: false, error: {code: revision_mismatch, exit_code: 9, message}}` (exit 9). The text form of the message is also written to stderr.
- **`visuals-acquire --search-provider=fixture --image-provider=none --dry-run --expect-revision=R --json`** contacts nothing and prints `{ok, dry_run: true, preview, preview_sha256}`, with `preview` = `{scheme, project_id, revision, search_provider, image_provider, scene_ids, queries, generate, max_candidates_per_scene, timeout, concurrency, force, hosts}`. With the fixture provider, `hosts` is `["commons.fixture.invalid", "upload.fixture.invalid"]`.
- **`visuals-acquire … --expect-preview=H`** without `--allow-host` for each previewed host is `invalid_input` (exit 2). With both hosts and the right hash it runs (`ok: true`, per-scene `candidates_available`; 28 candidates, `catalog_trusted` true). A wrong hash is `preview_mismatch` (exit 9).
- **After acquire,** every scene is `apply_state: none` and G3 is `needs_review`.
- **`visuals-import --stdin --title=T --kind=K --provenance=… --expect-revision=R --json`** with bytes that are not an image is refused with the generic code `error` (exit 3, "unrecognised image data (not JPEG, PNG, WebP or TIFF)"), not `invalid_input`. `--kind` is one of `archival`, `document`, `chart`, `generated`.
- **Changing an import's details (verified at `c26267d`).** The engine has no edit for an import's kind, provenance, creator, licence or links. It keeps each import's original at `render/visuals/originals/<original_sha256>.<png|jpg>` (`store_blob`; PNG and TIFF are stored as `.png`, everything else as `.jpg`), and `visuals-state` reports `original_sha256` on the candidate. The candidate ID is `<scene_id>-imp-<processed sha256[:10]>`, so importing that original again with `--stdin` for the same scene **replaces** the same candidate with the new details (checked for a JPEG and a PNG). The rights fingerprint changes, so a recorded clearance stops counting: G3 reports `visuals_invalid` ("rights_fingerprint does not match … review again") until the image is cleared again. Provenance and attribution are not in `visuals-state` (only in `provenance.json` and inside `rights.credit_line`). The UI's **Edit details…** (`POST /projects/{id}/visuals/candidates/{candidate_id}/reimport`) reads the original with no symlinks followed, checks its hash, and runs `visuals-import --stdin` with `--expect-revision`; it refuses a candidate that is not an import, whose image changed (`expected_sha256`), or whose original is missing or altered.

**From the merged source and the engine's contract tests** (`tests/test_visuals_cli_contract.py`, 133 tests; the full engine suite was 1534 passed, 14 deselected, offline). GitHub CI did not run on the engine PR (account billing block), so this rests on local runs:
- **Recovery.** `recovery_required` is true when the `render/llm` or `render/research` journal is pending (`VISUALS_RECOVERY_JOURNALS`, `agents/visuals.py:174`). With `--expect-revision`, plan, acquire (before and after its network phase), import and apply refuse under the lock **before** recovering (`_recovery_guard`, `agents/visuals.py:194`): `recovery_required`, exit 9, `details.journals`, nothing written. Without `--expect-revision`, commands recover first as before.
- **Snapshot.** `visuals-state` and the dry run read through `_inspect` (`agents/visuals.py:355`), retrying up to 3 times (`SNAPSHOT_ATTEMPTS`) before `concurrency`.
- **Evidence documents.** Read once per snapshot per reference (`_State.evidence_sha`, `agents/visuals.py:275`), reported in `evidence_inputs`, not in the revision. The hash recorded at apply is **not** compared with the current document: a V1 limitation, deferred to V2.
- **Applied assets.** `applied.json` has `asset_candidates` (`visuals/models.py:306`). Per asset, `candidate_ids`, `candidate_binding` (`recorded | inferred | ambiguous | missing`) and `candidate_id` (only when exactly one); `rights_reason` adds `candidate_ambiguous` (`agents/visuals_state.py:47-71`).
- **Shared bytes.** Apply refuses with `not_ready` (exit 2) when one asset would get two different rights records, including against an asset still shown by a scene it leaves unselected (`_retained_conflicts`, `agents/visuals.py:1791`). `--replace-assets` does not bypass it.
- **Decision numbers.** Narrate-text is D-121 and the visuals contract is D-122 (`docs/decisions.md` in the engine).

### Verified at `65c5f52` (UI-A, 2026-11-24)

Checked by the real-engine integration test `test_visuals_workspace_with_real_engine` (fixture search provider, offline) and the real-engine E2E journey.

- **Snapshot inputs.** `visuals-state` `inputs` lists the draft files (`input.json`, `outline.json`, `outline.md`, `script.json`, `script.md`, `storyboard.draft.json`, `review.json`, `assets.json`, `research-plan.json`), the visuals files and the three journal manifests, each with its SHA-256 or `null`. The backend re-hashes exactly these, plus `evidence_inputs`, to decide whether its kept snapshot is current.
- **Fixture search.** `--search-provider=fixture` returns placeholder Commons candidates (`placeholder: true`, `rights.status: accepted`) whose stored images are JPEG (1600×900) or PNG, under `render/visuals/candidates/<sha256>.<jpg|png>`. The backend serves them after hashing the bytes and reading the JPEG SOF or PNG IHDR header.
- **Plan.** A chart scene has search off (`search_enabled: false`) and `requires_manual_asset: true`, so the preview has no query for it.
- **Import.**
  - The engine needs at least **480×270** pixels ("image is 320x180; at least 480x270 is required", `invalid_input`, exit 2).
  - Bytes with a PNG signature that do not decode are refused (exit 2 or 3); the backend maps both to `422 visuals_refused` with the engine's message.
  - A valid import is a `manual_review` candidate `<scene>-imp-<10 hex>`, stored re-encoded, and served like any candidate.
- **Recovery.** A `pending` entry in `render/llm/manifest.json` makes `visuals-state` report `recovery_required: true` and a `recovery_required` finding (stage `draft`), and the backend refuses the preview with `checked_by: backend` before running the engine.
- **CLI interoperability.** After the UI's plan, search and import, `ytagent visuals-state --json` from the CLI reports the same revision as the UI.

## Milestone 4: visuals V2a (engine D-123), verified at `c089089` (2026-11-27)

**Pinned engine (for V2a):** `c08908916e97b1d0392d55ad4972b758eb00912f`, the merge of `youtube-agent` PR #17 (D-123: `visuals-edit`, the clearance history and the changed-evidence policy, with one review-correction round). The pin has since moved to `26c608f` (V2b, next section). At `c089089`, G3 still had its `fb6bffc` meaning.

**Required real-engine script.** `ENGINE_SOURCE=https://github.com/levu48/youtube-agent.git scripts/test-real-engine.sh` against a fresh clone at `c089089`: integration 9 tests, 0 skipped, 0 failed; E2E 18 passed, 1 allowed skip (the slow-job cancel test). The UI does not call `visuals-edit` yet, so this shows that M1–M3 and UI-A still work at the new pin.

**Engine verification.** The full offline engine suite was 1603 passed, 14 deselected (the live and paid tests). That includes `tests/test_visuals_edit.py` with 69 tests and `tests/test_visuals_cli_contract.py` with 133. GitHub CI did not run on the engine PR because of the account billing block, so this rests on local runs.

**Offline CLI probe** (fresh clone at `c089089`, `ytagent 0.1.0`; a fixture-drafted English project, approved, planned and searched with the fixture provider; no network):

*The command.* `visuals-edit --project-root=P --expect-revision=R [--dry-run] --json` reads `{"operations": [...]}` from stdin. `--expect-revision` is required. A success prints `{ok, status, dry_run, previous_revision, revision, changed_files, history, check}`:
- `status` is `published`, `already_current` or `would_publish` (dry run);
- `history` lists `[{op_index, id, action, candidate_id}]` for each history entry the patch adds;
- `check` is the evaluation of the edited state, `visuals-check`'s verdict.

*Shots, dry run and revision.*
- **Dry run.** `shots.set` with `--dry-run` gives `would_publish`, `changed_files: ["visual-selection.json"]`. Every path, byte and mtime of the project is unchanged afterwards.
- **Revision prediction.** The real edit (`published`) returns the revision the dry run predicted, and `visuals-state` then reports it.
- **Stale and repeated edits.** Repeating with the old revision is `revision_mismatch`, exit 9, with `current_revision`. Repeating with the new one is `already_current`, `changed_files: []`.

*Refusals.* Each of these is `invalid_patch`, exit 2, with `details[{loc, msg, code}]`:

| Patch | Detail code |
|---|---|
| An unknown candidate | `unknown_candidate` |
| An unknown `op` | Pydantic's tagged-union message |
| `plan.update` switching search on for a chart scene | `not_narrowing` |
| A `clearance.set` whose `expected_rights_fingerprint` is not the catalogue's | `target_changed` |
| A justification or reason that is too short | `reason_too_thin` (the revoke case was observed) |
| A changed clearance-history file | top-level message "`render/visuals/clearance-history.json` is not intact … every edit is refused" |

A narrowing `plan.update` (search off) is `published` with `changed_files: ["visual-plan.json"]`. The `clearance.set` justification needs about six real words. Its acknowledgement must be exactly `CLEARANCE_ACKNOWLEDGEMENT`. Its `basis` is one of `license_confirmed_at_source`, `public_domain_confirmed`, `permission_obtained`, `own_work` and `provider_terms_reviewed`; the last is for generated images only.

*Clearances and history.*
- **What a clearance writes.** A `clearance.set` changes `render/visuals/clearance-history.json`, `render/visuals/manifest.json` and `visual-selection.json`. `history` gives `action: set`, and a second set for the same candidate gives `replaced`.
- **History in `visuals-state`.** `clearance_history` is `{schema_version, entries}`. Each entry is `{id: ch-NNNNN, seq, prev_sha256, action, candidate_id, at, by_reviewer, reason, clearance, ...}`; the first `prev_sha256` is `null`. It is `null` before any clearance.
- **Tampering.** Editing an entry by hand is reported in `clearance_history_problems` ("modified outside the tool").
- **Evidence.** The cited local evidence file appears in `evidence_inputs` with its SHA-256, or `null` once it is removed.

*Rights of an applied asset*, for an import with complete licence metadata, cleared with `permission_obtained` and a local evidence file, selected and applied:

| State | `rights_current`, `rights_reason` |
|---|---|
| applied | `true`, `null` |
| evidence file edited | `false`, `evidence_changed` |
| evidence file removed | `false`, `clearance_invalid` |
| original bytes put back | `true`, `null` |
| `clearance.revoke` | `false`, `clearance_revoked` (asset files untouched; G3 also reports `image_rights_not_cleared` while the candidate is selected) |
| a new `clearance.set`, **no apply** | `true`, `null` |

**Notes for UI-B:**
- **Incomplete metadata.** An import cleared *without* creator, licence and source URL stays `rights_verified: false` in `assets.json` after apply, and a later clearance does not change that. The engine requires complete evidence fields for a human attestation (`_rights_decision`, `evidence_complete`). The clearance dialog should show the candidate's missing evidence fields before the reviewer clears it.
- **Unrelated edits still succeed.** A `visuals-edit` on another scene succeeds while an evidence file differs from its recorded hash. The changed evidence is reported in the asset facts; it does not block that edit.
- **Concurrency.** A `concurrency` refusal (exit 9) can come from an input or evidence file changing during the edit. Treat it as "reload and retry", like `revision_mismatch`.

## Milestone 4: visuals V2b (engine D-124), verified at `26c608f` (2026-11-27)

**Pinned engine (for V2b):** `26c608f3347062faffb2ff1b015f0aa260758056` (pinned until the N1 bump below), the merge of `youtube-agent` PR #18 (D-124, owner decision 5, with one review-correction round). This is the minimum engine for M4 UI-B. Engine V1, V2a and V2b are all merged.

**Required real-engine script.** `ENGINE_SOURCE=https://github.com/levu48/youtube-agent.git scripts/test-real-engine.sh` against a fresh clone at `26c608f`: integration 9 tests, 0 skipped, 0 failed; E2E as reported in the PR. The UI does not drive `visuals-edit` or apply yet, so this shows that M1–M3 and UI-A still work with the new G3.

**Engine verification.** The full offline engine suite was 1624 passed, 14 deselected (the `ollama`, `local_tts` and `network` markers). That includes `tests/test_visuals_g3.py` with 21 tests. GitHub CI did not run on the engine PR because of the account billing block, so this rests on local runs.

**What changed for the UI.** No command, JSON shape, exit code, file format or revision changed. G3 (`visuals-state` `gates.g3`, and `production-check`/`production-status`) now requires applied, intact, currently cleared images, and adds three finding uses:

| Code | When | Detail (example) |
|---|---|---|
| `visuals_not_applied` | A scene has a selection whose `apply_state` is `selected_not_applied`, `changed_since_apply` or `draft_edited`. One finding names every such scene, and `artifact` is `storyboard.draft.json`. | "G3: 8 scene(s) do not show their selection in the draft: scene-001 (selected_not_applied), …". The next action is `ytagent visuals-apply` (with `--replace-shots` for hand-edited shots), then `draft-approve`. |
| `applied_image_problem` | An image the draft shows, existing shots included, fails the release check (`asset_problem`), or its rights are no longer current for a reason other than revocation. | "img-… (scene-001): image bytes no longer match their content address" or "… its rights are not current (evidence_changed)" |
| `image_rights_not_cleared` | Also used for an applied image whose clearance was revoked, even when no selection names it any more. | "img-… (scene-001): the rights clearance of the image it was applied from was revoked" |

**Release.** `production-check --mode release` blocks an image whose rights are no longer current with `image_not_releasable` ("img-…: rights are not current (clearance_revoked)"). The release image check reads one consistent snapshot, with `storyboard.json` as one of its inputs. It is read again if anything changes, and raises `concurrency` (exit 9) if the project keeps changing.

**Offline CLI probe** (fresh clone at `26c608f`; a fixture-drafted English project with 8 scenes, each given an imported image with complete licence metadata, cleared with `own_work` and selected in one `visuals-edit`; no network):

| Step | G3 | Release image blockers |
|---|---|---|
| selected, not applied | `needs_review`: `visuals_not_applied` (8 scenes, `selected_not_applied`) | n/a |
| `visuals-apply` | `ready`, no findings | n/a |
| `draft-approve`, `draft-export` | `ready` | none |
| `clearance.revoke` of one, still selected | `needs_review`: `image_rights_not_cleared` twice (the selected candidate and the applied asset) | n/a |
| that scene's selection cleared (`shots.clear`) | `needs_review`: `image_rights_not_cleared` for the asset only | `image_not_releasable` "rights are not current (clearance_revoked)" |
| a new `clearance.set`, no apply | `ready` | none |
| an applied image's bytes changed | `needs_review`: `applied_image_problem` "image bytes no longer match their content address" | n/a |

**Notes for UI-B:**
- **Re-approve after every apply.** After apply → `draft-approve` → a selection change → a second apply, G3 reports `visuals_invalid` ("review.json was replaced since planning …") until the draft is approved again. This comes from the existing plan and approval binding, not from D-124, and also happens at `c089089`. The UI should send the reviewer to approve the draft again after each apply.
- **G3 is the authority.** The gates panel shows the engine's G3 findings as reported. The UI-A note "G3 does not require the selection to be applied" is removed, because it no longer describes the pinned engine.

### Verified at `26c608f` (UI-B, 2026-11-27)

Checked by the real-engine integration test `test_g3_success_with_genuinely_licensed_images` (offline, fixture draft) and the real-engine E2E journey:
- **Acknowledgement.** The backend's copy of the clearance acknowledgement (`app/visuals_schemas.py`) is accepted by the engine verbatim; the test asserts the view carries it and every clearance succeeds with it.
- **Full G3 path.** Three public-domain Commons images (`backend/tests/fixtures/visuals/SOURCE.md`) are imported per scene by kind (`archival`, `document`, `chart`), with source URL, creator, licence name and URL, and attribution. One `visuals-edit` with a `clearance.set` (`public_domain_confirmed`, evidence the Commons page URL) and a `shots.set` per scene publishes them; `history` has one `set` per clearance. The evaluation is then `render_ready` with no unpublishable images. `visuals-apply` at that revision publishes with `rights_unverified: []`; every scene is `applied_current` and G1 `stale_after_apply`. After `draft-approve`, G3 is `{status: ready, findings: []}`, and `production-status` reports `G3 visuals: ready` and `G1 editorial: approved`.
- **Release.** After `draft-export`, `production-check --mode release --json` lists no `visuals`-stage, `image_not_releasable`, `fixture_image` or `credit_incomplete` blockers.
- **Refusals.** A second apply at the spent revision is `revision_mismatch` (`409 revision_conflict`). Other bytes under a cleared candidate's file are reported as `integrity: mismatch`, G3 is no longer ready, and a new clearance is refused with `image_integrity`.
- **Browser.** In the E2E journey on the real engine, an import is cleared in the bound dialog, selected, saved, validated and applied; the applied image is served from the asset endpoint at its hash.

## Importing your own text (engine D-141), merged as `de55ce7` (2026-12-31)

**Pinned engine:** `ENGINE_REF` is now `de55ce73fc03a8e4f09cac384841bf3fb75779a6`, the squash merge of `youtube-agent` PR #35 (D-141; its eight owner decisions approved as proposed on 2026-12-30). Its tree is identical to the PR's commit `ca35011`, on which the engine's full suite passed locally (2428 passed, 14 deselected). Its GitHub CI did not run (account billing). The studio reports "update the engine", refuses every import with `502 engine_unsupported` and does not offer "My own text" on an engine without `draft-import`.

- **Command.** `ytagent draft-import --project-root P --as script|notes --expect-revision R [--dry-run] --json`, the Markdown on stdin (at most 256 KiB of UTF-8); `ytagent draft-import --template` prints the blank template (no project). `--expect-revision` is always required: `draft-check --json` reports a `revision` for a project with only `input.json` too.
- **Template.** `# Title` (required), an optional `Thesis:` line, then 2–40 `## Section` headings, each with an optional `Purpose:` line, `Key points:` and `Claims:` lists and its narration paragraphs. The engine also accepts Vietnamese labels (`Luận điểm:`/`Câu hỏi:`, `Mục đích:`, `Ý chính:`, `Cần kiểm chứng:`). Bold and italic markers are removed; links, images, HTML, tables and code are refused with their line. At least two sections, not one: the outline check needs an opening and a conclusion.
- **Script mode.** Writes outline.json, script.json, their Markdown views and storyboard.draft.json at once, with `generated_by: "human:draft-import"` (state `edited` in `draft-check`). Scenes get placeholder `generic` briefs with a `visual_brief_needed` flag; `next` names `draft --from-stage storyboard`, which replaces the briefs and keeps the narration byte for byte. Refused with `downstream_artifacts` (exit 9) once visuals, research or an export exist. `replaced_edits` lists the outline, script or storyboard files a person had edited that the import replaces. A duration outside the target's accepted range and no `Claims:` are warnings, not refusals.
- **Notes mode.** Saves `source-notes.md` (1–30,000 characters) and records its SHA-256 in input.json (`source_notes_sha256`); `next` names `draft --from-stage outline`. Never refused for later-stage work. When a person wrote or edited the outline or script, a warning says that `draft --from-stage outline` replaces them only with `--replace-edits`. `draft-check --json` gains `source_notes {path, sha256, state: ok|changed|missing, characters} | null`; `draft` refuses notes changed or removed by hand. Inputs without notes stay byte-identical.
- **Errors.** `{"ok": false, "error": {code, exit_code, message, ...}}`: `invalid_import` (exit 2, `details [{line, code, msg}]`), `invalid_input` (2), `human_edit_conflict` (2), `revision_mismatch` (9, `current_revision`), `downstream_artifacts` (9, `paths`), `concurrency` and `unresolved_publication` (9).
- **Studio.** `GET /projects/{id}/draft/import`, `POST …/draft/import/preview`, `POST …/draft/import` and `GET /draft-import/template` (see `api-contract.md`). The flag allowlist for `draft-import` is `--project-root --as --expect-revision --json --dry-run --template`; `--as` must be `script` or `notes`; `--replace-edits` stays forbidden everywhere except one confirmed exception, approved by the owner on 2026-12-31: a draft from the author's source notes (`draft --from-stage outline --replace-edits`), built only by the draft argv builder from the outline stage, sent only when the request carries `confirm_replace_edits: true` and `draft-check` reports draft files a person wrote or edited. Without the confirmation the studio reports `edits_protected` with those files. The same confirmed draft can be started later with `POST /projects/{id}/draft/regenerate-from-notes` (Draft page: **Write the draft from notes…**).
- **New project.** The form creates the project as before (`create … --draft-provider none`), reads the revision from the import view, imports, and queues the follow-up. A refused import leaves the project and hands the text to its Draft page.
- **Fake engine.** `fake_draft_import.py` mirrors the order and JSON above on a subset of the parser; the fake `draft --from-stage storyboard` keeps an imported script, and the fake `draft` from an earlier stage refuses an imported script without `--replace-edits` (not in mode `no_draft_import`).
- **Verified at `de55ce7`** (and before at `ca35011`). `test_draft_import_with_real_engine` passed against a clone: a link refused at line 4 with nothing written, a dry run (2 sections, 1 claim, `out_of_range` for 180 s), the import with the fixture storyboard job (narration kept, bold removed, claims in the outline, `draft-check` ok), `confirm_required` before replacing, notes recorded without a draft job over the imported script (`edits_protected`, with the files) and read by the CLI's `draft-check`, then the confirmed draft from the notes (`--replace-edits`, fixture) replacing the imported script (`generated_by` the fixture model, `draft-check` ok). The browser journey, including the confirmation dialog, passed on both engines.

## Text slides (engine D-140), merged as `fa52685` (2026-12-30)

**Pinned engine:** `ENGINE_REF` is now `fa52685a480029cd0362f7d0aedc937a1498b268`, the squash merge of `youtube-agent` PR #34 (D-140; its eight owner decisions approved as proposed on 2026-12-30). Its tree is identical to the PR's commit `ccee196`, on which the engine's full suite passed locally (2361 passed, 14 deselected). Its GitHub CI did not run (account billing). The studio hides the Slide section, and refuses the slide job with `502 engine_unsupported`, on an engine without `visuals-slide`.

- **Engine behaviour.**
  - `ytagent visuals-slide --project-root P --scene S [--provider ollama|fixture] [--model M] [--ollama-url U] [--renderer basic] --expect-revision R --json` asks the model for one slide and stores it as a candidate. JSON: `{ok, candidate_id, scene_id, markdown, heading, bullets, origin: "llm", provider, model, placeholder, renderer, local_path, sha256, revision}`. It selects nothing. A fixture slide is a placeholder: never publishable and not reviewable.
  - The text is a Markdown subset: one `# heading` (at most 80 characters) and 1–6 `- bullet` lines (at most 90 each); at most 4000 bytes; no links, images or HTML.
  - Candidates: `source_type` and `kind` are `slide`; IDs are `<scene>-slide-<sha256[:10]>`; rights `accepted` ("Own text slide"); `candidate.slide {markdown, heading, bullets, origin (llm | human), renderer, author, provider, model, based_on, font}`.
  - `visuals-edit` operations:
    - `slide.set {scene_id, markdown, reviewer, renderer?, based_on?, place?, duration_seconds?}` stores a person's slide (`origin: human`, author = reviewer) and, with `place`, places it;
    - `slide.place {candidate_id, place: beginning | end | whole, duration_seconds?}` (2–30 s, default 5; `whole` makes the slide the scene's only shot and takes no duration);
    - `slide.review {candidate_id, expected_candidate_sha256, reviewer}` records a person's review of model text in `visual-selection.json` `slide_reviews`.
    - The result gains `slides: [{op_index, candidate_id, scene_id, sha256}]`.
  - Placement: a slide is only the first or last shot, or the only one. Placing a slide at an end that already has one replaces it. When no other image remains, the slide is the whole scene and a duration is refused (`slide_placement`, "…omit duration_seconds or choose the other images first").
  - Refusals (as `invalid_patch` item codes): `slide_invalid`, `unknown_renderer`, `invalid_reviewer`, `wrong_scene`, `not_a_slide`, `slide_placement`, `too_many_shots`, `review_not_needed`, `placeholder`, `target_changed`; `clearance.set` / `clearance.bypass` on a slide is `not_applicable`.
  - An unreviewed model slide used as a shot is listed in `report.unpublishable` ("no person has reviewed it"). Applied slides have `rights_basis` `self_authored`.
- **Detection.** `ytagent --help` lists `visuals-slide` (cached with the subcommand list). The capability shows as `visuals-slide` in `GET /system/engine`. When the list cannot be read, the studio assumes the pinned engine.
- **API.** `POST /projects/{id}/visuals/slides` (job `visuals-slide`); the slide operations in `POST /projects/{id}/visuals/edit`; the view's `editing.slides` and `editing.slide_limits`; `candidate.slide`, `selection.slide_reviews` and the edit result's `slides` are passed through. See `api-contract.md`.
- **UI.** Each scene card has a **Slide** section: Write with the model (Ollama or the offline fixture; a job with live logs), a heading and 1–6 bullet fields with character counts, the slide image by hash, the origin badge, Save (`slide.set` based on the current slide), a placement choice with seconds on screen, Place the slide (`slide.place`) and **I reviewed this slide's text** (`slide.review`). The gallery labels slides and offers no Clear rights, Bypass or Use as a shot for them.
- **Fake engine.** `visuals-slide` and the three operations mirror the engine above, including the placement rules (not in mode `no_slides`).
- **Verified at `ccee196`.** `test_slides_with_real_engine` passed against a clone: a fixture slide job (placeholder, PNG served by hash), a refused review of the placeholder, `slide.set` based on it for the whole scene (author, Vietnamese heading, publishable), an end slide replacing the lone slide, the refused duration on a lone slide (`slide_placement`), and the refused bypass (`not_applicable`).

## Leftover rights clearances and regenerated drafts (studio only, 2026-12-30)

- **Leftover clearances.**
  - After a new search or a new plan, `visual-selection.json` can keep rights clearances for candidates the catalogue no longer has. `visuals-check` reports each as "rights clearance for … unknown candidate". That is an error, so the visuals cannot be checked or applied.
  - The studio offered Revoke only on a candidate's card, so these could not be removed.
  - The Visuals page now lists them and removes them in one `visuals-edit` of `clearance.revoke` operations, with a reviewer and a reason, at the loaded revision. The engine's revoke needs only the clearance, not the candidate.
  - Checked on a copy of a real project at `fabe129`: the errors disappear, and `visuals-apply` then publishes.
- **"Draft regenerated: apply again".**
  - After a regenerated draft (D-137), a scene has no shots in the draft while `applied.json` still lists its old ones. The engine reports `draft_edited` for this as well as for hand-written shots.
  - When the draft has no shots and applied ones exist, the studio now shows "Draft regenerated: apply again" instead of "Images edited by hand in the draft".
  - `visuals-apply` publishes such a scene without `--replace-shots`: it refuses only when the draft has shots of its own. Checked on the same copy.

## Scene image kinds and the visual style (engine D-139), merged as `fabe129` (2026-12-30)

**Pinned engine:** `ENGINE_REF` is now `fabe129835722e507f90ce8ca69a536f369c804b`, the squash merge of `youtube-agent` PR #33 (D-139; its six owner decisions approved as proposed on 2026-12-30). Its tree is identical to the PR's commit `7856b99`, on which the engine's full suite passed locally (2324 passed, 14 deselected). Its GitHub CI did not run (account billing).

- **Problem it fixes.** The model picks each scene's image kind (`archival`, `document`, `chart`, `illustration`, `generic`) from the narration alone; the brief's guidance never reaches that step. A person could not ask for real photographs, nor change a kind the model got wrong, so the visual plan kept refusing sources that did not fit the kind.
- **Engine behaviour.**
  - `draft-edit` accepts `{"storyboard": {"scenes": [{"id", "visual_kind"}]}}` with `visual_kind` one of `archival`, `document`, `chart` (none allows generated images). A kind-only patch is allowed even with later-stage files; a patch that also changes the outline or script is refused as before.
  - The kind change rewrites the scene's `authenticity_note` and drops the rule-made "illustration of a named subject" flag. It makes the G1 approval out of date, and the visual plan must be made again.
  - The JSON report's `storyboard` gains `kinds_changed`. An unknown scene is `invalid_patch` with `details[].loc` `storyboard.scenes.N.id`.
  - `create --visual-strategy {mixed,archival}` records `visual_strategy` in `input.json`. `draft --visual-strategy` overrides it for one run. Without the flag, `draft` uses `input.json` (unknown values read as `mixed`).
  - `archival` adds a preference for real photographs and documents to the scene-kind prompt; `mixed` leaves the prompt byte-identical, so the cache still hits.
  - `input-edit` still refuses `visual_strategy`: changing `input.json` would make the script stale (D-55).
- **Detection.** `ytagent draft --help` lists `--visual-strategy` (cached with the subcommand list). If it is missing, the API refuses these requests with `502 engine_unsupported` and the controls are hidden. The capability shows as `visual-strategy` in `GET /system/engine`.
- **API.**
  - `POST /projects` and `POST /projects/{id}/draft-jobs` accept `visual_strategy` (`mixed` | `archival`).
  - `POST /projects/{id}/draft/edit` accepts `storyboard.scenes[]`.
  - `GET /projects/{id}/brief` adds `visual_strategy` and `visual_kinds_supported`.
  - The draft view adds `scenes` (`id`, `outline_section_id`, `visual_kind`, `description`) read from `storyboard.draft.json`, plus `visual_kinds_supported`.
- **UI.**
  - New Project and Generate Draft have a **Visual style** select. A draft run sends the style only when it differs from the project's.
  - The draft's Validation tab has **Scene image kinds**: a kind per scene, saved in one engine edit at the loaded revision. Illustration and generic are shown as the current value but cannot be chosen. The panel is disabled while text edits are unsaved or a job runs.
- **Fake engine.** `draft --help` lists the flag (not in mode `no_visual_kinds`). `create` records `visual_strategy`. `draft-edit` applies kind patches as above.

## Planning visuals again after the draft changed (engine D-138), merged as `b5daab5` (2026-12-30)

**Pinned engine:** `ENGINE_REF` is now `b5daab513a062541735ea6acc1b508852912ced4`, the squash merge of `youtube-agent` PR #32 (D-138; its five owner decisions approved as proposed on 2026-12-30). Its tree is identical to the PR's commit `321e3dc`, on which the engine's full suite passed locally (2303 passed, 14 deselected). Its GitHub CI did not run (account billing).

- **Problem it fixes.** After a regenerated draft (D-137) the visual plan no longer matches the draft's scenes, and the engine refuses every `visuals-edit` (shots, clearances, bypasses) and search with "visual-plan.json scenes do not match storyboard.draft.json scene IDs and order". `visuals-plan` fixes the plan, but before D-138 `visual-selection.json` kept entries for scenes that no longer exist ("unknown scene"), a G3 blocker nothing supported could clear.
- **Engine behaviour.** Every successful `visuals-plan` makes the selection list exactly the draft's scenes: entries for removed scenes are dropped (`selection_dropped`, `selection_dropped_with_shots`), new scenes get empty entries (`selection_added`), and every other choice, note and clearance is kept. `visuals-state --json` gains `selection_unknown_scenes`. All additive.
- **UI.** The visuals page shows a notice when the engine reports `report.plan_fresh: false` or a non-empty `selection_unknown_scenes`, with **Plan visuals again** (the existing `POST /projects/{id}/visuals/plan` job, at the loaded revision; never `--replace-plan`). With a stale plan, Search, Import, Clear image rights and Bypass image rights are disabled with that reason, instead of failing in the engine. Without a current G1 the notice links to the draft. On an engine before D-138, planning again still fixes the plan but leaves the leftover selection entries.
- **Fake engine.** `visuals-plan` rewrites a stale plan and reconciles the selection as D-138 does; `visuals-state` reports `plan_fresh` and `selection_unknown_scenes`; `visuals-edit` is refused while the plan is stale.

## Regenerating after applied images or claim links (engine D-137), merged as `67fbd78` (2026-12-29)

**Pinned engine:** `ENGINE_REF` is now `67fbd78c5eaa15f1e21e001ef0a1288e923335a0`, the squash merge of `youtube-agent` PR #31 (D-137; its five owner decisions approved as proposed on 2026-12-29). Its tree is identical to the PR's commit `f97f2bd`, on which the engine's full suite passed locally (2298 passed, 14 deselected). Its GitHub CI did not run (account billing).

- **Problem it fixes.** `visuals-apply` and `research-apply` publish `storyboard.draft.json` as not tool-written, so `draft` refused every regeneration after one image or claim link was applied ("these files were edited after generation … storyboard.draft.json … Pass --replace-edits"). The UI never passes `--replace-edits`, so after a brief edit (D-136) the draft could not be generated again from the UI, and editing, approval and export stayed refused.
- **Engine behaviour.** `draft` now regenerates when it can prove the storyboard differs from its own last storyboard only by shots exactly as `render/visuals/applied.json` records them and claim links exactly as `research-approval.json` maps them. The new storyboard has no shots or claim links. Image files, `assets.json`, `applied.json`, the selection and research files keep their bytes. Any other storyboard change (a changed shot, an edited brief or narration, hand-written shots or links) is still refused as before.
- **Output.** A warning in the draft log, for example "storyboard.draft.json is regenerated without the images applied by visuals-apply (scene-003); the images, assets.json and the research are kept. Plan and apply them again for the new draft (D-137)." The run report gains `dropped_bindings` (`draft` has no `--json`; the UI shows the log).
- **UI.** No API change. The project page's "brief changed" notice says applied images and research links are not carried over and must be applied again.
- **Real check.** On a copy of a project with one applied image and an edited brief, `draft --provider ollama --model qwen3:8b --from-stage outline` published the new draft with that warning, and `draft-check` then passed with `input_changed_since_draft: false`.

## Editing the project brief (engine D-136), merged as `67696b2` (2026-12-29)

**Pinned engine:** `ENGINE_REF` is now `67696b2e21cbff0f731cc32837d435995c63b56f`, the squash merge of `youtube-agent` PR #30 (D-136; its seven owner decisions approved as proposed on 2026-12-29). Its tree is identical to the PR's last commit `f452535`, which only records the approval on top of `ba68f32`. The PR was reviewed by an independent reviewer (one round; the engine change found correct). The engine's full suite passed at `ba68f32` in two independent local runs (2291 passed, 14 deselected). Its GitHub CI did not run (account billing).

- **Command.** `ytagent input-edit --project-root P --expect-revision R [--dry-run] [--json]`, a JSON object on stdin (UTF-8, at most 64 KiB): `{"idea"?, "audience"?, "tone"?, "editorial_guidance"?, "target_duration_seconds"?}`. `null` (or blank text) clears audience or guidance. Validated with `DraftInput`'s own bounds, types strictly. Under the shared draft lock (waits up to 60 s, then `concurrency`), with the draft revision. Writes only `input.json`, as one journalled generation; every other field (language, visual strategy, voice) and every other file keep their bytes.
- **Success.** `{ok, dry_run, project_root, run_id, changed, input, previous_revision, revision, approval_stale, approval_status, draft_needs_regeneration, warnings}`. Unchanged values: `changed: []`, nothing written.
- **Errors.** `invalid_input` (exit 2) with `details: [{loc, msg}]` for the request (unknown keys, any `language`, types, bounds, empty or malformed JSON), checked before any project file is read; `invalid_input` without details for a missing or invalid input.json; `revision_mismatch` (exit 9, `current_revision`); `concurrency` and `unresolved_publication` (exit 9).
- **What goes stale.** The G1 approval (review.json binds the input hash, D-55). `draft-check` exits 2 with "script.json was written with a different input.json …" until the draft is generated again, so `draft-edit`, `draft-approve` and `draft-export` are refused meanwhile (the draft page shows the engine's reason). The research plan, a research waiver or bypass and the visual plan bind the input hash too; the visuals and narration revisions embed the draft revision.
- **draft-check addition.** `input_changed_since_draft: bool | null`: the script's recorded input hash differs from input.json (`null` without a script or a recorded hash).
- **Regenerating.** `draft --from-stage outline` (no `--idea`, no `--replace-edits`) uses the new brief when the outline and script are not hand-edited. A hand-edited outline: `--from-stage script` keeps it. A hand-edited script (by hand or with draft-edit): `draft` refuses (`human_edit_conflict`, "these files were edited after generation … would be overwritten … Pass --replace-edits to overwrite them"), changes nothing, and the UI's draft job fails with that message in its log. The UI never passes `--replace-edits`.
- **UI.** `GET/POST /projects/{id}/brief`, an "Edit brief…" dialog on the project page and the draft page, and a notice on the project page while `input_changed_since_draft` is true. The fake engine implements `input-edit` (with `FAKE_REVISION=1`) and the draft-check field.
- **Real-engine check** (`test_edit_brief_with_real_engine`): the changed fields only; other files byte-identical; the draft flagged until generated again from the outline; a stale revision and `language` refused; a hand-edited script kept when a draft job from the script stage is refused.

## Deleting a project (engine D-135), merged as `f2352d2` (2026-12-29)

**Pinned engine:** `ENGINE_REF` is now `f2352d2d2662614157332e816c370d27ac8d6802`, the squash merge of `youtube-agent` PR #29 (D-135; its eight owner decisions approved as proposed on 2026-12-29). Its tree is identical to the PR's last commit `81a9b55`. The PR was reviewed by an independent reviewer (one round; its documentation points fixed in `9f3bbb4`; `81a9b55` records the approval). The engine's full suite passed at `2fe5821` (2206 passed, 14 deselected); later commits changed an `lstat` failure path and docs, after which the 32 `project-delete` tests and ruff passed. Its GitHub CI did not run (account billing).

- **Command.** `ytagent project-delete --project-root P --confirm-name NAME --json`. It moves the project directory into the Trash with one `os.rename` (`~/.Trash`, or `YTAGENT_TRASH_DIR` when set), never deleting anything. Destination `<trash>/<name>`, or `<name> YYYY-MM-DD HH.MM.SS` (then ` 2`, ` 3`…) when taken.
- **Success.** `{ok: true, project_root, name, trashed_to}`, exit 0.
- **Refusals** (`{ok: false, error: {code, exit_code, message, details?}}`), first failing check wins: `invalid_input` (exit 2, NAME is not the folder's own name, or `..` in P); `not_a_project` (exit 2: missing, a symlink, not a directory, no regular `input.json` and `state.json`, or P is `/`, home, the Trash or inside it); `trash_unavailable` (exit 2: the Trash missing, a symlink, on another volume, or the rename failing); `busy` (exit 9, with `details.lock` and, for the run lock, `details.run`). The engine holds, without waiting, the production run lock, the draft store lock (draft, research and visuals writes), the narration cache lock and the preview lock across the rename.
- **Writers without a lock.** A draft's LLM call and the network phase of `visuals-acquire` and `research-collect` hold no lock while they work, and would recreate part of the project at the old path when they publish. The studio therefore refuses Delete (and Archive) while any job for the project is queued or running, and holds the project's reservation during the delete so no job can start.
- **UI.** Archive is the studio's own: `archived_at` in its database (migration 3), a read-only guard on every state-changing request, and the Archived filter. Delete calls the command above and then forgets the project. `YTAGENT_TRASH_DIR` is passed through to the engine only so that the E2E server and the real-engine test move deleted projects into a temporary folder; the studio never sets it otherwise. The fake engine moves the folder into `YTAGENT_TRASH_DIR` or `.fake-trash` beside the projects.
- **Real-engine check** (`test_archive_and_delete_with_real_engine`): archiving refuses a draft job and leaves the project's files as they were; a wrong name is refused before the engine; delete moves the folder (with `input.json` and `state.json`) into the test Trash and the project is gone from the studio; a second project of the same name goes beside the first.

## One-click bypasses with only a name (engine D-134), merged as `de317a6` (2026-12-28)

**Pinned engine:** `ENGINE_REF` is now `de317a6f48c5c430dc6ff1966bbbb5babc60f00e`, the squash merge of `youtube-agent` PR #28 (D-134; its six owner decisions approved as proposed on 2026-12-28). Its tree is identical to the PR's last commit `85fe331`. The PR was reviewed in two rounds by an independent reviewer (round 2 approved). The engine's full suite passed at `58c59d8` (2174 passed, 14 deselected); `85fe331` changed only docs. Its GitHub CI did not run (account billing).

- **What changed.** `research-waive --reviewer N --bypass --expect-revision REV --json` records the D-133 waiver with only the name (`bypass: true`, empty reason and acknowledgement); the engine refuses `--reason`, `--acknowledge` or `--revoke` with it. `visuals-edit` adds `clearance.bypass {candidate_id, expected_candidate_sha256, expected_rights_fingerprint, reviewer}`: a clearance with `bypass: true` and nothing else, refused where a D-132 waiver is (AI-generated images; a CC BY licence missing its creator or attribution), but not for complete details. Applied, its rights basis is `human_bypass`; the report warns "<id>: rights NOT reviewed: bypassed with one click by <reviewer> (no reason, evidence or licence check)"; the credits say "NOT REVIEWED". An applied image whose clearance is replaced by one labelled as less reviewed (bypass < waiver < attestation) is not current (`rights_reason: rights_basis_changed`) until `visuals-apply` runs again.
- **UI.** `commands.research_bypass_args` (single-line reviewer, `--bypass`); `POST /research/bypass` (`reviewer`, `confirm` only); the `ClearanceBypass` op schema (strict: any other field is `422`). The research panel adds "Bypass research…" (offered where "Waive research…" is; a dialog with the name only) and shows an active bypass as "Bypassed: G2 passed without verified research" ("Bypassed by X … with one click, no reason given"; "Revoke the bypass…"). The visuals toolbar adds "Bypass image rights…": every image that still needs a clearance, by default those used as shots, minus those the engine would refuse (listed with the reason), recorded in one `visuals-edit` publication with the name only. A bypassed clearance is labelled "Rights bypassed: NOT reviewed" in the gallery; `rights_basis_changed` has its own words.
- **Fake engine.** `--bypass` and `clearance.bypass` with the engine's refusals, warning and basis, and `rights_basis_changed`.
- **Gate results:** real engine at `de317a6`: integration 17 passed, E2E 22 passed and 2 skipped (the same skips as before). Offline: backend 686 passed, 17 skipped; vitest 322; fake E2E 24 passed.
- **Real-engine check** (`test_one_click_bypasses_with_real_engine`): a research bypass through the UI passes G2 and `research-check` says so in the engine's words; the engine refuses `--reason` with `--bypass`; an import bypassed with only a name is applied as `human_bypass` with the warning the fake uses.

## Publishing without verified research (engine D-133), merged as `f9539b4` (2026-12-28)

**Pinned engine:** `ENGINE_REF` is now `f9539b4c06e60843fbe477644025cd4414f949c3`, the squash merge of `youtube-agent` PR #27 (D-133; its six owner decisions approved as proposed on 2026-12-28). The merge's tree is identical to the PR's last commit `866ef96`. The engine code is the same as at `867fce0`; the commits after it changed only tests and docs. The PR was reviewed by an independent reviewer in five rounds; rounds 4 and 5 approved. The engine's full suite passed at the first commit `0cc80b8` (2136 passed, 14 deselected). Later commits were checked with the research, production and CLI suites (676 passed at `867fce0`) and the waiver tests (40 passed at `9c82600`). Its GitHub CI did not run (account billing).

- **What changed.** `research-waive --reviewer N --reason R --acknowledge TEXT [--revoke] --expect-revision REV --json` records a named reviewer's decision to pass G2 without verified research (`research-waiver.json`, tool-owned). The acknowledgement must be the engine's exact sentence (`research-check --json` `waiver.acknowledgement`); the reason must be a real explanation (at least 40 characters and six words). It needs a current G1 and is refused when the research is approved and current. G2 is then `waived` (a warning, `research_waived`); the release shows no source labels, has no `sources.md`, and its credits, report and G4 checklist say the research was not verified. The waiver binds the input, outline, script, narration and the research files as they were (narration lineage included): any later change or research work makes it `stale` (G2 blocked until it is recorded again), and restoring the exact waived bytes makes it apply again. `research-approve` supersedes an active or stale waiver for good (`waiver_superseded` in its result). `--revoke` keeps the record, marked revoked. While G2 is waived, `resume` neither plans nor collects research.
- **Results and refusals.** `{ok, status: waived | already_waived | revoked | already_revoked, waiver, revision}`. `research_waiver_refused` (exit 2: nothing to waive, nothing to revoke, or superseded), `invalid_input` (exit 2), `g1_not_current` (exit 12), `revision_mismatch` (exit 9).
- **UI.** `research-waive` is allowlisted (`commands.research_waive_args`, `research_waive_revoke_args`: single-line reviewer, `--reason=`, `--acknowledge=` as single elements; never `--acknowledge` with `--revoke`). `POST /research/waive` and `/research/waive/revoke` run it at the loaded revision; `research_waiver_refused` maps to `409`. The research page has a "Publish without verified research" panel (shown when the engine reports a waiver state, once G1 is current or a waiver exists): the waiver's state in words, who waived or revoked it and why, "Waive research…" (reviewer, reason with the engine's rule as guidance, the engine's statement to agree to; offered only with a current G1 and unless the research is approved and approvable, as the engine decides) and "Revoke the waiver…" (reviewer, optional reason; offered whatever G1's state, as the engine allows). Each dialog is bound to the revision it was opened at, so a change meanwhile is the engine's revision conflict. The page header says "Waived: G2 passed without verified research" instead of "G2 not approved" while a waiver is active. An active waiver warns that any research change makes it out of date, and so does "Prepare claims". G2 `waived` is labelled "Waived: research not verified" in a warning tone, never as plain success. An engine before D-133 reports no `waiver`, and the panel is not shown.
- **Fake engine.** It records, binds, revokes and supersedes a waiver as the engine does, with the engine's refusals and its reason rule and wording (six words of two or more letters, no placeholder-like text), reports `waiver` in `research-check` and G2 `waived` in `production-status`. As the engine, its `production-status` now reports `G2 research: pending` (status `pending`) once G1 is current, before any research.
- **Gate results:** real engine at `f9539b4` (and earlier at `9c82600` and `867fce0`): integration 16 passed, E2E 22 passed and 2 skipped (the same skips as before). Offline: backend 677 passed, 16 skipped; vitest 315; fake-engine E2E 24.
- **Real-engine check** (`test_research_waiver_with_real_engine`): the UI's copy of the acknowledgement is the engine's; a thin reason and the wrong acknowledgement are refused; revoking with no waiver is `research_waiver_refused`; a waiver makes G2 `waived` in the UI, `research-check` and `production-status`; revoking blocks it again; preparing claims after a new waiver makes it `stale`.

## A rights clearance may waive incomplete evidence (engine D-132), merged as `9d22d60` (2026-12-27)

**Pinned engine:** `ENGINE_REF` is now `9d22d60cfb080216e072b616e99b084d5b449c66`, the squash merge of `youtube-agent` PR #26 (D-132, its five decisions approved by the owner on 2026-12-27). It was reviewed by an independent reviewer in three rounds, the last with no findings. The merge's tree is identical to `f645db8`. The engine's full suite passed at `8d8e999` in the author's local run (2115 passed, 14 deselected); later commits were checked with the targeted tests (201) and docs. Its GitHub CI did not run (account billing).

- **What changed.** A visual rights clearance may carry `evidence_waiver`: the reviewer's reason for confirming the rights although the licence details or documentary evidence are incomplete. With a waiver, `evidence` may be empty, and the acknowledgement must be the engine's stronger `CLEARANCE_WAIVER_ACKNOWLEDGEMENT` (also in the clearance template as `waiver_acknowledgement_text`). The reason follows the justification rule (about six real words). A valid waived clearance makes the rights verified with the basis `human_attestation_waived`. The visual report warns about each selected waived image ("rights attested by … without complete evidence (evidence waived: …)"), the credits say "without complete evidence", and the release check labels it as not tool-verified.
- **Refusals** (`clearance_invalid`, in the engine's words): an AI-generated image (`source_type` `generated`, or imported as generated) cannot waive; "nothing to waive" when the licence details are complete (licence name and URL, creator, source page, credit line) and evidence is given; a CC BY-family licence still needs its attribution and creator for the credit, which a waiver cannot replace. An import always has a credit line (built from its title and creator when no attribution is given), so for an import only a missing creator triggers this.
- **Patch.** `visuals-edit` `clearance.set` takes `evidence_waiver` (optional) and `evidence` (default empty). A null value is refused, so an absent waiver is omitted.
- **UI.** The view's `editing.waiver_acknowledgement` carries the engine's text (a copy, proven equal by the real-engine test). `clearance.set` accepts `evidence_waiver` and an empty `evidence`; the backend refuses, before the engine, a clearance with neither evidence nor a waiver, and forwards only the fields given. The single "Clear rights…" dialog offers "Waive the evidence" only when something is missing and the image is not AI-generated; a CC BY image without its credit shows why it cannot. The bulk "Clear image rights" dialog has a third evidence choice, "Waive the evidence", under which images the engine would refuse (AI-generated, or a missing CC BY credit) are not selectable, each with its reason; so are images whose details are complete, by the page's own rule (the engine would accept a waiver there without evidence, but it would only record a weaker basis than an ordinary clearance). In both, the statement switches to the waiver text and must be confirmed again, and a reason is required. The gallery shows a waived clearance's reason, and what the engine's report says of it, never the recorded clearance alone: "Rights attested without complete evidence (waived)" only while the report carries the engine's warning for that image (an image used as a shot), "Waived clearance not accepted by the engine" when the report has an error for that clearance (for example after Edit details changed the rights fingerprint), and otherwise "Clearance waives the evidence" with a note that the engine reports on it once the image is used as a shot. The engine's warning also shows in the report's warnings. The missing-details warnings now list the engine's five fields (licence name, licence URL, creator, source URL, credit line), as `evidence_complete` does. An engine before D-132 refuses `evidence_waiver` in its own words; the pinned engine has it.
- **Fake engine.** It validates a waiver as the engine does (the reason by the engine's explanation rule, the acknowledgement, the three refusals in the engine's words), keeps it in the clearance, reports the warning for selected images, and applies with `rights_basis` `human_attestation_waived`. As the engine, it now builds an import's credit line, checks a recorded waiver again on every read, reports a recorded clearance it does not accept as a report error, and counts an ordinary clearance as verified rights only when the details are complete (`evidence_complete`), so offline tests see the difference a waiver makes.
- **Real-engine check** (`test_clearance_evidence_waiver_with_real_engine`): an import with no licence details is cleared under a waiver with no evidence (the ordinary acknowledgement is refused first), selected and applied. The report warns with the reviewer and reason, the applied asset's rights are current, and `assets.json` records `human_attestation_waived`.
- **Real-engine gate at `9d22d60`:** integration 15 passed; E2E 21 passed, 2 skipped (the same skips as before). Offline: backend 669 passed, 15 skipped; vitest 302; fake-engine E2E 23. Re-run after review round 1 with the same results at the real engine.

## Removing an import deletes its unused files (engine D-131), merged as `f0e45b0` (2026-12-27)

**Pinned engine:** `ENGINE_REF` is now `f0e45b0f25b93072102524af3e1943c226447563`, the squash merge of `youtube-agent` PR #25 (D-131), reviewed by an independent reviewer (one round; its P2 and P3s fixed in `fecb859`). The merge's tree is identical to `fecb859`. The engine's full suite passed at the first commit `378ad06` in the author's local run (2090 passed, 14 deselected). At `fecb859`, the owner chose to merge on the targeted tests (34 remove tests, 257 related visuals tests) instead of a second full run. Its GitHub CI did not run (account billing).

- **What changed.** After `visuals-remove` takes an import out of the catalogue, the engine deletes its image (`render/visuals/candidates/<sha256>.<ext>`) and original (`render/visuals/originals/<sha256>.<ext>`) unless something else still uses them. That is another candidate with the same bytes (for example, the same file imported for another scene), or a clearance (visual rights, in the selection, `applied.json` or the history, or the voice clearance) citing the file as evidence, matched by file identity. Altered files and symlinks are left untouched. The draft's own copy in `assets/images/` is never touched. Importing the same file again stores it again and brings back the same candidate ID.
- **Result.** `{ok, candidate_id, scene_id, sha256, revision, deleted_files, kept_files, notes}`. `kept_files` now lists only intact files still in use; `notes` says why each file was not deleted.
- **UI.** The remove route passes `deleted_files` and `kept_files` through (only image-store paths), and `notes` redacted and capped. `deleted_files` is `null` when the engine has no such field (an engine before D-131, which keeps every file). The dialog says that from D-131 on the engine deletes the image files unless something else uses them, and that it says afterwards what it did. The success message says "Its image files were deleted." only when the engine gave no notes and kept nothing; otherwise it says not all were deleted and shows the engine's notes under the message for 20 seconds, as given (still used, cited as evidence, left untouched because altered or a symlink, or a failed delete). With an older engine it says that this engine version keeps the image files. The fake engine deletes the same way as the engine: only the image at its own content address, never a symlink or a file whose bytes do not match its name, which it reports with the engine's wording.
- **Real-engine gate at `f0e45b0`:** integration 14 passed; E2E 21 passed, 2 skipped (the same skips as before).
- **Real-engine check** (`test_visuals_workspace_with_real_engine`): the removed import's files are listed in `deleted_files` and are gone from disk, `kept_files` and `notes` are empty, the catalogue is still trusted, and the same ID comes back after importing the file again.

## Removing an unused import (engine D-130), merged as `204be84` (2026-12-26)

**Pinned engine:** `ENGINE_REF` is now `204be84e757381f1df2aec870f12ee982160665e`, the squash merge of `youtube-agent` PR #24 (`visuals-remove`, D-130), approved by an independent reviewer after three review rounds. The engine's full suite passed locally (2086 passed, 14 deselected); its GitHub CI did not run (account billing).

- **`visuals-remove --project-root P --candidate ID --expect-revision R --json`** removes one of the reviewer's own imports from `candidates.json` and `provenance.json`, recorded in the visuals manifest so the catalogue stays trusted. It needs `--expect-revision`. Result: `{ok, candidate_id, scene_id, sha256, revision, kept_files}`. The content-addressed image and original stay on disk and are listed in `kept_files` when present with their bytes; importing the same file again for the same scene brings back the same candidate ID (checked through the API on the real engine).
- **Refusals** (nothing written): `recovery_required` and `revision_mismatch` (exit 9), the import readiness checks (`g1_not_current`, `catalog_untrusted`, `invalid_input`), `unknown_candidate` (exit 2), `not_removable` (exit 2: a search or generated candidate), and `candidate_in_use` (exit 2) with `details.uses`, each `{kind: shot|clearance|applied, scene_ids, message}`. `applied` means the draft shows the image (bound through `applied.json` `asset_candidates`, or by its bytes when no binding was recorded); an image a later apply replaced can be removed.
- **UI.** `visuals-remove` is allowlisted (`commands.visuals_remove_args`: one `--candidate=` element matching the candidate ID pattern). The visuals view reports `editing.remove` from the engine's own command list, so an older engine offers no **Remove…** button and the route refuses with `engine_unsupported`. `POST /projects/{id}/visuals/candidates/{candidate_id}/remove` takes `expected_revision` and `expected_sha256`, refuses before any engine command on recovery, another revision or another image, and maps `candidate_in_use` (409, with the uses), `not_removable` (409) and `unknown_candidate` (404).
- **Real-engine check** (`test_visuals_workspace_with_real_engine`): `not_removable` for a search result; `candidate_in_use` with `("shot", ["scene-005"])` while the import is chosen; removed once the shot list is cleared, its kept files on disk and the catalogue still trusted; the same ID back after importing the file again.

## Milestone 6: G4 contract P2 (engine D-129), verified on PR #23 at `9ef2221` (2026-12-21), re-checked at `776cafc` (2026-12-24); merged as `c26267d`

**Pinned engine:** `ENGINE_REF` is now `c26267d7645b13fba2c441f487aab0646c752c89`, the squash merge of `youtube-agent` PR #23 (P2, D-129), approved by an independent reviewer after two review rounds (2026-12-24). Its tree is identical to the PR head `776cafc`. UI-B (the release studio) was built and tested against the PR head `9ef2221` (a scratch clone), and re-checked at the current head `776cafc` and still works on `bf795b5`: without P2, `production-state` has no `final_review.history`, so the studio reports `review_supported: false` and records no G4 from the browser; builds, plans, the candidate's video and captions work on both.

### Facts UI-B relies on
Captured from the real engine at `9ef2221` along the whole release path (a synthetic, fully approved project from the engine's own test helpers, with its in-process test voice; no CLI fixture provider reaches a releasable candidate, decision 9):
- **`production-review --json --expect-revision R --expect-candidate C --reviewer N --decision approve|reject [--comment T] [--confirm-checklist]`.** Success (exit 0): `{ok, status: "recorded", decision, reviewer, reviewed_at, comment, candidate_manifest_sha256, candidate_video_sha256, checklist_confirmed, checklist, history_entry {id: "fr-00001", seq, action}, observed_external_change, completed_pending, history_reset, previous_revision, revision, meaning}`. Approving without `--confirm-checklist` is `invalid_input` (exit 2). Refusals: `candidate_changed` (exit 9, `details {expected, current}`), `revision_mismatch` (9, `current_revision`), `concurrency` (9), `recovery_required` (9), `production_blocked` (16; no candidate: `details.findings` with `candidate_missing`), `release_blocked` (16, `details.findings`), `history_tampered` (2, `details.problems`).
- **The candidate build stops for G4.** `resume --mode release --through package` writes the candidate (`render/production/release/final-candidate.mp4`, `captions.srt`, `captions.vtt`, `candidate-manifest.json`) and exits 16 with `production_blocked`, message "stopped at package (needs_review) before completing package", and `details.findings`: warnings (for example `caption_readability`) and one G4 blocker (`needs_final_review`; while the current decision is a rejection `final_review_rejected`, for any candidate, a new one included, because the engine reports a rejection before it compares candidates (`orchestrator.py`, P2); for an approval of another candidate `final_review_stale`). The release `package` stage is then `needs_review`.
- **`production-state` after a build and after each decision:** `candidate {manifest, manifest_sha256, video, files {path: {path, sha256, size, intact}}, current}` (the files are the video, both caption files, `output/sources.md`, the staged credits and QA report, and `render/production/release/chapters.json` and `chapters.txt` when built with chapters); `final_review {status, findings, review, checklist, meaning, history {file, sha256, intact, problems, entries, pending, changed_outside_tool}}`, with G4 reported at once after a decision (no `resume` needed). The release gate map's G4 is the status code, or `approved by <name>`.
- **The plan.** A release dry run lists `reconcile` first; with every stage current, `composite` and `package` are `checked_at_run_time`, `would_rebuild` is false, and the package's reasons state G4 now ("G4 now: needs_final_review: …" or "G4 now approves the current candidate; it applies only if the run rebuilds the very same candidate"). Its `preflight` holds blockers only.
- **Publishing** is a second `resume --mode release --through package` after the approval: exit 0, every stage reused but `package`, `deliverables` with `output/video.mp4`, both caption files, credits, sources, the reports and `package.json`; the package is `mode: release`, `qa.release_ready: true`, with `candidate_manifest_sha256` and `final_reviewer`; `production-check --mode release` then reports `release_ready: true` with no blockers.
- **The candidate manifest is content-addressed**, so an identical rebuild keeps its digest (and the approval); any change (narration settings, chapters) gives a new candidate that needs a new review.

### Verified at `9ef2221`
- Real-engine integration (the production test, with UI-B's release refusal and G4 `candidate_missing`) passed; Playwright E2E 21 passed, 2 skipped (the allowed slow-job cancel test, and the fake-only release journey). The same results on `bf795b5`, where G4 is not offered from the browser.

### Re-checked at `776cafc` (engine review rounds 1 and 2)
- No field UI-B reads changed. What changed: a decision is pending only while the marker names the history's last entry **and** the review file is still the one that entry started from (`previous_file_sha256`, and not what it records); a file changed by hand after the write (deleted included) is a hand change, not pending, and is not written back, except when it is returned to exactly the bytes the decision started from (for a first decision: deleted), which reads as pending and is completed. Each entry's reviewer, comment and candidate digests must agree with the review it wrote, or the history is `history_tampered`. After a history reset, `observed_external_change` is false. A release dry run with G4 `final_review_pending` adds the package reason "the run first completes the pending decision, then judges G4 on it".
- The fake engine follows all of these. The real-engine production integration test passed at `776cafc`.

## Milestone 6: production CLI contract P1 (engine D-127), verified at `bf795b5` (2026-12-20)

**Pinned engine:** `ENGINE_REF` is now `bf795b5a22109cda031552f9bd06bff603d9f5f8`, the engine's `main` after two merges:
- `ba810bf`, the merge of `youtube-agent` PR #21 (D-127, UI M6 prerequisite P1), approved by an independent reviewer after seven review rounds. Its tree is identical to the PR head `7ee33a7`.
- `bf795b5`, the merge of PR #22 (D-128, `ytagent pronunciations`), merged after #21.

This is the minimum engine for M6 UI-A. When the pin was bumped (#34) the UI called nothing P1 added; the M6 production studio (UI-A, PR #35) calls it as described under "Facts UI-A relies on" below. The production commands P1 adds are specified in `docs/milestones/milestone-6.md`. D-128 (`pronunciations`) is not called.

**Nothing the UI calls today changed behaviour on a project the engine wrote.** Visible differences:
- **The run lease names its holder.** `narrate`, `narration-settings` and `voice-clearance set`/`revoke` take the lease as before. While it is held, the engine also writes `render/production/run.json` (`p1-run-1`: the command, its process id and start time), so a read-only command can report a run in progress. It is an engine file; the UI does not write it. A busy lease is still `concurrency` (exit 9).
- **`production-status`** (the UI reads it for the overview) refuses a project whose production records are symbolic links, resolve outside the project, or are not regular files (`invalid_input`, exit 2), before reading anything. An unexpected failure of a production `--json` command now prints one `internal_error` JSON envelope (exit 1). Neither happens on a project the engine wrote.
- **New commands** (`production-state`, `production-review`, the P1 options on `resume` and `production-check`, and `pronunciations`) appear in `ytagent --help`; capability detection ignores commands it does not use.

**Engine verification (P1).** CI was not available: GitHub Actions is blocked by the account's billing; every run for the PR ended with 0 steps executed, which is not a test result. The owner accepted the engine's full non-live suite on the exact final code in place of CI: 1,988 passed, 0 failed, 14 deselected (the live tests), 27 min 13 s, macOS 27.0 arm64, Python 3.12.16, on `7ee33a7`. It has not been run on Linux. PR #22 was not part of that run; the UI real-engine tests below ran on the merged `main`, which includes it.

### Verified at `bf795b5` (2026-12-20)
- **Real-engine script:** `scripts/test-real-engine.sh` (a fresh clone of the local engine at the pin), with the existing UI tests unchanged: integration 13 passed (0 skipped); Playwright E2E 20 passed, 1 skipped (the allowed slow-job cancel test).

### Facts UI-A relies on (M6, PR #35)
- **Commands:** `production-state --json`, `production-check --mode M --json`, `production-metrics [--run ID] --json`, and `resume --project-root P --through package --mode preview --expect-revision R --json --render-workers N [--max-work-disk-gb G] [--chapters] [--voices-dir D] [--dry-run]`. Capability detection requires all four in `ytagent --help`; `production-state` must carry `schema_version: "p1-production-state-1"`, a 64-hex `revision` and `modes`.
- **The dry run takes no lock.** While another command holds the lease it still returns a plan, with `run` set; a pending publication gives `stops_at: "recovery"` with a blocker finding. The backend refuses both before building, from a fresh `production-state`.
- **Gate values** (`modes.*.gates`), as `gates.py` and `orchestrator.gate_map` word them: G1 `missing | invalid | not_approved | approved | stale_after_apply | stale | recovery_required`; G2 `pending | needs_review | approved_not_applied | approved | recovery_required`; G3 `pending | needs_review | ready`; voice `none | catalog_accepted | human_attestation (voice-clearance.json) | not_cleared (<rights>)`; G4 `not applicable (preview)`, `approved by <name>`, or the code of the finding that stops it (`candidate_missing`, `candidate_invalid`, `needs_final_review`, …).
- **`production-state` does not judge inputs.** A stage stays `completed` after, for example, a narration settings change; only `resume` (and its dry run) decides that it runs again. The studio shows the state as reported and the dry run's actions and reasons.
- **Stage rows** are listed only for stages with records; once any media stage ran, all five appear. After SIGINT the running stage is `interrupted` (`error_code: "KeyboardInterrupt"`), later ones `stale` with `why`, and `last_failure` reads "<stage>: interrupted".
- **Error codes on `resume --json`:** `invalid_input` (2), `revision_mismatch`, `recovery_required`, `settings_changed` and `concurrency` (9), `production_blocked` (16, `details.findings`), `interrupted` (130, SIGINT), `terminated` (143, SIGTERM), `internal_error` (1), and `ffmpeg_missing`, `provider_unavailable`, `voice_not_installed`, `g1_not_current`. Exit 16 from `resume` is always `production_blocked`; the JSON is indented, so a long refusal can exceed the job's kept stdout tail, and the backend then infers the code from the exit status.
- **Media paths:** the preview video is `render/production/preview/preview.mp4` and its WebVTT captions `render/production/preview/captions.vtt`; both are served only at these paths, by hash. The package's `output/preview.mp4` is a copy and is not served.
- **Pairing:** the engine records no link between the composite and the captions it was built from (the composite's fingerprint covers the render outputs and the overlay plan, not the captions), and it never invalidates a later stage's record when an earlier one runs again: a CLI `resume --through captions`, a stop between the two stages, or a failed composite after successful captions leaves the old, intact video with new captions, possibly both `completed`. A reused stage keeps its old `started_at` and `finished_at`, and captions can be rebuilt while the composite is reused (deleted caption files, or a changed captions fingerprint): a genuine pair whose composite is older than its captions. Both are built from the render's outputs, and a change to the narration audio re-runs render. So the studio pairs them only when render, captions and composite are all `completed`, the composite's `started_at` is at or after render's `finished_at`, and the captions' `finished_at` is too: at `bf795b5` the captions stage (like package) records no `started_at`, only `finished_at` (captured from a real preview build). A CLI `resume --through captions` after a change, or a build stopped before the composite, leaves the composite started before the new render finished. Two false negatives are known: render re-ran with identical bytes and the composite was reused; and a render stage reused after an interrupted run gets a new `finished_at`, because the engine stamps a reused stage whose status was not `completed` (`orchestrator.py:511-515` at `bf795b5`), so an older composite and captions look stale. The page reads the stage records to say why the captions are withheld: a composite older than the render is rebuilt when the preview is built again (the plan lists it as checked at run time, not as a stage to run), captions older than it are re-run, and if a build then reuses every stage the records cannot show the pair until an input changes. The dry run cannot show this: a composite older than the render is `checked_at_run_time` and `would_rebuild` stays false, so the build dialog says only that no stage is known to need a rebuild and that composite and package are checked when the build runs. Review rounds 3 to 5.
- **Stale rows:** a stage after one that is not completed, or that has no record, is `stale` ("the earlier X stage is not run"). Only earlier stages are judged.
- **For the next pin:** at `bf795b5` the dry run's `preflight` holds only blockers, and the UI refuses a build on any preflight finding. If a later engine adds warnings there, refuse only on blockers and unknown severities (the backend's `_finding` must then stop mapping an unknown severity to `info`).
- **Real-engine tests at `bf795b5`** (PR #35): integration 14 passed, including the production preview test with a stop; Playwright E2E 21 passed, 1 skipped (the allowed one).

## Milestone 5: narration N2 (engine D-126), verified at `9adbd1d` (2026-12-04)

**Pinned engine:** `ENGINE_REF` is now `9adbd1dc97bb157d5e235ce8db073621af8fd885`, the merge of `youtube-agent` PR #20 (D-126, UI M5 prerequisite N2, after three review-correction rounds). The merge's tree is identical to the PR head `fe00616`, which the engine results below were measured on. This is the minimum engine for M5 UI-B. UI-A runs unchanged on it.

**Nothing UI-A calls changed behaviour.** `narrate`, its cache key and manifest, publication, recovery, `resume`, `narration-settings`, `voices` and every gate are unchanged. `gates.voice` is byte-identical to `32b4979` for 13 clearance cases (the engine's golden file `tests/data/n1_voice_gate_golden.json`). A project narrated with `32b4979` keeps every scene `current` and reusable (0 syntheses). What is visible to UI-A:
- **`narration-state` gains three keys:** `previews`, `previews_problem` and `voice_clearance` (below). The backend passes the snapshot through as a dict, so the extra keys are harmless.
- **The revision covers two more files:** `render/tts/voice-clearance-history.json` and `render/tts/voice-clearance.pending.json`. Both are in `inputs`, so the backend's snapshot cache (`NarrationSnapshots._current`) already notices a clearance written from the CLI. A project with no clearance history has the same files as before, but the revision is opaque to the UI in any case.
- **New error codes**, all exit 2 unless noted: `target_changed` (exit 9), `clearance_invalid`, `not_clearable`, `history_tampered`, `pending_conflict`, `unknown_clearance`. A busy preview is `concurrency` (exit 9) with `details.reason: preview_running`. None can come from a command UI-A runs.

`ytagent --help` lists two new commands, `narrate-preview` and `voice-clearance`; capability detection ignores commands it does not use.

### Commands added at `9adbd1d`
| Command | Writes | Result (`--json`) |
|---|---|---|
| `narrate-preview --project-root P --scene S --expect-revision R [--provider local\|fixture] [--voice ID] [--speed S] [--loudness L] [--pause-{sentence,paragraph,comma,semicolon}-ms N] [--voices-dir D] --json` | only `render/tts/preview/<sha256>.wav` and its `index.json` (`m5-narration-preview-index-1`), under `render/tts/preview/.lock`. No run lease, no draft lock; nothing published; not part of the revision | `{ok, status: synthesised\|cached, scene_id, revision, preview{…, cache_key, audio_sha256, …}, matches_project_settings, published: false, note}` |
| `voice-clearance set --project-root P --expect-revision R --reviewer NAME --expected-weights-sha256 H --evidence E… --rationale T --acknowledgement A [--expires-at ISO] [--voices-dir D] --json` | `voice-clearance.json` (D-95 format, unchanged), the hash-chained history, through the journal `voice-clearance.pending.json`; under the run lease | `{ok, status: "recorded", action: set\|replaced, voice{id, provider, model_weights_sha256}, clearance, history_entry{id, seq, action}, observed_external_change, history_reset, history_committed, reconcile_required, reconcile_problem, superseded_pending, previous_revision, revision, refresh_required, refresh_error, release}` |
| `voice-clearance revoke --project-root P --expect-revision R --reviewer NAME --reason T [--voices-dir D] --json` | as `set`; removes `voice-clearance.json` | as `set`, with `status` and `action` `"revoked"` and `clearance: null` |

**`narration-state` additions:**
- **`previews`:** every kept preview (at most 30), newest last, each with `current` (its key is what `narrate` would use for that scene now). `previews_problem` describes a damaged cache; nothing in the cache can make `narration-state` fail. Informative only: serve a preview WAV by its `audio_sha256`, verified, never by trusting the index.
- **`voice_clearance`:** `{file, present, sha256, clearance, problem, source: none|voice_clearance|hand_written|changed_outside_tool, history_file, history_problems, history[{id, seq, action, at, by_reviewer, observed, reason, voice_id, …, history_reset?}], pending}`. The rights judgement stays `voice.release` (the gate); show both, never derive one from the other.

### Facts UI-B relies on
- **Preview refusals**, first failure wins, nothing written: `invalid_input`, `recovery_required`, `revision_mismatch`, `g1_not_current`, the scene, the effective settings, `provider_unavailable`, `voice_not_installed`, `ffmpeg_missing`, then `tts_failed` (exit 8). Errors in other scenes do not block a preview. Overrides are validated like `narration-settings` and are never saved. `narrate` never reuses a preview.
- **The preview lock is waited for 1 s.** A second preview is refused (`concurrency`, `preview_running`). The UI must not queue previews behind it.
- **Previews are not in `inputs`.** A preview made from the CLI does not invalidate the backend's kept snapshot; UI-B must read `narration-state` afresh after its own preview job, and on request.
- **Clearance binding.** `set` clears the voice the project's settings resolve to, bound to `--expected-weights-sha256` (the dialog sends the `voice.model_weights_sha256` it showed). If the installed weights differ: `target_changed` (exit 9). `not_clearable` gives `details.reason`: `placeholder`, `accepted`, `rejected` or `unresolved`. `clearance_invalid` gives `details.problems` (the gate's own rules).
- **Partial commit is a success.** `history_committed: false` with `reconcile_required: true` means the clearance is in effect and the history step is pending (`voice_clearance.pending` in `narration-state`); the next `voice-clearance` command completes it. Show it as done, with the pending note.
- **Withdrawal is never blocked.** A damaged history or an unrecoverable journal refuses `set` (`history_tampered`, `pending_conflict`) but not `revoke`, which reports `history_reset` or `superseded_pending`.
- **After a write**, `refresh_required: true` (`revision: null`) has the same meaning as for `narration-settings`: read `narration-state` before the next write.
- **Polling (the deferred N1 measurement).** A 30-minute project (65 scenes, 1,747 s of audio): `narration-state` takes 3.6 s in process and 3.8 s as the CLI (309 KB of JSON), unchanged on repeat. The UI must not poll it: read it on load, on request, after a write and after a job, as UI-A already does.

### Verified at `9adbd1d` (2026-12-04)
- **Real-engine script:** `ENGINE_DIR=<fresh clone at the pin> scripts/test-real-engine.sh`, with the existing UI tests: integration 12 passed (0 skipped); Playwright E2E 19 passed, 1 skipped (the allowed slow-job cancel test), including the UI-A narration journey on the real engine.
- **Engine, at the identical PR head `fe00616`:** engine CI run #65 passed (lint; tests on macOS 15 in 36 min and Ubuntu 24.04 in 51 min). N2 tests: `tests/test_narration_preview_clearance.py`, `test_narration_n2_review.py`, `test_narration_n2_round3.py`, `test_narration_n2_round4.py`.
- **Not yet done:** a real Piper smoke test of `narrate-preview` and `voice-clearance set` with `vi_VN-vais1000-medium`. It is part of UI-B's acceptance.

## Milestone 5: narration N1 (engine D-125), verified at `32b4979` (2026-11-28)

**Pinned engine:** `ENGINE_REF` is now `32b497935563a3916ea13c546c11756661f23b80`, the merge of `youtube-agent` PR #19 (D-125, UI M5 prerequisite N1, after three review-correction rounds). The merge's tree is identical to the PR head `de75230`, which the engine's results below were measured on. This is the minimum engine for M5 UI-A. (N2 was merged later; see the section above.)

**Nothing the UI already calls changed behaviour.** The UI does not run `narrate`, `resume` or `voices` before M5, and `narration-attest` / `narration-provenance-init` are unchanged. Two engine changes are visible only to a caller of those commands:
- **`resume`:** an omitted `--tts-provider` now takes the provider in `narration-settings.json`.
- **JSON error codes:** for a missing voice or missing ffmpeg, the code in other `--json` commands is now `voice_not_installed` / `ffmpeg_missing` instead of `invalid_input` / `error`. The exit codes are unchanged.

`ytagent --help` lists two new commands, `narration-state` and `narration-settings`. The UI's capability detection (`subcommands()`) ignores commands it does not use.

### Commands at `32b4979`
| Command | Writes | Result (`--json`) |
|---|---|---|
| `narration-state --project-root P [--voices-dir D] --json` | nothing: no lock, directory, recovery or report | `{ok, scheme: "m5-narration-state-1", revision, revision_scheme, inputs, audio_inputs, image_inputs, pending_journals, tts_pending, recovery_required, manifest_problem, source, language, gates.g1, settings, settings_source, settings_problem, limits, provider, voice, voice_problem, tools, scenes[], publication, timing, narratable, blockers[], publication_note}` |
| `narration-settings --project-root P [--provider local\|fixture] [--voice ID] [--speed S] [--pause-{sentence,paragraph,comma,semicolon}-ms N] [--loudness L] [--reset] [--expect-revision R] --json` | `narration-settings.json`, under the run lease | `{ok, status: written\|already_current, settings, previous_revision, revision, refresh_required, refresh_error, warnings}`. With no change option: `{ok, status: "unchanged", settings, settings_source, settings_problem, limits, revision}` |
| `narrate --project-root P [--expect-revision R] [--dry-run] [--scene ID]… --json` | the narration: WAVs, `render/tts/manifest.json`, `render/production/preview/storyboard.json` and `storyboard.narrated.json`. The dry run writes nothing and takes no lock | dry run: `{ok, status: "dry_run", dry_run, plan[{scene_id, action, reasons}], would_synthesise, would_reuse, voice, settings, previous_revision, revision}`. Run: `{ok, status: published\|already_current, dry_run: false, plan, scenes[], generated, cached, total_duration_seconds, total_inserted_pause_seconds, removed_audio, voice, settings, warnings, publication_note, previous_revision, revision, refresh_required, refresh_error, run_id}` |
| `voices --provider local\|fixture [--voices-dir D] [--project-root P] --json` | nothing; downloads nothing, loads no model | `{ok, provider, model_id, languages, default_voices, speed_range, synthetic_placeholder, provider_problem, voices[{id, provider, language, locale, description, default, installed, rights, licence, attribution, notes, synthetic_placeholder, model_id, model_weights_sha256, release?}]}` |

The error envelope is the usual `{ok: false, error: {code, exit_code, message, current_revision?, details?}}`.

**Refusals of `narrate --project-root`** come before anything is built or synthesised. `narration-state` lists each one in `blockers[{code, message}]`.

| Code | Exit | Meaning |
|---|---|---|
| `revision_mismatch` | 9 | the state changed since it was read; `current_revision` is given |
| `recovery_required` | 9 | a draft, research or TTS publication is pending; `details.journals`. With `--expect-revision`, any pending journal refuses |
| `g1_not_current` | 12 | no approved draft (G1 must be `approved` or `stale_after_apply`) |
| `invalid_input` | 2 | settings, voice, language or narration text; also an invalid `assets.json` / `applied.json`, which makes `narration-state` itself return this error |
| `voice_not_installed` | 2 | the voice's model files are missing (never downloaded) |
| `provider_unavailable` | 7 | Piper is not installed (`local`) |
| `ffmpeg_missing` | 4 | ffmpeg or ffprobe is missing |
| `audio_modified` | 8 | a generated WAV was changed by hand; `details.scenes`. Only `--replace-modified` overrides it, which the UI never sends (decision 6) |
| `narration_superseded` | 9 | the draft, its review, the applied visuals or an image the source shows changed while synthesising. Nothing is published, and the audio is cached for the next run. `details`: `source_changed`, `images_changed`, `pending_journals` |
| `concurrency` | 9 | the run lease is held (another `resume`, `narrate`, `narration-settings` or `production-review`), the draft lock was held too long at publication, or the project kept changing while it was read |
| `tts_failed` | 8 | a scene failed to synthesise or verify; `details.scenes[{scene_id, code, message}]` |

### Facts the UI relies on
- **What is narrated (decision 1).** The preview adapter storyboard built from the approved draft (`source.storyboard`), published as `source.narrated_storyboard`. `source.sha256` is what `narrate` would narrate now.
- **Settings (decision 4).** `narration-settings.json`, written only by `narration-settings`. `limits` gives the engine's ranges and defaults: speed 0.5–2.0, pauses 0–3000 ms (paragraph 0–5000), loudness −40 to −5 LUFS. Changing the provider without `--voice` selects its default voice.
- **Scene states:** `current`, `stale`, `missing`, `modified`, `unknown` (voice or settings unusable) or `invalid` (text).
  - **`reasons`:** `text`, `language`, `provider`, `voice`, `speed`, `model`, `pauses`, `loudness`, `pipeline`, `settings` (audio from an engine before D-125), `audio_missing`, `superseded` (a hand-changed WAV whose key is no longer current: shown, kept, and not blocking).
  - **`next`:** `reuse`, `synthesise` or `blocked`.
  - **The published record:** `audio_path`, full `audio_sha256`, `duration_seconds`, `samples`, `sample_rate`, `channels`, `integrated_lufs`, `true_peak_dbtp`, `segments`, `inserted_pause_seconds`, `voice_id`, `speed`, `rights`, `settings_facts`, …
  - **Audio serving** must use the record's `audio_path` and `audio_sha256`.
- **Publication**, two separate questions:
  - **Is it fresh?** `status` is `none`, `current`, `stale` (`stale_reasons`: `audio`, `scenes`, `source`) or `output_changed`, with `audio_current` and `source_current`. A visuals-only change leaves every scene `current` and the publication `stale` (`source`); narrating then republishes with 0 syntheses.
  - **Can it be used?** `eligible` and `ineligible_reasons` (`publication_<status>`, `g1_not_current`, `recovery_required`) say whether it may be used as the approved draft's narration. This is not release readiness: voice rights are in `voice.release`.
  - Show both. Never present `status: current` alone as "ready".
- **Narrate now:** `narratable` (no blockers) says whether `narrate` would run now. It is independent of `eligible`: an existing narration can be usable while a new one cannot be made, for example when ffmpeg is missing.
- **Revision.** It covers the project records, the draft, every WAV and image judged, and the voice identity (including the weights hash). Pass it as `--expect-revision` to `narrate` and `narration-settings`.
- **After a committed write**, `refresh_required: true` (`revision: null`) means the write happened but the state could not be read again. Show success, then read `narration-state` before the next write.
- **`--scene`.** It forces the named scenes. Every other stale scene is synthesised too, because the publication covers the whole storyboard. The dry run's `plan` shows each scene's action and reasons, so the confirmation dialog must show the plan, not just the scene the user named.
- **Timing (decision 5).**
  - `timing.narration_verdict` (`within_soft_range`, `within_range`, `out_of_range`, or null unless every scene is current) applies the release duration windows to the measured narration audio.
  - The release check itself measures the encoded video (`timing.basis`).
  - Display the engine's values only.
- **Voice.** `voice.rights`, `voice.release.basis` and `voice.release.findings` are `gates.voice` for the chosen voice. `vi_VN-vais1000-medium` (the Vietnamese default) is `manual_review`, giving `voice_rights_not_cleared` until a clearance exists (N2). Fixture voices give `voice_placeholder`.
- **Polling.** `narration-state` hashes every WAV and image it judges, and Piper's weights. Read it after a job, on focus or on request, not on a fast timer. Its cost on a 30-minute project was not measured in N1; that is deferred to the start of N2, before the UI's refresh strategy is fixed.
- **Progress.** One line per scene on stderr, from logger `youtube_agent.narration.progress`: `scene N/M <id>: reused|generated (12.3s)|FAILED: <code>`.
- **Limitation (D-125).** Image files are written under no lock. A direct image change after the publication check is not caught by narration; rendering and release verify images again.

### Verified at `32b4979` (2026-11-28)
- **Real-engine script:** `ENGINE_SOURCE=https://github.com/levu48/youtube-agent.git scripts/test-real-engine.sh` against a fresh clone at the pin, with the existing UI tests: integration 11 passed (0 skipped); Playwright E2E 18 passed, 1 skipped (the same allowed skip as at `26c608f`).
- **Engine, at the identical PR head `de75230`:**
  - full offline suite 1698 passed, 14 deselected;
  - `tests/test_narration_cli_contract.py` 74 passed;
  - cache reuse of audio written by `26c608f`: 0 syntheses, every scene current;
  - a real Piper smoke test (piper-tts 1.8.0, `vi_VN-vais1000-medium`): 3 scenes at −16.0 LUFS, 61.6 s for a 60 s target, `within_soft_range`.
- **Offline CLI probe** at the pinned tree (a fixture-drafted English project with fixture settings): every command's `--json` keys match the table above. A stale `--expect-revision` gives `revision_mismatch` (exit 9) with `current_revision`.
- **Engine CI:** blocked by the billing limit on the engine repository, as for PRs #17 and #18. It did not run.

## Milestone 2, editing: `draft-edit` (2026-11-22, engine `573ebdd`)

**Pinned engine:** `ENGINE_REF` is now `573ebddd8513f63c5afc5e73a0200b84cccdd9de`, the merge of `youtube-agent` PR #11 (decision D-117 plus the review fix `d3e2e5f`). This is the **minimum engine for editing and engine-checked approval**. Older engines still work for everything else, with editing off and the UI-token approval fallback described further down.

Verified against a fresh clone at that commit (`ytagent 0.1.0`), fixture provider, Vietnamese project. All results below were captured from the real CLI.

**`draft-check --json`** adds `revision`: a 64-hex SHA-256 over every reviewed and draft file (scheme `m3-draft-revision-1`). The UI uses it as the only revision token, for both editing and approval.

**`draft-edit --project-root=<root> --expect-revision=<rev> --json [--dry-run]`**
- **Input:** the JSON patch is read from **stdin** (UTF-8, at most 1 MiB), never from a path or argument. The UI writes it to the process's stdin, then closes stdin.
- **Patch:** strict. Unknown fields, wrong types and explicit `null` are rejected (omit a field to keep it). Fields and limits:
  - `outline`: `title` (≤300), `thesis_or_question` (≤2000), and `sections[]`, each with `id` plus any of `heading` (≤300), `purpose` (≤2000), `key_points` (1–50 items, ≤1000 each), `claims_to_investigate` (≤50 items).
  - `script.sections[]`: `outline_section_id` plus any of `heading`, `narration` (≤50,000, must contain words), `summary` (≤2000, may be empty), `editorial_notes` (≤50 items, ≤2000 each).
  - Section IDs match `^[a-z0-9][a-z0-9-]{0,39}$` and must exist.
- **Success (exit 0):** a JSON report `{ok, status, dry_run, project_root, run_id, previous_revision, revision, changed_files, files, human_edited, storyboard{resplit_sections, scenes_added, scenes_removed, briefs_need_review}, check{ok, errors, warnings, review_blockers}, approval_status, approval_changed}`.
  - `status` is `published`, `already_current` (nothing to change) or `would_publish` (dry run).
  - A title edit also changes `script.json`, `outline.md`, `script.md` and `storyboard.draft.json`. A narration edit re-splits that section's storyboard scenes. A kept visual brief whose scene text changed gets a `visual_brief_needed` flag.
- **Errors:** JSON `{"ok": false, "error": {code, exit_code, message, …}}` on stdout, plus an `error:` line on stderr.

| Engine `code` | Exit | Extra fields | UI response |
|---|---|---|---|
| `invalid_patch` | 2 | `details[{loc, msg}]` | 422 `invalid_edit` (`details.errors`) |
| `invalid_input` | 2 | (errors as `  - …` lines in `message`) | 422 `edit_refused`: the draft already had errors |
| `human_edit_conflict` | 2 | | 422 `edit_refused`: a hand-edited `.md` view would be regenerated |
| `revision_mismatch` | 9 | `current_revision` | 409 `revision_conflict` (`details.current_revision`) |
| `downstream_artifacts` | 9 | `paths` (relative names) | 409 `downstream_artifacts` (`details.paths`) |
| `concurrency` | 9 | | 409 `engine_conflict` |
| `unresolved_publication` | 9 | `conflicts` | 409 `unresolved_publication` |

- **Order inside the engine:** parse the patch, then, under the draft lock: recover any interrupted publication, check the revision, check for downstream work (`research-plan.json`, visuals, export and so on), check the draft has no errors, apply the edit, validate, and publish everything as one journalled generation. So a stale revision never writes anything, and a dry run tells the UI whether an edit is currently allowed.
- **Editability probe:** the UI runs `--dry-run` with the current title, a no-op that reports `already_current`. An error means editing is not possible now, with the engine's reason. Probed values:
  - `downstream_artifacts` (`paths: ["research-plan.json"]`);
  - `invalid_input` (the draft has errors);
  - a revision change made in between.
- **Regeneration protection:**
  - Edited `outline.json` and `script.json` are recorded as human edits (`human_edited`). Afterwards, `ytagent draft` exits 2: "these files were edited after generation … would be overwritten: outline.json, script.json … Pass --replace-edits". The UI's Generate Draft job therefore fails with exit 2 and that message, and the UI never passes `--replace-edits`. This was verified through the UI with the real engine.
  - To get new text from the model, use the CLI (`--from-stage`, or `--replace-edits` deliberately).
- **Approval:**
  - `review.json` is never touched. An edit changes the bound hashes, so the engine reports `approval_status: stale` with the changed files.
  - `draft-approve --expect-revision=<rev> --json` approves only if the locked snapshot is still at `<rev>`. Otherwise it refuses with `revision_mismatch`, exit 9, and writes nothing. Its JSON is the `review.json` record plus `ok`, `already_approved` and `revision`. With this engine the UI always uses that path (`review_mode: engine`).
- **Not driven from the UI:** crash recovery of an interrupted publication. It is covered by the engine's own tests (D-117, `tests/test_draft_edit.py`). The UI reports `unresolved_publication` and leaves resolution to the CLI.

### Before D-117 (engine `d1325c4`): no edit command

The engine has no CLI for editing drafts. Its docs describe `outline.json` and `script.json` as human-editable by hand, but hand edits cannot be made safely from the UI:
- **Hash links make dependents stale.** `script.json` records `outline_sha256` and `input_sha256`, and `storyboard.draft.json` records `script_sha256` and `outline_sha256`. Changing the outline makes the script and storyboard stale; that is an error, and approval is refused.
- **Narration is stored twice.** It lives in `script.json` sections and again, split into scenes, in `storyboard.draft.json`. `spoken_units` and `estimated_duration_seconds` are derived from it, and `outline.md`/`script.md` are generated views.
- **Edit protection is based on bytes.** A file whose bytes differ from the engine's manifest counts as `edited` and is protected from regeneration (see the `state` of each entry in `draft-check --json` `artifacts`).

Browser editing therefore needed an engine `draft-edit` command; it was added in engine PR #11 (above). The UI does not write any engine file.

### `draft-approve` (G1) at `d1325c4`
```
usage: ytagent draft-approve [-h] --project-root PROJECT_ROOT
                             [--reviewer REVIEWER] [--comment COMMENT]
  --reviewer REVIEWER   reviewer name (default: $YTA_REVIEWER or the OS user)
  --comment COMMENT     optional review comment
```
- **Under the draft lock:** it runs the same check as `draft-check`. If the report is not `ok`, it prints `error: cannot approve: the draft has errors:` followed by one `  - <error>` line per error to stderr and exits **2**. Nothing is written.
- **On success:** it writes `review.json` atomically. The file holds `reviewer`, `approved_at`, `comment`, the SHA-256 of every file in `REVIEWED`, `unresolved_blockers` (the check's `review_blockers`) and `meaning`. Each reviewed file is hashed again immediately before the rename, so a concurrent edit is never approved. Output is **text only**, `approved by <name>; recorded in …`, and the exit code is 0.
- **Review blockers do not prevent approval.** They are recorded with it, so the UI lists them in the confirmation dialog.
- **Repeat approval:** if the current approval still matches, it prints `already approved by <name> at <time>Z` and exits 0 without writing anything.
- **Lock contention** exits 9. A missing project root exits 2.
- **Reviewed files** (`REVIEWED`): `input.json`, `outline.json`, `script.json`, `storyboard.draft.json`, and `assets.json` if present.
- **Approval status** comes from `draft-check --json` `approval_status`:
  - `not_approved`;
  - `approved`;
  - `stale`, with the changed files in `approval_changed`; an unreadable `review.json` also counts as `stale`.
  
  `draft-check` doesn't report the reviewer or time, so the UI reads `review.json` for display only.
- **`production-status` for the draft stage:**

  | Situation | `status` | `detail` |
  |---|---|---|
  | Not drafted | `blocked` | `G1 editorial: missing` |
  | Drafted, not approved | `needs_review` | `G1 editorial: not_approved` |
  | Approved | `completed` | `G1 editorial: approved` |
  | Draft invalid (for example after an outside change made the script stale) | `blocked` | `G1 editorial: invalid` |

**How the UI uses it.** The UI always passes `--reviewer` explicitly.

**Two modes**, chosen per check from the engine's own output:
- **Engine-revision mode.** If `draft-check --json` reports a 64-hex `revision` (engine D-117, `youtube-agent` PR #11), that revision is the review token. Approval runs `draft-approve --expect-revision=<rev> --json`, and the engine compares the revision on the same locked snapshot it approves. A concurrent change is refused (`revision_mismatch`, exit 9) and nothing is written. Verified against PR #11 @ `67e2876`: the 4 backend real-engine integration tests pass in this mode.
- **UI-token mode** (this revision, `d1325c4`, which has no revision or `--expect-revision`).
  - The UI issues its own token only when the report verifiably covers the reviewed bytes: a well-formed `artifacts` list that includes outline, script and storyboard, each matching the bytes on disk. `draft-check` does not list `input.json` or `assets.json`; the UI hashes those itself before and after the check.
  - A window remains between the UI's check and the engine's snapshot. The UI detects a change in that window afterwards by comparing `review.json` with the validated hashes. It then answers `409 approval_unconfirmed` and remembers that record as unconfirmed, so it is never presented as the reviewer's approval.
  - The UI cannot undo the engine's record, and must not write `review.json`. The engine's `production-status` therefore still reports the draft stage as completed, and the workspace stepper shows that genuine engine status.

  Bumping `ENGINE_REF` to an engine with D-117 removes this mode in practice.

Minimum compatible capabilities for M2 (review and approve): the M1 set plus `draft-approve --project-root --reviewer [--comment]`.
