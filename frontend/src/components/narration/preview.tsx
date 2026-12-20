"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";

import {
  ApiError,
  api,
  previewAudioUrl,
  type NarrationPreview,
  type NarrationSettingChanges,
  type NarrationStudio,
} from "@/lib/api";
import { seconds } from "@/lib/narration-status";
import { useReread, type Reread } from "@/lib/outcome";
import { qk } from "@/lib/queries";

export interface PreviewControl {
  /** Synthesise one scene (D-126): the saved settings, or these overrides for this preview only. */
  run: (sceneId: string, overrides?: NarrationSettingChanges) => void;
  /** The scene being previewed now (one at a time: the engine refuses a second one). */
  pending: string | null;
  /** The last failure, with the scene it was for. */
  error: { sceneId: string; error: ApiError | Error } | null;
  /** Whether the state was read again after that failure. */
  reread: Reread;
}

/** One preview at a time for the page, under the loaded revision. The engine publishes nothing
 * and the revision does not change; the studio is replaced by the state read after it. */
export function usePreview(projectId: string, view: NarrationStudio | undefined): PreviewControl {
  const qc = useQueryClient();
  const [error, setError] = useState<PreviewControl["error"]>(null);
  const again = useReread(projectId);
  const m = useMutation({
    mutationFn: (v: { sceneId: string; overrides?: NarrationSettingChanges }) =>
      api.narrationPreview(projectId, {
        expected_revision: view!.revision,
        scene_id: v.sceneId,
        ...(v.overrides && Object.keys(v.overrides).length ? { overrides: v.overrides } : {}),
      }),
    onMutate: () => {
      setError(null);
      again.reset();
    },
    onSuccess: (r, v) => {
      if (r.narration) qc.setQueryData(qk.studio(projectId), r.narration);
      else void qc.invalidateQueries({ queryKey: qk.studio(projectId) });
      toast.success(
        r.result.status === "cached"
          ? `Preview of ${v.sceneId} ready (the same preview was kept from before)`
          : `Preview of ${v.sceneId} ready`,
      );
    },
    // UI-B-04: the preview list (and the rest of the state) is read again after any failure:
    // a timed-out or lost answer may hide a preview the engine kept.
    onError: (e, v) => {
      setError({ sceneId: v.sceneId, error: e as Error });
      void again.run();
    },
  });
  return {
    run: (sceneId, overrides) => {
      if (!view || m.isPending) return;
      m.mutate({ sceneId, overrides });
    },
    pending: m.isPending ? (m.variables?.sceneId ?? null) : null,
    error,
    reread: again.reread,
  };
}

/** The newest kept preview of a scene, as the engine lists them (newest last). */
export function latestPreview(view: NarrationStudio, sceneId: string): NarrationPreview | null {
  const all = (view.previews ?? []).filter((p) => p.scene_id === sceneId);
  return all.length ? all[all.length - 1] : null;
}

const OVERRIDE_LABEL: Record<string, string> = {
  provider: "voice engine",
  voice: "voice",
  speed: "speed",
  pause_sentence_ms: "sentence pause",
  pause_paragraph_ms: "paragraph pause",
  pause_comma_ms: "comma pause",
  pause_semicolon_ms: "semicolon pause",
  target_lufs: "loudness",
};

export function overridesText(o: NarrationSettingChanges): string {
  return Object.entries(o)
    .map(([k, v]) => `${OVERRIDE_LABEL[k] ?? k} ${String(v)}`)
    .join(", ");
}

/** A kept preview: labelled, never autoplayed, loaded only on play, verified by hash. */
export function PreviewPlayer({
  projectId,
  preview,
  onError,
}: {
  projectId: string;
  preview: NarrationPreview;
  onError: (url: string) => void;
}) {
  const url = previewAudioUrl(projectId, preview.audio_sha256);
  const overrides = overridesText(preview.overrides ?? {});
  return (
    <div className="space-y-1 rounded-lg border border-dashed p-2">
      <p className="text-xs font-medium">Preview (not published, never used as narration)</p>
      <audio
        controls
        preload="none"
        src={url}
        aria-label={`Preview of ${preview.scene_id} (not published)`}
        className="h-9 w-full max-w-64"
        onError={() => onError(url)}
      />
      <p className="text-xs text-muted-foreground">
        {seconds(preview.duration_seconds)}, {preview.integrated_lufs.toFixed(1)} LUFS,{" "}
        {preview.voice?.id ?? "voice unknown"}. {overrides ? `Unsaved settings: ${overrides}.` : "Saved settings."}{" "}
        {preview.current === true
          ? "Narrating now would produce the same audio for this scene."
          : preview.current === false
            ? "Narrating now would differ: the text or settings are not the ones previewed."
            : null}
      </p>
    </div>
  );
}
