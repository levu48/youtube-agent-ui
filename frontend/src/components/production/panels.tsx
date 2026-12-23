"use client";

import { useQuery } from "@tanstack/react-query";
import { AlertOctagon, AlertTriangle, CheckCircle2, Lock } from "lucide-react";
import Link from "next/link";

import { StatusBadge } from "@/components/status-badge";
import { api, type ProductionFinding, type ProductionStage, type ProductionStudio } from "@/lib/api";
import { formatBytes, formatDateTime } from "@/lib/format";
import {
  GATE_LINKS,
  SEVERITY,
  findingTitle,
  gateStatePresentation,
  outcomePresentation,
  productionStagePresentation,
  secs,
  shortHash,
  stageLabel,
} from "@/lib/production-status";
import { qk } from "@/lib/queries";

const card = "space-y-3 rounded-[var(--radius-card)] border bg-surface p-4";
const th = "px-3 py-2";

/** A pending engine publication: nothing shown is certified, and no build is offered. */
/**
 * Whether to say a stage's output file changed: only when it recorded outputs (the engine
 * reports a stage with none, e.g. one that failed on its first run, as not intact) and it is
 * not `stale` (the engine's `why` already says so there).
 */
function changedOutputs(s: ProductionStage): boolean {
  return s.outputs_intact === false && s.status !== "stale" && Object.keys(s.outputs ?? {}).length > 0;
}

export function ProductionRecovery({ view }: { view: ProductionStudio }) {
  if (!view.recovery_required) return null;
  return (
    <section
      role="alert"
      aria-labelledby="p-recovery-h"
      className="space-y-2 rounded-[var(--radius-card)] border border-red-300 bg-red-50 p-4 text-sm text-danger"
    >
      <h2 id="p-recovery-h" className="flex items-center gap-2 text-base font-semibold">
        <AlertOctagon aria-hidden className="size-5" /> An interrupted publication must be recovered first
      </h2>
      <p className="text-red-900">
        An engine write of this project was interrupted. Until it is recovered, nothing shown here is certified, and
        every build is disabled. Recover it in the CLI (<code>ytagent resume --project-root &lt;project&gt;</code>,
        without <code>--expect-revision</code>), then check the production state again.
      </p>
    </section>
  );
}

/** Another engine command holds the project's production lease (from the CLI or elsewhere). */
export function RunBanner({ view, ours }: { view: ProductionStudio; ours: boolean }) {
  if (!view.run || ours) return null;
  return (
    <section
      aria-labelledby="p-run-h"
      className="space-y-1 rounded-[var(--radius-card)] border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900"
    >
      <h2 id="p-run-h" className="flex items-center gap-2 text-base font-semibold">
        <Lock aria-hidden className="size-5" /> Another engine run is using this project
      </h2>
      <p>
        The engine reports <code>{view.run.command ?? "a command"}</code> running
        {view.run.started_at ? ` since ${formatDateTime(view.run.started_at)}` : ""}. Builds are disabled until it
        finishes; check the production state again then.
      </p>
    </section>
  );
}

/** The engine's last recorded failure ("narration: interrupted"), as it words it. */
export function LastFailure({ view }: { view: ProductionStudio }) {
  if (!view.last_failure) return null;
  return (
    <p className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
      The last build ended with <strong>{view.last_failure}</strong>. The next build continues from there, reusing
      every stage that is still current.
    </p>
  );
}

export function GatesPanel({ view, projectHref }: { view: ProductionStudio; projectHref: string }) {
  // G1–G3 and the voice as the engine reports them for the preview; G4 is a release gate, so
  // its state is the release map's (the preview map says "not applicable (preview)").
  const release = view.modes.release?.gates ?? {};
  const gates = { ...view.modes.preview.gates, ...("G4 final cut" in release ? { "G4 final cut": release["G4 final cut"] } : {}) };
  return (
    <section aria-labelledby="p-gates-h" className={card}>
      <h2 id="p-gates-h" className="text-base font-semibold">
        Gates
      </h2>
      <p className="text-sm text-muted-foreground">
        As the engine reports them. A preview needs only the approved draft (G1); a release needs every gate.
      </p>
      <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
        {Object.entries(gates).map(([name, state]) => {
          const link = GATE_LINKS[name];
          return (
            <li key={name} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-surface-muted p-3">
              <span className="text-sm font-medium">
                {name === "G4 final cut" ? (
                  <a className="underline underline-offset-2" href="#p-release-h">
                    {name}
                  </a>
                ) : link ? (
                  <Link className="underline underline-offset-2" href={`${projectHref}/${link}`}>
                    {name}
                  </Link>
                ) : (
                  name
                )}
              </span>
              <StatusBadge presentation={gateStatePresentation(name, state)} prefix={name} />
            </li>
          );
        })}
      </ul>
    </section>
  );
}

