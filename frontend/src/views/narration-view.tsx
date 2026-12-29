"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Mic, RefreshCw } from "lucide-react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useCallback, useRef, useState } from "react";

import { JobCard } from "@/components/job-card";
import {
  RevokeClearanceDialog,
  VoiceClearanceDialog,
  voiceTarget,
  type VoiceTarget,
} from "@/components/narration/clearance-dialog";
import {
  Blockers,
  NarrationRecovery,
  PublicationPanel,
  ScenesTable,
  TimingPanel,
  VoicePanel,
} from "@/components/narration/panels";
import { PlanDialog } from "@/components/narration/plan-dialog";
import { usePreview } from "@/components/narration/preview";
import { SettingsForm } from "@/components/narration/settings-form";
import { PageHeader } from "@/components/page-header";
import { ARCHIVED_REASON, useProjectArchived } from "@/components/project-manage";
import { StatusBadge } from "@/components/status-badge";
import { EmptyState, ErrorState, LoadingSkeleton } from "@/components/states";
import { Button } from "@/components/ui/button";
import { ApiError, api, isTerminal, type NarrationStudio } from "@/lib/api";
import { publicationPresentation } from "@/lib/narration-status";
import { qk } from "@/lib/queries";

const G1_CURRENT = new Set(["approved", "stale_after_apply"]);

/** Why no narration action is offered now (null: actions allowed). */
function blockReason(v: NarrationStudio, running: boolean): string | null {
  if (v.recovery_required) return "An interrupted publication must be recovered first.";
  if (running) return "A job is running for this project.";
  return null;
}

/** Why narrating is refused while settings may still change (null: narration allowed). The
 * fixture case leaves the settings form enabled: switching to Local is the way out. */
function narrateBlockReason(v: NarrationStudio): string | null {
  if (v.settings?.provider === "fixture" && !v.fixture_allowed) {
    return "The project uses the fixture voice engine, which is not allowed here. Switch the voice engine to Local and save first.";
  }
  if (!v.narratable) return "The engine reports why it cannot narrate now (see above).";
  return null;
}

/** Why no preview is offered now (null: allowed). A preview needs the approved draft and a
 * voice engine this app allows; the engine refuses anything else in its own words. */
function previewBlockReason(v: NarrationStudio, block: string | null): string | null {
  if (block) return block;
  if (!G1_CURRENT.has(v.gates.g1.status)) return "Previews need the approved draft (G1).";
  if (v.settings?.provider === "fixture" && !v.fixture_allowed) {
    return "The project uses the fixture voice engine, which is not allowed here. Switch to Local and save first.";
  }
  return null;
}

