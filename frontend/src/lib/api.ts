/**
 * Typed client for the local backend (`/api/v1`, proxied same-origin by Next.js).
 * Types mirror the Pydantic schemas in backend/app/schemas.py.
 */

export type Language = "en" | "vi";
export type JobStatus =
  | "queued"
  | "running"
  | "succeeded"
  | "failed"
  | "cancelled"
  | "interrupted";

export const TERMINAL_JOB_STATUSES: readonly JobStatus[] = [
  "succeeded",
  "failed",
  "cancelled",
  "interrupted",
];

export interface Stage {
  stage: string;
  status: string;
  mode: string | null;
  detail: string | null;
  next_action: string | null;
}

export interface StatusSummary {
  available: boolean;
  stages: Stage[];
  current_stage: Stage | null;
  error: string | null;
  error_code?: string | null;
}

export interface Job {
  id: string;
  project_id: string;
  type: string;
  status: JobStatus;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
  exit_code: number | null;
  message: string | null;
  error_message: string | null;
  error_code: string | null;
  cancel_requested: boolean;
  provider: string | null;
  model: string | null;
  from_stage: string | null;
}

export interface JobEvent {
  id: number;
  type: string;
  data: Record<string, unknown>;
  created_at: string;
}

export interface JobEventPage {
  job_id: string;
  status: JobStatus;
  events: JobEvent[];
  next_after: number;
  has_more: boolean;
}

export interface PublicError {
  code: string;
  message: string;
}

export interface JobDetail extends Job {
  events: JobEvent[];
  events_truncated: boolean;
}

export interface Project {
  id: string;
  slug: string;
  display_name: string;
  location: string;
  created_at: string;
  updated_at: string;
  /** Set while the project is archived: hidden from the active list and read-only (UI only). */
  archived_at: string | null;
  idea: string | null;
  language: Language | null;
  duration_seconds: number | null;
  audience: string | null;
  tone: string | null;
  guidance: string | null;
  input_error: string | null;
  last_activity: string;
  active_job: Job | null;
}

/** The project brief, input.json (engine D-136): what the drafting prompt is written from. */
export interface Brief {
  idea: string | null;
  language: Language | null;
  duration_seconds: number | null;
  audience: string | null;
  tone: string | null;
  guidance: string | null;
}

export interface BriefView {
  brief: Brief;
  input_error: string | null;
  revision: string | null;
  supported: boolean;
  reason: string | null;
  limits: Record<"idea" | "audience" | "tone" | "guidance" | "duration_seconds", [number, number]>;
  /** The outline and script were written from an earlier brief (null: unknown or no draft). */
  input_changed_since_draft: boolean | null;
  /** Engine D-139: input.json's visual style (anything unknown reads as "mixed"). */
  visual_strategy?: VisualStrategy;
  /** Engine D-139: the engine can prefer real photographs and change scene kinds. */
  visual_kinds_supported?: boolean;
}

/** Engine D-139: how drafts choose scene image kinds. */
export type VisualStrategy = "mixed" | "archival";
export const VISUAL_STRATEGIES: { value: VisualStrategy; label: string; hint: string }[] = [
  { value: "mixed", label: "Mixed (the model decides)", hint: "Each scene may be a photograph, document, chart or illustration." },
  {
    value: "archival",
    label: "Prefer real photographs (archival)",
    hint: "The model picks archival photographs or documents wherever it can; illustrations only when nothing real could exist.",
  },
];
/** Engine D-139: the kinds a person may give a scene. None allows generated images. */
export const EDITABLE_VISUAL_KINDS = ["archival", "document", "chart"] as const;
export type EditableVisualKind = (typeof EDITABLE_VISUAL_KINDS)[number];

export interface BriefEditInput {
  expected_revision: string;
  dry_run?: boolean;
  idea?: string;
  audience?: string | null;
  tone?: string;
  guidance?: string | null;
  duration_seconds?: number;
}

export interface BriefEditResult {
  result: {
    dry_run: boolean;
    changed: string[];
    revision: string | null;
    approval_stale: boolean;
    draft_needs_regeneration: boolean;
  };
  brief: BriefView;
}

/** Engine D-141: what an imported text becomes. */
export type ImportMode = "script" | "notes";

/** Whether the Import panel can import now, as the engine decides (`GET …/draft/import`). */
export interface ImportView {
  supported: boolean;
  can_import: boolean;
  reason: string | null;
  reason_code: string | null;
  /** The draft revision every preview and import is based on. */
  revision: string | null;
  /** An outline or script exists: a script import replaces it. */
  draft_exists: boolean;
  /** Outline/script files a person wrote or edited. */
  edited: string[];
  /** Every draft file a person wrote or edited: a draft from the notes replaces them only
   * after the person confirms (owner decision, 2026-12-31). */
  protected: string[];
  /** Why the engine refuses a script import now (later-stage work), or null. */
  script_blocked: { reason: string; reason_code: string; paths: string[] } | null;
  source_notes: { state: "ok" | "changed" | "missing" | null; characters: number | null } | null;
  limits: { max_bytes: number; max_notes_characters: number; min_sections: number; max_sections: number };
}

export interface ImportedSection {
  id: string;
  role: string;
  heading: string;
  line: number | null;
  purpose: string;
  purpose_given: boolean;
  key_points: string[];
  key_points_given: boolean;
  claims: string[];
  paragraphs: number | null;
  scenes: number | null;
  target_seconds: number | null;
  estimated_seconds: number | null;
}

export type DurationVerdict = "within_soft_range" | "within_range" | "out_of_range";

export interface DraftImportResult {
  mode: ImportMode | null;
  status: "published" | "already_current" | "would_publish" | null;
  dry_run: boolean;
  previous_revision: string | null;
  revision: string | null;
  changed_files: string[];
  /** Files a person had edited that the import replaces. */
  replaced_edits: string[];
  title: string | null;
  thesis: string | null;
  sections: ImportedSection[];
  scenes: number;
  claims: number;
  duration: {
    target_seconds: number | null;
    estimated_seconds: number | null;
    acceptable_range_seconds: number[];
    soft_range_seconds: number[];
    verdict: DurationVerdict | null;
  } | null;
  notes_characters: number | null;
  warnings: string[];
  check: { ok: boolean; errors: string[]; warnings: string[] };
  approval_status: "not_approved" | "approved" | "stale" | null;
  next: { from_stage: "outline" | "storyboard"; reason: string } | null;
}

export interface ImportInput {
  expected_revision: string;
  mode: ImportMode;
  markdown: string;
}

export interface ImportRunInput extends ImportInput {
  confirm_replace?: boolean;
  /** Notes over a person's outline/script: the confirmed regeneration (sends --replace-edits). */
  confirm_replace_edits?: boolean;
  follow_up?: { provider: "ollama" | "fixture"; model?: string | null } | null;
}

export interface ImportRunResult {
  result: DraftImportResult;
  follow_up: { job_id: string; from_stage: "outline" | "storyboard"; replaced_edits: string[] } | null;
  follow_up_error: { code: string; message: string; from_stage: string; files?: string[] } | null;
  import: ImportView;
}

/** One line the engine refused (`invalid_import` details); line 0 is the whole text. */
export interface ImportLineError {
  line: number;
  code: string;
  msg: string;
}

export interface ProjectSummary extends Project {
  status: StatusSummary;
}

export interface ProjectCreateInput {
  slug: string;
  idea: string;
  language: Language;
  duration_seconds: number;
  audience?: string | null;
  tone?: string | null;
  guidance?: string | null;
  visual_strategy?: VisualStrategy;
}

export interface LocationPreview {
  slug: string;
  location: string;
  available: boolean;
  reason: string | null;
}

export interface EngineInfo {
  available: boolean;
  version: string | null;
  repo: string;
  reason: string | null;
  capabilities: string[];
}

export interface OllamaModel {
  name: string;
  size_bytes: number | null;
  parameter_size: string | null;
  quantization: string | null;
}

export interface OllamaInfo {
  available: boolean;
  base_url: string;
  models: OllamaModel[];
  default_model: string;
  default_model_installed: boolean;
  reason: string | null;
}

export interface SystemConfig {
  projects_root: string;
  default_language: Language;
  default_model: string;
  providers: string[];
  research_network?: boolean;
  visuals_network?: boolean;
}

export interface DraftJobInput {
  provider: "ollama" | "fixture";
  model?: string | null;
  from_stage: "outline" | "script" | "storyboard";
  /** Engine D-139: omitted uses the project's visual style. */
  visual_strategy?: VisualStrategy;
}

export interface OutlineSection {
  id: string;
  heading: string;
  role: string | null;
  purpose: string | null;
  key_points: string[];
  claims_to_investigate: string[];
  estimated_duration_seconds: number | null;
}

export interface ReviewFlag {
  kind: string;
  excerpt: string | null;
  note: string | null;
  origin: string | null;
}

