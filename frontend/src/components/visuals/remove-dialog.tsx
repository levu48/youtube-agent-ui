"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { RefreshCw, Trash2 } from "lucide-react";
import { useId } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { clearanceFor } from "@/components/visuals/candidate-gallery";
import { ApiError, api, type ImageUse, type RemoveResult, type VisualCandidate, type VisualsView } from "@/lib/api";
import { qk } from "@/lib/queries";

/** What the dialog was opened on: a later change to the image or the visuals locks it. */
export interface RemoveTarget {
  candidate: VisualCandidate;
  sha256: string;
  revision: string;
}

/** Uses the page can already see: the saved shot lists, a recorded clearance, and the scenes
 * whose unsaved shot list (in this browser) includes the image. The engine sees only saved
 * files, so an unsaved pick is checked here; it checks every saved use again (and whether the
 * draft shows the image) under its lock. Each message says what undoes the use. */
export function knownUses(c: VisualCandidate, view: VisualsView, unsavedIn: string[] = []): ImageUse[] {
  const out: ImageUse[] = [];
  const chosen = (view.selection?.scenes ?? []).filter((s) => s.shots.some((x) => x.candidate_id === c.id)).map((s) => s.scene_id);
  if (chosen.length) {
    out.push({
      kind: "shot",
      scene_ids: chosen,
      message: `Chosen as a shot for ${chosen.join(", ")}: remove it from the shot list and save the selection.`,
    });
  }
  const unsaved = unsavedIn.filter((s) => !chosen.includes(s));
  if (unsaved.length) {
    out.push({
      kind: "unsaved",
      scene_ids: unsaved,
      message: `In your unsaved shot list for ${unsaved.join(", ")}: remove it there, or discard the change, first.`,
    });
  }
  if (clearanceFor(view, c.id)) {
    out.push({ kind: "clearance", scene_ids: [], message: "Has a recorded rights clearance: revoke it first." });
  }
  return out;
}

/** The engine's messages already say what undoes each use; shown as a sentence. */
const sentence = (m: string) => {
  const t = m.trim();
  return t ? t[0].toUpperCase() + t.slice(1) + (/[.!?]$/.test(t) ? "" : ".") : "";
};

function engineUses(e: unknown): ImageUse[] | null {
  if (!(e instanceof ApiError) || e.code !== "candidate_in_use") return null;
  const raw = e.details?.uses;
  return Array.isArray(raw) ? (raw as ImageUse[]) : [];
}

/** What the engine did with the removed image's files, from its result (D-131). The
 * engine's own notes say why each file was not deleted (still used, cited as evidence,
 * altered, or a failed delete); they are shown as given, never summarised into a reason.
 * `deleted_files: null` is an engine before D-131, which keeps every file. */
export function filesOutcome(r: Pick<RemoveResult, "deleted_files" | "kept_files" | "notes">): { sentence: string; notes: string[] } {
  if (r.deleted_files === null) return { sentence: "This engine version keeps the image files.", notes: [] };
  const deleted = r.deleted_files.length;
  const notes = r.notes ?? [];
  // Not all deleted: a note for a file left behind, or a kept file even without its note.
  if (!notes.length && !r.kept_files?.length) {
    return { sentence: deleted ? "Its image files were deleted." : "It had no image files left to delete.", notes };
  }
  if (!notes.length) return { sentence: deleted ? "Some of its image files were deleted; the engine kept the others." : "The engine kept its image files.", notes };
  return { sentence: deleted ? "Some of its image files were deleted; the engine says why the others were not:" : "Its image files were not deleted. The engine says why:", notes };
}

/** Remove one of your own imports that nothing uses (`visuals-remove`, engine D-130). The
 * engine removes it from the candidate catalogue and deletes its image files unless something
 * else still uses them (D-131); importing the same file again brings it back. It refuses an
 * image still chosen, cleared or shown by the draft. */