export function StagesPanel({ stages, mode = "preview" }: { stages: ProductionStage[]; mode?: "preview" | "release" }) {
  const noun = mode === "preview" ? "Preview" : "Release";
  return (
    <section aria-labelledby={`p-stages-${mode}-h`} className={card}>
      <h2 id={`p-stages-${mode}-h`} className="text-base font-semibold">
        {noun} stages
      </h2>
      {stages.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          {mode === "preview" ? "No preview has been built yet." : "No release build has run yet."}
        </p>
      ) : (
        <div role="region" aria-label={`${noun} stages table`} tabIndex={0} className="overflow-x-auto rounded-lg border">
          <table className="w-full text-left text-sm">
            <caption className="sr-only">Each {mode} stage with its status as the engine reports it</caption>
            <thead className="bg-surface-muted text-xs text-slate-700">
              <tr>
                <th scope="col" className={th}>Stage</th>
                <th scope="col" className={th}>Status</th>
                <th scope="col" className={th}>Detail</th>
                <th scope="col" className={th}>Finished</th>
              </tr>
            </thead>
            <tbody>
              {stages.map((s) => (
                <tr key={s.stage} className="border-t align-top">
                  <th scope="row" className={`${th} font-medium`}>{stageLabel(s.stage)}</th>
                  <td className={th}>
                    <StatusBadge presentation={productionStagePresentation(s.status)} prefix={stageLabel(s.stage)} />
                  </td>
                  <td className={`${th} break-words text-muted-foreground`}>
                    {[s.why, s.error_code ? `error: ${s.error_code}` : null, changedOutputs(s) ? "an output file was changed or removed" : null]
                      .filter(Boolean)
                      .join("; ") || "—"}
                  </td>
                  <td className={`${th} whitespace-nowrap text-muted-foreground`}>{formatDateTime(s.finished_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function Findings({ items, label }: { items: ProductionFinding[]; label: string }) {
  if (!items.length) return null;
  return (
    <div className="space-y-2">
      <h3 className="text-sm font-semibold">{label}</h3>
      <ul className="space-y-2 text-sm">
        {items.map((f, i) => (
          <li key={`${f.code}-${i}`} className="rounded-lg border bg-surface-muted p-3">
            <div className="flex flex-wrap items-center gap-2">
              <StatusBadge presentation={SEVERITY[f.severity] ?? SEVERITY.info} prefix="Severity" />
              <span className="font-medium">{findingTitle(f.code)}</span>
              {f.stage ? <span className="text-xs text-slate-700">({stageLabel(f.stage)})</span> : null}
            </div>
            <p className="mt-1 break-words text-slate-700">{f.detail}</p>
            {f.next_action ? (
              <p className="mt-1 break-words text-xs text-slate-700">
                Next: <code>{f.next_action}</code>
              </p>
            ) : null}
          </li>
        ))}
      </ul>
    </div>
  );
}

export { Findings };

/** `production-check --mode M`: the engine's QA report for the preview or the release. */
export function QaPanel({
  projectId,
  revision,
  mode = "preview",
}: {
  projectId: string;
  revision: string;
  mode?: "preview" | "release";
}) {
  const qa = useQuery({
    queryKey: [...qk.production(projectId), "check", mode, revision],
    queryFn: () => api.productionCheck(projectId, mode),
    retry: false,
  });
  const r = qa.data;
  return (
    <section aria-labelledby={`p-qa-${mode}-h`} className={card}>
      <h2 id={`p-qa-${mode}-h`} className="text-base font-semibold">
        {mode === "preview" ? "Preview" : "Release"} QA report
      </h2>
      {qa.isLoading ? <p className="text-sm text-muted-foreground">Asking the engine…</p> : null}
      {qa.isError ? (
        <p role="alert" className="text-sm text-danger">
          The QA report could not be read: {(qa.error as Error).message}
        </p>
      ) : null}
      {r ? (
        <div className="space-y-3">
          <dl className="grid gap-x-4 gap-y-1 text-sm sm:grid-cols-[max-content_1fr]">
            <dt className="text-muted-foreground">Technical checks</dt>
            <dd>
              <StatusBadge
                presentation={
                  r.technical_pass
                    ? { label: "Passed", tone: "success", icon: CheckCircle2 }
                    : { label: "Not passed", tone: "warning", icon: AlertTriangle }
                }
                prefix="Technical checks"
              />
            </dd>
            <dt className="text-muted-foreground">Release ready</dt>
            <dd>
              {mode === "preview" ? (
                r.release_ready ? "Yes" : "No (a preview is never released)"
              ) : (
                <StatusBadge
                  presentation={
                    r.release_ready
                      ? { label: "Release ready", tone: "success", icon: CheckCircle2 }
                      : { label: "Not release ready", tone: "warning", icon: AlertTriangle }
                  }
                  prefix="Release"
                />
              )}
            </dd>
            <dt className="text-muted-foreground">Duration</dt>
            <dd>
              {secs(r.measured_duration_seconds)} measured; target {secs(r.target_duration_seconds)}
              {r.duration?.acceptable_range_seconds
                ? ` (accepted ${r.duration.acceptable_range_seconds[0]}–${r.duration.acceptable_range_seconds[1]} s)`
                : ""}
            </dd>
            <dt className="text-muted-foreground">Caption timing</dt>
            <dd>{r.caption_timing_method ? r.caption_timing_method.replace(/_/g, " ") : "—"}</dd>
          </dl>
          <Findings items={r.blockers} label="Blockers" />
          <Findings items={r.warnings} label="Warnings" />
          <Findings items={r.info} label="Information" />
          {r.note ? <p className="text-xs text-muted-foreground">{r.note}</p> : null}
        </div>
      ) : null}
    </section>
  );
}

export function PackagePanel({ view }: { view: ProductionStudio }) {
  const pkg = view.package;
  return (
    <section aria-labelledby="p-pkg-h" className={card}>
      <h2 id="p-pkg-h" className="text-base font-semibold">
        Package (output/)
      </h2>
      {view.package_problem ? <p className="text-sm text-danger">{view.package_problem}</p> : null}
      {!pkg ? (
        <p className="text-sm text-muted-foreground">No package has been built.</p>
      ) : (
        <div className="space-y-2 text-sm">
          <p>
            A <strong>{pkg.mode}</strong> package, built {formatDateTime(pkg.built_at)}
            {pkg.notice ? <> — {pkg.notice}</> : null}. {pkg.intact ? "Every file is intact." : "Some files were changed or removed."}
          </p>
          {pkg.qa ? (
            <p className="flex flex-wrap items-center gap-2">
              <StatusBadge
                presentation={
                  pkg.qa.release_ready
                    ? { label: "Release ready", tone: "success", icon: CheckCircle2 }
                    : { label: "Not release ready", tone: "neutral", icon: AlertTriangle }
                }
                prefix="Package"
              />
              <span className="text-muted-foreground">
                as the engine recorded it when it published this package
                {pkg.mode === "release" && pkg.final_reviewer ? `; final review by ${pkg.final_reviewer}` : ""}
                {pkg.candidate_manifest_sha256 ? `; candidate ${shortHash(pkg.candidate_manifest_sha256)}` : ""}.
              </span>
            </p>
          ) : null}
          <div role="region" aria-label="Package files" tabIndex={0} className="overflow-x-auto rounded-lg border">
            <table className="w-full text-left text-sm">
              <caption className="sr-only">The package&apos;s files with their size and SHA-256</caption>
              <thead className="bg-surface-muted text-xs text-slate-700">
                <tr>
                  <th scope="col" className={th}>File</th>
                  <th scope="col" className={th}>Size</th>
                  <th scope="col" className={th}>SHA-256</th>
                  <th scope="col" className={th}>Intact</th>
                </tr>
              </thead>
              <tbody>
                {Object.entries(pkg.outputs).map(([path, f]) => (
                  <tr key={path} className="border-t">
                    <th scope="row" className={`${th} font-mono text-xs font-normal`}>{path}</th>
                    <td className={th}>{formatBytes(f?.size)}</td>
                    <td className={`${th} font-mono text-xs`} title={f?.sha256 ?? undefined}>{shortHash(f?.sha256)}</td>
                    <td className={th}>{f?.intact ? "Yes" : "No"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </section>
  );
}

/** `production-metrics`: the engine's recorded runs. A network request or paid call is an error. */
export function MetricsPanel({ projectId, revision }: { projectId: string; revision: string }) {
  const m = useQuery({
    queryKey: [...qk.production(projectId), "metrics", revision],
    queryFn: () => api.productionMetrics(projectId),
    retry: false,
  });
  const latest = m.data?.latest;
  const prov = latest?.providers;
  const spent = prov && (prov.network_requests > 0 || prov.paid_calls > 0);
  return (
    <section aria-labelledby="p-metrics-h" className={card}>
      <h2 id="p-metrics-h" className="text-base font-semibold">
        Run metrics
      </h2>
      {m.isError ? (
        <p role="alert" className="text-sm text-danger">
          The metrics could not be read: {(m.error as Error).message}
        </p>
      ) : null}
      {m.data && !latest ? <p className="text-sm text-muted-foreground">No run has been recorded yet.</p> : null}
      {latest ? (
        <div className="space-y-3 text-sm">
          <div className="flex flex-wrap items-center gap-2">
            <span>Last run</span>
            <code className="text-xs">{latest.run_id}</code>
            <StatusBadge presentation={outcomePresentation(latest.outcome)} prefix="Outcome" />
            <span className="text-muted-foreground">{secs(latest.wall_seconds)} wall time</span>
          </div>
          {spent ? (
            <p role="alert" className="rounded-lg border border-red-300 bg-red-50 p-3 text-danger">
              This run made {prov!.network_requests} network request(s) and {prov!.paid_calls} paid call(s). A build from
              this app should make none.
            </p>
          ) : null}
          <dl className="grid gap-x-4 gap-y-1 sm:grid-cols-[max-content_1fr]">
            <dt className="text-muted-foreground">Scenes</dt>
            <dd>
              {latest.scenes ? `${latest.scenes.rendered} rendered, ${latest.scenes.render_cache_hits} from cache` : "—"}
            </dd>
            <dt className="text-muted-foreground">Narration</dt>
            <dd>{latest.tts ? `${latest.tts.synthesized} synthesised, ${latest.tts.cache_hits} from cache` : "—"}</dd>
            <dt className="text-muted-foreground">Network and cost</dt>
            <dd>
              {prov
                ? `${prov.network_requests} network request(s), ${prov.paid_calls} paid call(s), estimated cost ${
                    typeof prov.estimated_usd === "number" ? `$${prov.estimated_usd.toFixed(2)}` : "unknown"
                  }`
                : "—"}
            </dd>
          </dl>
          <div role="region" aria-label="Last run stages" tabIndex={0} className="overflow-x-auto rounded-lg border">
            <table className="w-full text-left text-sm">
              <caption className="sr-only">Wall time per stage in the last run</caption>
              <thead className="bg-surface-muted text-xs text-slate-700">
                <tr>
                  <th scope="col" className={th}>Stage</th>
                  <th scope="col" className={th}>Status</th>
                  <th scope="col" className={th}>Wall time</th>
                  <th scope="col" className={th}>Reused</th>
                </tr>
              </thead>
              <tbody>
                {latest.stages.map((s) => (
                  <tr key={s.name} className="border-t">
                    <th scope="row" className={`${th} font-medium`}>{stageLabel(s.name)}</th>
                    <td className={th}>{s.status.replace(/_/g, " ")}</td>
                    <td className={th}>{secs(s.wall_seconds)}</td>
                    <td className={th}>{s.reused ? "Yes" : "No"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {m.data && m.data.history.length > 1 ? (
            <details>
              <summary className="cursor-pointer">Earlier runs ({m.data.history.length})</summary>
              <ul className="mt-2 space-y-1">
                {m.data.history.map((h) => (
                  <li key={h.run_id} className="flex flex-wrap gap-2">
                    <code className="text-xs">{h.run_id}</code>
                    <span>{h.mode}</span>
                    <span>{outcomePresentation(h.outcome).label}</span>
                    <span className="text-muted-foreground">{secs(h.wall_seconds)}</span>
                  </li>
                ))}
              </ul>
            </details>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