export interface ScriptSection {
  outline_section_id: string;
  heading: string;
  narration: string;
  summary: string | null;
  target_duration_seconds: number | null;
  estimated_duration_seconds: number | null;
  spoken_units?: number | null;
  editorial_notes?: string[];
  review_flags: ReviewFlag[];
}

export type ArtifactState = "ok" | "missing" | "malformed";

export interface ArtifactView<T> {
  state: ArtifactState;
  error: string | null;
  data: T | null;
  markdown: string | null;
}

export interface Outline {
  title: string;
  thesis_or_question: string | null;
  language: string | null;
  target_duration_seconds: number | null;
  notice: string | null;
  generated_by: string | null;
  verification: string | null;
  sections: OutlineSection[];
}

export interface Script {
  title: string;
  language: string | null;
  target_duration_seconds: number | null;
  notice: string | null;
  generated_by: string | null;
  verification: string | null;
  sections: ScriptSection[];
}

export interface DraftCheck {
  ok: boolean;
  errors: string[];
  warnings: string[];
  review_blockers: string[];
  approval_status: string;
  approval_changed?: string[];
  /** The engine's own draft revision (engines with D-117); absent on older engines. */
  revision?: string;
  needs_visuals?: string[];
  flag_counts?: Record<string, number>;
  timing?: {
    target_seconds: number;
    estimated_seconds: number;
    deviation: number;
    tolerance: number;
    within_tolerance: boolean;
  } | null;
  scenes?: number;
}

/** The engine's review.json, for display only. Whether it is current comes from
 * `draft_check.approval_status`, never from this record. */
export interface ApprovalRecord {
  status: string | null;
  reviewer: string | null;
  approved_at: string | null;
  comment: string | null;
  artifacts: Record<string, string>;
  unresolved_blockers: string[];
  meaning: string | null;
}

export interface DraftView {
  available: boolean;
  outline: ArtifactView<Outline>;
  script: ArtifactView<Script>;
  draft_check: DraftCheck | null;
  draft_check_error: PublicError | null;
  /** The version the reviewer validated: the engine's revision when it reports one, else a UI
   * hash of the checked files. Null when the report could not be verified (see the reason). */
  review_token: string | null;
  review_token_reason?: string | null;
  /** "engine": the engine checks the revision under its lock; "ui": the UI checks it. */
  review_mode?: "engine" | "ui" | null;
  approval: ApprovalRecord | null;
  /** False when the engine reports approved but the UI could not confirm that approval covers
   * the version the reviewer validated. Null when nothing is approved. */
  approval_confirmed?: boolean | null;
  active_job_id: string | null;
  /** Engine D-139: each storyboard scene's image kind (null: no readable storyboard). */
  scenes?: DraftScene[] | null;
  visual_kinds_supported?: boolean;
}

export interface DraftScene {
  id: string;
  outline_section_id: string | null;
  visual_kind: string | null;
  description: string | null;
}

/** Field limits for edits; they mirror the engine's draft-edit patch (D-117). */
export interface EditLimits {
  title: number;
  thesis_or_question: number;
  heading: number;
  purpose: number;
  key_point: number;
  key_points: number;
  claims_to_investigate: number;
  narration: number;
  summary: number;
  editorial_note: number;
  editorial_notes: number;
}

/** Whether the engine allows an edit now (decided by an engine dry run). */
export interface Editing {
  supported: boolean;
  can_edit: boolean;
  /** The engine's draft revision; every save is based on it. */
  revision: string | null;
  reason: string | null;
  reason_code: string | null;
  paths: string[];
  limits: EditLimits;
}

export interface EditableDraft extends DraftView {
  editing: Editing;
}

export interface OutlineSectionPatch {
  id: string;
  heading?: string;
  purpose?: string;
  key_points?: string[];
  claims_to_investigate?: string[];
}

export interface ScriptSectionPatch {
  outline_section_id: string;
  heading?: string;
  narration?: string;
  summary?: string;
  editorial_notes?: string[];
}

export interface DraftPatch {
  outline?: { title?: string; thesis_or_question?: string; sections?: OutlineSectionPatch[] };
  script?: { sections: ScriptSectionPatch[] };
  /** Engine D-139: scene image kinds (allowed even after later-stage work). */
  storyboard?: { scenes: { id: string; visual_kind: EditableVisualKind }[] };
}

export interface DraftEditInput extends DraftPatch {
  expected_revision: string;
  dry_run?: boolean;
}

export interface DraftEditResult {
  result: {
    status: "published" | "already_current" | "would_publish";
    dry_run: boolean;
    previous_revision: string;
    revision: string;
    changed_files: string[];
    human_edited: string[];
    storyboard: {
      resplit_sections: string[];
      scenes_added: string[];
      scenes_removed: string[];
      briefs_need_review: string[];
      kinds_changed?: string[];
    };
    check: { ok: boolean; errors: string[]; warnings: string[]; review_blockers: string[] };
    approval_status: string;
    approval_changed: string[];
  };
  draft?: EditableDraft;
}

export interface ApproveInput {
  reviewer: string;
  comment?: string | null;
  confirm: true;
  review_token: string;
}

export interface ApproveResult {
  already_approved: boolean;
  approved_version_matches: boolean;
  approval: ApprovalRecord | null;
  approval_confirmed?: boolean | null;
  draft_check: DraftCheck | null;
  draft_check_error: PublicError | null;
  review_token: string | null;
  review_token_reason?: string | null;
  review_mode?: "engine" | "ui" | null;
  status: StatusSummary;
}

// ---------------------------------------------------------------------- research (M3)

export interface ResearchItem {
  code: string;
  claim_id: string | null;
  detail: string;
  blocking: boolean;
  refs?: Record<string, unknown> | null;
}

export interface LinkRef {
  snapshot_id: string;
  source_id: string | null;
  start: number;
  end: number;
  source_type: string;
  acquisition?: string | null;
  evidence_root: string | null;
  is_translation: boolean;
  translator: string | null;
}

export interface ResearchClaim {
  id: string;
  kind: string;
  assertion: string;
  contested: boolean;
  flags: string[];
  status: string;
  suggested_status: string;
  scenes: string[];
  supports: LinkRef[];
  contradicts: LinkRef[];
  context: LinkRef[];
  independent_roots: number;
  quotation_basis: string | null;
  reviewer: string | null;
  rationale: string | null;
  review_outdated?: string[];
  outdated_review?: { status: string; reviewer: string | null; reviewed_at: string | null } | null;
}

export interface ResearchReport {
  approvable: boolean;
  approval_status: "not_approved" | "approved" | "stale";
  applied: boolean;
  counts: Record<string, number>;
  items: ResearchItem[];
  claims: ResearchClaim[];
  coverage: { sentences: number; covered: number; uncovered: { scene_id: string; start: number; end: number; text: string }[] };
  revision: string;
  /** Engine D-133: the research waiver; absent from engines before it. */
  waiver?: ResearchWaiverView;
}

/** `none`, `active` (G2 waived while the research is not approved), `stale` (the draft or
 * research changed since), `revoked`, `superseded` (by a research approval), `untrusted`. */
export type WaiverStatus = "none" | "active" | "stale" | "revoked" | "superseded" | "untrusted";

export interface ResearchWaiverRecord {
  status: "active" | "revoked" | "superseded";
  reviewer: string;
  waived_at: string | null;
  reason: string;
  revoked_by: string | null;
  revoked_at: string | null;
  revoke_reason: string | null;
  superseded_at: string | null;
  /** Engine D-134: a one-click bypass (the reviewer's name only; no reason). The engine
   * writes it only when true. */
  bypass?: boolean;
}

export interface ResearchWaiverView {
  status: WaiverStatus;
  record: ResearchWaiverRecord | null;
  /** The exact sentence `research-waive --acknowledge` needs. */
  acknowledgement: string;
}

export interface ResearchWaiveResult {
  status: "waived" | "already_waived" | "revoked" | "already_revoked";
  revision: string | null;
  waiver: ResearchWaiverRecord;
}

export interface ResearchSource {
  id: string;
  kind: "web" | "document";
  url: string | null;
  host: string | null;
  state: string;
  fixture: boolean;
  user_supplied: boolean;
  candidate_for: string[];
  snapshot_ids: string[];
  discoveries: { provider: string; query: string; language: string; title: string; snippet: string }[];
  fetches: { at: string | null; outcome: string; detail: string | null; final_url: string | null; snapshot_id: string | null }[];
}

export interface ResearchSnapshot {
  id: string;
  source_id: string;
  acquisition: "retrieved" | "imported" | "fixture";
  requested_url: string | null;
  final_url: string | null;
  canonical_url: string | null;
  retrieved_at: string | null;
  title: string | null;
  publisher: string | null;
  author: string | null;
  published_at: string | null;
  language: string | null;
  text_sha256: string;
  chars: number;
  limitations: string[];
  fixture: boolean;
  document_provenance: Record<string, string | null> | null;
}

