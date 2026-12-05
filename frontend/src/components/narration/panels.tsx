"use client";

import { AlertOctagon, Headphones, Mic, RefreshCw } from "lucide-react";
import { useRef } from "react";

import { latestPreview, PreviewPlayer, type PreviewControl } from "@/components/narration/preview";
import { StatusBadge } from "@/components/status-badge";
import { isAmbiguous, outcomeText, type Reread } from "@/lib/outcome";
import { Button } from "@/components/ui/button";
import { sceneAudioUrl, type NarrationScene, type NarrationStudio } from "@/lib/api";
import {
  CLEARANCE_SOURCE,
  INELIGIBLE,
  clearanceAction,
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

/** Whether the engine would accept a clearance of this voice at all (D-126): a voice whose
 * catalogue rights need a human decision, installed, with weights to bind. The engine decides
 * again (`not_clearable`); this only avoids offering an action it always refuses. */
export function clearable(view: NarrationStudio): boolean {
  const v = view.voice;
  return Boolean(
    view.n2?.clearance && v && v.rights === "manual_review" && v.installed && v.model_weights_sha256 && !v.synthetic_placeholder,
  );
}

const when = (iso: string | null | undefined) => (iso ? iso.replace("T", " ").replace(/(\.\d+)?(\+00:00|Z)$/, " UTC") : "—");

/** The voice in use, the engine's release basis for it (gates.voice) and, separately, the
 * clearance file and its history as the engine reports them (D-126). */
export function VoicePanel({
  view,
  block = null,
  onClear,
  onRevoke,
}: {
  view: NarrationStudio;
  block?: string | null;
  onClear?: () => void;
  onRevoke?: () => void;
}) {
  const v = view.voice;
  const vc = view.voice_clearance;
  const canClear = clearable(view) && onClear;
  const canRevoke = Boolean(view.n2?.clearance && vc?.present && onRevoke);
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
          {v.release ? <p className="text-sm text-muted-foreground">Engine basis: {v.release.basis}.</p> : null}
          {v.release && !v.release.ok && v.rights === "manual_review" ? (
            <p className="text-sm text-muted-foreground">
              A named person&apos;s voice clearance, bound to this exact model, is needed before release
              {view.n2?.clearance ? "." : " (recorded in the CLI with this engine)."}
            </p>
          ) : null}
          {v.model_weights_sha256 ? (
            <p className="text-xs break-all text-muted-foreground">Model weights SHA-256: {v.model_weights_sha256}</p>
          ) : null}
        </>
      ) : (
        <p className="text-sm text-muted-foreground">{view.voice_problem ?? "No voice can be resolved for this project."}</p>
      )}
      {vc ? <ClearanceFacts view={view} /> : null}
      {canClear || canRevoke ? (
        <div className="flex flex-wrap gap-3">
          {canClear ? (
            <Button variant="outline" onClick={onClear} disabled={Boolean(block)} title={block ?? undefined}>
              {vc?.present ? "Record a new clearance…" : "Record voice clearance…"}
            </Button>
          ) : null}
          {canRevoke ? (
            <Button variant="outline" onClick={onRevoke} disabled={Boolean(block)} title={block ?? undefined}>
              Revoke clearance…
            </Button>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

function ClearanceFacts({ view }: { view: NarrationStudio }) {
  const vc = view.voice_clearance!;
  const c = vc.clearance;
  return (
    <div className="space-y-2 border-t pt-3">
      <h3 className="text-sm font-semibold">Voice clearance</h3>
      <p className="text-sm text-muted-foreground">{CLEARANCE_SOURCE[vc.source] ?? vc.source}</p>
      {c ? (
        <dl className="grid gap-x-4 gap-y-1 text-sm sm:grid-cols-2">
          <div>
            <dt className="text-muted-foreground">Cleared by</dt>
            <dd>
              {c.reviewer}, {when(c.reviewed_at)}
            </dd>
          </div>
          <div>
            <dt className="text-muted-foreground">Expires</dt>
            <dd>{c.expires_at ? when(c.expires_at) : "No expiry"}</dd>
          </div>
          <div className="sm:col-span-2">
            <dt className="text-muted-foreground">For</dt>
            <dd className="break-all">
              {c.provider}/{c.voice_id}, weights {String(c.model_weights_sha256).slice(0, 16)}…
            </dd>
          </div>
          <div className="sm:col-span-2">
            <dt className="text-muted-foreground">Evidence</dt>
            <dd>
              <ul className="list-disc pl-5">
                {(c.licence_and_lineage_evidence ?? []).map((e) => (
                  <li key={e} className="break-all">
                    {e}
                  </li>
                ))}
              </ul>
            </dd>
          </div>
        </dl>
      ) : null}
      {vc.problem ? <p className="text-sm text-danger">The clearance file cannot be read: {vc.problem}</p> : null}
      {vc.pending ? (
        // UI-B-01: a journal's presence only. Whether its change took effect is not known from
        // here; the release status above is the gate's judgement of the files as they are.
        <p role="status" className="rounded-lg border border-amber-300 bg-amber-50 p-2 text-sm text-amber-900">
          An interrupted clearance change is pending recovery. Whether it took effect is not shown here: the release status
          above is the engine&apos;s judgement of the files as they are now. The next clearance command completes the change or
          refuses it, in its own words.
        </p>
      ) : null}
      {vc.history_problems.length ? (
        <div role="alert" className="rounded-lg border border-red-300 bg-red-50 p-2 text-sm text-danger">
          <p>The clearance history is damaged, so no new clearance can be recorded on it (revoking is still possible):</p>
          <ul className="list-disc pl-5">
            {vc.history_problems.slice(0, 5).map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
        </div>
      ) : null}
      {vc.history.length ? (
        <details>
          <summary className="cursor-pointer text-sm">History ({vc.history.length})</summary>
          <ol className="mt-2 space-y-1 text-sm">
            {[...vc.history].reverse().map((e) => (
              <li key={e.id} className="rounded border p-2">
                <span className="font-medium">
                  {e.seq}. {clearanceAction(e.action)}
                </span>{" "}
                {e.observed ? "(observed, no reviewer)" : `by ${e.by_reviewer}`}, {when(e.at)}
                {e.reason ? <span className="block text-muted-foreground">Reason: {e.reason}</span> : null}
                {e.history_reset ? (
                  <span className="block text-muted-foreground">
                    A new history was started; the damaged one was kept as {e.history_reset.damaged_file}.
                  </span>
                ) : null}
              </li>
            ))}
          </ol>
        </details>
      ) : null}
    </div>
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
/** A preview that failed (UI-B-04): a definite refusal says nothing was made; an ambiguous
 * outcome (timeout, lost answer) says it may have been, and the list was read again. */
export function PreviewFailure({ error, reread }: { error: Error; reread: Reread }) {
  const ambiguous = isAmbiguous(error);
  return (
    <div role="alert" className="space-y-1 rounded-lg border border-red-300 bg-red-50 p-2 text-sm text-danger">
      <p>{ambiguous ? `The preview request did not complete normally: ${error.message}` : `The preview was not made: ${error.message}`}</p>
      {outcomeText(
        error,
        reread,
        "the engine may have made the preview. A preview the engine kept appears under its scene once the state is read again.",
      ).map((t) => (
        <p key={t}>{t}</p>
      ))}
    </div>
  );
}

export function ScenesTable({
  view,
  projectId,
  block,
  onRegenerate,
  onAudioError,
  preview = null,
  previewBlock = null,
}: {
  view: NarrationStudio;
  projectId: string;
  block: string | null;
  onRegenerate: (sceneId: string) => void;
  onAudioError: (url: string) => void;
  /** Single-scene preview (engine D-126); null when this engine has none. */
  preview?: PreviewControl | null;
  previewBlock?: string | null;
}) {
  return (
    <section aria-labelledby="n-scenes-h" className={card}>
      <h2 id="n-scenes-h" className="text-base font-semibold">
        Scenes
      </h2>
      {preview ? (
        <p className="text-sm text-muted-foreground">
          <strong className="font-medium text-foreground">Preview this scene</strong> synthesises one scene with the saved
          settings and keeps it apart: nothing is published and the narration does not change.
        </p>
      ) : null}
      {view.previews_problem ? (
        <p className="text-sm text-muted-foreground">The engine&apos;s preview cache: {view.previews_problem}</p>
      ) : null}
      <ol className="space-y-3">
        {view.scenes.map((s) => {
          const rec = s.published;
          const kept = preview ? latestPreview(view, s.scene_id) : null;
          const busy = preview?.pending === s.scene_id;
          const failed = preview?.error?.sceneId === s.scene_id ? preview.error.error : null;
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
                {preview ? (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => preview.run(s.scene_id)}
                    disabled={Boolean(previewBlock) || preview.pending !== null || s.state === "invalid"}
                    title={previewBlock ?? undefined}
                    aria-describedby={busy ? `n-preview-busy-${s.scene_id}` : undefined}
                  >
                    <Headphones aria-hidden /> {busy ? "Synthesising…" : "Preview this scene"}
                  </Button>
                ) : null}
                {busy ? (
                  <span id={`n-preview-busy-${s.scene_id}`} role="status" className="text-xs text-muted-foreground">
                    The engine is synthesising this scene.
                  </span>
                ) : null}
              </div>
              {failed ? <PreviewFailure error={failed} reread={preview?.reread ?? null} /> : null}
              {kept ? <PreviewPlayer projectId={projectId} preview={kept} onError={onAudioError} /> : null}
            </li>
          );
        })}
      </ol>
    </section>
  );
}
