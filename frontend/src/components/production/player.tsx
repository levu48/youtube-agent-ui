"use client";

import { useQuery } from "@tanstack/react-query";
import { useState } from "react";

import {
  productionCaptionsUrl,
  productionVideoUrl,
  type ProductionFile,
  type ProductionMode,
  type ProductionStudio,
} from "@/lib/api";
import { qk } from "@/lib/queries";
import { productionStagePresentation, secs, shortHash } from "@/lib/production-status";

export interface Cue {
  start: string;
  end: string;
  text: string;
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", nbsp: "\u00a0", lrm: "\u200e", rlm: "\u200f" };
const TIMING = /^((?:\d+:)?\d{2}:\d{2}\.\d{3})\s+-->\s+((?:\d+:)?\d{2}:\d{2}\.\d{3})/;

/** The cues of a WebVTT file, as text (never as markup): start, end and the cue's lines. */
export function parseVtt(text: string): Cue[] {
  const cues: Cue[] = [];
  const blocks = text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n").split(/\n{2,}/);
  for (const block of blocks) {
    const lines = block.split("\n");
    const i = lines.findIndex((l) => TIMING.test(l));
    if (i < 0) continue;
    const m = TIMING.exec(lines[i])!;
    const body = lines
      .slice(i + 1)
      .join("\n")
      .replace(/<[^>]*>/g, "")
      .replace(/&(amp|lt|gt|nbsp|lrm|rlm);/g, (_, e: string) => ENTITIES[e])
      .trim();
    if (body) cues.push({ start: m[1], end: m[2], text: body });
  }
  return cues;
}

/** An engine timestamp as milliseconds (more than 3 fractional digits trimmed), or NaN. */
function instant(iso: string | null | undefined): number {
  if (!iso) return Number.NaN;
  return Date.parse(iso.replace(/(\.\d{3})\d+/, "$1"));
}

type StageTimes = { status: string; started_at: string | null; finished_at: string | null };

/**
 * Whether the video and the captions file come from the same render. The engine records no
 * link between them, never invalidates a later stage's record when an earlier one runs
 * again, and keeps a reused stage's old times. Captions and the composite are each built
 * from the render's outputs (their reuse keys include them; a change to the narration audio
 * re-runs render). So: render, captions and composite all `completed`, the composite started
 * at or after render finished, and the captions finished at or after it (engine `bf795b5`
 * records no `started_at` for the captions stage). A CLI `resume --through captions`, or a
 * build stopped before the composite, leaves the composite started before the new render
 * finished. It fails safe; two false negatives are known: render re-ran with identical bytes
 * and the composite was reused; and a render stage reused after an interrupted run gets a
 * new `finished_at` (the engine stamps a reused stage whose status was not `completed`).
 */
export function isPair(render: StageTimes | null, captions: StageTimes | null, composite: StageTimes | null): boolean {
  if ([render, captions, composite].some((s) => s?.status !== "completed")) return false;
  const rendered = instant(render!.finished_at);
  const cap = instant(captions!.finished_at);
  const comp = instant(composite!.started_at);
  return [rendered, cap, comp].every(Number.isFinite) && cap >= rendered && comp >= rendered;
}

/**
 * What a build would do about captions withheld by `isPair`, from the stage records. The
 * engine's dry run cannot say it: `would_rebuild` is set only when a stage is known to run,
 * and an intact composite is `checked_at_run_time` even when its key (which includes the
 * render's outputs) makes the run rebuild it.
 */
export function unpairedAdvice(render: StageTimes | null, captions: StageTimes | null, composite: StageTimes | null): string {
  const limit =
    " If a build has run, its log shows every stage reused and the captions are still withheld, the records cannot show the pair (a known limit: the render re-ran with identical bytes, or was reused after an interrupted run); they stay withheld until an input changes.";
  if ([render, captions, composite].some((s) => s?.status !== "completed"))
    return "Build preview… shows which of these stages the engine would run.";
  const rendered = instant(render!.finished_at);
  const capOld = instant(captions!.finished_at) < rendered;
  const compOld = instant(composite!.started_at) < rendered;
  if (!capOld && !compOld) return "Open Build preview… to see the engine's plan.";
  const parts: string[] = [];
  if (compOld)
    parts.push(
      "The video was composited before the current render finished (for example after a CLI resume --through captions). Building the preview again normally rebuilds it: the engine checks the composite against the current render when it runs, so its plan lists it as checked at run time, not as a stage to run.",
    );
  if (capOld)
    parts.push(
      "The captions were made before the current render finished. Building the preview again normally re-runs them: the engine's plan shows the captions stage to run, or to be decided after an earlier stage runs.",
    );
  return parts.join(" ") + limit;
}

/**
 * A video by its content hash, with its WebVTT captions (when given) and a text transcript of
 * the cues. No autoplay; the browser's own labelled controls. A file that no longer loads is
 * outdated or no longer intact: `onError` asks the page to read the state again.
 */
export function VideoWithCaptions({
  projectId,
  mode,
  video,
  vtt,
  label,
  transcriptLabel,
  lang,
  onError,
}: {
  projectId: string;
  mode: ProductionMode;
  video: ProductionFile;
  vtt: ProductionFile | null;
  label: string;
  transcriptLabel: string;
  lang: string;
  onError: (url: string) => void;
}) {
  const videoUrl = productionVideoUrl(projectId, mode, video.sha256);
  const captionsUrl = vtt ? productionCaptionsUrl(projectId, mode, vtt.sha256) : null;
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const transcript = useQuery({
    queryKey: [...qk.production(projectId), "captions", mode, vtt?.sha256 ?? ""],
    queryFn: async ({ signal }) => {
      const res = await fetch(captionsUrl!, { credentials: "same-origin", signal });
      if (!res.ok) {
        let message = `status ${res.status}`;
        try {
          message = ((await res.json()) as { error?: { message?: string } }).error?.message ?? message;
        } catch {
          // not JSON: keep the status
        }
        throw new Error(`The captions could not be read: ${message}`);
      }
      return parseVtt(await res.text());
    },
    enabled: Boolean(captionsUrl),
    staleTime: Infinity,
    retry: false,
  });
  return (
    <>
      {failedUrl === videoUrl ? (
        <p role="alert" className="text-sm text-danger">
          The video could not be loaded: the backend refused it or could not verify it. Use Check production to read
          the engine&apos;s state again.
        </p>
      ) : null}
      {/* No autoplay; captions on by default. */}
      <video
        key={videoUrl}
        controls
        preload="metadata"
        playsInline
        aria-label={label}
        className="aspect-video w-full rounded-lg bg-black"
        src={videoUrl}
        onError={() => {
          setFailedUrl(videoUrl);
          onError(videoUrl);
        }}
      >
        {captionsUrl ? <track kind="captions" src={captionsUrl} srcLang={lang} label="Captions" default /> : null}
      </video>
      {vtt ? (
        <details>
          <summary className="cursor-pointer text-sm font-medium">Transcript</summary>
          {transcript.isError ? (
            <p className="mt-2 text-sm text-danger">{(transcript.error as Error).message}</p>
          ) : transcript.data ? (
            <ol aria-label={transcriptLabel} tabIndex={0} className="mt-2 max-h-72 space-y-1 overflow-auto text-sm">
              {transcript.data.map((c, i) => (
                <li key={i} className="grid grid-cols-[max-content_1fr] gap-3">
                  <span className="font-mono text-xs text-muted-foreground">{c.start}</span>
                  <span className="whitespace-pre-line break-words">{c.text}</span>
                </li>
              ))}
            </ol>
          ) : (
            <p className="mt-2 text-sm text-muted-foreground">Loading…</p>
          )}
        </details>
      ) : null}
    </>
  );
}

/** The preview video, paired with its captions only when the engine's records show both come
 * from the same render (`isPair`). */
export function PreviewPlayer({
  view,
  projectId,
  onError,
}: {
  view: ProductionStudio;
  projectId: string;
  onError: (url: string) => void;
}) {
  const mode = view.modes.preview;
  const row = (name: string) => mode.stages.find((st) => st.stage === name) ?? null;
  const composite = row("composite");
  const captions = row("captions");
  const compositeStatus = composite?.status ?? null;
  const captionsStatus = captions?.status ?? null;
  const paired = isPair(row("render"), captions, composite);
  const video = mode.video?.intact ? mode.video : null;
  const vtt = paired && mode.captions?.files?.vtt?.intact ? mode.captions.files.vtt : null;
  return (
    <section aria-labelledby="p-video-h" className="space-y-3 rounded-[var(--radius-card)] border bg-surface p-4">
      <h2 id="p-video-h" className="text-base font-semibold">
        Preview video
      </h2>
      {!mode.video ? (
        <p className="text-sm text-muted-foreground">No preview video has been built yet.</p>
      ) : !video ? (
        <p className="text-sm text-danger">
          The engine reports the preview video as missing or changed; it is not played. Build the preview again.
        </p>
      ) : (
        <>
          <p className="text-sm text-muted-foreground">
            A watermarked review preview, never for publication. {secs(mode.timeline?.duration_seconds)} · SHA-256{" "}
            <code title={video.sha256}>{shortHash(video.sha256)}</code>
          </p>
          <p className="text-sm">
            As the engine reports them: composite video{" "}
            <strong>{compositeStatus ? productionStagePresentation(compositeStatus).label : "not run"}</strong>, captions{" "}
            <strong>{captionsStatus ? productionStagePresentation(captionsStatus).label : "not run"}</strong>.
          </p>
          {!paired ? (
            <p role="status" className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
              The engine&apos;s records do not show this video and the captions as made from the same render (render,
              captions and composite video completed, both made after the render finished), so no captions
              are shown with it. {unpairedAdvice(row("render"), captions, composite)}
            </p>
          ) : null}
          <VideoWithCaptions
            projectId={projectId}
            mode="preview"
            video={video}
            vtt={vtt}
            label="Preview video player"
            transcriptLabel="Transcript"
            lang={view.language ?? "vi"}
            onError={onError}
          />
          {mode.captions?.report ? (
            <p className="text-xs text-muted-foreground">
              Captions: {mode.captions.report.cues ?? "?"} cue(s),{" "}
              {(mode.captions.report.timing_method ?? "unknown timing").replace(/_/g, " ")}.{" "}
              {mode.captions.report.timing_note}
            </p>
          ) : null}
          {paired && !vtt ? <p className="text-sm text-danger">The captions file is missing or changed; no captions are shown.</p> : null}
        </>
      )}
    </section>
  );
}