export interface ResearchView {
  report: ResearchReport | null;
  report_error: { code: string; message: string } | null;
  revision: string | null;
  started: boolean;
  sources: ResearchSource[];
  snapshots: ResearchSnapshot[];
  evidence: Record<string, unknown>[];
  records_error: { code: string; message: string } | null;
  stage: Stage | null;
  network: { enabled: boolean; search_provider: string };
  active_job_id: string | null;
  // UI-B (engine D-119/D-120); absent from views built before them.
  plan?: ResearchPlanView | null;
  review?: ReviewFileView | null;
  scenes?: SceneNarration[];
  editing?: ResearchEditing;
  // UI-C: the gate states production-status reports (`G1 editorial: …`, `G2 research: …`).
  gates?: { g1: string | null; g2: string | null };
}

export interface ResearchApproveResult {
  status: "approved" | "already_approved";
  revision: string | null;
  /** Engine D-133: an earlier research waiver was superseded by this approval. */
  waiver_superseded?: boolean;
  approval: { reviewer: string; approved_at: string; comment: string | null; policy_version: string; meaning: string };
}
export interface ResearchApplyResult {
  status: "published" | "already_current";
  scenes_changed: string[];
  written: string[];
  revision: string | null;
}
export interface ResearchExportResult {
  written: string[];
  unchanged: string[];
  revision: string | null;
}

export interface AnchorView {
  scene_id: string;
  start: number;
  end: number;
  excerpt: string;
  /** Split by the backend at the engine's code-point offsets; null when it no longer matches. */
  context: { before: string; excerpt: string; after: string; truncated_before: boolean; truncated_after: boolean } | null;
}

export interface PlanClaim {
  id: string;
  assertion: string;
  kind: ClaimKind;
  flags: ClaimFlag[];
  contested: boolean;
  notes: string;
  origin: string;
  search_queries: string[];
  anchors: AnchorView[];
}

export interface ResearchPlanView {
  claims: PlanClaim[];
  leads: { section_id: string; text: string }[];
  language: string | null;
}

export interface ReviewRecord {
  claim_id: string;
  status: ClaimStatus;
  reviewer: string | null;
  reviewed_at: string | null;
  rationale: string | null;
  counterargument_summary?: string | null;
  counter_search_done?: boolean;
  contradiction_resolution?: string | null;
  narration_qualifies_dispute?: boolean;
  exceptional_primary_basis?: string | null;
  basis?: unknown;
}

export interface RecheckRecord {
  id: string | null;
  source_id: string;
  cited_snapshot_id: string;
  current_snapshot_id: string;
  claim_ids: string[];
  reviewer: string;
  reviewed_at: string;
  rationale: string;
}

export interface PrimaryAttestationRecord {
  snapshot_id: string;
  text_sha256: string;
  provenance_sha256: string;
  reviewer: string;
  statement: string;
  at: string;
}

export interface ReviewFileView {
  present: boolean;
  schema_version: string | null;
  supported: boolean;
  reviews: ReviewRecord[];
  completeness: { reviewer: string; confirmed_at: string; statement: string; inventory_fingerprint: string | null } | null;
  source_rechecks: RecheckRecord[];
  primary_source_attestations: PrimaryAttestationRecord[];
  history_summary: { count: number; last_seq: number | null };
}

export interface SceneNarration {
  id: string;
  section_id: string | null;
  narration: string;
}

export interface ResearchEditing {
  supported: boolean;
  reason: string | null;
  migration_required?: boolean;
  legacy_ids?: boolean;
}

export interface EvidenceRecord {
  id: string | null;
  claim_id: string;
  snapshot_id: string;
  start: number;
  end: number;
  quote: string;
  role: EvidenceRole;
  explanation: string;
  source_type: SourceType;
  evidence_root: string | null;
  original_language: string | null;
  is_translation: boolean;
  translation_of:
    | { snapshot_id: string; start: number; end: number; quote: string; language: string; speaker: string; equivalence_note: string }
    | string
    | null;
  translator: string | null;
}

export const CLAIM_KINDS = ["factual", "quotation", "quantitative", "interpretation", "editorial"] as const;
export type ClaimKind = (typeof CLAIM_KINDS)[number];
export const CLAIM_FLAGS = [
  "date", "number", "quotation", "attribution", "causation", "contested", "source_needed", "uncertain", "question", "named_subject",
] as const;
export type ClaimFlag = (typeof CLAIM_FLAGS)[number];
export const CLAIM_STATUSES = [
  "unverified", "supported_pending_review", "verified", "disputed", "insufficient", "editorial_nonfactual",
] as const;
export type ClaimStatus = (typeof CLAIM_STATUSES)[number];
export const EVIDENCE_ROLES = ["supports", "contradicts", "context", "mentions_only"] as const;
export type EvidenceRole = (typeof EVIDENCE_ROLES)[number];
export const SOURCE_TYPES = ["primary", "secondary", "encyclopedia", "opinion", "user_supplied", "unknown"] as const;
export type SourceType = (typeof SOURCE_TYPES)[number];

/** One research-edit operation (engine D-119/D-120); the backend validates it strictly. */
export type EditOperation = { op: string } & Record<string, unknown>;

export interface EditResult {
  status: "published" | "already_current" | "would_publish";
  dry_run: boolean;
  previous_revision: string;
  revision: string;
  changed_files: string[];
  created: { op_index: number; kind: "claim" | "link" | "recheck"; id: string }[];
  occurrences: { op_index: number; field: "quote" | "original_quote" | "excerpt"; occurrences: Occurrence[] }[];
  check: { approvable: boolean; blocking_items: number; items: ResearchItem[] };
  approval_status: string;
}

export interface Occurrence {
  n: number;
  start: number;
  end: number;
  context: string;
}

export interface HistoryEntry {
  id: string;
  seq: number;
  kind: string;
  subject_id: string | null;
  action: string;
  at: string;
  by_reviewer: string | null;
  reason: string | null;
  previous: Record<string, unknown>;
  outdated_components: string[];
}

export interface HistoryPage {
  entries: HistoryEntry[];
  next_after_seq: number | null;
  has_more: boolean;
  chain_ok: boolean | null;
  revision: string | null;
}

export interface DocumentImport {
  title: string;
  language: string;
  citation: string;
  imported_by: string;
  edition?: string;
  declared_url?: string;
  original_published_at?: string;
  license?: string;
  note?: string;
  new_version_of?: string;
  text: string;
}

export interface LineageSegment {
  segment_id: string;
  section_id: string;
  scene_id: string | null;
  origin: "fixture" | "fixture_derived" | "llm" | "human";
  /** The current sentence, when one matches the recorded SHA-256; otherwise null. */
  text: string | null;
  norm: string;
  derived_from: string[];
  attestation: { reviewer: string; statement: string; at: string } | null;
  initialized_from: string | null;
}

export interface NarrationView {
  revision: string | null;
  report_error: { code: string; message: string } | null;
  lineage: { present: boolean; supported?: boolean; fixture_project: boolean | null; segments: LineageSegment[] } | null;
  lineage_error: { code: string; message: string } | null;
  items: ResearchItem[];
  needs_init: boolean;
}

export interface LineageResult {
  status: string;
  segments: string[];
  remaining: number;
  recovered: boolean | null;
  revision: string | null;
}

export interface CollectParams {
  languages: ("vi" | "en")[];
  claim_ids: string[];
  max_queries: number;
  max_results_per_query: number;
  max_pages: number;
}

export interface CollectPreview {
  revision: string;
  hosts: string[];
  search_hosts: string[];
  provider_result_hosts: string[];
  known_targets: { source_id: string; url: string; host: string; reason: string }[];
  plan_sha256: string;
  queries: number;
  fetch: boolean;
  search_provider: string;
}

export interface JobStarted {
  job_id: string;
  project_id: string;
  status: JobStatus;
}

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public details: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = "ApiError";
  }

  get fields(): Record<string, string> {
    const f = this.details?.fields;
    return f && typeof f === "object" ? (f as Record<string, string>) : {};
  }
}

const BASE = "/api/v1";
let csrfPromise: Promise<string> | null = null;

function csrfToken(refresh = false): Promise<string> {
  if (!csrfPromise || refresh) {
    csrfPromise = fetch(`${BASE}/session`, { cache: "no-store" })
      .then((r) => {
        if (!r.ok) throw new ApiError(r.status, "session_failed", "Backend session unavailable.");
        return r.json();
      })
      .then((b: { csrf_token: string }) => b.csrf_token)
      .catch((e) => {
        csrfPromise = null;
        throw e;
      });
  }
  return csrfPromise;
}

async function parse<T>(res: Response): Promise<T> {
  const text = await res.text();
  let body: unknown = null;
  if (text) {
    try {
      body = JSON.parse(text);
    } catch {
      body = null;
    }
  }
  if (!res.ok) {
    const err = (body as { error?: { code?: string; message?: string; details?: Record<string, unknown> } })
      ?.error;
    if (err) throw new ApiError(res.status, err.code ?? "error", err.message ?? "Request failed", err.details);
    const message =
      res.status >= 500 && res.status < 600
        ? "The local backend is not responding. Is it running?"
        : `Request failed (${res.status}).`;
    throw new ApiError(res.status, "http_error", message);
  }
  return body as T;
}

