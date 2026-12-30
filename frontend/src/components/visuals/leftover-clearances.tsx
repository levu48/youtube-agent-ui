"use client";

import { ShieldOff } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

import { LineField, REVIEWER_HINT, TextField } from "@/components/research/fields";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { VisualsError } from "@/components/visuals/visuals-error";
import { useVisualsEdit } from "@/hooks/use-visuals-edit";
import type { VisualsView } from "@/lib/api";

const words = (s: string) => s.split(/\s+/).filter((w) => w.length > 1).length;

export const LEFTOVER_REASON = "The image this clearance was recorded for no longer exists among the engine's candidates.";

/** Rights clearances for candidates the engine no longer has (for example after a new search
 * or planning again). The engine reports each as "unknown candidate", an error that blocks
 * visuals-check and G3; only `clearance.revoke` removes them, and it needs no candidate. */
export function leftoverClearances(view: VisualsView): string[] {
  const known = new Set(Object.values(view.candidates ?? {}).flatMap((cs) => cs.map((c) => c.id)));
  return (view.selection?.rights_clearances ?? []).map((c) => c.candidate_id).filter((id) => !known.has(id));
}

export function LeftoverClearancesBanner({
  view,
  projectId,
  block,
}: {
  view: VisualsView;
  projectId: string;
  block: string | null;
}) {
  const [open, setOpen] = useState(false);
  const ids = leftoverClearances(view);
  if (ids.length === 0) return null;
  return (
    <section
      role="status"
      aria-labelledby="leftover-clearances-h"
      className="space-y-2 rounded-[var(--radius-card)] border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950"
    >
      <h2 id="leftover-clearances-h" className="flex items-center gap-2 text-base font-semibold">
        <ShieldOff aria-hidden className="size-5" />
        {ids.length === 1 ? "A rights clearance is left over" : `${ids.length} rights clearances are left over`}
      </h2>
      <p>
        {ids.length === 1 ? "It was" : "They were"} recorded for images the engine no longer has:{" "}
        <span className="font-mono">{ids.join(", ")}</span>. The engine counts each as an error, so the visuals cannot be
        checked or applied until {ids.length === 1 ? "it is" : "they are"} removed. Removing changes no image and is kept in
        the clearance history.
      </p>
      <Button onClick={() => setOpen(true)} disabled={Boolean(block)} title={block ?? undefined}>
        Remove leftover clearances…
      </Button>
      {block ? <p className="text-xs">{block}</p> : null}
      {open ? <RemoveLeftoversDialog ids={ids} view={view} projectId={projectId} onClose={() => setOpen(false)} /> : null}
    </section>
  );
}

function RemoveLeftoversDialog({
  ids,
  view,
  projectId,
  onClose,
}: {
  ids: string[];
  view: VisualsView;
  projectId: string;
  onClose: () => void;
}) {
  const [revision] = useState(view.revision);
  const edit = useVisualsEdit(projectId, revision);
  const [f, setF] = useState({ reviewer: "", reason: LEFTOVER_REASON });
  const changed = view.revision !== revision ? "The visuals changed since the dialog opened. Close it and open it again." : null;
  const problem = !f.reviewer.trim()
    ? "Enter your name."
    : words(f.reason) < 6
      ? "Explain why (the engine expects at least about six words)."
      : null;
  const reason = changed ?? problem;
  const submit = async () => {
    try {
      await edit.run(
        ids.map((id) => ({ op: "clearance.revoke" as const, candidate_id: id, reviewer: f.reviewer.trim(), reason: f.reason.trim() })),
      );
      toast.success(`Removed ${ids.length} leftover clearance${ids.length === 1 ? "" : "s"}`);
      onClose();
    } catch {
      // shown below
    }
  };
  return (
    <Dialog open onOpenChange={(o) => (o ? null : onClose())}>
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <DialogTitle>Remove leftover rights clearances</DialogTitle>
          <DialogDescription>
            The engine revokes {ids.length === 1 ? "this clearance" : `these ${ids.length} clearances`} in one edit:{" "}
            <span className="font-mono">{ids.join(", ")}</span>. No image or shot changes.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          {changed ? (
            <p role="alert" className="rounded border border-red-200 bg-red-50 p-2 text-sm text-danger">
              {changed}
            </p>
          ) : null}
          <LineField label="Reviewer" value={f.reviewer} onChange={(v) => setF({ ...f, reviewer: v })} required hint={REVIEWER_HINT} />
          <TextField label="Reason" value={f.reason} onChange={(v) => setF({ ...f, reason: v })} required hint="Kept in the clearance history." />
          <VisualsError error={edit.error} onReload={() => void edit.reload()} />
        </div>
        <DialogFooter>
          {reason ? <p className="mr-auto text-xs text-muted-foreground">{reason}</p> : null}
          <Button onClick={() => void submit()} disabled={Boolean(reason) || edit.pending}>
            {edit.pending ? "Removing…" : "Remove clearances"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
