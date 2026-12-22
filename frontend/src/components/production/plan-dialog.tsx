"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Clapperboard } from "lucide-react";

import { Findings } from "@/components/production/panels";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ApiError, api, type ProductionStudio } from "@/lib/api";
import { planAction, stageLabel } from "@/lib/production-status";
import { qk } from "@/lib/queries";

const REFRESH_ON = ["revision_conflict", "recovery_required", "engine_busy", "engine_conflict", "not_buildable"];

/**
 * The engine's dry run (`resume --through package --mode preview --dry-run`) before a preview
 * build: every media stage with what the run would do and why, and the engine's preflight
 * blockers. Confirming builds under the same revision; if anything changed, the engine
 * refuses and nothing runs.
 */
export function BuildPreviewDialog({
  view,
  projectId,
  open,
  onClose,
  onStarted,
  chapters,
  onChapters,
}: {
  view: ProductionStudio;
  projectId: string;
  open: boolean;
  onClose: () => void;
  onStarted: (jobId: string) => void;
  /** Kept by the page, so a remount on a new revision keeps the reviewer's choice. */
  chapters: boolean;
  onChapters: (on: boolean) => void;
}) {
  const qc = useQueryClient();
  const body = { mode: "preview" as const, expected_revision: view.revision, chapters };
  const plan = useQuery({
    queryKey: [...qk.production(projectId), "plan", view.revision, chapters],
    queryFn: () => api.productionPlan(projectId, body),
    enabled: open,
    retry: false,
    gcTime: 0,
  });
  const start = useMutation({
    mutationFn: () => api.productionBuild(projectId, body),
    onSuccess: (r) => {
      onStarted(r.job_id);
      onClose();
    },
    onError: (e) => {
      if (e instanceof ApiError && REFRESH_ON.includes(e.code)) {
        void qc.invalidateQueries({ queryKey: qk.production(projectId) });
      }
    },
  });
  // Only a plan whose latest request succeeded may be confirmed.
  const p = plan.isError ? undefined : plan.data;
  // As the backend: any preflight finding refuses the build, whatever its severity.
  const blocked = Boolean(p && (p.stops_at || p.preflight.length > 0 || p.fixture_refused));
  const err = (plan.error ?? start.error) as Error | null;
  return (
    <Dialog open={open} onOpenChange={(o) => (!o ? onClose() : undefined)}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Build the preview</DialogTitle>
          <DialogDescription>
            What the engine would do, from its dry run. Stages that are still current are reused. Nothing has been
            built yet. The preview is watermarked and never for publication.
          </DialogDescription>
        </DialogHeader>
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            className="size-4"
            checked={chapters}
            onChange={(e) => onChapters(e.target.checked)}
            disabled={start.isPending}
          />
          Add chapter markers (one per scene)
        </label>
        {plan.isLoading || plan.isFetching ? (
          <p className="text-sm text-muted-foreground" aria-live="polite">
            Asking the engine…
          </p>
        ) : null}
        {err ? (
          <div role="alert" className="rounded-lg border border-red-300 bg-red-50 p-3 text-sm text-danger">
            {err.message}
          </div>
        ) : null}
        {p ? (
          <div className="space-y-3">
            {p.fixture_refused ? (
              <p role="alert" className="rounded-lg border border-red-300 bg-red-50 p-3 text-sm text-danger">
                The narration uses the fixture voice engine (test tones), which is not allowed here. Switch the voice
                engine to Local in the narration studio first.
              </p>
            ) : null}
            {p.stops_at ? (
              <p className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
                The engine would stop at <strong>{stageLabel(p.stops_at)}</strong>. Nothing would be built.
              </p>
            ) : (
              <p className="text-sm" aria-live="polite">
                {p.would_rebuild
                  ? "Some stages would run."
                  : "No stage is known to need a rebuild; the composite video and the package are checked when the build runs (an unchanged one is reused)."}
              </p>
            )}
            <Findings items={p.preflight} label="Preflight findings" />
            <div role="region" aria-label="Build plan" tabIndex={0} className="max-h-72 overflow-auto rounded-lg border">
              <table className="w-full text-left text-sm">
                <caption className="sr-only">What the engine would do for each stage</caption>
                <thead className="bg-surface-muted text-xs text-slate-700">
                  <tr>
                    <th scope="col" className="px-3 py-2">Stage</th>
                    <th scope="col" className="px-3 py-2">Action</th>
                    <th scope="col" className="px-3 py-2">Why</th>
                  </tr>
                </thead>
                <tbody>
                  {p.stages.map((s) => (
                    <tr key={s.stage} className="border-t align-top">
                      <th scope="row" className="px-3 py-2 font-medium">{stageLabel(s.stage)}</th>
                      <td className="px-3 py-2">{planAction(s.action)}</td>
                      <td className="px-3 py-2 break-words text-muted-foreground">{s.reasons.join("; ") || "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {p.voice ? (
              <p className="text-xs text-muted-foreground">
                Voice: {p.voice.provider} · {p.voice.voice_id}
                {p.voice.synthetic_placeholder ? " (test placeholder, not speech)" : ""}
              </p>
            ) : null}
          </div>
        ) : null}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            onClick={() => start.mutate()}
            disabled={!p || blocked || plan.isError || plan.isFetching || start.isPending}
          >
            <Clapperboard aria-hidden /> {start.isPending ? "Starting…" : "Build preview"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