async function request<T>(path: string, init: RequestInit = {}, retry = true): Promise<T> {
  const method = (init.method ?? "GET").toUpperCase();
  const headers = new Headers(init.headers);
  if (method !== "GET") {
    headers.set("Content-Type", "application/json");
    headers.set("X-CSRF-Token", await csrfToken());
  }
  let res: Response;
  try {
    res = await fetch(`${BASE}${path}`, { ...init, headers, cache: "no-store" });
  } catch {
    throw new ApiError(0, "network_error", "Cannot reach the local backend. Is it running?");
  }
  if (res.status === 403 && method !== "GET" && retry) {
    const clone = res.clone();
    const body = await clone.json().catch(() => null);
    if (body?.error?.code === "csrf_failed") {
      await csrfToken(true);
      return request<T>(path, init, false);
    }
  }
  return parse<T>(res);
}

const post = <T>(path: string, body?: unknown) =>
  request<T>(path, { method: "POST", body: body === undefined ? undefined : JSON.stringify(body) });

/** A multipart POST (the browser sets the boundary); same CSRF handling as `request`. */
async function postForm<T>(path: string, form: FormData, retry = true): Promise<T> {
  const headers = new Headers({ "X-CSRF-Token": await csrfToken() });
  let res: Response;
  try {
    res = await fetch(`${BASE}${path}`, { method: "POST", body: form, headers, cache: "no-store" });
  } catch {
    throw new ApiError(0, "network_error", "Cannot reach the local backend. Is it running?");
  }
  if (res.status === 403 && retry) {
    const body = await res.clone().json().catch(() => null);
    if (body?.error?.code === "csrf_failed") {
      await csrfToken(true);
      return postForm<T>(path, form, false);
    }
  }
  return parse<T>(res);
}

export const api = {
  engine: () => request<EngineInfo>("/system/engine"),
  ollama: () => request<OllamaInfo>("/system/ollama"),
  config: () => request<SystemConfig>("/system/config"),
  projects: () => request<ProjectSummary[]>("/projects"),
  project: (id: string) => request<Project>(`/projects/${encodeURIComponent(id)}`),
  projectStatus: (id: string) => request<StatusSummary>(`/projects/${encodeURIComponent(id)}/status`),
  draft: (id: string) => request<DraftView>(`/projects/${encodeURIComponent(id)}/draft`),
  draftEditable: (id: string) => request<EditableDraft>(`/projects/${encodeURIComponent(id)}/draft/editable`),
  editDraft: (id: string, input: DraftEditInput) =>
    post<DraftEditResult>(`/projects/${encodeURIComponent(id)}/draft/edit`, input),
  draftCheck: (id: string) => request<DraftCheck>(`/projects/${encodeURIComponent(id)}/draft-check`),
  draftAvailable: (id: string) =>
    request<{ available: boolean }>(`/projects/${encodeURIComponent(id)}/draft-available`),
  approveDraft: (id: string, input: ApproveInput) =>
    post<ApproveResult>(`/projects/${encodeURIComponent(id)}/draft/approve`, input),
  locationPreview: (slug: string) =>
    request<LocationPreview>(`/projects/location-preview?slug=${encodeURIComponent(slug)}`),
  discoverable: () => request<{ slug: string; location: string }[]>("/projects/discoverable"),
  register: (slug: string) => post<Project>("/projects/register", { slug }),
  brief: (id: string) => request<BriefView>(`/projects/${encodeURIComponent(id)}/brief`),
  editBrief: (id: string, input: BriefEditInput) =>
    post<BriefEditResult>(`/projects/${encodeURIComponent(id)}/brief`, input),
  archiveProject: (id: string) => post<Project>(`/projects/${encodeURIComponent(id)}/archive`),
  unarchiveProject: (id: string) => post<Project>(`/projects/${encodeURIComponent(id)}/unarchive`),
  /** Engine D-135: the engine moves the folder to the Trash; `trashed_to` is null when the
   * folder was already gone and only the studio's records were removed. */
  deleteProject: (id: string, confirmName: string) =>
    post<{ id: string; trashed_to: string | null }>(`/projects/${encodeURIComponent(id)}/delete`, {
      confirm_name: confirmName,
    }),
  createProject: (input: ProjectCreateInput) =>
    post<{ id: string; status: string; next_action: string }>("/projects", input),
  importTemplate: () => request<{ markdown: string }>("/draft-import/template"),
  importView: (id: string) => request<ImportView>(`/projects/${encodeURIComponent(id)}/draft/import`),
  importPreview: (id: string, input: ImportInput) =>
    post<{ result: DraftImportResult }>(`/projects/${encodeURIComponent(id)}/draft/import/preview`, input),
  importText: (id: string, input: ImportRunInput) =>
    post<ImportRunResult>(`/projects/${encodeURIComponent(id)}/draft/import`, input),
  regenerateFromNotes: (
    id: string,
    input: { expected_revision: string; provider: "ollama" | "fixture"; model?: string | null; confirm_replace_edits?: boolean },
  ) =>
    post<{ job_id: string; from_stage: "outline"; replaced_edits: string[] }>(
      `/projects/${encodeURIComponent(id)}/draft/regenerate-from-notes`,
      input,
    ),
  startDraft: (id: string, input: DraftJobInput) =>
    post<{ job_id: string; project_id: string; status: JobStatus }>(
      `/projects/${encodeURIComponent(id)}/draft-jobs`,
      input,
    ),
  jobs: (params: { projectId?: string; limit?: number } = {}) => {
    const q = new URLSearchParams();
    if (params.projectId) q.set("project_id", params.projectId);
    if (params.limit) q.set("limit", String(params.limit));
    return request<Job[]>(`/jobs?${q.toString()}`);
  },
  job: (id: string, events = 500) =>
    request<JobDetail>(`/jobs/${encodeURIComponent(id)}?events=${events}`),
  eventsPage: (id: string, after: number, limit = 1000) =>
    request<JobEventPage>(`/jobs/${encodeURIComponent(id)}/events/page?after=${after}&limit=${limit}`),
  cancelJob: (id: string) => post<Job>(`/jobs/${encodeURIComponent(id)}/cancel`),
  research: (id: string) => request<ResearchView>(`/projects/${encodeURIComponent(id)}/research`),
  researchSnapshot: (id: string, snapshotId: string) =>
    request<{ snapshot: ResearchSnapshot; text: string }>(
      `/projects/${encodeURIComponent(id)}/research/snapshots/${encodeURIComponent(snapshotId)}`,
    ),
  researchEdit: (id: string, body: { expected_revision: string; operations: EditOperation[]; dry_run?: boolean }) =>
    post<{ result: EditResult; research?: ResearchView }>(`/projects/${encodeURIComponent(id)}/research/edit`, body),
  researchHistory: (id: string, params: { kind?: string; subject_id?: string; after_seq?: number; limit?: number } = {}) => {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) if (v !== undefined) q.set(k, String(v));
    return request<HistoryPage>(`/projects/${encodeURIComponent(id)}/research/history${q.size ? `?${q}` : ""}`);
  },
  addDocument: (id: string, body: DocumentImport & { expected_revision: string }) =>
    post<{ result: { source_id: string; snapshot_id: string; supersedes_snapshot_id: string | null; chars: number }; research: ResearchView }>(
      `/projects/${encodeURIComponent(id)}/research/documents`,
      body,
    ),
  narration: (id: string) => request<NarrationView>(`/projects/${encodeURIComponent(id)}/draft/narration`),
  researchApprove: (id: string, body: { expected_revision: string; reviewer: string; comment?: string; confirm: true }) =>
    post<{ result: ResearchApproveResult; research: ResearchView }>(`/projects/${encodeURIComponent(id)}/research/approve`, body),
  researchWaive: (id: string, body: { expected_revision: string; reviewer: string; reason: string; acknowledgement: string; confirm: true }) =>
    post<{ result: ResearchWaiveResult; research: ResearchView }>(`/projects/${encodeURIComponent(id)}/research/waive`, body),
  /** Engine D-134: a one-click research bypass, the reviewer's name only. */
  researchBypass: (id: string, body: { expected_revision: string; reviewer: string; confirm: true }) =>
    post<{ result: ResearchWaiveResult; research: ResearchView }>(`/projects/${encodeURIComponent(id)}/research/bypass`, body),
  researchWaiveRevoke: (id: string, body: { expected_revision: string; reviewer: string; reason?: string; confirm: true }) =>
    post<{ result: ResearchWaiveResult; research: ResearchView }>(`/projects/${encodeURIComponent(id)}/research/waive/revoke`, body),
  researchApply: (id: string, expected_revision: string) =>
    post<{ result: ResearchApplyResult; research: ResearchView }>(`/projects/${encodeURIComponent(id)}/research/apply`, {
      expected_revision,
      confirm: true,
    }),
  researchExport: (id: string, expected_revision: string) =>
    post<{ result: ResearchExportResult; research: ResearchView }>(`/projects/${encodeURIComponent(id)}/research/export`, { expected_revision }),
  narrationAttest: (id: string, body: { expected_revision: string; reviewer: string; statement: string; segment_ids: string[] }) =>
    post<{ result: LineageResult; narration: NarrationView }>(`/projects/${encodeURIComponent(id)}/draft/narration/attest`, body),
  provenanceInit: (id: string, expected_revision: string) =>
    post<{ result: LineageResult; narration: NarrationView }>(`/projects/${encodeURIComponent(id)}/draft/narration/provenance-init`, {
      expected_revision,
      confirm: true,
    }),
  researchPlan: (id: string, expected_revision: string) =>
    post<JobStarted>(`/projects/${encodeURIComponent(id)}/research/plan`, { expected_revision }),
  collectPreview: (id: string, body: CollectParams & { expected_revision: string }) =>
    post<CollectPreview>(`/projects/${encodeURIComponent(id)}/research/collect/preview`, body),
  collect: (
    id: string,
    body: CollectParams & { expected_revision: string; network: true; plan_sha256: string; allow_hosts: string[] },
  ) => post<JobStarted>(`/projects/${encodeURIComponent(id)}/research/collect`, body),
  addSource: (
    id: string,
    body: { expected_revision: string; url: string; fetch: "queue" | "live"; network?: boolean; allow_hosts?: string[] },
  ) => post<JobStarted>(`/projects/${encodeURIComponent(id)}/research/sources`, body),
  visuals: (id: string) => request<VisualsView>(`/projects/${encodeURIComponent(id)}/visuals`),
  visualsSlide: (id: string, body: { expected_revision: string; scene_id: string; provider: "ollama" | "fixture"; model?: string | null }) =>
    post<JobStarted>(`/projects/${encodeURIComponent(id)}/visuals/slides`, body),
  visualsPlan: (id: string, expected_revision: string) =>
    post<JobStarted>(`/projects/${encodeURIComponent(id)}/visuals/plan`, { expected_revision }),
  acquirePreview: (id: string, body: AcquireParams & { expected_revision: string }) =>
    post<AcquirePreviewResult>(`/projects/${encodeURIComponent(id)}/visuals/acquire/preview`, body),
  acquire: (
    id: string,
    body: AcquireParams & { expected_revision: string; network: true; preview_sha256: string; allow_hosts: string[] },
  ) => post<JobStarted>(`/projects/${encodeURIComponent(id)}/visuals/acquire`, body),
  visualsImport: (id: string, form: FormData) =>
    postForm<{ result: ImportResult; visuals: VisualsView }>(`/projects/${encodeURIComponent(id)}/visuals/import`, form),
  visualsReimport: (id: string, candidateId: string, body: VisualsReimportBody) =>
    post<{ result: ImportResult & { replaced: boolean }; visuals: VisualsView }>(
      `/projects/${encodeURIComponent(id)}/visuals/candidates/${encodeURIComponent(candidateId)}/reimport`,
      body,
    ),
  visualsRemove: (id: string, candidateId: string, body: { expected_revision: string; expected_sha256: string }) =>
    post<{ result: RemoveResult; visuals: VisualsView }>(
      `/projects/${encodeURIComponent(id)}/visuals/candidates/${encodeURIComponent(candidateId)}/remove`,
      body,
    ),
  visualsEdit: (id: string, body: { expected_revision: string; operations: VisualsOperation[]; dry_run?: boolean }) =>
    post<{ result: VisualsEditResult; visuals?: VisualsView }>(`/projects/${encodeURIComponent(id)}/visuals/edit`, body),
  visualsApply: (id: string, body: { expected_revision: string; reviewer: string; confirm: true }) =>
    post<{ result: VisualsApplyResult; visuals: VisualsView }>(`/projects/${encodeURIComponent(id)}/visuals/apply`, body),
  eventsUrl: (id: string, after: number) =>
    `${BASE}/jobs/${encodeURIComponent(id)}/events?after=${after}`,
  // M5 UI-A: the narration studio (engine D-125)
  narrationStudio: (id: string) => request<NarrationStudio>(`/projects/${encodeURIComponent(id)}/narration`),
  narrationSettings: (id: string, body: { expected_revision: string; settings: NarrationSettingChanges }) =>
    post<{ result: NarrationSettingsResult; narration: NarrationStudio | null }>(
      `/projects/${encodeURIComponent(id)}/narration/settings`,
      body,
    ),
  narrationPlan: (id: string, body: { expected_revision: string; scene_ids: string[] }) =>
    post<NarrationPlan>(`/projects/${encodeURIComponent(id)}/narration/plan`, body),
  narrate: (id: string, body: { expected_revision: string; scene_ids: string[] }) =>
    post<JobStarted>(`/projects/${encodeURIComponent(id)}/narration/narrate`, body),
  // M5 UI-B (engine D-126)
  narrationPreview: (id: string, body: { expected_revision: string; scene_id: string; overrides?: NarrationSettingChanges }) =>
    post<{ result: NarrationPreviewResult; narration: NarrationStudio | null }>(
      `/projects/${encodeURIComponent(id)}/narration/preview`,
      body,
    ),
  voiceClearance: (id: string, body: VoiceClearanceSet | VoiceClearanceRevoke) =>
    post<{ result: VoiceClearanceResult; narration: NarrationStudio | null }>(
      `/projects/${encodeURIComponent(id)}/narration/voice-clearance`,
      body,
    ),
  // M6 UI-A: the production studio, preview only (engine P1, D-127)
  production: (id: string) => request<ProductionStudio>(`/projects/${encodeURIComponent(id)}/production`),
  productionCheck: (id: string, mode: ProductionMode = "preview") =>
    request<QaReport>(`/projects/${encodeURIComponent(id)}/production/check?mode=${mode}`),
  productionMetrics: (id: string) => request<ProductionMetrics>(`/projects/${encodeURIComponent(id)}/production/metrics`),
  productionPlan: (id: string, body: BuildRequest) =>
    post<BuildPlan>(`/projects/${encodeURIComponent(id)}/production/plan`, body),
  productionBuild: (id: string, body: BuildRequest) =>
    post<JobStarted>(`/projects/${encodeURIComponent(id)}/production/build`, body),
  // M6 UI-B: the final review (G4) of the release candidate (engine P2, D-129)
  productionReview: (id: string, body: ReviewRequest) =>
    post<ReviewResponse>(`/projects/${encodeURIComponent(id)}/production/review`, body),
};

