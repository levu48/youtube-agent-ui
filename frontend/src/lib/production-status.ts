/**
 * Production (M6 UI-A): fixed wording for the engine's production states (engine P1). Every
 * state has a text label and an icon; colour is never the only signal. Nothing here is
 * derived: each value is the engine's, shown in words.
 */
import {
  AlertTriangle,
  Ban,
  CheckCircle2,
  CircleDashed,
  CircleDot,
  Clock,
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

/** A gate's state as the engine words it ("approved", "needs_review", "not_cleared (…)", …). */
export function gateStatePresentation(state: string | null | undefined): Presentation {
  const s = (state ?? "unknown").trim();
  const head = s.split(" ")[0];
  if (head === "approved" || head === "cleared") return { label: human(s), tone: "success", icon: CheckCircle2 };
  if (s.startsWith("not applicable")) return { label: s, tone: "neutral", icon: Minus };
  if (head === "needs_review" || head === "stale_after_apply")
    return { label: human(s), tone: "warning", icon: UserCheck };
  if (head === "rejected" || head === "revoked") return { label: human(s), tone: "danger", icon: XCircle };
  if (head === "pending" || head === "none") return { label: human(s), tone: "neutral", icon: CircleDashed };
  return { label: human(s), tone: "warning", icon: Clock };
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
};

export function outcomePresentation(o: string): Presentation {
  return OUTCOME[o] ?? { label: human(o), tone: "neutral", icon: CircleDot };
}

export const findingTitle = (code: string): string => human(code);

export const shortHash = (h: string | null | undefined): string => (h ? h.slice(0, 12) : "—");

export const secs = (v: number | null | undefined): string =>
  typeof v === "number" && Number.isFinite(v) ? `${v.toFixed(1)} s` : "—";
