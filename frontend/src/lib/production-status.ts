/**
 * Production (M6 UI-A, UI-B): fixed wording for the engine's production states (engine P1). Every
 * state has a text label and an icon; colour is never the only signal. Nothing here is
 * derived: each value is the engine's, shown in words.
 */
import {
  AlertTriangle,
  Ban,
  CheckCircle2,
  CircleDashed,
  CircleDot,
  Lock,
  Minus,
  RefreshCw,
  UserCheck,
  XCircle,
} from "lucide-react";

import type { PlanAction, ProductionFinding } from "@/lib/api";
import type { Presentation } from "@/lib/status";

const human = (s: string): string => s.replace(/_/g, " ");

export const STAGE_NAMES: Record<string, string> = {
  narration: "Narration",
  render: "Render scenes",
  captions: "Captions",
  composite: "Composite video",
  package: "Package",
};

export const stageLabel = (s: string): string => STAGE_NAMES[s] ?? human(s);

/** A production stage's status as `production-state` reports it. */
export const PRODUCTION_STAGE: Record<string, Presentation> = {
  completed: { label: "Completed", tone: "success", icon: CheckCircle2 },
  running: { label: "Running", tone: "info", icon: CircleDot },
  interrupted: { label: "Interrupted", tone: "warning", icon: AlertTriangle },
  stale: { label: "Out of date", tone: "warning", icon: RefreshCw },
  failed: { label: "Failed", tone: "danger", icon: XCircle },
  blocked: { label: "Blocked", tone: "warning", icon: Lock },
  needs_review: { label: "Awaiting review", tone: "warning", icon: UserCheck },
  skipped: { label: "Skipped", tone: "neutral", icon: Minus },
  pending: { label: "Not run", tone: "neutral", icon: CircleDashed },
  not_started: { label: "Not run", tone: "neutral", icon: CircleDashed },
};

export function productionStagePresentation(status: string): Presentation {
  return PRODUCTION_STAGE[status] ?? { label: human(status), tone: "neutral", icon: CircleDot };
}

type Tone = Presentation["tone"];
const OK: [Tone, Presentation["icon"]] = ["success", CheckCircle2];
const WAIT: [Tone, Presentation["icon"]] = ["warning", UserCheck];
const NONE: [Tone, Presentation["icon"]] = ["neutral", CircleDashed];
const BAD: [Tone, Presentation["icon"]] = ["danger", XCircle];
/** Passed, but without verified research (engine D-133): never shown as plain success. */
const WAIVED: [Tone, Presentation["icon"]] = ["warning", AlertTriangle];
const NA: [Tone, Presentation["icon"]] = ["neutral", Minus];

/** Every gate value the engine reports at `bf795b5` (`gates.py`, `orchestrator.gate_map`),
 * by gate. The label is the engine's own word; only the tone and icon are chosen here. */
const GATE_VALUES: Record<string, Record<string, [Tone, Presentation["icon"]]>> = {
  "G1 editorial": {
    approved: OK, stale_after_apply: WAIT, not_approved: WAIT, stale: WAIT, missing: NONE,
    invalid: BAD, recovery_required: BAD,
  },
  "G2 research": {
    approved: OK, approved_not_applied: WAIT, waived: WAIVED, needs_review: WAIT, pending: NONE, recovery_required: BAD,
  },
  "G3 visuals": { ready: OK, needs_review: WAIT, pending: NONE },
  voice: { catalog_accepted: OK, human_attestation: OK, not_cleared: WAIT, none: NONE },
  "G4 final cut": {
    approved: OK, candidate_missing: NONE, candidate_invalid: BAD, final_review_rejected: BAD,
    final_review_invalid: BAD, needs_final_review: WAIT, final_review_stale: WAIT,
    candidate_changed: WAIT, final_review_pending: WAIT, pending: WAIT,
  },
};