/** A mode's video, by the content hash of the file (never a path). */
export function productionVideoUrl(projectId: string, mode: ProductionMode, sha256: string): string {
  return `${BASE}/projects/${encodeURIComponent(projectId)}/production/video/${mode}?sha256=${encodeURIComponent(sha256)}`;
}

/** A mode's WebVTT captions, by the content hash of the file (never a path). */
export function productionCaptionsUrl(projectId: string, mode: ProductionMode, sha256: string): string {
  return `${BASE}/projects/${encodeURIComponent(projectId)}/production/captions/${mode}?sha256=${encodeURIComponent(sha256)}`;
}

/** A single-scene preview's audio, by the content hash of its WAV (never a path). */
export function previewAudioUrl(projectId: string, sha256: string): string {
  return `${BASE}/projects/${encodeURIComponent(projectId)}/narration/preview/${sha256}`;
}

/** A scene's published audio, by scene ID and the content hash of its WAV (never a path). */
export function sceneAudioUrl(projectId: string, sceneId: string, sha256: string | null | undefined): string | null {
  if (!sha256) return null;
  return `${BASE}/projects/${encodeURIComponent(projectId)}/narration/scenes/${encodeURIComponent(sceneId)}/audio?sha256=${sha256}`;
}

/** A candidate's image, addressed by engine ID and its content hash (never a path). */
export function candidateImageUrl(projectId: string, c: { id: string; sha256: string | null }): string | null {
  if (!c.sha256) return null;
  return `${BASE}/projects/${encodeURIComponent(projectId)}/visuals/candidates/${encodeURIComponent(c.id)}/image?sha256=${c.sha256}`;
}

/** An applied asset's image, by asset ID and the content address of its file. */
export function assetImageUrl(projectId: string, a: { asset_id: string; sha256: string | null }): string | null {
  if (!a.sha256) return null;
  return `${BASE}/projects/${encodeURIComponent(projectId)}/visuals/assets/${encodeURIComponent(a.asset_id)}/image?sha256=${a.sha256}`;
}

export function isTerminal(status: JobStatus): boolean {
  return TERMINAL_JOB_STATUSES.includes(status);
}

// ---------------------------------------------------------------------- narration (M5 UI-A)

export type NarrationSceneState = "current" | "stale" | "missing" | "modified" | "unknown" | "invalid";

