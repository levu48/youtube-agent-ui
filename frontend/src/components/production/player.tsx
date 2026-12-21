"use client";

import { useQuery } from "@tanstack/react-query";
import { useState } from "react";

import { productionCaptionsUrl, productionVideoUrl, type ProductionStudio } from "@/lib/api";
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

/**
 * The preview video, by its content hash, with its WebVTT captions and a text transcript of
 * the cues. No autoplay; the browser's own labelled controls. A file that no longer loads is
 * outdated or no longer intact: `onError` asks the page to read the state again.
 */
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
  const status = (name: string) => mode.stages.find((st) => st.stage === name)?.status ?? null;
  const compositeStatus = status("composite");
  const captionsStatus = status("captions");
  // The video and the captions are one pair only when the engine reports both stages
  // completed; otherwise either file may be left from an earlier build.
  const paired = compositeStatus === "completed" && captionsStatus === "completed";
  const video = mode.video?.intact ? mode.video : null;
  const vtt = paired && mode.captions?.files?.vtt?.intact ? mode.captions.files.vtt : null;
  const videoUrl = video ? productionVideoUrl(projectId, "preview", video.sha256) : null;
  const captionsUrl = vtt ? productionCaptionsUrl(projectId, "preview", vtt.sha256) : null;
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const transcript = useQuery({
    queryKey: [...qk.production(projectId), "captions", vtt?.sha256 ?? ""],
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
  const lang = view.language ?? "vi";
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
              This video and the captions may come from different builds, so no captions are shown with it. Build the
              preview again to bring both up to date.
            </p>
          ) : null}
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
            aria-label="Preview video player"
            className="aspect-video w-full rounded-lg bg-black"
            src={videoUrl ?? undefined}
            onError={() => {
              if (!videoUrl) return;
              setFailedUrl(videoUrl);
              onError(videoUrl);
            }}
          >
            {captionsUrl ? <track kind="captions" src={captionsUrl} srcLang={lang} label="Captions" default /> : null}
          </video>
          {mode.captions?.report ? (
            <p className="text-xs text-muted-foreground">
              Captions: {mode.captions.report.cues ?? "?"} cue(s),{" "}
              {(mode.captions.report.timing_method ?? "unknown timing").replace(/_/g, " ")}.{" "}
              {mode.captions.report.timing_note}
            </p>
          ) : null}
          {paired && !vtt ? <p className="text-sm text-danger">The captions file is missing or changed; no captions are shown.</p> : null}
          {vtt ? (
            <details>
              <summary className="cursor-pointer text-sm font-medium">Transcript</summary>
              {transcript.isError ? (
                <p className="mt-2 text-sm text-danger">{(transcript.error as Error).message}</p>
              ) : transcript.data ? (
                <ol aria-label="Transcript" tabIndex={0} className="mt-2 max-h-72 space-y-1 overflow-auto text-sm">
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
      )}
    </section>
  );
}