/** G4 as `production-state` reports it (`final_review.status`, engine P2), in words. */
export const G4_STATUS: Record<string, Presentation> = {
  approved: { label: "Approved", tone: "success", icon: CheckCircle2 },
  candidate_missing: { label: "No release candidate", tone: "neutral", icon: CircleDashed },
  candidate_invalid: { label: "Candidate manifest not valid", tone: "danger", icon: XCircle },
  candidate_changed: { label: "Candidate files changed", tone: "warning", icon: RefreshCw },
  needs_final_review: { label: "Needs the final review", tone: "warning", icon: UserCheck },
  final_review_rejected: { label: "Rejected", tone: "danger", icon: XCircle },
  final_review_stale: { label: "Review is for another candidate", tone: "warning", icon: RefreshCw },
  final_review_invalid: { label: "Review record not valid", tone: "danger", icon: XCircle },
  final_review_pending: { label: "A recorded decision is not yet written", tone: "warning", icon: AlertTriangle },
};

export function g4Presentation(status: string | null | undefined): Presentation {
  const s = status ?? "unknown";
  return G4_STATUS[s] ?? { label: human(s), tone: "neutral", icon: CircleDot };
}

export const REVIEW_ACTION: Record<string, Presentation> = {
  approve: { label: "Approved", tone: "success", icon: CheckCircle2 },
  reject: { label: "Rejected", tone: "danger", icon: XCircle },
  external_change: { label: "Changed outside the tool", tone: "warning", icon: AlertTriangle },
};

export function reviewActionPresentation(action: string): Presentation {
  return REVIEW_ACTION[action] ?? { label: human(action), tone: "neutral", icon: CircleDot };
}

/** A gate's state as the engine words it ("approved", "human_attestation (voice-clearance.json)",
 * "approved by <name>", a finding code, …). The value's first word selects the tone; an
 * unlisted value is shown neutrally, never as cleared or as waiting. */
export function gateStatePresentation(gate: string, state: string | null | undefined): Presentation {
  const s = (state ?? "unknown").trim();
  const label = human(s);
  if (s.startsWith("not applicable")) return { label: s, tone: NA[0], icon: NA[1] };
  const head = s.split(" ")[0];
  // Refused rights: the engine blocks both (gates.py, rights in ("rejected", "not_applicable")).
  if (gate === "voice" && (s === "not_cleared (rejected)" || s === "not_cleared (not_applicable)"))
    return { label, tone: BAD[0], icon: BAD[1] };
  const hit = GATE_VALUES[gate]?.[head];
  if (hit) return { label, tone: hit[0], icon: hit[1] };
  if (gate === "G4 final cut") return { label, tone: "warning", icon: UserCheck }; // a finding code that stops G4
  return { label, tone: "neutral", icon: CircleDot };
}

/** Where each gate is changed (the studio that owns it). */
export const GATE_LINKS: Record<string, string | null> = {
  "G1 editorial": "draft",
  "G2 research": "research",
  "G3 visuals": "visuals",
  voice: "narration",
  "G4 final cut": null,
};

export const PLAN_ACTION: Record<PlanAction, string> = {
  run: "Run",
  reuse: "Reuse",
  after_upstream: "Decided after an earlier stage",
  checked_at_run_time: "Checked when it runs",
  blocked: "Blocked",
  not_reached: "Not reached",
};

export const planAction = (a: PlanAction | null): string => (a ? PLAN_ACTION[a] : "—");

export const SEVERITY: Record<ProductionFinding["severity"], Presentation> = {
  blocker: { label: "Blocker", tone: "danger", icon: Ban },
  warning: { label: "Warning", tone: "warning", icon: AlertTriangle },
  info: { label: "Info", tone: "neutral", icon: CircleDot },
};

export const OUTCOME: Record<string, Presentation> = {
  completed: { label: "Completed", tone: "success", icon: CheckCircle2 },
  interrupted: { label: "Interrupted", tone: "warning", icon: AlertTriangle },
  terminated: { label: "Stopped", tone: "warning", icon: AlertTriangle },
  failed: { label: "Failed", tone: "danger", icon: XCircle },
  blocked: { label: "Blocked", tone: "warning", icon: Lock },
  stopped: { label: "Stopped (awaiting a gate)", tone: "warning", icon: UserCheck },
};

export function outcomePresentation(o: string): Presentation {
  return OUTCOME[o] ?? { label: human(o), tone: "neutral", icon: CircleDot };
}

export const findingTitle = (code: string): string => human(code);

export const shortHash = (h: string | null | undefined): string => (h ? h.slice(0, 12) : "—");

export const secs = (v: number | null | undefined): string =>
  typeof v === "number" && Number.isFinite(v) ? `${v.toFixed(1)} s` : "—";