export interface NarrationRecord {
  audio_path: string;
  audio_sha256: string;
  duration_seconds: number;
  integrated_lufs: number;
  true_peak_dbtp: number;
  inserted_pause_seconds?: number;
  voice_id: string;
  speed: number;
  provider: string;
  synthetic_placeholder?: boolean;
  [k: string]: unknown;
}

export interface NarrationScene {
  scene_id: string;
  index: number;
  narration: string;
  characters: number;
  estimated_duration_seconds: number | null;
  problems: string[];
  state: NarrationSceneState;
  reasons: string[];
  next: "reuse" | "synthesise" | "blocked" | null;
  cached_audio_path: string | null;
  pause_plan: { segments: number; boundaries: string[]; inserted_pause_seconds: number } | null;
  published: NarrationRecord | null;
  published_file: "ok" | "missing" | "modified" | null;
}

export interface NarrationSettings {
  provider: "local" | "fixture";
  voice: string;
  speed: number;
  pause_sentence_ms: number;
  pause_paragraph_ms: number;
  pause_comma_ms: number;
  pause_semicolon_ms: number;
  target_lufs: number;
}

export type NarrationSettingChanges = Partial<NarrationSettings>;

export interface NarrationLimit {
  range?: [number | null, number | null];
  default?: number | string;
  choices?: string[];
}

export interface VoiceRelease {
  basis: string;
  ok: boolean;
  findings: { code: string; detail?: string; [k: string]: unknown }[];
}

export interface CatalogVoice {
  id: string;
  provider: string;
  language: string;
  locale: string;
  description: string;
  default: boolean;
  installed: boolean;
  rights: string;
  licence: string;
  attribution: string | null;
  notes: string;
  synthetic_placeholder: boolean;
  model_id: string | null;
  model_weights_sha256: string | null;
  release?: VoiceRelease;
  requested?: string;
}

export interface VoiceCatalog {
  provider: string;
  speed_range?: [number, number];
  provider_problem?: string | null;
  synthetic_placeholder?: boolean;
  voices: CatalogVoice[];
  error?: string;
}

export interface NarrationPublication {
  status: "none" | "current" | "stale" | "output_changed";
  stale_reasons?: string[];
  audio_current?: boolean;
  source_current?: boolean;
  eligible: boolean;
  ineligible_reasons: string[];
  run_id?: string;
  published_at?: string;
}

export interface NarrationTiming {
  target_seconds: number;
  acceptable_range_seconds: [number, number];
  soft_range_seconds: [number, number];
  estimated_seconds: number;
  measured_narration_seconds: number | null;
  published_narration_seconds: number | null;
  inserted_pause_seconds: number | null;
  narration_verdict: "within_soft_range" | "within_range" | "out_of_range" | null;
  basis: string;
  profile?: string;
}

export interface NarrationBlocker {
  code: string;
  message: string;
  scenes?: string[];
}

export interface NarrationStudio {
  scheme: string;
  revision: string;
  recovery_required: boolean;
  tts_pending: string[];
  language: string | null;
  gates: { g1: { status: string; findings: { code: string; detail?: string }[] } };
  settings: NarrationSettings | null;
  settings_source: "file" | "default" | "invalid";
  settings_problem: string | null;
  limits: Record<string, NarrationLimit>;
  provider: { name: string; ready: boolean; problem: string | null; synthetic_placeholder: boolean } | null;
  voice: CatalogVoice | null;
  voice_problem: string | null;
  tools: { ffmpeg: boolean; problem: string | null };
  scenes: NarrationScene[];
  publication: NarrationPublication;
  timing: NarrationTiming | null;
  narratable: boolean;
  blockers: NarrationBlocker[];
  publication_note: string;
  voices: Record<string, VoiceCatalog>;
  fixture_allowed: boolean;
  active_job_id: string | null;
  // M5 UI-B (engine D-126); absent from an engine before it
  n2?: { preview: boolean; clearance: boolean };
  voice_acknowledgement?: string;
  previews?: NarrationPreview[];
  previews_problem?: string | null;
  voice_clearance?: VoiceClearanceStatus;
}

// ---------------------------------------------------------------------- narration N2 (M5 UI-B)

/** A kept single-scene preview (engine D-126): never published, never reused as narration. */
export interface NarrationPreview {
  scene_id: string;
  cache_key?: string;
  audio_path?: string;
  audio_sha256: string;
  duration_seconds: number;
  integrated_lufs: number;
  true_peak_dbtp: number;
  inserted_pause_seconds?: number | null;
  settings: Partial<NarrationSettings>;
  overrides: NarrationSettingChanges;
  voice: { id?: string; provider?: string; rights?: string; [k: string]: unknown };
  synthetic_placeholder?: boolean;
  revision?: string;
  created_at: string;
  /** Its key is what `narrate` would use for that scene now (only in `previews`). */
  current?: boolean;
}

export interface NarrationPreviewResult {
  status: "synthesised" | "cached" | null;
  scene_id: string;
  preview: NarrationPreview;
  matches_project_settings: boolean;
  revision: string | null;
}

export interface VoiceClearanceRecord {
  voice_id: string;
  provider: string;
  model_weights_sha256: string;
  licence_and_lineage_evidence: string[];
  decision: string;
  reviewer: string;
  reviewed_at: string;
  expires_at: string | null;
  rationale: string;
  [k: string]: unknown;
}

export interface VoiceClearanceHistoryEntry {
  id: string;
  seq: number;
  action: "set" | "replaced" | "revoked" | "external_change" | string;
  at: string;
  by_reviewer: string | null;
  observed: boolean;
  reason?: string | null;
  voice_id?: string | null;
  history_reset?: { damaged_file?: string; problems?: string[] } | null;
  [k: string]: unknown;
}

/** The engine's account of `voice-clearance.json` and its history (D-126). The rights
 * judgement is `voice.release` (the gate), never derived from this. */
export interface VoiceClearanceStatus {
  file: string;
  present: boolean;
  sha256: string | null;
  clearance: VoiceClearanceRecord | null;
  problem: string | null;
  source: "none" | "voice_clearance" | "hand_written" | "changed_outside_tool" | string;
  history_file: string;
  history_problems: string[];
  history: VoiceClearanceHistoryEntry[];
  pending: unknown;
}

export interface VoiceClearanceSet {
  action: "set";
  expected_revision: string;
  voice_id: string;
  provider: string;
  expected_weights_sha256: string;
  reviewer: string;
  evidence: string[];
  rationale: string;
  acknowledgement: string;
  expires_at?: string;
}

export interface VoiceClearanceRevoke {
  action: "revoke";
  expected_revision: string;
  reviewer: string;
  reason: string;
}

export interface VoiceClearanceResult {
  status: "recorded" | "revoked" | null;
  action: string | null;
  history_committed: boolean;
  reconcile_required: boolean;
  reconcile_problem: string | null;
  observed_external_change: boolean;
  history_reset: { damaged_file: string; problems: string[] } | null;
  superseded_pending: boolean;
  revision: string | null;
  refresh_required: boolean;
  release: { basis: string; ok: boolean } | null;
}

export interface NarrationSettingsResult {
  status: "written" | "already_current" | string;
  settings: NarrationSettings | null;
  previous_revision: string | null;
  revision: string | null;
  refresh_required: boolean;
  warnings: string[];
}

export interface NarrationPlanItem {
  scene_id: string;
  action: "reuse" | "synthesise" | null;
  reasons: string[];
}

export interface NarrationPlan {
  revision: string | null;
  plan: NarrationPlanItem[];
  would_synthesise: number;
  would_reuse: number;
  scene_ids: string[];
}

// ---------------------------------------------------------------------- visuals (M4 UI-A)
// Mirrors the engine's `visuals-state --json` (scheme m4-visuals-state-1, engine D-122).

export type ApplyState =
  | "none"
  | "existing_shots"
  | "selected_not_applied"
  | "applied_current"
  | "changed_since_apply"
  | "draft_edited";
export type Integrity = "ok" | "missing" | "mismatch";
export type CandidateBinding = "recorded" | "inferred" | "ambiguous" | "missing";

export interface EngineFinding {
  severity: string;
  stage: string;
  code: string;
  artifact: string | null;
  detail: string;
  next_action: string | null;
}

export interface VisualsGate {
  status: string;
  findings: EngineFinding[];
}

export interface CandidateRights {
  status: "accepted" | "manual_review" | "rejected" | "not_applicable" | string;
  license_id?: string | null;
  license_name?: string | null;
  license_url?: string | null;
  attribution_required?: boolean;
  creator?: string | null;
  credit?: string | null;
  credit_line?: string | null;
  restrictions?: string[];
  reasons?: string[];
}

export interface VisualCandidate {
  id: string;
  scene_id: string;
  source_type: string;
  provider: string;
  kind: string;
  title: string | null;
  status: string;
  selectable: boolean;
  placeholder: boolean;
  synthetic: boolean;
  local_path: string | null;
  sha256: string | null;
  width?: number | null;
  height?: number | null;
  format?: string | null;
  source_page_url: string | null;
  rights: CandidateRights;
  disclosure_label: string | null;
  review_reasons: string[];
  warnings: string[];
  rights_fingerprint?: string;
  /** An import's original bytes, which the engine keeps and can import again. */
  original_sha256?: string | null;
  /** Engine D-140: a text slide's text and origin (source type and kind "slide"). */
  slide?: SlideInfo;
}

