# Proposed API Contract — v1

Base URL `http://127.0.0.1:8000/api/v1`. This is a **target contract**, not a claim of existing endpoints. JSON UTF-8; ISO-8601 UTC timestamps; consistent error envelope `{ "error": {"code": "...", "message": "...", "details": {}} }`. Never expose arbitrary server paths, shell commands or secrets.

| Method | Path | Purpose |
|---|---|---|
| GET | `/health` | UI backend health |
| GET | `/system/engine` | Engine version/capability/availability |
| GET | `/system/ollama` | Local Ollama reachability/models |
| GET | `/projects` | Registered projects and current engine status summary |
| POST | `/projects` | Create engine project and register |
| GET | `/projects/{id}` | Project metadata |
| GET | `/projects/{id}/status` | Engine `production-status --json` |
| POST | `/projects/{id}/draft-jobs` | Queue draft job; 202 |
| GET | `/projects/{id}/draft` | Read-only outline/script artifacts |
| GET | `/projects/{id}/draft-check` | Engine `draft-check --json` |
| GET | `/jobs/{id}` | Job status and recent events |
| GET | `/jobs/{id}/events` | SSE stream with event IDs |
| POST | `/jobs/{id}/cancel` | Cancel queued/running job |

## Create project
`POST /projects`:
```json
{
  "slug": "hcm-demo",
  "idea": "Ho Chi Minh: Nationalist or Communist?",
  "language": "vi",
  "duration_seconds": 180,
  "audience": "General Vietnamese audience",
  "tone": "Balanced documentary",
  "guidance": "Distinguish evidence from interpretation"
}
```
Validate slug `^[a-z0-9][a-z0-9-]{0,62}$`, idea nonblank and bounded, language en/vi, duration 60–3600; bound all free-text fields. Return 201 on success, 409 on existing project, 422 on invalid input, 503 if engine unavailable. Engine command uses `create --draft-provider none` (verify exact syntax).

Optional `visual_strategy` (`mixed` | `archival`, engine D-139) is passed as `--visual-strategy` and recorded in `input.json`. `archival` means prefer real photographs and documents for scene images. When the engine lacks the option (`ytagent draft --help`), the request is `502 engine_unsupported`.

Response:
```json
{"id":"hcm-demo","status":"created","next_action":"generate_draft"}
```

## Draft job
`POST /projects/{id}/draft-jobs`:
```json
{"provider":"ollama","model":"qwen3:8b","from_stage":"outline"}
```
Optional `visual_strategy` (`mixed` | `archival`, engine D-139) overrides the project's style for this run (`--visual-strategy`). When omitted, the engine reads `input.json`. `502 engine_unsupported` on an engine without it. Allow `fixture` provider for offline tests; production UI defaults to `ollama`. Whitelist stages `outline`, `script`, `storyboard`. No force or replace options in M1. Response `202`:
```json
{"job_id":"<uuid>","project_id":"hcm-demo","status":"queued"}
```
Return 409 if a mutating job already exists for that project, 429/409 if global capacity reached (or queue with explicit queued status), and 503 if Ollama unavailable for Ollama jobs.

## Job representation
```json
{
 "id":"<uuid>", "project_id":"hcm-demo", "type":"draft",
 "status":"running", "started_at":"2026-11-20T16:00:00Z",
 "finished_at":null, "exit_code":null, "message":"Generating draft"
}
```
Statuses: `queued`, `running`, `succeeded`, `failed`, `cancelled`, `interrupted`. Engine stage statuses are distinct. Exit 16 may represent expected human gate, not generic failure; preserve the engine message.

## SSE
`GET /jobs/{id}/events`:
```text
id: 1
event: status
data: {"status":"running"}

id: 2
event: log
data: {"sequence":2,"message":"Starting draft generation"}

id: 3
event: completed
data: {"status":"succeeded","exit_code":0}
```
Support `Last-Event-ID` replay, keepalive, bounded backlog and polling fallback. Events should come from real process output or actual lifecycle transitions; don't synthesize percent complete.

## Draft viewer response
Prefer normalized validated fields while preserving the original structure. Include `{ "outline": ..., "script": ..., "available": true, "draft_check": ... }`. Do not expose file reads based on browser-supplied paths. Handle missing, malformed, or partially generated artifacts explicitly.

## Security and status codes
- 400 invalid state, 404 unknown ID, 409 conflict, 422 validation, 503 dependency unavailable, 500 unexpected.
- Mutations require same-origin/CSRF defense. Restrict CORS and Host to loopback origins.
- Engine errors should include a stable UI code plus a safely truncated/redacted engine diagnostic.
- OpenAPI generated from Pydantic schemas is the implementation source of truth once endpoints exist.

---

## Implemented v1 — additions and clarifications (M1)

The endpoints above are implemented. The OpenAPI document generated from the Pydantic schemas (`GET /api/openapi.json`) is now the source of truth. These were added for the UI design (`docs/ui-design.md`):

| Method | Path | Purpose |
|---|---|---|
| GET | `/session` | Per-process CSRF token. Send it as `X-CSRF-Token` on every POST. |
| GET | `/system/config` | Display-safe config: projects root (with `~`), default language/model, enabled providers. |
| GET | `/projects/location-preview?slug=` | Server-derived location for a validated slug, and whether it is free. |
| GET | `/projects/discoverable` | Unregistered engine projects directly under the projects root. |
| POST | `/projects/register` | `{ "slug" }`: register one discovered project. |
| GET | `/projects/{id}/brief` | The brief the draft is written from (engine `input.json`): `{brief {idea, language, duration_seconds, audience, tone, guidance}, input_error, revision, supported, reason, limits, input_changed_since_draft}`. `revision` is the draft revision from `draft-check` (it covers `input.json`). `supported` is false, with the reason, when the project is archived, a job is queued or running, the engine has no `input-edit`, or input.json or the engine check cannot be read. The revision is read before input.json, so a brief newer than its revision can only cause a `409 revision_conflict`, never a save over a change the person did not see; on a conflict the dialog keeps the person's values and offers to reload. `input_changed_since_draft` is the engine's `draft-check` field (D-136): the script was written from an earlier brief; `null` when unknown or there is no draft. Engine D-139 adds `visual_strategy` (`input.json`'s, with unknown values read as `mixed`; not editable here) and `visual_kinds_supported`. |
| POST | `/projects/{id}/brief` | `{expected_revision, dry_run?, idea?, audience?, tone?, guidance?, duration_seconds?}`: only the fields sent change; `null` or empty clears `audience`/`guidance`; the language cannot change (unknown fields, `language` included, are 422). Runs `input-edit --project-root=… --expect-revision=… --json [--dry-run]` (engine D-136) with the fields on stdin in input.json names (`editorial_guidance`, `target_duration_seconds`), never on the command line and never with `--replace-edits`. Held with the project's reservation (no job meanwhile; refused while one runs). Returns `{result {dry_run, changed, revision, approval_stale, draft_needs_regeneration}, brief}`. Errors: `422` field validation before the engine; engine `invalid_input` → `422 brief_invalid` with `details.errors` (`"field: message"`, redacted); `revision_mismatch` → `409 revision_conflict`; exit 9 otherwise → `409 engine_conflict` (the engine waits up to 60 s for its draft lock, as long as the UI's read timeout, so a long CLI run can also end as `504 engine_timeout`); `502 engine_unsupported` without `input-edit`. Nothing is regenerated: the person starts a draft job. |
| POST | `/projects/{id}/archive` | Archive (UI only): the project gets `archived_at`, is listed under the Archived filter and is read-only until unarchived. Refused with `409 job_conflict` while a job is queued or running. Archiving again keeps the first time. Returns the project. |
| POST | `/projects/{id}/unarchive` | Clears `archived_at`. Returns the project. |
| POST | `/projects/{id}/delete` | `{ "confirm_name" }`, the project's folder name exactly. Runs `project-delete --project-root=… --confirm-name=… --json` (engine D-135), which moves the folder to the Trash; then the studio drops the project's row, jobs, job events and job logs. Returns `{id, trashed_to}` (home-relative), or `trashed_to: null` when the folder was already gone and only the studio's records were removed. Before any engine run: `422 confirm_mismatch`, `409 job_conflict` / `project_busy` (held with the same per-project reservation as other short engine writes, so no job starts meanwhile), `502 engine_unsupported` (an engine without `project-delete`). Engine refusals: `busy` → `409 project_busy`, `trash_unavailable` → `409 trash_unavailable`, `not_a_project` → `409 project_unsafe`, `invalid_input` → `422 validation_error`, each with the engine's redacted message. Allowed on archived and active projects. |
| GET | `/projects/{id}/draft-available` | `{ "available": bool }` once `outline.json` and `script.json` are readable. |
| GET | `/jobs?project_id=&limit=` | Recent jobs, newest first. |
| GET | `/jobs/{id}/events/page?after=&limit=` | Cursor page of persisted events with `id > after` (limit ≤ 1000): `{job_id, status, events, next_after, has_more}`. Used to seed and to poll without gaps. |

**Archived projects are read-only.** Every POST under `/projects/{id}/` on an archived project, except `archive`, `unarchive` and `delete`, is refused with `409 project_archived` before any route runs. It is checked again where the write happens: job submission in the same transaction that inserts the job, and every short engine write once it holds the project's reservation (an archive that lands while an upload is being received still stops the import). The draft, research and visuals views report `editing.supported`/`can_edit` false with that reason, and the studio disables Generate Draft, the narration and production actions, and replaces the next action with “Unarchive to continue”. Reads are unchanged. Nothing in the engine project changes, and the CLI can still use it. `ProjectOut.archived_at` is `null` unless archived.

Clarifications:
- `GET /projects` returns each project plus a `status` summary (`available`, `stages[]`, `current_stage`, `error`) taken from the engine's `production-status --json`. It is cached for up to 20 s and refreshed when a job finishes.
- `GET /projects/{id}/draft` returns `{available, outline: {state, error, data, markdown}, script: {…}, draft_check, draft_check_error}`, where `state` is `ok | missing | malformed`. When the check fails, `draft_check_error` is `{code, message}`: the same code and message that `GET /draft-check` returns in its error envelope.
- `GET /projects/{id}/draft-check` relays the engine report. The engine exits 2 when `ok` is false; that is still a valid report. Failures use stable codes with sanitized messages; raw exception text and engine stderr are logged server-side, never returned:

  | Code | HTTP | Cause |
  |---|---|---|
  | `engine_unavailable` | 503 | uv, the engine repo or its virtualenv cannot be started |
  | `engine_timeout` | 504 | the command exceeded the read timeout; its whole process group is terminated |
  | `engine_bad_json` | 502 | the output was not the expected JSON |
  | `engine_*` / engine codes | 502 | the engine exited with an error; its own `error:` line is passed on, redacted |
  | `internal_error` | 500 | unexpected backend error |
