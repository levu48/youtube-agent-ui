"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Clapperboard, PackageCheck } from "lucide-react";

import { Findings } from "@/components/production/panels";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { approvesCurrent } from "@/components/production/release";
import { ApiError, api, type BuildRequest, type ProductionStudio } from "@/lib/api";
import { planAction, shortHash, stageLabel } from "@/lib/production-status";
import { qk } from "@/lib/queries";

/** Bound in the candidate manifest when the candidate was built with chapter markers (engine P2). */
const CANDIDATE_CHAPTERS = "render/production/release/chapters.json";

const REFRESH_ON = [
  "revision_conflict", "recovery_required", "engine_busy", "engine_conflict", "not_buildable",
  "not_approved", "already_approved",
];

export type BuildKind = "preview" | "candidate" | "publish";

const TEXT: Record<BuildKind, { title: string; description: string; button: string; pending: string }> = {
  preview: {
    title: "Build the preview",
    description:
      "What the engine would do, from its dry run. Stages that are still current are reused. Nothing has been built yet. The preview is watermarked and never for publication.",
    button: "Build preview",
    pending: "Starting…",
  },
  candidate: {
    title: "Build the release candidate",
    description:
      "What the engine would do, from its dry run, with the release checks (G1–G3 and the voice) it runs first. The candidate is the exact video the final review (G4) is bound to; the engine then stops for that review. Nothing is published.",
    button: "Build release candidate",
    pending: "Starting…",
  },
  publish: {
    title: "Publish the final package",
    description:
      "The engine checks everything again, rebuilds what is needed from the same inputs and, only if the result is the very same candidate the final review approved, publishes it with its files to output/. Otherwise it stops for a new review and nothing is published. Nothing is uploaded anywhere.",
    button: "Publish final package",
    pending: "Starting…",
  },
};

/**
 * The engine's dry run (`resume --through package --mode M --dry-run`) before a build: every
 * stage with what the run would do and why, and the engine's preflight blockers. Confirming
 * builds under the same revision; if anything changed, the engine refuses and nothing runs.
 * `kind`: a preview, the release candidate, or publishing the approved candidate (its own
 * chapters setting, decision 5).
 */
export function BuildDialog({
  kind,
  view,
  projectId,
  open,
  onClose,
  onStarted,
  chapters,
  onChapters,
}: {
  kind: BuildKind;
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
  const text = TEXT[kind];
  // Publishing rebuilds the approved candidate manifest with its own chapters setting; when the
  // approval is for an earlier candidate, the reviewer chooses the setting (the engine publishes
  // only if the rebuild is the approved candidate).
  const publishChooses = kind === "publish" && !approvesCurrent(view);
  const body: BuildRequest =
    kind === "preview"
      ? { mode: "preview", expected_revision: view.revision, chapters }
      : kind === "candidate"
        ? { mode: "release", expected_revision: view.revision, chapters }
        : publishChooses
          ? { mode: "release", expected_revision: view.revision, publish: true, chapters }
          : { mode: "release", expected_revision: view.revision, publish: true };
  const plan = useQuery({
    queryKey: [...qk.production(projectId), "plan", kind, view.revision, kind === "publish" && !publishChooses ? null : chapters],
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
  // As the backend: any preflight finding refuses the build, whatever its severity; so does a
  // candidate build that could publish the approved candidate (an approval is recorded: a
  // rebuild of the same inputs is that candidate, and the engine publishes it).
  const blocked = Boolean(
    p && (p.stops_at || p.preflight.length > 0 || p.fixture_refused || (kind === "candidate" && p.would_publish)),
  );
  const candidate = view.candidate;
  const err = (plan.error ?? start.error) as Error | null;
  return (
    <Dialog open={open} onOpenChange={(o) => (!o ? onClose() : undefined)}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{text.title}</DialogTitle>
          <DialogDescription>{text.description}</DialogDescription>
        </DialogHeader>
        {kind === "publish" && publishChooses ? (
          <div className="space-y-2 text-sm">
            <p className="rounded-lg border bg-surface-muted p-3">
              The recorded approval is for an earlier candidate (
              <code>{shortHash(view.effective_decision?.candidate_manifest_sha256 ?? view.final_review?.review?.candidate_manifest_sha256)}</code>
              ), not the current one. Choose the chapter-markers setting that candidate was built with: the engine publishes
              only if the rebuild is the approved candidate; otherwise it stops for a new review and nothing is published.
            </p>
            {candidate && !candidate.problem && candidate.files ? (
              <p>
                The current candidate (<code>{shortHash(candidate.manifest_sha256)}</code>) was built{" "}
                {candidate.files[CANDIDATE_CHAPTERS] ? "with" : "without"} chapter markers.
              </p>
            ) : null}
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                className="size-4"
                checked={chapters}
                onChange={(e) => onChapters(e.target.checked)}
                disabled={start.isPending}
              />
              Add chapter markers (one per scene)
            </label>
          </div>
        ) : kind === "publish" ? (
          <p className="text-sm">
            Approved candidate <code title={candidate?.manifest_sha256}>{shortHash(candidate?.manifest_sha256)}</code>,
            video <code title={candidate?.video?.sha256}>{shortHash(candidate?.video?.sha256)}</code>. Chapter markers as
            in that candidate.
          </p>
        ) : (
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              className="size-4"
              checked={chapters}
              onChange={(e) => onChapters(e.target.checked)}
              disabled={start.isPending}
            />
            Add chapter markers (one per scene)
            {kind === "candidate" ? " — part of the candidate: changing it needs a new final review" : null}
          </label>
        )}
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
            {kind === "candidate" && p.would_publish ? (
              <p role="alert" className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
                A final-review approval is recorded, so a build that reproduces the approved candidate would publish it.
                Use Publish final package… instead: the engine publishes only the approved candidate, and otherwise stops
                for a new review with nothing published. To build without publishing, record a rejection first.
              </p>
            ) : null}
            {kind === "publish" && p.would_rebuild ? (
              <p className="rounded-lg border bg-surface-muted p-3 text-sm">
                The engine would rebuild part of the candidate first. It publishes only if the result is the candidate
                the final review approved; otherwise it stops for a new review and nothing is published.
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
                  : kind === "preview"
                    ? "No stage is known to need a rebuild; the composite video and the package are checked when the build runs (an unchanged one is reused)."
                    : "No stage is known to need a rebuild; the composite video and the package are checked when the build runs (the package against G4)."}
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
            {kind === "publish" ? <PackageCheck aria-hidden /> : <Clapperboard aria-hidden />}{" "}
            {start.isPending ? text.pending : text.button}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** The preview build dialog (UI-A). */
export function BuildPreviewDialog(props: Omit<Parameters<typeof BuildDialog>[0], "kind">) {
  return <BuildDialog kind="preview" {...props} />;
}