export interface VisualPlanScene {
  scene_id: string;
  section_id: string | null;
  desired_kind: string;
  brief: string;
  search_query: string | null;
  search_enabled: boolean;
  generation_enabled: boolean;
  requires_manual_asset: boolean;
  notes?: string;
  policy_reason?: string;
  review_reasons?: string[];
}

export interface SceneState {
  scene_id: string;
  apply_state: ApplyState;
  draft_shots: Record<string, unknown>[];
  selection_shots: Record<string, unknown>[] | null;
  applied_shots: Record<string, unknown>[] | null;
}

export interface AssetFacts {
  asset_id: string;
  scene_ids: string[];
  candidate_id: string | null;
  candidate_ids: string[];
  candidate_binding: CandidateBinding;
  sha256: string | null;
  local_path: string | null;
  image: Integrity | null;
  record_intact: boolean;
  problem: string | null;
  credit_problems: string[];
  fixture: boolean;
  rights_current: boolean;
  rights_reason: string | null;
}

export interface VisualsReport {
  render_ready: boolean;
  /** False when visual-plan.json was made for another version of the draft. */
  plan_fresh?: boolean;
  errors: unknown[];
  warnings: unknown[];
  scenes: { scene_id: string; disposition: string; messages: string[] }[];
  unpublishable: unknown[];
  image_integrity: unknown[];
  [key: string]: unknown;
}

export interface VisualsView {
  scheme: string;
  revision: string;
  revision_scheme: string;
  inputs: Record<string, string | null>;
  evidence_inputs: Record<string, string | null>;
  pending_journals: EngineFinding[];
  recovery_required: boolean;
  catalog_trusted: boolean;
  catalog_problems: string[];
  plan: { scenes: VisualPlanScene[] } | null;
  candidates: Record<string, VisualCandidate[]>;
  selection: VisualSelection | null;
  /** Engine D-138: selection entries for scenes the draft no longer has (absent before D-138). */
  selection_unknown_scenes?: string[];
  clearance_history: ClearanceHistory | null;
  clearance_history_problems?: string[];
  applied: Record<string, unknown> | null;
  integrity: Record<string, Integrity>;
  scenes: SceneState[];
  assets: AssetFacts[];
  report: VisualsReport;
  gates: { g1: VisualsGate; g3: VisualsGate };
  narration: Record<string, string>;
  network: { enabled: boolean; search_provider: "wikimedia" | "fixture" | string };
  editing: VisualsEditing;
  active_job_id: string | null;
}

export interface AcquireParams {
  scene_ids: string[];
  max_candidates_per_scene: number;
}

export interface AcquirePreview {
  scheme: string;
  project_id: string;
  revision: string;
  search_provider: string;
  image_provider: string;
  scene_ids: string[];
  queries: { scene_id: string; query: string }[];
  generate: string[];
  max_candidates_per_scene: number;
  timeout: number;
  concurrency: number;
  force: boolean;
  hosts: string[];
}

export interface AcquirePreviewResult {
  preview: AcquirePreview;
  preview_sha256: string;
}

export interface ImportResult {
  candidate_id: string;
  scene_id: string;
  sha256: string | null;
  width: number | null;
  height: number | null;
  rights_status: string;
  warnings: string[];
  revision: string | null;
}

export const IMPORT_KINDS = ["archival", "document", "chart", "generated"] as const;

/** New details for an imported image: the engine imports its stored original again. */
export interface VisualsReimportBody {
  expected_revision: string;
  expected_sha256: string;
  kind: (typeof IMPORT_KINDS)[number];
  provenance: string;
  title?: string;
  source_url?: string;
  creator?: string;
  license_name?: string;
  license_url?: string;
  attribution?: string;
}

// ---------------------------------------------------------------------- visuals edits (M4 UI-B)
// Mirrors the engine's `visuals-edit` patch and `visuals-apply` result (engine D-123/D-124).

export interface VisualsEditing {
  supported: boolean;
  reason: string | null;
  /** The engine's exact clearance acknowledgement, shown verbatim. */
  acknowledgement?: string;
  /** Engine D-132: the stronger text a clearance that waives incomplete evidence carries. */
  waiver_acknowledgement?: string;
  bases?: string[];
  motions?: string[];
  fits?: string[];
  max_shots?: number;
  /** Whether the engine has `visuals-remove` (D-130). */
  remove?: boolean;
  /** Whether the engine has text slides (`visuals-slide` and `slide.*` edits, D-140). */
  slides?: boolean;
  /** Engine D-140: the slide text's limits and a slide's time at either end of a scene. */
  slide_limits?: SlideLimits;
}

export interface SlideLimits {
  heading: number;
  bullet: number;
  bullets: number;
  seconds: [number, number];
  default_seconds: number;
}

/** Engine D-140: a text slide's text and who wrote it (on slide candidates only). */
export interface SlideInfo {
  markdown: string;
  heading: string;
  bullets: string[];
  /** "llm": the model's text, which needs a person's review; "human": a person's text. */
  origin: "llm" | "human";
  renderer: string;
  author: string | null;
  provider: string | null;
  model: string | null;
  based_on: string | null;
  font?: Record<string, string>;
}

export interface SlideReview {
  candidate_id: string;
  candidate_sha256: string;
  reviewer: string;
  reviewed_at: string;
}

export type SlidePlacement = "beginning" | "end" | "whole";

/** Why the engine refused to remove an image (`candidate_in_use`, engine D-130). */
export interface ImageUse {
  kind: "shot" | "clearance" | "applied" | "unsaved" | "other";
  scene_ids: string[];
  message: string;
}

export interface RemoveResult {
  candidate_id: string | null;
  scene_id: string | null;
  revision: string | null;
  /** Engine D-131: the image files deleted, and those kept because something still uses them
   * (`notes` says why each file was not deleted). `null`: an engine before D-131, which keeps
   * every file. */
  deleted_files: string[] | null;
  kept_files: string[];
  notes: string[];
}

export interface ShotChoice {
  candidate_id: string;
  motion?: string;
  fit?: string;
  duration_seconds?: number;
}

export interface RightsClearance {
  candidate_id: string;
  decision?: string;
  reviewer?: string;
  decided_at?: string;
  basis?: string;
  justification?: string;
  evidence?: string;
  /** Engine D-132: the reviewer's reason for clearing without complete evidence. */
  evidence_waiver?: string;
  candidate_sha256?: string;
  rights_fingerprint?: string;
  evidence_sha256?: string | null;
  /** Engine D-134: a one-click bypass with the reviewer's name only (no basis, justification,
   * evidence or statement); written only when true. */
  bypass?: boolean;
}

export interface VisualSelection {
  scenes: { scene_id: string; shots: ShotChoice[]; note?: string }[];
  rights_clearances?: RightsClearance[];
  /** Engine D-140: people's reviews of model-written slide text. */
  slide_reviews?: SlideReview[];
}

export interface ClearanceHistoryEntry {
  id: string;
  seq: number;
  action: "set" | "replaced" | "revoked" | string;
  candidate_id: string;
  at: string;
  by_reviewer: string;
  reason: string | null;
  clearance: RightsClearance | null;
}

export interface ClearanceHistory {
  schema_version?: string;
  entries: ClearanceHistoryEntry[];
}

export type VisualsOperation =
  | { op: "shots.set"; scene_id: string; shots: ShotChoice[] }
  | { op: "shots.clear"; scene_id: string }
  | {
      op: "clearance.set";
      candidate_id: string;
      expected_candidate_sha256: string;
      expected_rights_fingerprint: string;
      reviewer: string;
      basis: string;
      justification: string;
      /** Omitted (never empty) only under an evidence waiver. */
      evidence?: string;
      evidence_waiver?: string;
      acknowledgement: string;
    }
  | {
      /** Engine D-134: the reviewer's name only. */
      op: "clearance.bypass";
      candidate_id: string;
      expected_candidate_sha256: string;
      expected_rights_fingerprint: string;
      reviewer: string;
    }
  | { op: "clearance.revoke"; candidate_id: string; reviewer: string; reason: string }
  | { op: "plan.update"; scene_id: string; search_query?: string; search_enabled?: boolean; generation_enabled?: boolean; notes?: string }
  | {
      /** Engine D-140: a person's slide text; writing it counts as the review. */
      op: "slide.set";
      scene_id: string;
      markdown: string;
      reviewer: string;
      based_on?: string;
      place?: SlidePlacement;
      duration_seconds?: number;
    }
  | { op: "slide.place"; candidate_id: string; place: SlidePlacement; duration_seconds?: number }
  | { op: "slide.review"; candidate_id: string; expected_candidate_sha256: string; reviewer: string };