- The status summary from `/projects` and `/projects/{id}/status` adds an `error_code` with the same codes.
- Job objects also include `created_at`, `error_message`, `error_code` (a stable UI code such as `llm_failure`, `provider_unavailable`, `engine_conflict`, `human_gate`, `interrupted`), `cancel_requested`, `provider`, `model` and `from_stage`. `GET /jobs/{id}?events=N` includes the last N events.
- SSE event types: `status`, `log` (`{sequence, stream: stdout|stderr, message, ts}`), `log_truncated`, `cancel_requested`, `completed` (`{status, exit_code, message, error_message, error_code}`). Event ids are the persisted `job_events` row ids. Replay uses `Last-Event-ID` or `?after=`, in pages of 1000 until nothing is left, so a reconnect after any number of missed events is complete. Keepalive pings run every 15 s.
- `POST /jobs/{id}/cancel` returns `200` with `cancelled` for a queued job, `202` with `cancel_requested: true` for a running job (completion arrives as a `completed` event), and `409 job_finished` for a terminal job.
- Draft job errors: `409 job_conflict` (with `details.job_id`), `503 ollama_unavailable`, `422 model_not_installed`, and `422 provider_disabled` (fixture provider not enabled).
- Project creation errors: `409 project_exists`, `409 path_exists` (any existing file or folder, even an empty one), `422 engine_invalid_input` (the engine rejected the input), `503 engine_unavailable`.

## Milestone 2: validation and G1 approval

