"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Image as ImageIcon } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

import { useProjectArchived } from "@/components/project-manage";
import { ErrorState } from "@/components/states";
import { Button } from "@/components/ui/button";
import {
  ApiError,
  api,
  EDITABLE_VISUAL_KINDS,
  type EditableDraft,
  type EditableVisualKind,
} from "@/lib/api";
import { qk } from "@/lib/queries";

/** Scene image kinds (engine visuals/policy.py). Only the first three can be chosen here. */
export const KIND_LABELS: Record<string, string> = {
  archival: "Archival photograph",
  document: "Document",
  chart: "Chart (you import it)",
  illustration: "Illustration (may be generated)",
  generic: "Generic (may be generated)",
};

const EDITABLE: readonly string[] = EDITABLE_VISUAL_KINDS;

/** The scenes whose chosen kind differs from the draft's. */
export function kindChanges(
  scenes: { id: string; visual_kind: string | null }[],
  chosen: Record<string, EditableVisualKind>,
): { id: string; visual_kind: EditableVisualKind }[] {
  return scenes
    .filter((s) => chosen[s.id] && chosen[s.id] !== s.visual_kind)
    .map((s) => ({ id: s.id, visual_kind: chosen[s.id] }));
}

/** Engine D-139: give a scene a real-image kind (archival, document or chart) through
 * `draft-edit`. The engine allows this after later-stage work; it makes the draft approval out
 * of date, and the visual plan must be made again. */
export function SceneKindsPanel({
  projectId,
  draft,
  unsaved,
}: {
  projectId: string;
  draft: EditableDraft;
  unsaved: boolean;
}) {
  const qc = useQueryClient();
  const archived = useProjectArchived(projectId);
  const [chosen, setChosen] = useState<Record<string, EditableVisualKind>>({});
  const scenes = draft.scenes ?? [];
  const changes = kindChanges(scenes, chosen);
  const revision = draft.editing?.revision ?? null;

  const save = useMutation({
    mutationFn: () =>
      api.editDraft(projectId, { expected_revision: revision!, storyboard: { scenes: changes } }),
    onSuccess: (res) => {
      if (res.draft) qc.setQueryData(qk.draft(projectId), res.draft);
      else void qc.invalidateQueries({ queryKey: qk.draft(projectId) });
      void qc.invalidateQueries({ queryKey: qk.visuals(projectId) });
      void qc.invalidateQueries({ queryKey: qk.projectStatus(projectId) });
      setChosen({});
      const n = res.result.storyboard.kinds_changed?.length ?? 0;
      toast.success(
        n
          ? `Changed the image kind of ${n} scene${n === 1 ? "" : "s"}. Approve the draft again, then plan visuals again.`
          : "Nothing changed.",
      );
    },
  });

  if (draft.visual_kinds_supported !== true || draft.scenes == null) return null;

  const blocked = archived
    ? "The project is archived."
    : draft.active_job_id
      ? "A job is running for this project."
      : unsaved
        ? "Save or discard your text edits first."
        : !revision
          ? "This engine does not report a draft revision."
          : null;
  const err = save.error instanceof ApiError ? save.error : null;

  return (
    <section aria-labelledby="scene-kinds-title" className="rounded-[var(--radius-panel)] border bg-surface p-5">
      <h2 id="scene-kinds-title" className="flex items-center gap-2 text-base font-semibold">
        <ImageIcon aria-hidden className="size-4" /> Scene image kinds
      </h2>
      <p className="mt-1 text-sm text-muted-foreground">
        The kind decides where a scene&apos;s image may come from. Archival and document images are found on Wikimedia
        Commons or imported; a chart must be imported; only illustrations may be generated. You can change a scene to
        archival, document or chart even after later work. The draft approval then goes out of date, and the visual
        plan must be made again.
      </p>
      <table className="mt-4 w-full text-sm">
        <thead className="text-left text-xs text-muted-foreground">
          <tr>
            <th className="py-1 pr-3 font-medium">Scene</th>
            <th className="py-1 pr-3 font-medium">Image brief</th>
            <th className="py-1 font-medium">Kind</th>
          </tr>
        </thead>
        <tbody>
          {scenes.map((s) => {
            const current = s.visual_kind ?? "";
            const value = chosen[s.id] ?? current;
            return (
              <tr key={s.id} className="border-t align-top">
                <td className="py-2 pr-3 font-mono text-xs whitespace-nowrap">{s.id}</td>
                <td className="py-2 pr-3 text-muted-foreground">{s.description ?? "—"}</td>
                <td className="py-2">
                  <select
                    aria-label={`Image kind for ${s.id}`}
                    className="h-9 rounded-lg border border-input bg-surface px-2 text-sm disabled:opacity-60"
                    value={value}
                    disabled={Boolean(blocked) || save.isPending}
                    onChange={(e) => {
                      const v = e.target.value;
                      setChosen((prev) => {
                        const next = { ...prev };
                        if (v === current || !EDITABLE.includes(v)) delete next[s.id];
                        else next[s.id] = v as EditableVisualKind;
                        return next;
                      });
                    }}
                  >
                    {!EDITABLE.includes(current) ? (
                      <option value={current} disabled>
                        {KIND_LABELS[current] ?? (current || "Unknown")}
                      </option>
                    ) : null}
                    {EDITABLE_VISUAL_KINDS.map((k) => (
                      <option key={k} value={k}>
                        {KIND_LABELS[k]}
                      </option>
                    ))}
                  </select>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {blocked ? <p className="mt-3 text-sm text-muted-foreground">{blocked}</p> : null}
      {err ? (
        <div className="mt-3">
          <ErrorState
            title={err.status === 409 ? "The draft changed" : "The kinds could not be saved"}
            message={err.message}
          />
        </div>
      ) : null}
      <div className="mt-4 flex flex-wrap gap-2">
        <Button
          onClick={() => save.mutate()}
          disabled={Boolean(blocked) || changes.length === 0 || save.isPending}
        >
          {save.isPending ? "Saving…" : `Save kinds${changes.length ? ` (${changes.length})` : ""}`}
        </Button>
        {changes.length ? (
          <Button variant="outline" onClick={() => setChosen({})} disabled={save.isPending}>
            Reset
          </Button>
        ) : null}
      </div>
    </section>
  );
}