export interface VisualsEditResult {
  status: "published" | "already_current" | "would_publish";
  dry_run: boolean;
  previous_revision: string | null;
  revision: string | null;
  changed_files: string[];
  history: { op_index: number; id: string; action: string; candidate_id: string }[];
  /** Engine D-140: the slides this edit drew. */
  slides?: { op_index: number; candidate_id: string; scene_id: string; sha256: string | null }[];
  check: Record<string, unknown> | null;
}

export interface VisualsApplyResult {
  status: "published" | "already_current" | "images_restored";
  scenes_changed: string[];
  assets_added: string[];
  assets_unchanged: string[];
  rights_unverified: string[];
  images_restored: string[];
  revision: string | null;
}

// ---------------------------------------------------------------------- production (M6 UI-A)

export type ProductionMode = "preview" | "release";

/** An engine finding (P1): severity, the stage it belongs to, its code, and the engine's words. */
export interface ProductionFinding {
  severity: "blocker" | "warning" | "info";
  stage: string;
  code: string;
  artifact?: string | null;
  detail: string;
  next_action: string | null;
}

export interface ProductionStage {
  stage: string;
  status: string;
  recorded_status: string | null;
  why: string | null;
  outputs_intact: boolean | null;
  /** The output hashes the stage last recorded (empty after a failed or stopped first run). */
  outputs?: Record<string, string> | null;
  error_code: string | null;
  blockers: unknown[];
  next_action: string | null;
  started_at: string | null;
  finished_at: string | null;
  attempts: number | null;
}

export interface ProductionFile {
  path: string;
  sha256: string;
  size: number;
  intact: boolean;
}

export interface ProductionVoice {
  provider: string;
  voice_id: string;
  rights: string | null;
  licence: string | null;
  synthetic_placeholder: boolean;
  speed: number | null;
  language: string | null;
}

export interface ProductionCaptions {
  files: { srt?: ProductionFile | null; vtt?: ProductionFile | null };
  report: {
    timing_method: string | null;
    timing_note: string | null;
    cues: number | null;
    coverage_ok: boolean | null;
    problems: string[];
    warnings: string[];
  } | null;
  status: string | null;
}

export interface ProductionTimeline {
  total_frames: number;
  duration_seconds: number;
  fps: number;
  scenes: { id: string; start_seconds: number; frames: number; narration_seconds: number; clip_seconds: number }[];
  black_segments: number;
  silence_segments: number;
  warnings: string[];
}

export interface ProductionModeView {
  stages: ProductionStage[];
  voice: ProductionVoice | null;
  video: ProductionFile | null;
  captions: ProductionCaptions | null;
  timeline: ProductionTimeline | null;
  gates: Record<string, string>;
}

export interface ProductionPackage {
  mode: ProductionMode;
  built_at: string | null;
  title: string | null;
  measured_duration_seconds: number | null;
  outputs: Record<string, ProductionFile | null>;
  intact: boolean;
  qa: { technical_pass: boolean; release_ready: boolean; blockers: string[] } | null;
  notice: string | null;
  candidate_manifest_sha256?: string | null;
  final_reviewer?: string | null;
}

/** The release candidate (engine D-97): its manifest binds the video, captions and every
 * approval; `problem` when the manifest is not valid. */
export interface ProductionCandidate {
  manifest: string;
  manifest_sha256: string;
  problem?: string;
  video?: ProductionFile | null;
  files?: Record<string, ProductionFile | null>;
  current?: boolean;
}

/** `production-review.json` (engine `m6-final-review-1`). */
export interface FinalReviewRecord {
  decision: "approve" | "reject";
  reviewer: string;
  reviewed_at: string;
  comment: string | null;
  candidate_manifest_sha256: string;
  candidate_video_sha256: string;
}

/** One entry of the hash-chained G4 history (engine P2). */
export interface FinalReviewHistoryEntry {
  id: string;
  seq: number;
  action: "approve" | "reject" | "external_change";
  at: string;
  by_reviewer: string | null;
  comment: string | null;
  candidate_manifest_sha256: string | null;
  candidate_video_sha256: string | null;
  checklist_confirmed: boolean;
  history_reset?: { damaged_file?: string | null } | null;
}

export interface FinalReviewHistory {
  file: string;
  sha256: string | null;
  intact: boolean;
  problems: string[];
  entries: FinalReviewHistoryEntry[];
  pending: string | null;
  changed_outside_tool: boolean;
}

export interface FinalReviewState {
  status: string;
  findings: ProductionFinding[];
  review?: FinalReviewRecord | null;
  checklist?: string[];
  meaning?: string | null;
  /** Engine P2 (D-129) only. */
  history?: FinalReviewHistory;
}

export interface ProductionStudio {
  schema_version: string;
  project_id: string;
  language: string | null;
  target_duration_seconds: number | null;
  run: { command: string | null; pid: number | null; started_at: string | null } | null;
  recovery_required: boolean;
  recovery: unknown[];
  modes: Record<ProductionMode, ProductionModeView>;
  package: ProductionPackage | null;
  package_problem: string | null;
  candidate: ProductionCandidate | null;
  final_review: FinalReviewState | null;
  media_stages: string[];
  last_failure: string | null;
  revision: string;
  active_job_id: string | null;
  fixture_allowed: boolean;
  render: { workers: number; max_work_disk_gb: number | null };
  /** Whether the engine has the G4 contract (P2): G4 can be recorded from the browser. */
  review_supported?: boolean;
  /** The final-review decision the engine will act on (a pending one included), by the backend. */
  effective_decision?: { decision: "approve" | "reject"; candidate_manifest_sha256: string | null; pending: boolean } | null;
}

export interface BuildRequest {
  mode: ProductionMode;
  expected_revision: string;
  chapters?: boolean;
  /** Release only: publish the approved candidate. When the approval (the decision the engine will act
   * on) is of the current candidate manifest, its chapters setting is used; otherwise `chapters` chooses. */
  publish?: boolean;
}

export interface ReviewRequest {
  expected_revision: string;
  expected_candidate: string;
  decision: "approve" | "reject";
  reviewer: string;
  comment?: string | null;
  confirmed_checklist: string[];
  /** The checklist the dialog showed: tells a changed engine checklist from an incomplete one. */
  shown_checklist?: string[] | null;
}

export interface ReviewResponse {
  result: {
    decision: "approve" | "reject" | null;
    reviewer: string;
    reviewed_at: string | null;
    candidate_manifest_sha256: string | null;
    candidate_video_sha256: string | null;
    checklist_confirmed: boolean;
    history_entry: { id: string | null; seq: number | null; action: string | null };
    observed_external_change: boolean;
    completed_pending: string | null;
    history_reset: { damaged_file: string | null } | null;
    previous_revision: string | null;
    revision: string | null;
    meaning: string | null;
  };
  /** The studio read again after the decision; null if it could not be read (read it again). */
  production: ProductionStudio | null;
}

export type PlanAction = "run" | "reuse" | "after_upstream" | "checked_at_run_time" | "blocked" | "not_reached";

export interface BuildPlan {
  revision: string | null;
  mode: ProductionMode;
  chapters: boolean;
  stops_at: string | null;
  preflight: ProductionFinding[];
  stages: { stage: string; action: PlanAction | null; reasons: string[] }[];
  would_rebuild: boolean;
  voice: Partial<ProductionVoice> | null;
  run: ProductionStudio["run"];
  fixture_refused: boolean;
  publish?: boolean;
  /** Release: G4 approves the candidate and the run would rebuild nothing, so it publishes. */
  would_publish?: boolean;
}

export interface QaReport {
  schema_version: string;
  mode: ProductionMode;
  title: string | null;
  technical_pass: boolean;
  release_ready: boolean;
  target_duration_seconds: number | null;
  measured_duration_seconds: number | null;
  caption_timing_method: string | null;
  gates: Record<string, string>;
  blockers: ProductionFinding[];
  warnings: ProductionFinding[];
  info: ProductionFinding[];
  duration: {
    profile?: string;
    target_seconds?: number;
    acceptable_range_seconds?: [number, number];
  } | null;
  note: string | null;
}

export interface MetricsRun {
  run_id: string;
  mode: ProductionMode;
  started_at: string | null;
  finished_at: string | null;
  outcome: string;
  error_code: string | null;
  stopped_at: string | null;
  measured_video_seconds?: number | null;
  wall_seconds: number | null;
  stages: { name: string; status: string; wall_seconds: number | null; reused: boolean }[];
  scenes: { total: number; render_cache_hits: number; rendered: number } | null;
  tts: { cache_hits: number; synthesized: number; retries: number } | null;
  providers: {
    estimated_usd: number | null;
    known_billed_usd: number | null;
    pricing_basis: string | null;
    paid_calls: number;
    network_requests: number;
    generated_images: number;
  } | null;
}

export interface ProductionMetrics {
  runs: number;
  latest: MetricsRun | null;
  history: { run_id: string; mode: ProductionMode; outcome: string; wall_seconds: number | null; rendered: number; synthesized: number }[];
}
