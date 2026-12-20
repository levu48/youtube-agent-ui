import { AlertTriangle, CheckCircle2, CircleDashed, CircleHelp, FileWarning, RefreshCw, XCircle } from "lucide-react";

import type { NarrationPublication, NarrationSceneState, NarrationTiming } from "@/lib/api";
import type { Presentation } from "@/lib/status";

/**
 * The engine's narration states (D-125) in fixed wording. Every label carries its own text and
 * icon: state is never conveyed by colour alone, and nothing here is derived by the UI.
 */
export const SCENE_STATE: Record<NarrationSceneState, Presentation> = {
  current: { label: "Current", tone: "success", icon: CheckCircle2 },
  stale: { label: "Out of date", tone: "warning", icon: RefreshCw },
  missing: { label: "Not narrated", tone: "neutral", icon: CircleDashed },
  modified: { label: "Changed by hand", tone: "danger", icon: FileWarning },
  unknown: { label: "Cannot be judged", tone: "neutral", icon: CircleHelp },
  invalid: { label: "Narration text has problems", tone: "danger", icon: XCircle },
};

export function scenePresentation(state: string): Presentation {
  return SCENE_STATE[state as NarrationSceneState] ?? { label: state, tone: "neutral", icon: CircleHelp };
}

/** Why the engine says a scene's audio is out of date (its own reasons). */
export const STALE_REASON: Record<string, string> = {
  text: "narration text changed",
  language: "language changed",
  provider: "voice engine changed",
  voice: "voice changed",
  speed: "speed changed",
  model: "voice model changed",
  pauses: "pauses changed",
  loudness: "loudness changed",
  pipeline: "the engine's audio pipeline changed",
  settings: "settings changed (pauses, loudness or pipeline)",
  audio_missing: "the audio file is missing",
  superseded: "kept, superseded by new settings",
  forced: "regenerate requested",
  replace_modified: "replaces audio changed by hand",
};

export const reasonText = (r: string): string => STALE_REASON[r] ?? r.replace(/_/g, " ");

export const NEXT_ACTION: Record<string, string> = {
  reuse: "Reuse",
  synthesise: "Synthesise",
  blocked: "Blocked",
};

export function publicationPresentation(p: NarrationPublication): Presentation {
  switch (p.status) {
    case "current":
      return { label: "Published narration is up to date", tone: "success", icon: CheckCircle2 };
    case "stale":
      return { label: "Published narration is out of date", tone: "warning", icon: RefreshCw };
    case "output_changed":
      return { label: "Narrated storyboard was changed outside the engine", tone: "danger", icon: FileWarning };
    default:
      return { label: "Not narrated yet", tone: "neutral", icon: CircleDashed };
  }
}

export const PUBLICATION_STALE: Record<string, string> = {
  audio: "some scenes' audio is not current",
  scenes: "the scenes changed",
  source: "the shots or visuals changed (audio still current)",
};

export const INELIGIBLE: Record<string, string> = {
  publication_none: "nothing has been narrated",
  publication_stale: "the published narration is out of date",
  publication_output_changed: "the narrated storyboard was changed outside the engine",
  g1_not_current: "the draft approval (G1) is not current",
  recovery_required: "an interrupted publication must be recovered",
};

export function verdictPresentation(t: NarrationTiming): Presentation {
  switch (t.narration_verdict) {
    case "within_soft_range":
      return { label: "Within the target range", tone: "success", icon: CheckCircle2 };
    case "within_range":
      return { label: "Within the allowed range, near its edge", tone: "warning", icon: AlertTriangle };
    case "out_of_range":
      return { label: "Outside the allowed range", tone: "danger", icon: XCircle };
    default:
      return { label: "Not measured: narrate every scene first", tone: "neutral", icon: CircleDashed };
  }
}

export const RIGHTS: Record<string, Presentation> = {
  accepted: { label: "Licence accepted", tone: "success", icon: CheckCircle2 },
  manual_review: { label: "Needs a rights decision", tone: "warning", icon: AlertTriangle },
  rejected: { label: "Not publishable (licence)", tone: "danger", icon: XCircle },
  not_applicable: { label: "Test tones, never publishable", tone: "danger", icon: XCircle },
};

export function rightsPresentation(rights: string): Presentation {
  return RIGHTS[rights] ?? { label: rights, tone: "neutral", icon: CircleHelp };
}

/** The engine's blocker codes, as a heading; the engine's own message follows it. */
export const BLOCKER: Record<string, string> = {
  recovery_required: "An interrupted publication must be recovered",
  g1_not_current: "The draft is not approved (G1)",
  invalid_input: "The settings, voice or narration text need fixing",
  voice_not_installed: "The voice is not installed",
  provider_unavailable: "The voice engine is not available",
  ffmpeg_missing: "ffmpeg is not installed",
  audio_modified: "Audio was changed by hand",
};

export const blockerTitle = (code: string): string => BLOCKER[code] ?? code.replace(/_/g, " ");

export const seconds = (v: number | null | undefined): string =>
  typeof v === "number" && Number.isFinite(v) ? `${v.toFixed(1)} s` : "—";

export const duration = (v: number | null | undefined): string => {
  if (typeof v !== "number" || !Number.isFinite(v)) return "—";
  const m = Math.floor(v / 60);
  const s = Math.round(v - m * 60);
  return m ? `${m} min ${s} s` : `${s} s`;
};

/** Where `voice-clearance.json` came from, as the engine reports it (D-126). */
export const CLEARANCE_SOURCE: Record<string, string> = {
  none: "No clearance is recorded.",
  voice_clearance: "Recorded with the voice-clearance command; the history matches the file.",
  hand_written: "Written by hand: the file has no recorded history. The next clearance command records it as observed.",
  changed_outside_tool:
    "Changed outside the clearance command since the last recorded entry. The next clearance command records the change as observed.",
};

/** A clearance history entry's action, in fixed wording. */
export const CLEARANCE_ACTION: Record<string, string> = {
  set: "Cleared",
  replaced: "Clearance replaced",
  revoked: "Clearance revoked",
  external_change: "Change observed outside the tool",
};

export const clearanceAction = (a: string): string => CLEARANCE_ACTION[a] ?? a.replace(/_/g, " ");

/** The engine's refusal of a clearance, as a reason word (`details.reason` of not_clearable). */
export const NOT_CLEARABLE: Record<string, string> = {
  placeholder: "this voice produces test tones, which can never be published",
  accepted: "this voice's licence is already accepted; it needs no clearance",
  rejected: "this voice's licence is rejected; a clearance cannot override it",
  unresolved: "the project's voice cannot be resolved",
};
