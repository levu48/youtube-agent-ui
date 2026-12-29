"use client";

import { Zap } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

import { LineField, REVIEWER_HINT } from "@/components/research/fields";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { bulkTargets, MAX_OPERATIONS, type BulkTarget } from "@/components/visuals/bulk-clearance-dialog";
import { clearanceFor } from "@/components/visuals/candidate-gallery";
import { VisualsError } from "@/components/visuals/visuals-error";
import { useVisualsEdit } from "@/hooks/use-visuals-edit";
import type { VisualsOperation, VisualsView } from "@/lib/api";
import { bypassRefusal } from "@/lib/clearance";

export function bypassOperations(targets: BulkTarget[], reviewer: string): VisualsOperation[] {
  return targets.map((t) => ({
    op: "clearance.bypass",
    candidate_id: t.candidate.id,
    expected_candidate_sha256: t.sha256,
    expected_rights_fingerprint: t.rights_fingerprint,
    reviewer: reviewer.trim(),
  }));
}

/**
 * One-click rights bypass (engine D-134): every image that still needs a clearance and that the
 * engine would let a reviewer bypass, recorded with only the reviewer's name, in one visuals-edit
 * publication under the revision the dialog opened on (all or nothing). Each is bound to the
 * image bytes and rights evidence the engine reports now. The engine labels these images "rights
 * NOT reviewed" in its report and the credits.
 */
export function BulkBypassDialog({ view, projectId, block, onClose }: { view: VisualsView; projectId: string; block: string | null; onClose: () => void }) {
  const [opened] = useState(() => {
    // An image whose recorded clearance the engine refuses still needs one (it blocks G3).
    const { targets } = bulkTargets(view, { redoRefused: true });
    // The engine refuses the whole publication for an image whose file is known to be bad.
    const why = (t: BulkTarget) => {
      const bad = view.integrity[t.candidate.id];
      return bad && bad !== "ok" ? "its image file is missing or changed, so the engine would refuse every bypass in this batch" : bypassRefusal(t.candidate);
    };
    const refused = targets.flatMap((t) => {
      const w = why(t);
      return w ? [{ target: t, why: w }] : [];
    });
    return { revision: view.revision, targets: targets.filter((t) => !why(t)), refused };
  });
  const edit = useVisualsEdit(projectId, opened.revision);
  const [reviewer, setReviewer] = useState("");
  const [usedOnly, setUsedOnly] = useState(() => opened.targets.some((t) => t.used));
  const chosen = usedOnly ? opened.targets.filter((t) => t.used) : opened.targets;
  const changed = view.revision !== opened.revision ? "The visuals changed since the dialog opened (the CLI, a job or another tab). Close it and open it again." : null;
  const reason =
    block ??
    changed ??
    (!chosen.length
      ? "No image to bypass."
      : chosen.length > MAX_OPERATIONS
        ? `That is ${chosen.length} images; the engine records at most ${MAX_OPERATIONS} at once.`
        : !reviewer.trim()
          ? "Enter your name."
          : null);
  const submit = async () => {
    if (reason || edit.pending) return;
    try {
      await edit.run(bypassOperations(chosen, reviewer));
      toast.success(`Rights bypassed for ${chosen.length} image${chosen.length === 1 ? "" : "s"}`);
      onClose();
    } catch {
      /* shown below in the engine's words; the name is kept */
    }
  };
  const label = (t: BulkTarget) => `${t.candidate.title ?? t.candidate.id} (${t.sceneId})`;

  return (
    <Dialog open onOpenChange={(o) => (o ? null : onClose())}>
      <DialogContent className="max-h-[90vh] max-w-xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Bypass image rights?</DialogTitle>
          <DialogDescription>
            Counts the rights of the images below as cleared with your name only: no basis, justification, evidence or statement. Nobody
            reviews them: the engine&apos;s report and the credits say &ldquo;rights NOT reviewed: bypassed with one click&rdquo; with your
            name. All are recorded together, or none if the engine refuses one. You can revoke each one later.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3 text-sm">
          {changed ? (
            <p role="alert" className="rounded border border-red-200 bg-red-50 p-2 text-danger">
              {changed}
            </p>
          ) : null}
          {opened.targets.length ? (
            <fieldset className="space-y-1">
              <legend className="font-medium">Images</legend>
              <label className="flex items-center gap-2">
                <input type="radio" name="bypass-scope" checked={usedOnly} disabled={!opened.targets.some((t) => t.used)} onChange={() => setUsedOnly(true)} />
                Images used as shots ({opened.targets.filter((t) => t.used).length})
              </label>
              <label className="flex items-center gap-2">
                <input type="radio" name="bypass-scope" checked={!usedOnly} onChange={() => setUsedOnly(false)} />
                Every image that needs a clearance ({opened.targets.length})
              </label>
            </fieldset>
          ) : (
            <p role="status" className="rounded-lg border bg-surface-muted/50 p-3">
              {opened.refused.length
                ? "No image can be bypassed: every other image that needs a clearance is listed below with why."
                : "No image needs a clearance: every image the engine asks a clearance for has one it accepts."}
            </p>
          )}
          {chosen.length ? (
            <ul aria-label="Images to bypass" className="max-h-40 list-disc overflow-auto pl-5 text-muted-foreground">
              {chosen.map((t) => (
                <li key={t.candidate.id}>
                  {label(t)}
                  {clearanceFor(view, t.candidate.id) ? " (replaces its clearance, which the engine no longer accepts)" : ""}
                </li>
              ))}
            </ul>
          ) : null}
          {opened.refused.length ? (
            <div className="space-y-1">
              <p className="font-medium">Not bypassable ({opened.refused.length}), and what to do instead</p>
              <ul aria-label="Images that cannot be bypassed" className="max-h-32 list-disc overflow-auto pl-5 text-muted-foreground">
                {opened.refused.map(({ target, why }) => (
                  <li key={target.candidate.id}>
                    {label(target)}: {why}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void submit();
            }}
          >
            <LineField label="Reviewer" value={reviewer} onChange={setReviewer} required hint={REVIEWER_HINT} />
          </form>
          <VisualsError error={edit.error} onReload={() => void edit.reload()} />
        </div>
        <DialogFooter>
          {reason && (reviewer.trim() || block || changed) ? (
            <p role="status" className="mr-auto text-sm font-medium text-foreground">
              {reason}
            </p>
          ) : null}
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={() => void submit()} disabled={Boolean(reason) || edit.pending}>
            <Zap aria-hidden /> {edit.pending ? "Bypassing…" : `Bypass ${chosen.length} image${chosen.length === 1 ? "" : "s"}`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
