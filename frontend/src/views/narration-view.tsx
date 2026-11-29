"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Mic, RefreshCw } from "lucide-react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useCallback, useRef, useState } from "react";

import { JobCard } from "@/components/job-card";
import {
  Blockers,
  NarrationRecovery,
  PublicationPanel,
  ScenesTable,
  TimingPanel,
  VoicePanel,
} from "@/components/narration/panels";
import { PlanDialog } from "@/components/narration/plan-dialog";
import { SettingsForm } from "@/components/narration/settings-form";
import { PageHeader } from "@/components/page-header";
import { StatusBadge } from "@/components/status-badge";
import { EmptyState, ErrorState, LoadingSkeleton } from "@/components/states";
import { Button } from "@/components/ui/button";
import { ApiError, api, type NarrationStudio } from "@/lib/api";
import { publicationPresentation } from "@/lib/narration-status";
import { qk } from "@/lib/queries";

const G1_CURRENT = new Set(["approved", "stale_after_apply"]);

/** Why no narration action is offered now (null: actions allowed). */
function blockReason(v: NarrationStudio, activeJob: string | null): string | null {
  if (v.recovery_required) return "An interrupted publication must be recovered first.";
  if (activeJob) return "A job is running for this project.";
  return null;
}

export function NarrationView() {
  const { projectId } = useParams<{ projectId: string }>();
  const qc = useQueryClient();
  const project = useQuery({ queryKey: qk.project(projectId), queryFn: () => api.project(projectId) });
  const view = useQuery({ queryKey: qk.studio(projectId), queryFn: () => api.narrationStudio(projectId) });
  const [jobId, setJobId] = useState<string | null>(null);
  const [planFor, setPlanFor] = useState<string[] | null>(null);
  const failed = useRef(new Set<string>());
  const v = view.data;
  const activeJob = jobId ?? v?.active_job_id ?? null;
  const started = (id: string) => {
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
  const block = v ? blockReason(v, activeJob) : null;
  const narrateBlock = block ?? (v && !v.narratable ? "The engine reports why it cannot narrate now (see above)." : null);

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
      ) : view.isError ? (
        view.error instanceof ApiError && view.error.status === 404 ? (
          <EmptyState title="Project not found" action={<Button asChild><Link href="/">Back to Dashboard</Link></Button>} />
        ) : (
          <ErrorState title="The narration could not be loaded" message={(view.error as Error).message} onRetry={() => view.refetch()} />
        )
      ) : v ? (
        <div className="space-y-5">
          <NarrationRecovery view={v} />
          {activeJob ? (
            <JobCard jobId={activeJob} title="Narration job" />
          ) : null}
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
            <SettingsForm key={v.revision} view={v} projectId={projectId} block={block} />
          </section>
          <VoicePanel view={v} />
          <ScenesTable
            view={v}
            projectId={projectId}
            block={narrateBlock}
            onRegenerate={(sid) => setPlanFor([sid])}
            onAudioError={onAudioError}
          />
          <PlanDialog view={v} projectId={projectId} sceneIds={planFor} onClose={() => setPlanFor(null)} onStarted={started} />
        </div>
      ) : null}
    </>
  );
}
