"use client";

import { AlertOctagon, Mic, RefreshCw } from "lucide-react";
import { useRef } from "react";

import { StatusBadge } from "@/components/status-badge";
import { Button } from "@/components/ui/button";
import { sceneAudioUrl, type NarrationScene, type NarrationStudio } from "@/lib/api";
import {
  INELIGIBLE,
  NEXT_ACTION,
  PUBLICATION_STALE,
  blockerTitle,
  duration,
  publicationPresentation,
  reasonText,
  rightsPresentation,
  scenePresentation,
  seconds,
  verdictPresentation,
} from "@/lib/narration-status";

const card = "space-y-3 rounded-[var(--radius-card)] border bg-surface p-4";

/** A pending TTS, draft or research publication: nothing shown is certified, no action. */
export function NarrationRecovery({ view }: { view: NarrationStudio }) {
  if (!view.recovery_required) return null;
  return (
    <section
      role="alert"
      aria-labelledby="n-recovery-h"
      className="space-y-2 rounded-[var(--radius-card)] border border-red-300 bg-red-50 p-4 text-sm text-danger"
    >
      <h2 id="n-recovery-h" className="flex items-center gap-2 text-base font-semibold">
        <AlertOctagon aria-hidden className="size-5" /> An interrupted publication must be recovered first
      </h2>
      <p className="text-red-900">
        An engine write of this project was interrupted. Until it is recovered, nothing shown here is certified, and every
        narration action is disabled. Recover it in the CLI (<code>ytagent narrate --project-root &lt;project&gt;</code>, or{" "}
        <code>ytagent resume</code>), then check the narration again.
      </p>
    </section>
  );
}