export function NarrationView() {
  const { projectId } = useParams<{ projectId: string }>();
  const qc = useQueryClient();
  const project = useQuery({ queryKey: qk.project(projectId), queryFn: () => api.project(projectId) });
  const view = useQuery({ queryKey: qk.studio(projectId), queryFn: () => api.narrationStudio(projectId) });
  const [jobId, setJobId] = useState<string | null>(null);
  const [planFor, setPlanFor] = useState<string[] | null>(null);
  const [clearing, setClearing] = useState<VoiceTarget | null>(null);
  const [revoking, setRevoking] = useState(false);
  const failed = useRef(new Set<string>());
  const v = view.data;
  // The job card shows the backend's active job first (one started elsewhere, by another tab
  // or after ours finished, is never hidden), else the job started here, kept after it
  // finishes for its outcome and logs. Actions are blocked only while a job actually runs:
  // the backend's active job, or the job started here until its record is terminal (the job
  // card refetches it on completion). A finished job never keeps the page disabled.
  const shownJob = v?.active_job_id ?? jobId ?? null;
  const started = useQuery({ queryKey: qk.job(jobId ?? ""), queryFn: () => api.job(jobId!, 1), enabled: Boolean(jobId) });
  const startedRunning = Boolean(jobId) && !(started.data && isTerminal(started.data.status));
  const running = Boolean(v?.active_job_id) || startedRunning;
  const onStarted = (id: string) => {
    setJobId(id);
    void qc.invalidateQueries({ queryKey: qk.studio(projectId) });
  };
  // Audio that does not load is outdated or no longer intact: refresh once per URL so the page
  // shows the engine's current facts (never retried in a loop).
  const onAudioError = useCallback(
    (url: string) => {
      if (failed.current.has(url)) return;
      failed.current.add(url);
      void qc.invalidateQueries({ queryKey: qk.studio(projectId) });
    },
    [qc, projectId],
  );
  const title = project.data?.display_name ?? projectId;
  const projectHref = `/projects/${encodeURIComponent(projectId)}`;
  const archived = useProjectArchived(projectId);
  const block = archived ? ARCHIVED_REASON : v ? blockReason(v, running) : null;
  const narrateBlock = block ?? (v ? narrateBlockReason(v) : null);
  const preview = usePreview(projectId, v);
  const previewOn = Boolean(v?.n2?.preview);
  const previewBlock = v ? previewBlockReason(v, block) : null;

  return (
    <>
      <PageHeader
        title="Narration"
        badge={v ? <StatusBadge presentation={publicationPresentation(v.publication)} prefix="Narration" /> : undefined}
        subtitle="The voice, pauses and timing of the approved draft's narration, and each scene's audio, as the engine reports them."
        breadcrumbs={[
          { label: "Projects", href: "/projects" },
          { label: title, href: projectHref },
          { label: "Narration" },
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
              {view.isFetching ? "Checking…" : "Check narration"}
            </Button>
          </>
        }
      />
      {view.isLoading ? (
        <LoadingSkeleton rows={3} label="Loading narration" />
      ) : view.isError && !v ? (
        view.error instanceof ApiError && view.error.status === 404 ? (
          <EmptyState title="Project not found" action={<Button asChild><Link href="/">Back to Dashboard</Link></Button>} />
        ) : (
          <ErrorState title="The narration could not be loaded" message={(view.error as Error).message} onRetry={() => view.refetch()} />
        )
      ) : v ? (
        <div className="space-y-5">
          {view.isError ? (
            // UI-B-02: a failed re-read keeps the last state on screen (and any dialog with what
            // was typed in it), but says it is no longer verified.
            <div role="alert" className="rounded-[var(--radius-card)] border border-red-300 bg-red-50 p-4 text-sm text-danger">
              The narration could not be read again ({(view.error as Error).message}). What is shown, including the voice
              release status, is the last state read and has not been re-verified. Use Check narration to try again.
            </div>
          ) : null}
          <NarrationRecovery view={v} />
          {shownJob ? <JobCard key={shownJob} jobId={shownJob} titleByType /> : null}
          {!G1_CURRENT.has(v.gates.g1.status) ? (
            <EmptyState
              icon={Mic}
              title="Narration needs an approved draft"
              description="The engine narrates the approved draft (gate G1). Approve the draft first."
              action={
                <Button asChild variant="outline">
                  <Link href={`${projectHref}/draft`}>Open the draft</Link>
                </Button>
              }
            />
          ) : null}
          <Blockers view={v} />
          <div className="flex flex-wrap items-center gap-3">
            <Button onClick={() => setPlanFor([])} disabled={Boolean(narrateBlock)} title={narrateBlock ?? undefined}>
              <Mic aria-hidden /> Narrate…
            </Button>
            {narrateBlock ? <span className="text-sm text-muted-foreground">{narrateBlock}</span> : null}
          </div>
          <div className="grid gap-5 lg:grid-cols-2">
            <PublicationPanel view={v} />
            <TimingPanel view={v} />
          </div>
          <section className="rounded-[var(--radius-card)] border bg-surface p-4">
            <SettingsForm
              key={v.revision}
              view={v}
              projectId={projectId}
              block={block}
              preview={previewOn ? preview : null}
              previewBlock={previewBlock}
            />
          </section>
          <VoicePanel
            view={v}
            block={block}
            onClear={() => setClearing(voiceTarget(v))}
            onRevoke={() => setRevoking(true)}
          />
          <ScenesTable
            view={v}
            projectId={projectId}
            block={narrateBlock}
            onRegenerate={(sid) => setPlanFor([sid])}
            onAudioError={onAudioError}
            preview={previewOn ? preview : null}
            previewBlock={previewBlock}
          />
          {clearing ? (
            <VoiceClearanceDialog target={clearing} view={v} projectId={projectId} block={block} onClose={() => setClearing(null)} />
          ) : null}
          {revoking ? (
            <RevokeClearanceDialog view={v} projectId={projectId} block={block} onClose={() => setRevoking(false)} />
          ) : null}
          <PlanDialog view={v} projectId={projectId} sceneIds={planFor} onClose={() => setPlanFor(null)} onStarted={onStarted} />
        </div>
      ) : null}
    </>
  );
}
