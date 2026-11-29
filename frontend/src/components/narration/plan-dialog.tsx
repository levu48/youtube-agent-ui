"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Mic } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ApiError, api, type NarrationStudio } from "@/lib/api";
import { NEXT_ACTION, reasonText } from "@/lib/narration-status";
import { qk } from "@/lib/queries";

/**
 * The engine's dry run (`narrate --dry-run`) before a narration: every scene with what the run
 * would do and why. `--scene` forces the named scenes, and every other out-of-date scene is
 * narrated too (the publication covers the whole storyboard), so the whole plan is shown,
 * never just the scene the reviewer named. Confirming narrates under the same revision; if
 * anything changed, the engine refuses and nothing runs.
 */
export function PlanDialog({
  view,
  projectId,
  sceneIds,
  onClose,
  onStarted,
}: {
  view: NarrationStudio;
  projectId: string;
  sceneIds: string[] | null;
  onClose: () => void;
  onStarted: (jobId: string) => void;
}) {
  const qc = useQueryClient();
  const open = sceneIds !== null;
  const ids = sceneIds ?? [];
  const plan = useQuery({
    queryKey: [...qk.studio(projectId), "plan", view.revision, ids.join(",")],
    queryFn: () => api.narrationPlan(projectId, { expected_revision: view.revision, scene_ids: ids }),
    enabled: open,
    retry: false,
    gcTime: 0,
  });
  const start = useMutation({
    mutationFn: () => api.narrate(projectId, { expected_revision: view.revision, scene_ids: ids }),
    onSuccess: (r) => {
      onStarted(r.job_id);
      onClose();
    },
    onError: (e) => {
      if (e instanceof ApiError && ["revision_conflict", "recovery_required", "not_narratable"].includes(e.code)) {
        void qc.invalidateQueries({ queryKey: qk.studio(projectId) });
      }
    },
  });
  // Only a plan whose latest request succeeded may be confirmed: after a failed refetch React
  // Query still holds the earlier plan, which no longer describes what the engine would do.
  const p = plan.isError ? undefined : plan.data;
  const title = ids.length ? `Regenerate ${ids.join(", ")}` : "Narrate the approved draft";
  const err = (plan.error ?? start.error) as Error | null;
  return (
    <Dialog open={open} onOpenChange={(o) => (!o ? onClose() : undefined)}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>
            What the engine would do, from its dry run. Scenes whose audio is current are reused. Nothing has been
            written yet.
          </DialogDescription>
        </DialogHeader>
        {plan.isLoading ? <p className="text-sm text-muted-foreground">Asking the engine…</p> : null}
        {err ? (
          <div role="alert" className="rounded-lg border border-red-300 bg-red-50 p-3 text-sm text-danger">
            {err.message}
          </div>
        ) : null}
        {p ? (
          <div className="space-y-3">
            <p className="text-sm" aria-live="polite">
              <strong>{p.would_synthesise}</strong> scene(s) to synthesise, <strong>{p.would_reuse}</strong> to reuse.
            </p>
            {ids.length && p.would_synthesise > ids.length ? (
              <p className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
                Other out-of-date scenes are narrated too: the narration always covers the whole draft.
              </p>
            ) : null}
            <div role="region" aria-label="Narration plan" tabIndex={0} className="max-h-72 overflow-auto rounded-lg border">
              <table className="w-full text-left text-sm">
                <caption className="sr-only">What the engine would do for each scene</caption>
                <thead className="bg-surface-muted text-xs text-slate-700">
                  <tr>
                    <th scope="col" className="px-3 py-2">Scene</th>
                    <th scope="col" className="px-3 py-2">Action</th>
                    <th scope="col" className="px-3 py-2">Why</th>
                  </tr>
                </thead>
                <tbody>
                  {p.plan.map((item) => (
                    <tr key={item.scene_id} className="border-t">
                      <th scope="row" className="px-3 py-2 font-medium">{item.scene_id}</th>
                      <td className="px-3 py-2">{item.action ? NEXT_ACTION[item.action] : "—"}</td>
                      <td className="px-3 py-2 text-muted-foreground">{item.reasons.map(reasonText).join("; ") || "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        ) : null}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={() => start.mutate()} disabled={!p || plan.isError || start.isPending || plan.isFetching}>
            <Mic aria-hidden /> {start.isPending ? "Starting…" : p && p.would_synthesise === 0 ? "Publish (reuse all)" : "Narrate"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