`GET /projects/{id}/draft` gains these fields. Every call runs `draft-check` again, so the UI's **Validate Draft** action is this request.
- `review_mode`: which side guards the reviewed version.
  - `engine`: the installed engine reports a draft `revision` in `draft-check --json` (engine decision D-117, `youtube-agent` PR #11). The token *is* that revision, and approval passes it to `draft-approve --expect-revision … --json`. The engine compares it on the same locked snapshot it approves.
  - `ui`: the engine has no revision (it is pinned at `d1325c4`). The token is a UI hash of the reviewed files, and the UI checks it.
  - `null` when the check could not run.
- `review_token`: the version the reviewer validated. It is `null` whenever the report cannot back it, and then `review_token_reason` says why. In `engine` mode it is the engine's 64-hex `revision`, issued only when the check is ok. In `ui` mode, it is a hex SHA-256 over the hashes of the files a G1 approval binds (`input.json`, `outline.json`, `script.json`, `storyboard.draft.json`, `assets.json`), issued only when:
  - the files were byte-identical before and after the check;
  - the check is `ok` and `approval_status` is a known value;
  - `artifacts` is a list of well-formed entries (string `path`, 64-hex `sha256`, no duplicates);
  - the list covers `outline.json`, `script.json` and `storyboard.draft.json`, each matching the bytes on disk, and every listed reviewed file matches;
  - `input.json` exists.

  An empty, partial or malformed report never yields a token.
- `approval`: the engine's `review.json` (`reviewer`, `approved_at`, `comment`, `artifacts`, `unresolved_blockers`, `meaning`), or `null`. It is for display only; whether it is current comes from `draft_check.approval_status` (`approved`, `stale` or `not_approved`).
- `approval_confirmed`: `null` unless the engine reports `approved`.
  - `false` means the engine's current approval record is one the UI could not confirm covers the version the reviewer validated (see `approval_unconfirmed` below). The UI never presents it as the reviewer's approval.
  - `true` otherwise.

  The flag is kept in SQLite (`approval_mismatches`, migration 0002) and keyed to that exact `review.json` record.
- `active_job_id`: the queued or running job for this project, if any.

`POST /projects/{id}/draft/approve` (requires CSRF) records G1 approval through `ytagent draft-approve`.

```json
{ "reviewer": "Nguyễn Văn A", "comment": "optional, ≤ 2000", "confirm": true, "review_token": "<from GET /draft>" }
```
- `reviewer` must be 1–200 characters on a single line. `confirm` must be `true`, and unknown fields are rejected (422).
- The project is held for the duration of the call, so no draft job can start until it returns (`409 project_busy`).
- The draft is checked again first. If it passes and the current token differs from `review_token`, the response is `409 draft_changed`. If the check fails, the request goes to the engine, which refuses with its own error list.
- **`engine` mode:** the engine enforces `--expect-revision` under its lock. A change made in between is refused (`revision_mismatch` → `409 draft_changed`), and nothing is written.
- **`ui` mode:** the engine approves its own snapshot. Afterwards the UI compares the record's file hashes with the validated ones. If they differ, the approval is recorded as unconfirmed and the response is `409 approval_unconfirmed`, never 200. Approving again after validating the current version confirms it and clears the flag (the engine answers "already approved").
- **Response 200:** `{already_approved, approved_version_matches: true, approval, approval_confirmed: true, draft_check, draft_check_error, review_token, review_token_reason, review_mode, status}`. The approval fields come from the engine after the command; `status` is a fresh `production-status` summary.

| Code | HTTP | Cause |
|---|---|---|
| `job_conflict` | 409 | a draft job is queued or running (`details.job_id`) |
| `project_busy` | 409 | another approval of this project is in progress |
| `draft_changed` | 409 | the reviewed files changed since `review_token` was issued (or the engine reported `revision_mismatch`); validate again |
| `approval_unconfirmed` | 409 | `ui` mode only: the engine recorded an approval of bytes other than the validated ones. `details.approval_status` gives the engine's view. |
| `engine_conflict` | 409 | the engine's lock is held, for example by a CLI run |
| `approval_refused` | 422 | the engine refused because the check has errors (`details.errors[]`) |
| `draft_unverifiable` | 422 | the check passed but its report does not verifiably cover the reviewed files; the engine is not invoked |
| `validation_error` | 422 | request validation failed (also the standard field errors) |
| `engine_unavailable` | 503 | the engine cannot be started |
| `engine_timeout` | 504 | no answer in time; the process group is stopped. Reload to see whether approval was recorded. |
| `engine_*` | 502 | any other engine exit, with its redacted `error:` line |

While a draft-approve call is in progress, `POST /projects/{id}/draft-jobs` returns `409 project_busy`.

## Milestone 2: editing the outline and script

Editing needs an engine with `draft-edit` (D-117, the pinned `ENGINE_REF` `573ebdd` or later). The UI never writes a draft file. Each save is one `ytagent draft-edit` run: the patch goes on the engine's stdin, and the engine checks the revision, validates, regenerates the Markdown views and storyboard scenes, and publishes atomically.

**`GET /projects/{id}/draft/editable`** returns everything `GET /projects/{id}/draft` returns, plus `editing`. Since engine D-139 both views also carry `scenes`: `[{id, outline_section_id, visual_kind, description}]` from `storyboard.draft.json`, or `null` when it cannot be read. They also carry `visual_kinds_supported`. The draft page loads this, and its **Validate Draft** action calls it again.

```json
"editing": {
  "supported": true,
  "can_edit": true,
  "revision": "<64-hex engine revision>",
  "reason": null,
  "reason_code": null,
  "paths": [],
  "limits": { "title": 300, "thesis_or_question": 2000, "heading": 300, "purpose": 2000, "key_point": 1000,
              "key_points": 50, "claims_to_investigate": 50, "narration": 50000, "summary": 2000,
              "editorial_note": 2000, "editorial_notes": 50 }
}
```
- `supported` is false when the engine reports no draft revision (`reason_code: engine_unsupported`).
- `can_edit` comes from an engine dry run of a no-op patch. When it is false, `reason` gives the engine's explanation, and `reason_code` is one of `no_draft`, `job_conflict`, `downstream_artifacts` (with `paths`), `edit_refused` (the draft already has errors), `check_unavailable`, `engine_timeout`, or an engine error code.

**`POST /projects/{id}/draft/edit`** (CSRF) saves one atomic edit of the outline and/or script.

```json
{
  "expected_revision": "<editing.revision when the editor loaded>",
  "dry_run": false,
  "outline": { "title": "…", "thesis_or_question": "…",
               "sections": [ { "id": "sec-02", "heading": "…", "purpose": "…", "key_points": ["…"], "claims_to_investigate": [] } ] },
  "script":  { "sections": [ { "outline_section_id": "sec-02", "heading": "…", "narration": "…", "summary": "", "editorial_notes": [] } ] }
}
```
- Engine D-139: `"storyboard": {"scenes": [{"id": "scene-003", "visual_kind": "archival"}]}` changes scene image kinds. `visual_kind` is `archival`, `document` or `chart`; 1–500 scenes; no scene twice. A storyboard-only patch is allowed even when later-stage files exist. The result's `storyboard.kinds_changed` lists the scenes that changed. An unknown scene is `422 invalid_edit` with `details.errors[].loc` `storyboard.scenes.N.id`. `502 engine_unsupported` on an engine without D-139.
- Send only changed fields: omit a field to keep it. `null`, unknown fields, wrong types, bad section IDs and over-limit values get 422, and the engine is not run. The serialised patch is limited to 1 MiB, the engine's own limit.
- One request instead of the proposed separate `PUT …/outline` and `PUT …/script`: an edit that touches both is published as one engine generation, under one revision check.
- The project is held during the call. A draft job cannot start (`409 project_busy`), and an active job refuses the edit (`409 job_conflict`).
- **200:** `{ "result": {status, dry_run, previous_revision, revision, changed_files, human_edited, storyboard, check, approval_status, approval_changed}, "draft": <editable view after the save> }`.
  - `status` is `published`, `already_current` or `would_publish`.
  - `draft` is omitted for a dry run.
  - The engine's absolute `project_root` and `files` are not returned.

| Code | HTTP | Cause |
|---|---|---|
| `revision_conflict` | 409 | the draft changed since `expected_revision` (another save, the CLI, a job). Nothing was written; `details.current_revision` gives the new revision. The UI never retries or overwrites. |
| `downstream_artifacts` | 409 | later-stage work depends on the draft (`details.paths`); edit it in the CLI's way instead |
| `engine_conflict` | 409 | the engine's lock is held |
| `unresolved_publication` | 409 | an interrupted engine write must be resolved in the CLI first |
| `job_conflict` / `project_busy` | 409 | a job is active, or another save or approval is running |
| `invalid_edit` | 422 | the engine rejected the patch (`details.errors[{loc, msg}]`, for example an unknown section) |
| `edit_refused` | 422 | the engine refused: the draft has errors, or a hand-edited view would be overwritten (`details.errors`) |
| `validation_error` | 422 | request validation (field errors), or the patch is larger than 1 MiB |
| `engine_unavailable` / `engine_timeout` | 503 / 504 | as for other engine calls. After a timeout, reload before editing again. |

**Approval and editing.** Any saved edit makes an existing approval `stale`, by the engine's rule. With this engine, approval sends the engine `revision` as `--expect-revision`, so the engine itself refuses to approve a version other than the one validated. The browser does not offer approval while edits are unsaved, and the server checks the revision.

## Milestone 3, UI-A: research reads and collection jobs (implemented)

Implemented in UI-A against engine `fb6bffc` (only E1 is used). These rows replace the matching proposed rows below; everything else in the proposed table (history, documents, edits, attestations, apply) is still proposed for UI-B and UI-C.

| Method and path | Engine command | Body | Response and errors |
|---|---|---|---|
| `GET /projects/{id}/research` | `research-check --json` (exit 0 or 14), plus reads of `research.json`, `render/research/snapshots.json` and `evidence.json` | none | `report` (or `report_error {code, message}`), `revision`, `started` (`research-plan.json` exists), `sources`, `snapshots`, `evidence`, `records_error`, `stage`, `network {enabled, search_provider}`, `active_job_id` |
| `GET /projects/{id}/research/snapshots/{snapshot_id}` | read only | none | `{snapshot, text}`. `404 not_found`; `409 snapshot_tampered` when the record or path is invalid, the file is missing or not regular, or its SHA-256 or UTF-8 check fails |
| `POST /projects/{id}/research/plan` | `research-plan --claim-provider=none --expect-revision=R --json` | `expected_revision` | `202` job `research-plan` |
| `POST /projects/{id}/research/collect/preview` | `research-collect --dry-run … --expect-revision=R --json` | `expected_revision`, `languages` (`vi`/`en`, default both), `claim_ids`, `max_queries` (≤50, default 8), `max_results_per_query` (≤20, default 5), `max_pages` (≤100, default 15) | the engine's preview `{revision, search_hosts, provider_result_hosts, known_targets, hosts, plan_sha256}`. Nothing is contacted |
| `POST /projects/{id}/research/collect` | `research-collect --search-provider=… --allow-host=H … --expect-revision=R --json` | as preview, plus `network: true`, `plan_sha256`, `allow_hosts` | `202` job `research-collect`. The backend runs the preview again first: a different `plan_sha256` or host set is `422 network_not_confirmed` with `details.preview`; an empty host list is `422 nothing_to_collect` |
| `POST /projects/{id}/research/sources` | `research-add-url --url=U [--claim=…] --fetch=queue\|live [--allow-host=H] --expect-revision=R --json` | `expected_revision`, `url` (https, no credentials, ≤2000), `claim_ids`, `fetch` (`queue` default, or `live`), and for live `network: true` and `allow_hosts: [host of url]` | `202` job `research-add-url`. Live without exactly that host is `422 network_not_confirmed` with `details.host` |

Common rules:
- Mutations need CSRF and origin, and are refused while the project has an active job (`409 job_conflict`).
- `YTA_RESEARCH_NETWORK=false` refuses collect and live add-URL with `403 network_disabled`. Queueing a URL still works.
- With the offline fixture search provider (`YTA_RESEARCH_SEARCH_PROVIDER=fixture`, honoured only with `YTA_ALLOW_FIXTURE_PROVIDER=true`), live add-URL runs `--fetch=fixture`, so nothing leaves the machine.
- Hosts are DNS names only: IP literals, single-label names, credentials and non-https URLs are rejected before the engine runs.
- Engine refusals are mapped once, in the job (or, for the preview, directly):
  - `revision_mismatch` → `409 revision_conflict` with `details.current_revision`;
  - `g1_not_current` → `409 g1_not_current`;
  - `invalid_input` → `422 research_refused`;
  - `unresolved_publication` → `409 unresolved_publication`.
- Job success messages come from the job type ("Claim inventory prepared", "Source collection finished", "Source added"). The engine's own JSON and progress lines are shown as logs; there is no progress percentage.

## Milestone 3, UI-B: research review (implemented)

These endpoints are implemented in UI-B against engine `fb6bffc`. They replace the matching proposed rows below. Every write holds the project (`409 job_conflict` / `project_busy`), needs CSRF, and returns the refreshed view.

| Method and path | Engine command | Body | Response and errors |
|---|---|---|---|
| `GET /projects/{id}/research` | as in UI-A | none | UI-A's fields, plus: `plan {claims (anchors with `context {before, excerpt, after}` or null), leads}`; `review {present, schema_version, supported, reviews, completeness, source_rechecks, primary_source_attestations, history_summary {count, last_seq}}`; `scenes`; `editing {supported, reason, migration_required, legacy_ids}` |
| `GET /projects/{id}/research/history` | read of `research-review.json` | query: `kind`, `subject_id`, `after_seq`, `limit` ≤200 | `{entries, next_after_seq, has_more, chain_ok, revision}`, in ascending `seq` (oldest first); `after_seq` returns entries with `seq > after_seq`, so passing `next_after_seq` loads the next, newer page (the UI's "Load more"). A `0.1` file gives `502 engine_unsupported`; `chain_ok` comes from the engine's `history_tampered` item |
| `POST /projects/{id}/research/edit` | `research-edit --expect-revision=R --json [--dry-run]`, patch on stdin | `expected_revision`, `dry_run`, `operations` (1–200, the E2/E3 operations, strict) | `{result: {status, previous_revision, revision, changed_files, created, occurrences, check, approval_status}, research}`; there is no `research` for a dry run |
| `POST /projects/{id}/research/documents` | `research-add-document … --expect-revision=R --json`, text on stdin | `expected_revision`, `title`, `language`, `citation`, `imported_by`, optional `edition`, `declared_url` (https), `original_published_at`, `license`, `note`, `new_version_of` (a `doc-` source of this project), `text` (≤400k characters). There is no `url` field | `{result: {source_id, snapshot_id, supersedes_snapshot_id, chars, revision}, research}` |
| `GET /projects/{id}/draft/narration` | `research-check` plus a read of the lineage | none | `{revision, lineage {present, fixture_project, segments [{segment_id, section_id, scene_id, origin, text, norm, derived_from, attestation, initialized_from}]}, items (fixture_narration / narration_provenance_*), needs_init}` |
| `POST /projects/{id}/draft/narration/attest` | `narration-attest --segment=… --reviewer=… --statement=… --expect-revision=R --json` | `expected_revision`, `reviewer`, `statement`, `segment_ids` (1–500 `seg-` IDs) | `{result: {status, segments, remaining, recovered, revision}, narration}` |
| `POST /projects/{id}/draft/narration/provenance-init` | `narration-provenance-init --expect-revision=R --json` | `expected_revision`, `confirm: true` | as attest |

**Error mapping:**
- `revision_mismatch` → `409 revision_conflict`, with `details.current_revision`.
- `invalid_patch` → `422 invalid_edit`, with `details.errors[{loc, msg, code}]`, where `code` is the engine operation's own code. The exception is the code `history_tampered`, which gives `409 history_tampered`.
- `migration_required` → `409`.
- `document_exists` → `422 invalid_edit`, with `details.source_id` and `snapshot_id`.
- `lineage_refused` → `422`, or `409` for integrity reasons, with `details.reason`.
- `human_edit_conflict` / `unresolved_publication` → `409`.
- `invalid_input` → `422 invalid_edit`.
- Request validation → `422 validation_error`, before any engine run.

## Milestone 3, UI-C: G2, apply and export (implemented)

Implemented in UI-C against engine `fb6bffc`. Every write holds the project (`409 job_conflict` / `project_busy`), needs CSRF, and returns the refreshed research view.

| Method and path | Engine command | Body | Response and errors |
|---|---|---|---|
| `GET /projects/{id}/research` | as in UI-B | none | UI-B's fields, plus `gates {g1, g2}`: the states production-status reports in its stage details (`G1 editorial: <state>`, `G2 research: <state>`), or `null` when it reports none. From engine D-133, `report.waiver {status: none \| active \| stale \| revoked \| superseded \| untrusted, record, acknowledgement}` and `g2` may be `waived` |
| `POST /projects/{id}/research/approve` | `research-approve --reviewer=… [--comment=…] --expect-revision=R --json` | `expected_revision` (the revision the reviewer validated), `reviewer`, optional `comment` (≤2000), `confirm: true` | `{result: {status: approved \| already_approved, revision, waiver_superseded, approval {reviewer, approved_at, comment, policy_version, meaning}}, research}`; `waiver_superseded` (engine D-133) is true when the approval replaced a research waiver (an `already_approved` result can then have a new revision) |
| `POST /projects/{id}/research/apply` | `research-apply --expect-revision=R --json` | `expected_revision`, `confirm: true` | `{result: {status: published \| already_current, scenes_changed, written, revision}, research}`; afterwards `gates.g1` is `stale_after_apply` |
| `POST /projects/{id}/research/export` | `research-export --expect-revision=R --json` (never `--replace-output`) | `expected_revision` | `{result: {written, unchanged, revision}, research}`, as paths relative to the project |
| `POST /projects/{id}/research/waive` | `research-waive --reviewer=… --reason=… --acknowledge=… --expect-revision=R --json` (engine D-133) | `expected_revision`, `reviewer`, `reason` (≤2000; the engine requires a real explanation), `acknowledgement` (the engine's exact sentence, `report.waiver.acknowledgement`), `confirm: true` | `{result: {status: waived \| already_waived, revision, waiver {status, reviewer, waived_at, reason, revoked_by, revoked_at, revoke_reason, superseded_at}}, research}`; afterwards `gates.g2` is `waived`. `409 research_waiver_refused` when the research is approved and current (nothing to waive); `409 g1_not_current`; `422 invalid_edit` for a reason, reviewer or acknowledgement the engine refuses |
| `POST /projects/{id}/research/bypass` | `research-waive --reviewer=… --bypass --expect-revision=R --json` (engine D-134) | `expected_revision`, `reviewer`, `confirm: true`; nothing else (no reason, no acknowledgement) | as `/research/waive`; `waiver.bypass` is `true` (it is `false` for a reasoned waiver). The engine refuses it where it refuses a waiver |
| `POST /projects/{id}/research/waive/revoke` | `research-waive --reviewer=… --revoke [--reason=…] --expect-revision=R --json` | `expected_revision`, `reviewer`, optional `reason`, `confirm: true` | `{result: {status: revoked \| already_revoked, revision, waiver}, research}`. `409 research_waiver_refused` when there is no waiver or it was superseded by an approval |

**Error mapping:**
- `revision_mismatch` → `409 revision_conflict`, with `details.current_revision`. Nothing is recorded.
- `not_approvable` → `422 not_approvable`, with `details.items[{code, detail}]` (the engine's blocking items, at most 25). The engine also uses this code for "export before apply"; the message says which.
- `approval_stale` / `g1_not_current` → `409`, with the engine's first line.
- `human_edit_conflict` → `409`, with `details.paths` (the hand-edited export files). The message never suggests the replace flag.
- `invalid_input` (for example a placeholder reviewer) → `422 invalid_edit`.
- Request validation (no `confirm`, nulls, unknown fields) → `422 validation_error`, before any engine run.

## Milestone 4, UI-A: visuals reads, images, plan, search and import (implemented)

Implemented in UI-A against engine `65c5f52` (V1, D-122). Selection, clearances, plan narrowing and apply are UI-B (they need engine V2). Every mutation needs CSRF and origin and carries the visuals `expected_revision` the page loaded.

| Method and path | Engine command | Body | Response and errors |
|---|---|---|---|
| `GET /projects/{id}/visuals` | `visuals-state --json` (one run per request) | none | the engine snapshot as it prints it (`scheme`, `revision`, `inputs`, `evidence_inputs`, `pending_journals`, `recovery_required`, `catalog_trusted`, `catalog_problems`, `plan`, `candidates`, `selection`, `applied`, `integrity`, `scenes` with `apply_state`, `assets`, `report`, `gates {g1, g3}`), plus `narration {scene_id: text}` (only from the storyboard bytes the snapshot names), `network {enabled, search_provider}`, `editing` (UI-B: `{supported, reason, acknowledgement, waiver_acknowledgement, bases, motions, fits, max_shots, remove}`; `waiver_acknowledgement` is the engine's stronger text for a clearance that waives incomplete evidence, engine D-132; `supported` is true only when `ytagent --help` lists both `visuals-edit` and `visuals-apply`, otherwise `reason` says the feature is not supported by this engine; if `--help` cannot be read, the pinned engine is assumed) and `active_job_id`. The snapshot also carries `clearance_history` and `clearance_history_problems` (engine D-123). `503 state_unavailable` if the engine cannot produce it; `502 engine_unsupported` for an engine before D-122 |
| `GET /projects/{id}/visuals/candidates/{candidate_id}/image?sha256=H` | read, verified | none | the image bytes. `400 invalid_input` (no or malformed `sha256`, malformed ID); `404 not_found`; `409 catalog_untrusted`; `409 image_changed` with `details.current_sha256`; `409 image_integrity`; `503 state_unavailable` |
| `GET /projects/{id}/visuals/assets/{asset_id}/image?sha256=H` | read, verified | none | as above, for an asset whose record is the one `visuals-apply` wrote (`record_intact`), otherwise `409 image_integrity` |
| `POST /projects/{id}/visuals/plan` | `visuals-plan --expect-revision=R --json` (never `--replace-plan`) | `expected_revision` | `202` job `visuals-plan` |
| `POST /projects/{id}/visuals/acquire/preview` | `visuals-acquire --search-provider=… --image-provider=none [--scene=…] --max-candidates-per-scene=N --dry-run --expect-revision=R --json` | `expected_revision`, `scene_ids` (empty: every planned scene), `max_candidates_per_scene` (1–20, default 4) | `{preview, preview_sha256}`, the engine's canonical preview. Nothing is contacted or written |
| `POST /projects/{id}/visuals/acquire` | as the preview without `--dry-run`, plus `--expect-preview=H --allow-host=…` | as preview, plus `network: true`, `preview_sha256`, `allow_hosts` | `202` job `visuals-acquire`. The backend runs the preview again first: another hash or host set is `409 preview_mismatch` with `details {checked_by: "backend", preview, preview_sha256}` |
| `POST /projects/{id}/visuals/import` | `visuals-import --scene=… --stdin --title=… --kind=… --provenance=… [--source-url --creator --license-name --license-url --attribution] --expect-revision=R --json`, bytes on stdin | `multipart/form-data`: `expected_revision`, `scene_id`, `kind` (`archival`, `document`, `chart`, `generated`), `provenance` (10–2000), optional `title` (default: the file name), `source_url` and `license_url` (https), `creator`, `license_name`, `attribution`; then the `file` part, last | `{result {candidate_id, scene_id, sha256, width, height, rights_status, warnings, revision}, visuals}` |

**Order and limits of an import.** As soon as the `file` part starts, the text fields are validated and the revision and pending recovery are checked against the current snapshot (`409 revision_conflict` / `recovery_required`). File bytes that arrived in the same network chunk are held, not accepted, until that check passes, and no further chunk is read before it. The upload is received without holding the project. Once it is complete, the project is held (`409 job_conflict` / `project_busy`) and recovery and the revision are checked again before the engine runs. The file is read in memory only (at most 20 MB, `413 too_large`), must be JPEG, PNG, WebP or TIFF by its first bytes (`422 invalid_input`), and goes to the engine on stdin. A part after the file, a repeated field or an unknown field is `422`. Not multipart is `415`. The engine also needs at least 480×270 pixels.

**Snapshot freshness.** The backend keeps the latest `visuals-state` per project. Before it authorises an image or a write, every file in `inputs` and `evidence_inputs` is hashed again (keyed by its stat identity; opened one component at a time without following symlinks; an evidence URL is never fetched and counts as `null`). Any difference runs `visuals-state` again, one run per project at a time. Every write and every job end discards it.

**Pending recovery.** When the current snapshot has `recovery_required: true`, plan, preview, acquire and import are refused with `409 recovery_required`, `details {checked_by: "backend", journals: [{stage, code, detail, next_action}]}`, before any engine command. Reads and images continue.

**Engine refusals** (writes, the preview, and job outcomes):
- `revision_mismatch` → `409 revision_conflict`, with `details.current_revision`;
- `recovery_required` → `409 recovery_required`, `details {checked_by: "engine", journals}`;
- `preview_mismatch` → `409 preview_mismatch`, `details {checked_by: "engine", preview_sha256, hosts}`;
- `catalog_untrusted`, `image_integrity` (with `candidate_ids`, `asset_ids`, `paths`), `g1_not_current`, `not_ready`, `human_edit_conflict` → `409` with the same code;
- `invalid_input`, and the generic `error` exit 3 for undecodable import bytes → `422 visuals_refused`;
- `concurrency` (exit 9) → `409 engine_conflict`.

A failed job reports the engine's JSON error code when it printed one (`revision_mismatch`, `preview_mismatch`, `recovery_required`, `partial_acquire_failure` exit 13, `g1_not_current`, `catalog_untrusted`) as its `error_code`, with a fixed message, instead of the exit code's summary. This applies to research jobs too. `YTA_VISUALS_NETWORK=false` refuses the preview and the search with `403 network_disabled` and runs no engine command; imports still work.

**Image responses.** `Content-Type` from the verified magic (`image/png` or `image/jpeg`), `X-Content-Type-Options: nosniff`, `Content-Security-Policy: default-src 'none'; sandbox`, `Content-Disposition: inline`, `Cache-Control: private, max-age=31536000, immutable`, `ETag: "H"`. Errors are `Cache-Control: no-store`. The bytes sent are the bytes hashed.

## Milestone 4, UI-B: selection, clearances, plan narrowing and apply (implemented)

Implemented in UI-B against engine `26c608f` (V2a D-123, V2b D-124). With an engine whose `ytagent --help` lacks `visuals-edit` or `visuals-apply`, both are refused with `502 engine_unsupported` before anything runs, and `GET /system/engine` lists only the commands the engine has. Both writes hold the project (`409 job_conflict`), need CSRF and origin, and are refused first by the backend for a pending publication (`409 recovery_required`, `checked_by: backend`) or another revision (`409 revision_conflict`) before any engine command runs.

| Method and path | Engine command | Body | Response |
|---|---|---|---|
| `POST /projects/{id}/visuals/edit` | `visuals-edit --expect-revision=R --json [--dry-run]`, the patch `{"operations": [...]}` on stdin | `expected_revision`, `operations` (1–200; from engine D-134 also `clearance.bypass {candidate_id, expected_candidate_sha256, expected_rights_fingerprint, reviewer}`, nothing else), `dry_run?` | `{result {status: published \| already_current \| would_publish, dry_run, previous_revision, revision, changed_files, history [{op_index, id, action, candidate_id}], check}, visuals}`; no `visuals` for a dry run |
| `POST /projects/{id}/visuals/apply` | `visuals-apply --reviewer=… --expect-revision=R --json` (never `--replace-shots` or `--replace-assets`) | `expected_revision` (the validated one), `reviewer`, `confirm: true` | `{result {status: published \| already_current \| images_restored, scenes_changed, assets_added, assets_unchanged, rights_unverified, images_restored, revision}, visuals}` |
| `POST /projects/{id}/visuals/candidates/{candidate_id}/reimport` (Edit details…) | `visuals-import --scene=<the candidate's scene> --stdin --title=… --kind=… --provenance=… [--source-url --creator --license-name --license-url --attribution] --expect-revision=R --json`, the original the engine stored for the image on stdin | JSON: `expected_revision`, `expected_sha256` (the image shown), `kind`, `provenance` (10–2000), optional `title`, `source_url` and `license_url` (https), `creator`, `license_name`, `attribution`; an omitted field is cleared | `{result {candidate_id, scene_id, sha256, width, height, rights_status, warnings, revision, replaced}, visuals}`. Before any engine run: `400 invalid_input` (malformed ID), `409 recovery_required` / `revision_conflict`, `409 catalog_untrusted`, `404 not_found`, `409 not_an_import` (a search or generated image), `409 image_changed` (`details.current_sha256`), `409 image_integrity` (the original missing, altered or a symlink). The engine replaces the same candidate (`replaced: true`); a recorded clearance then stops counting, because the rights evidence changed |
| `POST /projects/{id}/visuals/candidates/{candidate_id}/remove` (Remove…, engine D-130) | `visuals-remove --candidate=ID --expect-revision=R --json` | `expected_revision`, `expected_sha256` (the image shown) | `{result {candidate_id, scene_id, revision, deleted_files, kept_files, notes}, visuals}`. Engine D-131: `deleted_files` are the image files deleted because nothing else uses them, and `kept_files` those still used (by another image with the same bytes, or as clearance evidence). Both lists keep only paths under `render/visuals/{candidates,originals}/<sha256>.<png\|jpg>`. `deleted_files` is `null` when the engine's result has no `deleted_files` list (an engine before D-131, which keeps every file). `notes` are the engine's reasons a file was not deleted, redacted, at most 10 of up to 500 characters each; the page shows them as given under its success message. With an engine without `visuals-remove`, `502 engine_unsupported` before any engine run, and the view's `editing.remove` is `false`. Before any engine run: `400 invalid_input`, `409 recovery_required` / `revision_conflict`, `404 not_found`, `409 image_changed`. Engine refusals: `candidate_in_use` → `409 candidate_in_use` with `details.uses [{kind: shot \| clearance \| applied \| other, scene_ids, message}]` (the engine's message says what undoes each use); `not_removable` → `409 not_removable`; `unknown_candidate` → `404 not_found`. The engine sees only saved files, so the page itself counts an image in an unsaved shot list as a use and records nothing |

**Operations** (strict like the engine: unknown fields, wrong JSON types and explicit nulls are `422` before any engine run; text is NFC-normalised):
- `shots.set {scene_id, shots: [{candidate_id, motion?, fit?, duration_seconds?}]}` (1–20 shots; motion `static | slow_zoom | slow_zoom_out | pan_left | pan_right`, fit `auto | cover | contain`, seconds 0–600) and `shots.clear {scene_id}`;
- `clearance.set {candidate_id, expected_candidate_sha256, expected_rights_fingerprint, reviewer, basis, justification, evidence?, evidence_waiver?, acknowledgement}`. Engine D-132: with `evidence_waiver` (the reason the evidence is incomplete), `evidence` may be omitted and `acknowledgement` must be the waiver text; without one, `evidence` is required (`422` before the engine). Null values are refused; absent fields are not forwarded. The engine refuses (`target_changed`) unless the two expected values are the catalogue's, re-hashes the bytes, binds a local evidence document's bytes, and records the clearance in the hash-chained history;
- `clearance.revoke {candidate_id, reviewer, reason}`;
- `plan.update {scene_id, search_query?, search_enabled?, generation_enabled?, notes?}`, narrowing only.

**Engine refusals** (in addition to the UI-A list):
- `invalid_patch` → `422 invalid_edit` with `details.errors [{loc, msg, code}]` (`unknown_candidate`, `target_changed`, `not_narrowing`, `reason_too_thin`, …); with a `history_tampered` item → `409 history_tampered`;
- `image_integrity` → `409 image_integrity` (`candidate_ids`);
- `not_ready` → `409 not_ready` with `details.errors` (the engine's items, e.g. one asset getting two different rights records);
- `human_edit_conflict` → `409 human_edit_conflict` with `details.conflicts` (shots the engine did not write; never replaced);
- `concurrency` → `409 engine_conflict` (the project changed during the command; reload and retry).

## Text slides (engine D-140, proposed; not in the pinned engine yet)

With an engine whose `ytagent --help` lacks `visuals-slide`, the job is refused with `502 engine_unsupported` before anything runs and the view's `editing.slides` is `false`.

| Method and path | Engine command | Body | Response |
|---|---|---|---|
| `POST /projects/{id}/visuals/slides` | `visuals-slide --project-root P --scene=S --provider=ollama\|fixture [--model=M] --renderer=basic --expect-revision=R --json` | `expected_revision`, `scene_id`, `provider` (`ollama` default, or `fixture` when the backend allows it), `model?` (1–128; Ollama only, the configured default model when omitted) | `202 {job_id}` (job type `visuals-slide`; success message "Slide drafted: review or edit its text"). Before any engine run: `422` for unknown fields or values, `422 provider_disabled`, `503 ollama_unavailable`, `422 model_not_installed`, `409 recovery_required` / `revision_conflict`, `409 job_conflict` |

**Operations** added to `POST /projects/{id}/visuals/edit` (strict like the others):
- `slide.set {scene_id, markdown, reviewer, renderer?: "basic", based_on?, place?: beginning | end | whole, duration_seconds?: 2–30}`; `markdown` at most 4000 characters;
- `slide.place {candidate_id, place, duration_seconds?}`;
- `slide.review {candidate_id, expected_candidate_sha256, reviewer}`.

The edit result gains `slides: [{op_index, candidate_id, scene_id, sha256}]`. Engine refusals come as `422 invalid_edit` with the engine's item codes (`slide_invalid`, `slide_placement`, `placeholder`, `review_not_needed`, `target_changed`, `not_applicable`, …).

**View additions.** `editing.slides` (boolean) and `editing.slide_limits {heading: 80, bullet: 90, bullets: 6, seconds: [2, 30], default_seconds: 5}`; candidates of `source_type: "slide"` carry `slide {markdown, heading, bullets, origin, renderer, author, provider, model, based_on, font}`; `selection.slide_reviews [{candidate_id, candidate_sha256, reviewer, reviewed_at}]`. Slide candidate IDs match `<scene>-slide-<10 hex>`, so the image endpoint serves them like any candidate.

## Importing your own text (engine D-141, proposed; not in the pinned engine yet)

An author's Markdown becomes the draft word for word (`script`) or the source notes the model drafts from (`notes`), through `ytagent draft-import` with the text on stdin. The UI never writes a draft file. With an engine whose `ytagent --help` lacks `draft-import`, the view reports `supported: false` with an "update the engine" reason and every write is refused with `502 engine_unsupported`; the New project form does not offer "My own text" (`/system/engine` capabilities lack `draft-import`).

| Method and path | Engine command | Body | Response |
|---|---|---|---|
| `GET /draft-import/template` | `draft-import --template` | | `{markdown}` (the engine's blank template, cached per process) |
| `GET /projects/{id}/draft/import` | `draft-check --json`; with a draft, `draft-import --as=script --dry-run` of the engine's template | | `{supported, can_import, reason, reason_code, revision, draft_exists, edited: [outline.json\|script.json], protected: [edited draft files], script_blocked: {reason, reason_code, paths} \| null, source_notes: {state: ok\|changed\|missing, characters} \| null, limits: {max_bytes: 262144, max_notes_characters: 30000, min_sections: 2, max_sections: 40}}` |
| `POST /projects/{id}/draft/import/preview` | `draft-import --project-root P --as=script\|notes --expect-revision=R --json --dry-run` | `expected_revision`, `mode` (`script` default), `markdown` (1–262144 characters; at most 256 KiB of UTF-8, else `422 validation_error` before any engine run) | `{result}`; nothing is written and no lock is taken |
| `POST /projects/{id}/draft/import` | the same without `--dry-run`, under the project's exclusive hold | the preview body plus `confirm_replace` (required for a script over an existing outline or script, else `409 confirm_required`), `follow_up: {provider: ollama\|fixture, model?} \| null` and `confirm_replace_edits` (default `false`; see below) | `{result, follow_up: {job_id, from_stage, replaced_edits} \| null, follow_up_error: {code, message, from_stage, files?} \| null, import}` |

**`result`** is the engine's report without paths: `mode, status (published | already_current | would_publish), dry_run, previous_revision, revision, changed_files, replaced_edits, title, thesis, sections [{id, role, heading, line, purpose, purpose_given, key_points, key_points_given, claims, paragraphs, scenes, target_seconds, estimated_seconds}], scenes, claims, duration {target_seconds, estimated_seconds, acceptable_range_seconds, soft_range_seconds, verdict: within_soft_range | within_range | out_of_range} | null, notes_characters, warnings, check {ok, errors, warnings}, approval_status, next {from_stage: storyboard | outline, reason} | null`.

**Follow-up.** After a script, `follow_up` queues the existing draft job with `--from-stage=storyboard` (the scenes' visual descriptions; the narration is kept as imported). After notes, it queues `--from-stage=outline`. When a person wrote or edited a draft file (an imported script counts), the engine replaces it only with `--replace-edits`: without `confirm_replace_edits: true` the job is not started and `follow_up_error` is `{code: "edits_protected", message, from_stage: "outline", files: [the edited draft files]}`; with it, the job is queued with `--replace-edits` and `follow_up.replaced_edits` lists the files. The job goes through the same checks as `POST /draft-jobs` (`provider_disabled`, `ollama_unavailable`, `model_not_installed`, `job_conflict`); a failure there is reported in `follow_up_error` and leaves the import in place. `follow_up` is `{job_id, from_stage, replaced_edits}`.

**The one confirmed exception to "no replace flags"** (approved by the owner on 2026-12-31): `--replace-edits` is built only by the draft argv builder, only with `--from-stage=outline`, only for a draft from the author's source notes, and only when the request carries `confirm_replace_edits: true` and the engine's `draft-check` reports edited draft files. It is never defaulted; `POST /draft-jobs` has no such field (an unknown field is `422`), and the allowlist refuses the flag for any other command or stage.

| Method and path | Engine command | Body | Response |
|---|---|---|---|
| `POST /projects/{id}/draft/regenerate-from-notes` | `draft --project-root P --provider=… [--model=M] --from-stage=outline [--replace-edits]` (a job) | `expected_revision` (the current draft revision, else `409 revision_conflict`), `provider` (`ollama` default or `fixture`), `model?`, `confirm_replace_edits` (default `false`) | `200 {job_id, from_stage: "outline", replaced_edits}`. `409 no_source_notes` (none, changed or removed outside the engine); `409 edits_protected` with `details.files` when a person's draft files would be replaced without the confirmation; the draft job's own refusals as for `POST /draft-jobs` |

The import view gains `protected`: every draft file the engine reports as written or edited by a person (what a draft from the notes would replace). The Draft page offers **Write the draft from notes…** when `source_notes.state` is `ok`, with the same confirmation dialog ("This replaces your script (and outline) with a new model draft written from your notes. Files replaced: …", Cancel / Replace and draft).

**Errors.** `422 invalid_import` with `details.errors [{line, code, msg}]` (line 0: the whole text; the engine's codes such as `link`, `image`, `html`, `table`, `code`, `section_count`, `missing_narration`, `too_long`); `422 import_refused` (`invalid_input`); `409 revision_conflict` with `current_revision`; `409 downstream_artifacts` with `paths` (script mode, once visuals, research or an export exist); `409 human_edit_conflict` (a hand-edited outline.md or script.md); `409 unresolved_publication`; `409 engine_conflict`; `504 engine_timeout`.

## Milestone 5, UI-A: the narration studio (implemented)

Against engine `32b4979` (N1, D-125); unchanged at `9adbd1d` (N2, D-126), whose preview and clearance commands UI-B adds. With an engine whose `ytagent --help` lacks `narration-state`, `narration-settings` or `voices`, every narration endpoint is refused with `502 engine_unsupported`.

| Method and path | Engine command | Body | Response |
|---|---|---|---|
| `GET /projects/{id}/narration` | `narration-state --json`, plus `voices --provider local --json --project-root` (and `--provider fixture` when fixture providers are allowed), cached for 60 s and cleared by any narration write | — | the engine's snapshot (`revision`, scenes, settings, limits, voice, publication, timing, blockers, …) plus `voices {local, fixture?}`, `fixture_allowed`, `active_job_id` |
| `POST /projects/{id}/narration/settings` | `narration-settings [--provider=…] [--voice=…] [--speed=…] [--pause-…-ms=…] [--loudness=…] --expect-revision=R --json`, while the project is held | `expected_revision`, `settings {provider?, voice?, speed?, pause_sentence_ms?, pause_paragraph_ms?, pause_comma_ms?, pause_semicolon_ms?, target_lufs?}` (strict; the engine's ranges) | `{result {status, settings, previous_revision, revision, refresh_required, warnings}, narration}` (`narration` is null if the studio could not be read again; the write still stands) |
| `POST /projects/{id}/narration/plan` | `narrate --dry-run --expect-revision=R --json [--scene=…]` (no lock, nothing written) | `expected_revision`, `scene_ids` (0–200) | `{revision, plan [{scene_id, action, reasons}], would_synthesise, would_reuse, scene_ids}` |
| `POST /projects/{id}/narration/narrate` | `narrate --project-root --expect-revision=R --json [--scene=…]` as job `narrate` | `expected_revision`, `scene_ids` | `202 {job_id}`. The job's message is the engine's counts ("Narration published: N scene(s) generated, M reused") |
| `GET /projects/{id}/narration/scenes/{scene_id}/audio?sha256=H` | read, verified | — | the published WAV (`audio/wav`), immutable cache headers, `Accept-Ranges: bytes`, `206` for a single range, `416` for an unsatisfiable one |

**Refused before any engine run.** The pre-check of every write (settings, plan, narrate) runs `narration-state` afresh; it never uses the kept snapshot, because the revision covers the voice model's identity, which no project file shows. The refusals:
- `409 recovery_required` while the engine reports a pending TTS, draft or research publication (reads continue);
- `409 revision_conflict` when the engine is at another revision (a project file, a WAV, an image or the installed voice model changed);
- `403 fixture_not_allowed` for a fixture provider unless `YTA_ALLOW_FIXTURE_PROVIDER=true`: in the request, in the project's settings for plan and narrate, and for a settings change that leaves a fixture project on fixture. The one settings change accepted for such a project is the switch to `local`;
- `409 not_narratable` (narrate) when the engine reports any blocker, with `details.blockers` and `details.first`;
- `422` for a value outside the engine's ranges or an unknown field.

**Engine refusals:**
- `revision_mismatch` → `409 revision_conflict`;
- `recovery_required` → `409`;
- `audio_modified` → `409` (`details.scenes`; resolved in the CLI only);
- `g1_not_current`, `voice_not_installed`, `provider_unavailable` and `ffmpeg_missing` → `409` with the engine's message;
- `narration_superseded` → `409`;
- `concurrency` → `409 engine_conflict`;
- `invalid_input` → `422 narration_refused`.

A failed narrate job carries the engine code as `error_code`: `tts_failed`, `narration_superseded`, `audio_modified`, …

**Audio** is served only for a scene whose published record the engine judged intact (`published_file: "ok"`):
- the path must be the engine's content-addressed `assets/audio/<scene>-<sha12>.wav` naming that scene and hash;
- every component is opened with `O_NOFOLLOW`; the file must be a regular file of at most 512 MB;
- the bytes must hash to the expected SHA-256 and start with `RIFF…WAVE`.

The hash is computed on the descriptor that serves the bytes, streaming 1 MiB at a time. It is skipped when the backend has already verified the expected hash for exactly this file identity (device, inode, size, mtime, ctime), as it has after the snapshot check. So a range request for an unchanged file hashes nothing and reads only its range. Responses are streamed in chunks of at most 1 MiB, each read with `pread` from the verified descriptor. The file's identity is checked again after each chunk; if the file was written meanwhile, the stream stops, so a client gets a truncated response, never other bytes under the verified hash. **Verification limit.** At most two audio verifications (`open_audio`: the hash of a whole WAV whose identity is new) run at once per backend process. The permit belongs to the verification, not to the request. The verification task takes and releases it around its worker thread. A request cancelled while its thread runs leaves the permit held until the thread ends. A request cancelled while still waiting for a permit cancels its verification before anything is hashed. Two things are outside the limit:
- streaming, which holds one chunk, and a paused media download must not block other requests;
- snapshot validation (`NarrationSnapshots._current`), which hashes published WAVs through the same stat cache. It runs one at a time per project (the project lock) but is not bounded across projects. An unchanged file is not hashed again.

The response owns the descriptor and closes it when its ASGI call ends, however it ends: completion, client disconnect, a failed send, or cancellation. An open still running in its worker thread when the request is cancelled has its result closed when it arrives. An object dropped unclosed is closed when collected. The stat cache records a digest only for an identity that held for the whole hash. A file written while it is hashed is hashed once more, then refused and not cached. Uvicorn 0.54 (the locked version) reports HTTP ASGI `spec_version` "2.3", so production takes Starlette's disconnect-listening branch; the lifecycle tests cover both "2.3" and "2.4".

**Timestamp assumption.** "Unchanged" means the same device, inode, size, `mtime_ns` and `ctime_ns`. That assumes a filesystem that records nanosecond (or at least sub-write) timestamps, as APFS does on the supported local Mac; `ctime` cannot be set back from user space. On a filesystem with coarse timestamps (FAT/exFAT, some network mounts: one or two seconds), a same-size rewrite within one tick would keep the identity, and a cached digest or an open stream would not notice it. Supporting such filesystems is an accepted follow-up.

An outdated hash is `409 audio_changed` (with `current_sha256`). A missing or changed file is `409 audio_integrity`. Errors are `no-store`.

**Snapshot freshness.** Before it authorises an audio read, the kept snapshot is checked again:
- every file in `inputs` and `image_inputs`, by SHA-256;
- every published WAV the engine judged intact, by its recorded SHA-256;
- every other audio file the engine judged, by filesystem identity.

Any difference runs `narration-state` again, one run per project at a time.

**Never in argv:**
- `--force`, `--replace-modified`, `--replace-output`, `--storyboard`, `--output`, `--audio-dir`, `--work-dir`, `--reset`;
- a user-supplied `--voices-dir`. It comes only from the backend setting `YTA_VOICES_DIR`; without it, the engine uses its default folder.

## Milestone 5, UI-B: single-scene preview and voice clearance (implemented)

Against engine `9adbd1d` (N2, D-126). `GET …/narration` adds `n2 {preview, clearance}` (whether `ytagent --help` lists `narrate-preview` and `voice-clearance`; an unreadable list assumes the pinned engine) and `voice_acknowledgement` (the engine's statement, sent back verbatim). The engine's `previews`, `previews_problem` and `voice_clearance` pass through. With an engine before D-126, the endpoints below are refused with `502 engine_unsupported`, and the page offers neither feature.

| Method and path | Engine command | Body | Response |
|---|---|---|---|
| `POST /projects/{id}/narration/preview` | `narrate-preview --project-root --scene=S --expect-revision=R [overrides] --json`, while the project is held; timeout 5 × the read timeout | `expected_revision`, `scene_id`, `overrides {provider?, voice?, speed?, pause_…_ms?, target_lufs?}` (strict; the settings' ranges; for this preview only, never saved) | `{result {status: synthesised\|cached, scene_id, preview {scene_id, audio_sha256, duration_seconds, integrated_lufs, true_peak_dbtp, inserted_pause_seconds, created_at, revision, synthetic_placeholder, settings, overrides, voice {id, provider, rights}}, matches_project_settings, revision}, narration}` |
| `GET /projects/{id}/narration/preview/{sha256}` | read, verified | — | the preview WAV, as for scene audio (immutable, ranges) |
| `POST /projects/{id}/narration/voice-clearance` | `voice-clearance set --project-root --expect-revision=R --reviewer=… --expected-weights-sha256=H --evidence=…… --rationale=… --acknowledgement=… [--expires-at=DT23:59:59Z] --json`, or `voice-clearance revoke … --reviewer=… --reason=… --json`, while the project is held | `set`: `action: "set"`, `expected_revision`, `voice_id`, `provider`, `expected_weights_sha256`, `reviewer`, `evidence` (1–20 single-line items), `rationale`, `acknowledgement`, `expires_at?` (a date: the end of that day, UTC). `revoke`: `action: "revoke"`, `expected_revision`, `reviewer`, `reason` | `{result {status: recorded\|revoked, action, voice, history_entry {id, seq, action}, observed_external_change, history_reset {damaged_file, problems}?, history_committed, reconcile_required, reconcile_problem, superseded_pending, previous_revision, revision, refresh_required, release {basis, ok}}, narration}` |

**Refused before any engine run** (in addition to UI-A's `recovery_required` and `revision_conflict`, from a fresh `narration-state`):
- preview: `403 fixture_not_allowed` for a fixture override, or a fixture project, without `YTA_ALLOW_FIXTURE_PROVIDER`; `404` for a scene the snapshot does not list;
- clearance `set`: `409 voice_changed` unless the project's voice id, provider and installed weights are exactly the ones in the request (the reviewer's); `422` unless `acknowledgement` is the engine's sentence.

**Engine refusals** (in addition to UI-A's):
- `concurrency` with `details.reason: preview_running` → `409 preview_running` (the engine waits 1 s for another preview, then refuses; previews are never queued);
- `tts_failed` → `409` (the preview's synthesis failed; nothing kept);
- `target_changed` → `409 voice_changed`;
- `clearance_invalid` → `422` with `details.problems` (the gate's own rules);
- `not_clearable` → `409` with `details.reason` (`placeholder`, `accepted`, `rejected`, `unresolved`);
- `unknown_clearance`, `history_tampered`, `pending_conflict` → `409` with the engine's message.

**A partial commit is a success.** In a successful result, `history_committed: false` with `reconcile_required: true` means the clearance change (grant or revocation) is in effect and its history entry is pending; the next `voice-clearance` command completes it. The state's `voice_clearance.pending` is different: it means only that a journal is present. Whether its change took effect is not known from it, so the UI describes it neutrally and shows `voice.release` (the gate) as the judgement.

**Failures and unknown outcomes (review UI-B-02/04).** A clearance or preview command may change the project and still fail. For example, the engine completes an earlier interrupted revocation, then answers `unknown_clearance`; or the backend stops waiting (`504 engine_timeout`) after the engine wrote. So:
- the backend drops its kept snapshot after every attempt, whatever the outcome;
- the page reads the narration again after every failure, and says whether that worked. If the re-read fails, the page keeps the last state with a warning that it, including the release status, is not re-verified;
- the page reports a timeout, a lost connection or another server-side failure as an unknown outcome. A preview is never reported as "not made" in that case. A 4xx refusal is reported as the engine's (or the backend's) refusal.

**Browser disconnects.** A preview or clearance request runs to completion, or to its timeout (preview: `YTA_READ_TIMEOUT_SECONDS` × 5; clearance: × 1), even if the browser goes away. The ASGI server does not cancel the handler on disconnect, so the project stays held until the engine finishes. The runner stops the engine's whole process group only on timeout, or if the handler itself is cancelled (for example at server shutdown).

**Preview audio** is served only for a hash the loaded snapshot's `previews` lists, at exactly `render/tts/preview/<sha256>.wav` (any other path the index names is refused, `409 audio_integrity`), with the same `O_NOFOLLOW`, size, hash and `RIFF…WAVE` checks as scene audio. The index is informative only. Previews are not in the snapshot's `inputs`, so after a preview the backend drops its kept snapshot; a preview made from the CLI appears after **Check narration**.

## Milestone 6, UI-A: the production studio, preview only (implemented)

Against engine `bf795b5` (P1, D-127). With an engine whose `ytagent --help` lacks `production-state`, `production-check`, `production-metrics` or `resume`, every production endpoint is refused with `502 engine_unsupported`; so is a `production-state` result without the schema `p1-production-state-1`, a 64-hex `revision` and `modes`.

| Method and path | Engine command | Body | Response |
|---|---|---|---|
| `GET /projects/{id}/production` | `production-state --json` (read-only, no lock) | — | the engine's snapshot (`run`, `recovery_required`, `recovery`, `modes {preview, release}` with `stages`, `voice`, `video`, `captions`, `timeline`, `gates`; `package`, `package_problem`, `candidate`, `final_review`, `media_stages`, `last_failure`, `revision`) plus `active_job_id`, `fixture_allowed`, `render {workers, max_work_disk_gb}` |
| `GET /projects/{id}/production/check?mode=preview\|release` | `production-check --mode M --json` (exit 16 with blockers is a report, not an error) | — | the engine's QA report (`m7-qa-1`) |
| `GET /projects/{id}/production/metrics[?run=ID]` | `production-metrics [--run ID] --json`; `ID` must match `\d{8}T\d{6}Z-[0-9a-f]{8}` | — | `{runs, latest, history}`, or one run (`m7-metrics-1`) |
| `POST /projects/{id}/production/plan` | `resume --through=package --mode=preview --expect-revision=R --json --render-workers=N [--max-work-disk-gb=G] [--chapters] --dry-run` (no lock, nothing written) | `mode: "preview"`, `expected_revision`, `chapters?` (strict) | `{revision, mode, chapters, stops_at, preflight [finding], stages [{stage, action, reasons}], would_rebuild, voice, run, fixture_refused}` |
| `POST /projects/{id}/production/build` | the same without `--dry-run`, as job `production-build`, while the project is held for the pre-checks | as for plan | `202 {job_id}`. The job's message is the engine's account: "Preview built: N stage(s) run, M reused", "Preview already current (N stage(s) reused)" or "Build stopped at S" |
| `GET /projects/{id}/production/video/preview?sha256=H` | read, verified | — | `render/production/preview/preview.mp4` (`video/mp4`), immutable cache headers, `Accept-Ranges: bytes`, `206` for a single range, `416` for an unsatisfiable one |
| `GET /projects/{id}/production/captions/preview?sha256=H` | read, verified | — | `render/production/preview/captions.vtt` (`text/vtt; charset=utf-8`), as for the video |

`mode` was `preview` only in UI-A; UI-B (below) adds `release`. A finding is `{severity: blocker|warning|info, stage, code, detail, next_action}`, as the engine words it (redacted, length-capped).

**Refused before any engine run.** Plan and build run `production-state` afresh (never the kept snapshot):
- `409 recovery_required` while the engine reports a pending publication (recover in the CLI with `ytagent resume --project-root <project>`, without `--expect-revision`);
- `409 engine_busy` while the engine reports a run holding the lease (`run` non-null: a CLI `resume`, `narrate`, `narration-settings` or `production-review`);
- `409 revision_conflict` (with `current_revision`) when the engine is at another revision.

The build then runs the engine's own dry run, and is refused:
- `403 fixture_not_allowed` when the narration's voice provider is `fixture` and `YTA_ALLOW_FIXTURE_PROVIDER` is off;
- `409 not_buildable` when the dry run stops (`stops_at`) or reports preflight findings, with `details.stops_at` and `details.findings`;
- `409 job_conflict` while a job is queued or running for the project.

**Engine refusals** (the `--json` error envelope):
- `revision_mismatch` → `409 revision_conflict`; `recovery_required` → `409`; `settings_changed` → `409`; `concurrency` → `409 engine_conflict`;
- `production_blocked` → `409` with `details.findings`;
- `ffmpeg_missing`, `provider_unavailable`, `voice_not_installed`, `g1_not_current` → `409` with the engine's message;
- `invalid_input` → `422 production_refused`.

A failed build job carries the engine code as `error_code` (`production_blocked`, `settings_changed`, `concurrency`, `revision_mismatch`, `recovery_required`, …; otherwise the exit-code classification). Exit 16 from `resume` is a refusal (the job fails), unlike the gate reports of `draft-check` or `production-check`. Exit 130 or 143 (`terminated`, the engine's SIGTERM handler, for example when the backend stops) is `interrupted`; a long exit-16 refusal whose first JSON line fell outside the kept stdout tail is still reported as `production_blocked`. A stopped build is `cancelled`; the engine records the running stage `interrupted` and the later ones stale, and the next build continues from there.

**Video and captions** are served only from a snapshot record the engine judged intact (`modes.preview.video`, `modes.preview.captions.files.vtt`), only at the engine's fixed preview path for the mode, with the M5 checks: every component opened with `O_NOFOLLOW`, a regular file, at most `YTA_MAX_VIDEO_BYTES` (default 4 GiB; captions at most 16 MiB), the bytes hashing to the expected SHA-256, and an `ftyp` box at offset 4 (video) or `WEBVTT` after an optional BOM (captions). Hashing, the stat cache, streaming in 1 MiB `pread` chunks with the identity re-checked after each, descriptor ownership and the two-verification limit are those of M5 UI-A audio (one limit per kind: audio and production media each allow two). An outdated hash is `409 video_changed` or `captions_changed` (with `current_sha256`); a missing or changed file is `409 video_integrity` or `captions_integrity`; no video yet is `404`.

**Snapshot freshness.** Before it authorises a media read, the kept snapshot is checked again: every media file it reports intact (the mode videos and their captions files; not the package outputs, which are never served), by SHA-256 through the stat cache; and the records its verdicts come from (`state.json`, `input.json`, `narration-settings.json`, `review.json`, `output/package.json`, `render/production/manifest.json`, `run.json`, the candidate manifest, `production-review.json`), by filesystem identity. The identities are taken before and after the engine run; if a record changed meanwhile, the result is used but not kept. Any difference runs `production-state` again, one run per project at a time. A finished job drops the kept snapshot.

**Never in argv:** standalone `render` (not an engine operation the backend knows, so never allowlisted); a `--through` other than `package`; any provider, network, paid, quality or output flag (`--allow-network`, `--allow-paid`, `--preset`, `--crf`, `--ffmpeg-threads`, `--output`, `--work-dir`, `--force`, `--replace-output`, `--replace-modified`). `--render-workers` (1–4, `YTA_RENDER_WORKERS`, default 1), `--max-work-disk-gb` (`YTA_MAX_WORK_DISK_GB`, unset by default) and `--voices-dir` (`YTA_VOICES_DIR`, as for narration) come only from backend configuration; `--chapters` is the one choice from the browser.

## Milestone 6, UI-B: the release candidate, the final review (G4) and publishing (implemented)

Against the engine's P2 branch (`youtube-agent` PR #23, D-129, captured at `9ef2221`, re-checked at `776cafc`, merged as `c26267d`, pinned as `ENGINE_REF` until D-130's `204be84`), and still working with the pinned `bf795b5`, which has no G4 contract: the snapshot then has no `final_review.history`, `review_supported` is `false`, and `POST …/review` is `502 engine_unsupported` before any engine run. Builds, plans and media work on both.

| Method and path | Engine command | Body | Response |
|---|---|---|---|
| `GET /projects/{id}/production` | as in UI-A | — | UI-A's fields plus `review_supported` (the snapshot reports `final_review.history`, engine P2) and `effective_decision {decision, candidate_manifest_sha256, pending}` (the decision the engine will act on, a pending one included) |
| `POST /projects/{id}/production/plan` | `resume --through=package --mode=M … --dry-run` | `mode: "preview"\|"release"`, `expected_revision`, `chapters?`, `publish?` (strict; `publish` only with `release`; with `publish`, `chapters` is used only when the approval is for an earlier candidate) | UI-A's plan plus `publish` and `would_publish` (release: an approval is recorded, so the run could reproduce and publish the approved candidate; false only when the approval is of the current manifest and `chapters` asks for another setting) |
| `POST /projects/{id}/production/build` | the same without `--dry-run`; job `production-build` (preview), `production-candidate` (release) or `production-publish` (release, `publish: true`) | as for plan | `202 {job_id}` |
| `GET /projects/{id}/production/video/release?sha256=H` | read, verified | — | the candidate video `render/production/release/final-candidate.mp4`, from the snapshot's `candidate.video` |
| `GET /projects/{id}/production/captions/release?sha256=H` | read, verified | — | `render/production/release/captions.vtt`, from `candidate.files` (the candidate manifest binds it to the video, so no pairing rule is needed) |
| `POST /projects/{id}/production/review` | `production-review --project-root=P --expect-revision=R --expect-candidate=C --reviewer=N --decision=D [--comment=T] [--confirm-checklist] --json` (engine P2), synchronous, while the project is held | `expected_revision`, `expected_candidate` (64 hex), `decision: "approve"\|"reject"`, `reviewer` (1–200), `comment?` (≤ 4000), `confirmed_checklist` (strings), `shown_checklist?` (the checklist the dialog showed) | `{result: {decision, reviewer, reviewed_at, candidate_manifest_sha256, candidate_video_sha256, checklist_confirmed, history_entry {id, seq, action}, observed_external_change, completed_pending, history_reset {damaged_file}, previous_revision, revision, meaning}, production: <the studio, read again>}` |

**Release builds (decision 5).** A release build is either the candidate or publishing, checked against a fresh `production-state`:
- `publish: true` while the decision the engine will act on is not an approval → `409 not_approved` (with `details.g4`). That decision (`effective_decision {decision, candidate_manifest_sha256, pending}` in the production view) is a pending one when `final_review.history.pending` names a history entry (a decision interrupted after the history's commit point, which the next `resume` or `production-review` completes first, engine P2 `complete_pending`), else the review file's. When the approval is of the current candidate manifest, publishing uses that candidate's own chapters setting (it binds `render/production/release/chapters.json` when built with chapters; the request's `chapters` is ignored); when it is of an earlier candidate, the request's `chapters` chooses the setting, so the way back to the approved candidate exists. Publishing may rebuild (`would_rebuild` is shown, not refused): the engine judges G4 on the candidate the run built and publishes only if it is the approved one, else stops for a new review with nothing published;
- a candidate build that could publish (`would_publish`) → `409 already_approved` ("use Publish final package…, or record a rejection first"). It could whenever an approval is recorded: the candidate manifest is content-addressed and renders are bit-exact (engine D-97, D-13), so a rebuild of the same inputs is the approved candidate, which the engine publishes, whatever `would_rebuild` says (review round 2). The one exception: the approval is of the current candidate manifest and the build asks for another chapters setting, which makes another candidate (review round 3: by the effective decision, so a pending approval counts);
- then UI-A's refusals (`recovery_required`, `engine_busy`, `revision_conflict`, `fixture_not_allowed`, `not_buildable` with the engine's preflight findings, `job_conflict`).

**Release jobs.** The engine's `resume --mode release` stops at the package stage with exit 16 (`production_blocked`) until G4 approves the very candidate it built. A `production-candidate` job whose refusal's only blockers are one G4 code (`needs_final_review`, `final_review_rejected`, `final_review_stale`) succeeds with `error_code: awaiting_final_review` and the engine's reason ("Release candidate built: it needs the final review (G4) before it can be published", …); any other exit 16 fails as `production_blocked`, with a message saying that nothing was published (stages may have run). Because the engine reports a rejection before it compares candidates, `final_review_rejected` is also the code for a new candidate built after a rejection, so its message never says which candidate was rejected; the release section says so when the rejected candidate is not the current one. A `production-publish` job that completes says "Final package published: output/video.mp4 and its files", or, when the engine reports `already_current` (the candidate was already published), "Final package already published for this candidate: nothing changed"; the Publish button is disabled only while the engine's own release check (`production-check --mode release`) reports release ready with no blocker for the package of the current candidate (a re-approval after publishing makes the check report `final_review_changed`, and publishing again is needed). A `production-publish` job stopped by G4 fails as `needs_new_review`, worded by the G4 code (`final_review_stale`: "Nothing was published: the candidate this run built or reused is not the one the final review approved…"; `final_review_rejected`; `needs_final_review`); any other stop fails as `production_blocked`. A release job refused with either of the engine's exit-9 "release inputs changed while …" errors ("… the candidate was checked": at P2 `9ef2221`, raised only after G4 approves the candidate the run wrote, when the previous manifest bound chapters files that this one drops or binds with other bytes, so for example on the first run back to an approved candidate built without chapters, or back to its narration settings when it has chapters, after which the candidate is that one again; when G4 does not approve the new candidate, the run stops for G4 with exit 16 instead; "… the package was being prepared") fails as `release_inputs_moved`, asking to run it again (nothing was published). While a decision is pending, the release section shows it as the current decision (with its entry id) and labels the review file "not the current decision".

**The final review, refused before any engine run** (on a fresh snapshot: UI-A's `recovery_required` and `engine_busy`, then the checks below, then `revision_conflict`. The engine checks `candidate_changed` before the revision, so a rebuilt candidate is reported as such; the backend also runs its other checks below before the revision, which the engine makes after it, so its refusal is more specific, never different in outcome):
- `502 engine_unsupported` for an engine without P2;
- `409 candidate_missing` when there is no candidate; `409 candidate_changed` (`details.current_candidate`, `checked_by: backend`) when its manifest is not `expected_candidate`; `409 candidate_not_current` when the engine reports its files changed or its manifest invalid;
- approving: `409 checklist_changed` (`details.checklist`) when the engine's checklist is not the one the dialog showed (`shown_checklist`, optional, sent by the dialog: an item added, removed or renamed by an engine update), or without `shown_checklist` when a confirmed item is not in the engine's checklist; the open dialog then locks and asks to be opened again; `422 checklist_incomplete` unless `confirmed_checklist` equals the engine's `final_review.checklist` exactly; the argv then carries `--confirm-checklist`. A rejection needs no checklist.

**Engine refusals:** `candidate_changed` → `409` (`details.current_candidate`); `release_blocked` → `409` with `details.findings` (an approval while an objective release check fails; a rejection is still possible); `history_tampered` → `409` with `details.problems` (no approval on a damaged history; a rejection archives it and starts a new one); `production_blocked` → `409` with findings; `revision_mismatch` → `409 revision_conflict`; `concurrency` → `409 engine_conflict`; `invalid_input` (for example a reviewer name the engine does not accept as a person) → `422 production_refused` with the engine's message.

**Unknown outcome.** If the engine does not answer in time, the decision may or may not be recorded: `504 engine_timeout`, and the page reads the state again (the history shows what the engine did), as in M5 UI-B.

**Kept snapshot.** The candidate's video and its captions are among the files re-hashed before a media read; the G4 history, its pending marker and `voice-clearance.json` join the records checked by identity.

**Never in argv** for `production-review`: anything but `--project-root`, `--expect-revision`, `--expect-candidate`, `--reviewer`, `--decision`, `--comment`, `--confirm-checklist` and `--json` (an explicit allowlist, checked again before any run). The reviewer and comment are single argv items, trimmed, without control characters (the comment may keep line breaks), length-capped.

## Milestone 3 (proposed): research and G2

**Status: proposed, now implemented.** UI-A, UI-B and UI-C implemented the rows above; this table is kept as the original proposal. The endpoints need the engine additions E1–E3 ([milestone-3.md](milestones/milestone-3.md#critical-dependency--engine-capabilities-e1-e2-e3)). The UI never writes engine files: every mutation is one allowlisted engine command, and every mutation carries the `expected_revision` from `GET …/research` (the engine's `research-check --json` `revision`). The common rules match M2: CSRF and origin on mutations, the project held during the call (`409 job_conflict` / `project_busy`), and no absolute paths in responses.

| Method and path | Engine command | Body (main fields) | Response |
|---|---|---|---|
| `GET /projects/{id}/research` | `research-check --json` plus reads of `research.json`, `snapshots.json`, `evidence.json`, `research-review.json` | none | `report` (with `revision`), `sources`, `snapshots` (with `acquisition`), `evidence` (persistent `id`s), `reviews` (with `outdated_components`), `primary_source_attestations`, `history_summary {count, last_seq, chain_ok}`, `gate`, `network`, `editing`, `active_job_id` |
| `GET /projects/{id}/research/snapshots/{snapshot_id}` | read only, hash-verified | none | metadata and plain text; `409 snapshot_tampered` |
| `GET /projects/{id}/research/history` | read of `research-review.json` (`m5-review-0.2`) | query: `kind`, `subject_id`, `after_seq`, `limit` ≤200 | `{entries, next_after_seq, has_more, chain_ok}` |
| `POST /projects/{id}/research/plan` | `research-plan --claim-provider=none --expect-revision --json` | `expected_revision` | 202 job |
| `POST /projects/{id}/research/collect/preview` | `research-collect --dry-run --expect-revision --json` | `expected_revision`, `languages`, `claim_ids`, the limits | `{revision, search_hosts, provider_result_hosts, known_targets, hosts, plan_sha256}`: hosts are a permission scope (potential destinations), and result hosts appear only when searches are pending |
| `POST /projects/{id}/research/collect` | `research-collect --search-provider=wikipedia --fetch=auto --allow-host=… --expect-revision --json` | as preview, plus `network: true`, `plan_sha256`, `allow_hosts` (exactly the confirmed preview's hosts; re-checked server-side immediately before the run) | 202 job |
| `POST /projects/{id}/research/sources` | `research-add-url --fetch=queue\|live [--allow-host=H] --expect-revision --json` | `expected_revision`, `url`, `claim_id?`, `fetch`, and for live `network: true` and `allow_hosts: [url host]` | 202 job |
| `POST /projects/{id}/research/documents` | `research-add-document … [--declared-url] [--edition] [--new-version-of] --expect-revision --json`, text on stdin | `expected_revision`, `title`, `language`, `citation`, `imported_by`, `edition?`, `declared_url?` (data only, never fetched), `original_published_at?`, `license?`, `note?`, `new_version_of?` (`doc-…`; complete provenance still required), `text` (≤400k characters) | `{source_id, snapshot_id, supersedes_snapshot_id, revision}` plus the research view |
| `POST /projects/{id}/research/edit` | `research-edit --expect-revision --json [--dry-run]`, patch on stdin | `expected_revision`, `dry_run`, `operations` (the E2/E3 operation list) | `{result, research}` (no `research` for a dry run) |
| `POST /projects/{id}/draft/narration/attest` | `narration-attest --expect-revision --json` | `expected_revision`, `reviewer`, `statement`, `segment_ids` | `{result}` plus the draft view |
| `POST /projects/{id}/draft/narration/provenance-init` | `narration-provenance-init --expect-revision --json` | `expected_revision`, `confirm: true` (legacy fixture projects only) | `{result}` plus the draft view |
| `POST /projects/{id}/research/approve` | `research-approve --expect-revision --json` | `expected_revision`, `reviewer`, `comment?`, `confirm: true` | the engine result plus the research view |
| `POST /projects/{id}/research/apply` | `research-apply --expect-revision --json` | `expected_revision`, `confirm: true` | the research view plus the draft's G1 status |
| `POST /projects/{id}/research/export` | `research-export --expect-revision --json` | `expected_revision` | written files (relative paths) |

**Errors.**
- **Conflicts (409):**
  - `revision_conflict`, with `details.current_revision`; nothing written, never retried;
  - `human_edit_conflict`;
  - `approval_stale` / `g1_not_current`;
  - `snapshot_tampered` / `history_tampered` / `narration_provenance_invalid` / `narration_provenance_missing`;
  - `migration_required` (a `m5-review-0.1` review file; upgrade with `migrate_review_file`);
  - `engine_conflict` / `unresolved_publication`;
  - `job_conflict` / `project_busy`.
- **Network:** `network_disabled` (403); `network_not_confirmed` (422, with `details.preview` when the plan or hosts changed).
- **Validation (422):** `invalid_edit` (`details.errors[{loc, msg}]`, including `recheck_target_changed`, `recheck_exists`, `document_exists`); `research_not_ready` (`details.items`); `validation_error`.
- **Engine (503/504/502):** `engine_unavailable`, `engine_timeout`, `engine_unsupported`.

**Never exposed:** `--replace-plan`, `--force`, `--replace-output`, `--claim-provider=ollama|fixture` (fixture only with `YTA_ALLOW_FIXTURE_PROVIDER` in tests), and `resume`. `YTA_HTTP_CONTACT` is never set. A new setting, `YTA_RESEARCH_NETWORK` (default `true`), disables every network action when `false`.