export function RemoveDialog({
  target,
  view,
  projectId,
  block,
  unsavedIn = [],
  onClose,
}: {
  target: RemoveTarget;
  view: VisualsView;
  projectId: string;
  block: string | null;
  /** Scenes whose unsaved shot list includes the image. */
  unsavedIn?: string[];
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const id = useId();
  const c = target.candidate;
  const known = knownUses(c, view, unsavedIn);
  const now = Object.values(view.candidates)
    .flat()
    .find((x) => x.id === c.id);
  const changed =
    !now || now.sha256 !== target.sha256
      ? "This image changed or was removed since the dialog opened. Close it."
      : view.revision !== target.revision
        ? "The visuals changed since the dialog opened (the CLI, a job or another tab). Close it and open it again."
        : null;

  const m = useMutation({
    mutationFn: () => api.visualsRemove(projectId, c.id, { expected_revision: target.revision, expected_sha256: target.sha256 }),
    onSuccess: (r) => {
      qc.setQueryData(qk.visuals(projectId), r.visuals);
      const files = filesOutcome(r.result);
      const message = `Removed ${c.title ?? c.id} from ${c.scene_id}. ${files.sentence}`;
      if (!files.notes.length) toast.success(message);
      // Shown nowhere else, so long enough to read (as other engine notes, e.g. the voice clearance).
      else toast.success(message, {
        duration: 20_000,
        description: <ul className="list-disc pl-4 break-all">{files.notes.map((n, i) => <li key={i}>{n}</li>)}</ul>,
      });
      onClose();
    },
    onError: (e) => {
      if (e instanceof ApiError && ["revision_conflict", "recovery_required", "image_changed", "candidate_in_use"].includes(e.code)) {
        void qc.invalidateQueries({ queryKey: qk.visuals(projectId) });
      }
    },
  });
  const uses = engineUses(m.error) ?? (known.length ? known : null);
  const problem = block ?? changed ?? (known.length ? "Undo the uses listed above first." : null);

  return (
    <Dialog open onOpenChange={(o) => (o ? null : onClose())}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Remove an imported image</DialogTitle>
          <DialogDescription>
            Remove {c.title ?? c.id} from {c.scene_id}&apos;s candidates. From engine D-131 on, the engine deletes its image files unless
            another image or a clearance still uses them; either way it says afterwards what it did with them. Importing the same
            file again brings it back. An image that is still chosen, cleared or shown by the draft cannot be removed.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3 text-sm">
          {changed ? (
            <p role="alert" className="rounded border border-red-200 bg-red-50 p-2 text-danger">
              {changed}
            </p>
          ) : null}
          {uses ? (
            <div role={m.error ? "alert" : "note"} className="space-y-1 rounded-lg border border-amber-300 bg-amber-50 p-3 text-warning">
              <p className="font-medium">
                {m.error ? "The engine did not remove it: the image is still used." : "This image is still used."}
              </p>
              <ul className="list-disc pl-5">
                {uses.map((u, i) => (
                  <li key={i}>{sentence(u.message)}</li>
                ))}
              </ul>
            </div>
          ) : null}
          {m.error && !engineUses(m.error) ? (
            <div role="alert" className="space-y-2 text-danger">
              <p>{(m.error as Error).message}</p>
              {m.error instanceof ApiError && ["revision_conflict", "image_changed"].includes(m.error.code) ? (
                <Button size="sm" variant="outline" onClick={onClose}>
                  <RefreshCw aria-hidden /> Close and check the latest visuals
                </Button>
              ) : null}
            </div>
          ) : null}
        </div>
        <DialogFooter>
          {problem ? (
            <p id={`${id}-problem`} role="status" className="mr-auto text-xs text-muted-foreground">
              {problem}
            </p>
          ) : null}
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="destructive"
            onClick={() => m.mutate()}
            disabled={Boolean(problem) || m.isPending}
            aria-describedby={problem ? `${id}-problem` : undefined}
          >
            <Trash2 aria-hidden /> {m.isPending ? "Removing…" : "Remove image"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
