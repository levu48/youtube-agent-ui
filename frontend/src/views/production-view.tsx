"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Clapperboard, RefreshCw } from "lucide-react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useCallback, useRef, useState } from "react";

import { JobCard } from "@/components/job-card";
import { PageHeader } from "@/components/page-header";
import {
  GatesPanel,
  LastFailure,
  MetricsPanel,
  PackagePanel,
  ProductionRecovery,
  QaPanel,
  RunBanner,
  StagesPanel,
} from "@/components/production/panels";
import { BuildDialog, type BuildKind } from "@/components/production/plan-dialog";
import { PreviewPlayer } from "@/components/production/player";
import { FinalReviewDialog, ReleaseSection } from "@/components/production/release";
import { ARCHIVED_REASON, useProjectArchived } from "@/components/project-manage";
import { EmptyState, ErrorState, LoadingSkeleton } from "@/components/states";
import { Button } from "@/components/ui/button";
import { ApiError, api, isTerminal, type ProductionStudio, type ReviewResponse } from "@/lib/api";
import { qk } from "@/lib/queries";

const G1_CURRENT = new Set(["approved", "stale_after_apply"]);

/** Why no build is offered now (null: allowed). The engine refuses anything else itself. */
export function buildBlockReason(v: ProductionStudio, running: boolean): string | null {
  if (v.recovery_required) return "An interrupted publication must be recovered first.";
  if (running) return "A job is running for this project.";
  if (v.run) return "Another engine run is using this project.";
  if (!G1_CURRENT.has(v.modes.preview.gates["G1 editorial"] ?? "")) return "A preview needs the approved draft (G1).";
  return null;
}

export function ProductionView() {
  const { projectId } = useParams<{ projectId: string }>();
  const qc = useQueryClient();
  const project = useQuery({ queryKey: qk.project(projectId), queryFn: () => api.project(projectId) });
  const view = useQuery({ queryKey: qk.production(projectId), queryFn: () => api.production(projectId) });
  const [jobId, setJobId] = useState<string | null>(null);
  const [planning, setPlanning] = useState<BuildKind | null>(null);
  const [reviewing, setReviewing] = useState(0); // >0: open; a new number remounts the dialog
  const [recorded, setRecorded] = useState<ReviewResponse["result"] | null>(null);
  const [chapters, setChapters] = useState(false);
  const [releaseChapters, setReleaseChapters] = useState(false);
  // Publishing has its own choice (used only when the approval is for an earlier candidate).
  const [publishChapters, setPublishChapters] = useState(false);
  const failed = useRef(new Set<string>());
  const v = view.data;
  // As in the narration studio: the backend's active job first, else the one started here,
  // kept after it finishes for its outcome and logs. Builds are blocked only while a job runs.
  const shownJob = v?.active_job_id ?? jobId ?? null;
  const started = useQuery({ queryKey: qk.job(jobId ?? ""), queryFn: () => api.job(jobId!, 1), enabled: Boolean(jobId) });
  const startedRunning = Boolean(jobId) && !(started.data && isTerminal(started.data.status));
  const running = Boolean(v?.active_job_id) || startedRunning;
  const onStarted = (id: string) => {
    setJobId(id);
    void qc.invalidateQueries({ queryKey: qk.production(projectId) });
  };
  // A video that does not load is outdated or no longer intact: read the state again, once per URL.
  const onMediaError = useCallback(
    (url: string) => {
      if (failed.current.has(url)) return;
      failed.current.add(url);
      void qc.invalidateQueries({ queryKey: qk.production(projectId) });
    },
    [qc, projectId],
  );
  const title = project.data?.display_name ?? projectId;
  const projectHref = `/projects/${encodeURIComponent(projectId)}`;
  const archived = useProjectArchived(projectId);
  const block = archived ? ARCHIVED_REASON : v ? buildBlockReason(v, running) : null;

  return (
    <>
      <PageHeader
        title="Production"
        subtitle="Build a watermarked review preview of the approved draft, then the release candidate; record the final review (G4) of exactly that video and publish the final package. The engine's QA report and run metrics are shown as it records them."
        breadcrumbs={[
          { label: "Projects", href: "/projects" },
          { label: title, href: projectHref },
          { label: "Production" },
        ]}
        actions={
          <>
            <Button asChild variant="outline">
              <Link href={projectHref}>
                <ArrowLeft aria-hidden /> Back to Project
              </Link>
            </Button>
            <Button variant="outline" onClick={() => view.refetch()} disabled={view.isFetching}>
              <RefreshCw aria-hidden className={view.isFetching ? "motion-safe:animate-spin" : undefined} />
              {view.isFetching ? "Checking…" : "Check production"}
            </Button>
          </>
        }
      />
      {view.isLoading ? (
        <LoadingSkeleton rows={3} label="Loading production" />
      ) : view.isError && !v ? (
        view.error instanceof ApiError && view.error.status === 404 ? (
          <EmptyState title="Project not found" action={<Button asChild><Link href="/">Back to Dashboard</Link></Button>} />
        ) : (
          <ErrorState title="The production state could not be loaded" message={(view.error as Error).message} onRetry={() => view.refetch()} />
        )
      ) : v ? (
        <div className="space-y-5">
          {view.isError ? (
            <div role="alert" className="rounded-[var(--radius-card)] border border-red-300 bg-red-50 p-4 text-sm text-danger">
              The production state could not be read again ({(view.error as Error).message}). What is shown is the last
              state read and has not been re-verified. Use Check production to try again.
            </div>
          ) : null}
          <ProductionRecovery view={v} />
          <RunBanner view={v} ours={running} />
          {shownJob ? <JobCard key={shownJob} jobId={shownJob} titleByType /> : null}
          <LastFailure view={v} />
          <GatesPanel view={v} projectHref={projectHref} />
          <div className="flex flex-wrap items-center gap-3">
            <Button onClick={() => setPlanning("preview")} disabled={Boolean(block)} title={block ?? undefined}>
              <Clapperboard aria-hidden /> Build preview…
            </Button>
            {block ? <span className="text-sm text-muted-foreground">{block}</span> : null}
          </div>
          <div className="grid grid-cols-[minmax(0,1fr)] gap-5 xl:grid-cols-2">
            <PreviewPlayer view={v} projectId={projectId} onError={onMediaError} />
            <StagesPanel stages={v.modes.preview.stages} />
          </div>
          {v.modes.preview.video ? <QaPanel projectId={projectId} revision={v.revision} /> : null}
          <ReleaseSection
            view={v}
            projectId={projectId}
            running={running}
            onBuild={(kind) => setPlanning(kind)}
            onReview={() => {
              setRecorded(null);
              setReviewing((n) => n + 1);
            }}
            onError={onMediaError}
            recorded={recorded}
          />
          <PackagePanel view={v} />
          <MetricsPanel projectId={projectId} revision={v.revision} />
          <BuildDialog
            key={planning ? `${planning}-${v.revision}` : "closed"}
            kind={planning ?? "preview"}
            view={v}
            projectId={projectId}
            open={planning !== null}
            onClose={() => setPlanning(null)}
            onStarted={onStarted}
            chapters={planning === "preview" ? chapters : planning === "publish" ? publishChapters : releaseChapters}
            onChapters={planning === "preview" ? setChapters : planning === "publish" ? setPublishChapters : setReleaseChapters}
          />
          {reviewing > 0 ? (
            <FinalReviewDialog
              key={reviewing}
              view={v}
              projectId={projectId}
              open
              onClose={() => setReviewing(0)}
              onDone={setRecorded}
            />
          ) : null}
        </div>
      ) : null}
    </>
  );
}