/** Why the engine would refuse to narrate now: its codes as headings, its own messages. */
export function Blockers({ view }: { view: NarrationStudio }) {
  if (!view.blockers.length) return null;
  return (
    <section aria-labelledby="n-blockers-h" className={`${card} border-amber-300`}>
      <h2 id="n-blockers-h" className="text-base font-semibold">
        Narration is not possible right now
      </h2>
      <ul className="space-y-2 text-sm">
        {view.blockers.map((b, i) => (
          <li key={`${b.code}-${i}`} className="rounded-lg border bg-surface-muted p-3">
            <p className="font-medium">{blockerTitle(b.code)}</p>
            <p className="mt-1 break-words text-slate-700">{b.message}</p>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Freshness of the published narration and, separately, whether it may be used (D-125). */
export function PublicationPanel({ view }: { view: NarrationStudio }) {
  const p = view.publication;
  return (
    <section aria-labelledby="n-pub-h" className={card}>
      <h2 id="n-pub-h" className="text-base font-semibold">
        Published narration
      </h2>
      <div className="flex flex-wrap items-center gap-2">
        <StatusBadge presentation={publicationPresentation(p)} prefix="Published narration" />
        <StatusBadge
          presentation={
            p.eligible
              ? { label: "Usable as the approved draft's narration", tone: "success", icon: Mic }
              : { label: "Not usable yet", tone: "neutral", icon: Mic }
          }
          prefix="Eligibility"
        />
      </div>
      {p.stale_reasons?.length ? (
        <p className="text-sm text-muted-foreground">Out of date because {p.stale_reasons.map((r) => PUBLICATION_STALE[r] ?? r).join("; ")}.</p>
      ) : null}
      {!p.eligible && p.ineligible_reasons.length ? (
        <p className="text-sm text-muted-foreground">Not usable because {p.ineligible_reasons.map((r) => INELIGIBLE[r] ?? r).join("; ")}.</p>
      ) : null}
      <p className="text-xs text-muted-foreground">{view.publication_note}</p>
    </section>
  );
}

/** The engine's numbers only (decision 5): no threshold of the UI's own. */
export function TimingPanel({ view }: { view: NarrationStudio }) {
  const t = view.timing;
  if (!t) return null;
  return (
    <section aria-labelledby="n-timing-h" className={card}>
      <h2 id="n-timing-h" className="text-base font-semibold">
        Timing
      </h2>
      <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm sm:grid-cols-4">
        <div>
          <dt className="text-muted-foreground">Target</dt>
          <dd className="font-medium">{duration(t.target_seconds)}</dd>
        </div>
        <div>
          <dt className="text-muted-foreground">Estimated (script)</dt>
          <dd className="font-medium">{duration(t.estimated_seconds)}</dd>
        </div>
        <div>
          <dt className="text-muted-foreground">Measured narration</dt>
          <dd className="font-medium">{duration(t.measured_narration_seconds)}</dd>
        </div>
        <div>
          <dt className="text-muted-foreground">Allowed range</dt>
          <dd className="font-medium">
            {duration(t.acceptable_range_seconds[0])} to {duration(t.acceptable_range_seconds[1])}
          </dd>
        </div>
      </dl>
      <StatusBadge presentation={verdictPresentation(t)} prefix="Engine timing verdict" />
      {t.inserted_pause_seconds !== null ? (
        <p className="text-sm text-muted-foreground">Of which {seconds(t.inserted_pause_seconds)} are inserted pauses.</p>
      ) : null}
      <p className="text-xs text-muted-foreground">The engine compares {t.basis}.</p>
    </section>
  );
}

/** The voice in use and the engine's release basis for it (gates.voice). */
export function VoicePanel({ view }: { view: NarrationStudio }) {
  const v = view.voice;
  return (
    <section aria-labelledby="n-voice-h" className={card}>
      <h2 id="n-voice-h" className="text-base font-semibold">
        Voice rights
      </h2>
      {v ? (
        <>
          <p className="text-sm">
            <span className="font-medium">{v.id}</span> ({v.provider}, {v.language})
          </p>
          <div className="flex flex-wrap gap-2">
            <StatusBadge presentation={rightsPresentation(v.rights)} prefix="Voice rights" />
            {v.release ? (
              <StatusBadge
                presentation={
                  v.release.ok
                    ? { label: "Release: allowed", tone: "success", icon: Mic }
                    : { label: "Release: not cleared", tone: "danger", icon: Mic }
                }
                prefix="Voice release basis"
              />
            ) : null}
          </div>
          <p className="text-sm text-muted-foreground">{v.licence}</p>
          {v.release && !v.release.ok ? (
            <p className="text-sm text-muted-foreground">
              Engine basis: {v.release.basis}.{" "}
              {v.rights === "manual_review"
                ? "A named person's voice clearance is needed before release (recorded in the CLI for now)."
                : null}
            </p>
          ) : null}
          {v.model_weights_sha256 ? (
            <p className="text-xs break-all text-muted-foreground">Model weights SHA-256: {v.model_weights_sha256}</p>
          ) : null}
        </>
      ) : (
        <p className="text-sm text-muted-foreground">{view.voice_problem ?? "No voice can be resolved for this project."}</p>
      )}
    </section>
  );
}

function Audio({ projectId, scene, onError }: { projectId: string; scene: NarrationScene; onError: (url: string) => void }) {
  const rec = scene.published;
  const url = rec && scene.published_file === "ok" ? sceneAudioUrl(projectId, scene.scene_id, rec.audio_sha256) : null;
  const ref = useRef<HTMLAudioElement>(null);
  if (!url) return <span className="text-xs text-muted-foreground">No playable audio</span>;
  return (
    <audio
      ref={ref}
      controls
      preload="none"
      src={url}
      aria-label={`Published narration of ${scene.scene_id}`}
      className="h-9 w-full max-w-64"
      onError={() => onError(url)}
    />
  );
}

/** One row per scene: the engine's state and reasons, its numbers, and its published audio. */
export function ScenesTable({
  view,
  projectId,
  block,
  onRegenerate,
  onAudioError,
}: {
  view: NarrationStudio;
  projectId: string;
  block: string | null;
  onRegenerate: (sceneId: string) => void;
  onAudioError: (url: string) => void;
}) {
  return (
    <section aria-labelledby="n-scenes-h" className={card}>
      <h2 id="n-scenes-h" className="text-base font-semibold">
        Scenes
      </h2>
      <ol className="space-y-3">
        {view.scenes.map((s) => {
          const rec = s.published;
          return (
            <li key={s.scene_id} className="space-y-2 rounded-lg border p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="font-medium">
                  {s.index}. {s.scene_id}
                </h3>
                <StatusBadge presentation={scenePresentation(s.state)} prefix={`Narration state of ${s.scene_id}`} />
              </div>
              <p className="line-clamp-3 text-sm whitespace-pre-line text-muted-foreground">{s.narration}</p>
              {s.reasons.length ? (
                <p className="text-sm">
                  <span className="text-muted-foreground">Why: </span>
                  {s.reasons.map(reasonText).join("; ")}
                </p>
              ) : null}
              {s.problems.length ? (
                <ul className="list-disc pl-5 text-sm text-danger">
                  {s.problems.map((p) => (
                    <li key={p}>{p}</li>
                  ))}
                </ul>
              ) : null}
              <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-sm sm:grid-cols-4">
                <div>
                  <dt className="text-muted-foreground">Estimated</dt>
                  <dd>{seconds(s.estimated_duration_seconds)}</dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">Measured</dt>
                  <dd>{seconds(rec?.duration_seconds)}</dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">Loudness</dt>
                  <dd>{rec ? `${rec.integrated_lufs.toFixed(1)} LUFS` : "—"}</dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">Next run</dt>
                  <dd>{s.next ? NEXT_ACTION[s.next] : "—"}</dd>
                </div>
              </dl>
              {s.state === "modified" && s.next === "blocked" ? (
                <p className="rounded-lg border border-red-300 bg-red-50 p-2 text-sm text-danger">
                  This scene&apos;s audio was changed after the engine generated it. It is kept and never replaced from the
                  browser; resolve it in the CLI.
                </p>
              ) : null}
              <div className="flex flex-wrap items-center gap-3">
                <Audio projectId={projectId} scene={s} onError={onAudioError} />
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => onRegenerate(s.scene_id)}
                  disabled={Boolean(block) || s.state === "invalid" || s.next === "blocked"}
                  title={block ?? undefined}
                >
                  <RefreshCw aria-hidden /> Regenerate this scene
                </Button>
              </div>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
