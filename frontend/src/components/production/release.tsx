"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Clapperboard, PackageCheck, UserCheck } from "lucide-react";
import { useState } from "react";

import { StatusBadge } from "@/components/status-badge";
import { Findings, QaPanel, StagesPanel } from "@/components/production/panels";
import { VideoWithCaptions } from "@/components/production/player";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  ApiError,
  api,
  type FinalReviewHistory,
  type FinalReviewHistoryEntry,
  type ProductionFinding,
  type ProductionStudio,
  type QaReport,
  type ReviewResponse,
} from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import { g4Presentation, reviewActionPresentation, shortHash } from "@/lib/production-status";
import { qk } from "@/lib/queries";

/** The candidate's WebVTT captions, bound to its video by the engine's candidate manifest. */
export const CANDIDATE_VTT = "render/production/release/captions.vtt";
const card = "space-y-3 rounded-[var(--radius-card)] border bg-surface p-4";
const REFRESH_ON = [
  "revision_conflict", "candidate_changed", "candidate_missing", "candidate_not_current", "recovery_required",
  "engine_busy", "engine_conflict", "engine_timeout", "history_tampered", "checklist_changed",
];

/** Why the release candidate cannot be built now (null: the engine's dry run decides). */
export function releaseBlockReason(v: ProductionStudio, running: boolean): string | null {
  if (v.recovery_required) return "An interrupted publication must be recovered first.";
  if (running) return "A job is running for this project.";
  if (v.run) return "Another engine run is using this project.";
  return null;
}

/** Why the final review cannot be recorded now (null: it can). */
export function reviewBlockReason(v: ProductionStudio, running: boolean): string | null {
  const base = releaseBlockReason(v, running);
  if (base) return base;
  if (!v.review_supported)
    return "This engine cannot record the final review from the browser (it needs the engine's G4 contract, P2). Update youtube-agent.";
  if (!v.candidate) return "There is no release candidate to review yet.";
  if (v.candidate.problem) return "The engine reports the candidate manifest as not valid. Build the release candidate again.";
  if (!v.candidate.current)
    return approvalRecorded(v)
      ? "The candidate's files changed since it was built. Use Publish final package…: the engine rebuilds it and publishes it only if it is the approved candidate, else it stops for a new review."
      : "The candidate's files changed since it was built. Build the release candidate again.";
  return null;
}

/** Whether the engine's current final-review decision is an approval (of whichever candidate):
 * then any release build that reproduces the approved candidate publishes it, so every build goes
 * through Publish (decision 5), as the backend refuses a candidate build. */
export function approvalRecorded(v: ProductionStudio): boolean {
  // The decision the engine will act on: a pending one (recorded in the history, not yet written)
  // is completed by the next run first. Older backends: the review file's.
  if (v.effective_decision !== undefined) return v.effective_decision?.decision === "approve";
  return v.final_review?.review?.decision === "approve";
}

/** Whether that approval is of the current candidate manifest (Publish then rebuilds exactly it). */
export function approvesCurrent(v: ProductionStudio): boolean {
  const eff = v.effective_decision;
  const sha = eff ? eff.candidate_manifest_sha256 : v.final_review?.review?.candidate_manifest_sha256;
  return approvalRecorded(v) && Boolean(sha) && sha === v.candidate?.manifest_sha256;
}

/** Why the approved candidate cannot be published now (null: the engine's dry run decides).
 * `releaseCheck`: the engine's own release QA (`production-check --mode release`); when it reports
 * the package of the current candidate release ready with no blocker, there is nothing to publish. */
export function publishBlockReason(
  v: ProductionStudio,
  running: boolean,
  releaseCheck?: Pick<QaReport, "release_ready" | "blockers"> | null,
): string | null {
  const base = releaseBlockReason(v, running);
  if (base) return base;
  if (!approvalRecorded(v)) return "Publishing needs a recorded final-review (G4) approval.";
  const pkg = v.package;
  if (
    releaseCheck?.release_ready &&
    releaseCheck.blockers.length === 0 &&
    pkg?.mode === "release" &&
    pkg.candidate_manifest_sha256 &&
    pkg.candidate_manifest_sha256 === v.candidate?.manifest_sha256
  )
    return "The engine reports this approved candidate published and release ready in output/; there is nothing new to publish.";
  return null;
}

function Hashes({ manifest, video }: { manifest: string | null | undefined; video: string | null | undefined }) {
  const [full, setFull] = useState(false);
  return (
    <div className="space-y-1 text-sm">
      <p>
        Candidate <code>{full ? manifest : shortHash(manifest)}</code> · video <code>{full ? video : shortHash(video)}</code>{" "}
        <button type="button" className="text-xs underline underline-offset-2" onClick={() => setFull((f) => !f)} aria-pressed={full}>
          {full ? "Show short hashes" : "Show full hashes"}
        </button>
      </p>
    </div>
  );
}

/** The pending decision (recorded in the history, its review file not written), in words. */
export function pendingEntry(history: FinalReviewHistory | undefined | null): FinalReviewHistoryEntry | null {
  if (!history?.pending) return null;
  return history.entries.find((e) => e.id === history.pending) ?? null;
}

function pendingText(history: FinalReviewHistory): string {
  const e = pendingEntry(history);
  if (!e) return `Decision ${history.pending} is pending.`;
  const what = e.action === "approve" ? "An approval" : e.action === "reject" ? "A rejection" : "A decision";
  return `${what} by ${e.by_reviewer ?? "an unnamed reviewer"} (${e.id}) is pending.`;
}

/** The G4 history as the engine reports it (engine P2): every decision, newest first. */
export function ReviewHistory({ history }: { history: FinalReviewHistory | undefined }) {
  if (!history) return null;
  const entries = [...history.entries].reverse();
  return (
    <div className="space-y-2">
      <h3 className="text-sm font-semibold">Final-review history</h3>
      {!history.intact ? (
        <div role="alert" className="rounded-lg border border-red-300 bg-red-50 p-3 text-sm text-danger">
          <p>The engine reports the history as not intact, so it records no approval on it. A rejection keeps the damaged file and starts a new history.</p>
          <ul className="mt-1 list-disc pl-5">
            {history.problems.slice(0, 10).map((p, i) => (
              <li key={i} className="break-words">{p}</li>
            ))}
          </ul>
        </div>
      ) : null}
      {history.pending ? (
        <p className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
          {pendingText(history)} It is recorded in the history but its review file was not written; the engine completes it on
          its next run or review.
        </p>
      ) : null}
      {history.changed_outside_tool ? (
        <p className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
          The review file was changed outside the tool since the last recorded decision. The next decision records that change in the history.
        </p>
      ) : null}
      {history.intact && entries.length === 0 ? <p className="text-sm text-slate-700">No decision has been recorded yet.</p> : null}
      {entries.length ? (
        <ol aria-label="Final-review decisions, newest first" className="space-y-2 text-sm">
          {entries.map((e) => (
            <li key={e.id} className="rounded-lg border bg-surface-muted p-3">
              <div className="flex flex-wrap items-center gap-2">
                <StatusBadge presentation={reviewActionPresentation(e.action)} prefix={e.id} />
                <span>{e.by_reviewer ?? "—"}</span>
                <span className="text-slate-700">{formatDateTime(e.at)}</span>
                <code className="text-xs" title={e.candidate_manifest_sha256 ?? undefined}>
                  candidate {shortHash(e.candidate_manifest_sha256)}
                </code>
                {e.action === "approve" ? <span className="text-xs text-slate-700">{e.checklist_confirmed ? "checklist confirmed" : "checklist not confirmed"}</span> : null}
              </div>
              {e.comment ? <p className="mt-1 whitespace-pre-line break-words text-slate-700">{e.comment}</p> : null}
              {e.history_reset ? (
                <p className="mt-1 text-xs text-amber-900">A damaged history was archived ({e.history_reset.damaged_file ?? "file"}) and this one started.</p>
              ) : null}
            </li>
          ))}
        </ol>
      ) : null}
    </div>
  );
}

/**
 * G4: the final review of the release candidate, bound to the candidate and the production
 * revision as they were when the dialog opened. If either changes while it is open, it locks:
 * the reviewer must watch the new candidate. Approving needs every item of the engine's
 * checklist and a name; it never publishes.
 */
export function FinalReviewDialog({
  view,
  projectId,
  open,
  onClose,
  onDone,
}: {
  view: ProductionStudio;
  projectId: string;
  open: boolean;
  onClose: () => void;
  onDone: (r: ReviewResponse["result"]) => void;
}) {
  const qc = useQueryClient();
  // The binding, fixed when the dialog opens (the page remounts it on each opening).
  const [bound] = useState(() => ({
    revision: view.revision,
    candidate: view.candidate?.manifest_sha256 ?? null,
    video: view.candidate?.video?.sha256 ?? null,
    checklist: view.final_review?.checklist ?? [],
  }));
  const [checked, setChecked] = useState<boolean[]>(() => bound.checklist.map(() => false));
  const [reviewer, setReviewer] = useState("");
  const [comment, setComment] = useState("");
  const checklistChanged = JSON.stringify(view.final_review?.checklist ?? []) !== JSON.stringify(bound.checklist);
  const changed =
    view.revision !== bound.revision || (view.candidate?.manifest_sha256 ?? null) !== bound.candidate || checklistChanged;
  const save = useMutation({
    mutationFn: (decision: "approve" | "reject") =>
      api.productionReview(projectId, {
        expected_revision: bound.revision,
        expected_candidate: bound.candidate!,
        decision,
        reviewer: reviewer.trim(),
        comment: comment.trim() || null,
        confirmed_checklist: decision === "approve" ? bound.checklist : [],
        shown_checklist: decision === "approve" ? bound.checklist : null,
      }),
    onSuccess: (r) => {
      if (r.production) qc.setQueryData(qk.production(projectId), r.production);
      else void qc.invalidateQueries({ queryKey: qk.production(projectId) });
      onDone(r.result);
      onClose();
    },
    onError: (e) => {
      if (e instanceof ApiError && REFRESH_ON.includes(e.code)) {
        void qc.invalidateQueries({ queryKey: qk.production(projectId) });
      }
    },
  });
  const all = checked.length > 0 && checked.every(Boolean);
  const named = reviewer.trim().length > 0;
  const locked = changed || !bound.candidate;
  const err = save.error;
  const findings =
    err instanceof ApiError && Array.isArray((err.details as { findings?: unknown } | undefined)?.findings)
      ? ((err.details as { findings: ProductionFinding[] }).findings ?? [])
      : [];
  return (
    <Dialog open={open} onOpenChange={(o) => (!o && !save.isPending ? onClose() : undefined)}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Review the final cut (G4)</DialogTitle>
          <DialogDescription>
            Your sign-off of exactly this release candidate, after watching and listening to all of it. Approving does
            not publish: publishing is a separate step (Publish final package…).
          </DialogDescription>
        </DialogHeader>
        <Hashes manifest={bound.candidate} video={bound.video} />
        {locked ? (
          <p role="alert" className="rounded-lg border border-red-300 bg-red-50 p-3 text-sm text-danger">
            {checklistChanged
              ? "The engine's final-review checklist changed since you opened this review, so nothing can be recorded here. Close it and open the review again to confirm the current checklist."
              : "The release candidate or the production state changed since you opened this review, so nothing can be recorded here. Close it, watch the current candidate, and review it again."}
          </p>
        ) : null}
        {view.final_review?.meaning ? <p className="text-xs text-muted-foreground">{view.final_review.meaning}</p> : null}
        <fieldset className="space-y-2" disabled={locked || save.isPending}>
          <legend className="text-sm font-semibold">The engine&apos;s checklist — confirm every item to approve</legend>
          {bound.checklist.map((item, i) => (
            <label key={i} className="flex items-start gap-2 text-sm">
              <input
                type="checkbox"
                className="mt-0.5 size-4 shrink-0"
                checked={checked[i] ?? false}
                onChange={(e) => setChecked((c) => c.map((v, j) => (j === i ? e.target.checked : v)))}
              />
              <span className="break-words">{item}</span>
            </label>
          ))}
        </fieldset>
        <div className="grid gap-3">
          <label className="grid gap-1 text-sm">
            <span className="font-medium">Your name (the person who watched the whole candidate)</span>
            <input
              className="rounded-md border px-3 py-2"
              value={reviewer}
              onChange={(e) => setReviewer(e.target.value)}
              maxLength={200}
              autoComplete="name"
              required
              disabled={locked || save.isPending}
            />
          </label>
          <label className="grid gap-1 text-sm">
            <span className="font-medium">Comment (optional; say why when rejecting)</span>
            <textarea
              className="min-h-20 rounded-md border px-3 py-2"
              value={comment}
              onChange={(e) => setComment(e.target.value)}
              maxLength={4000}
              disabled={locked || save.isPending}
            />
          </label>
        </div>
        {err ? (
          <div role="alert" className="space-y-2 rounded-lg border border-red-300 bg-red-50 p-3 text-sm text-danger">
            <p>
              {err instanceof ApiError && err.code === "engine_timeout"
                ? "The engine did not answer in time, so whether your decision was recorded is unknown. The studio reads the engine's state again: check the final-review history before trying again."
                : (err as Error).message}
            </p>
          </div>
        ) : null}
        <Findings items={findings} label="The engine's release checks" />
        <DialogFooter className="gap-2">
          <Button variant="outline" onClick={onClose} disabled={save.isPending}>
            Cancel
          </Button>
          <Button variant="outline" onClick={() => save.mutate("reject")} disabled={locked || !named || save.isPending}>
            Reject
          </Button>
          <Button onClick={() => save.mutate("approve")} disabled={locked || !named || !all || save.isPending}>
            <UserCheck aria-hidden /> {save.isPending ? "Recording…" : "Approve"}
          </Button>
        </DialogFooter>
        {!all || !named ? (
          <p className="text-xs text-muted-foreground">
            {!named ? "Enter your name. " : ""}
            {!all ? "Approving needs every checklist item confirmed." : ""}
          </p>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

/**
 * The release: the engine's G4 status, the release candidate (built when G1–G3 and the voice
 * allow it), its video and captions bound by the candidate manifest, the final review (G4)
 * and its history, publishing the approved candidate, the release stages and QA report.
 */
export function ReleaseSection({
  view,
  projectId,
  running,
  onBuild,
  onReview,
  onError,
  recorded,
}: {
  view: ProductionStudio;
  projectId: string;
  running: boolean;
  onBuild: (kind: "candidate" | "publish") => void;
  onReview: () => void;
  onError: (url: string) => void;
  recorded: ReviewResponse["result"] | null;
}) {
  const fr = view.final_review;
  const cand = view.candidate;
  const buildBlock = releaseBlockReason(view, running);
  const reviewBlock = reviewBlockReason(view, running);
  // The engine's own release QA (shared with the QA panel's query), read once a release package exists.
  const releaseCheck = useQuery({
    queryKey: [...qk.production(projectId), "check", "release", view.revision],
    queryFn: () => api.productionCheck(projectId, "release"),
    retry: false,
    enabled: view.package?.mode === "release",
  });
  const publishBlock = publishBlockReason(view, running, releaseCheck.data);
  const video = cand?.video?.intact ? cand.video : null;
  const vttRec = cand?.files?.[CANDIDATE_VTT] ?? null;
  const vtt = vttRec?.intact ? vttRec : null;
  const review = fr?.review ?? null;
  const pending = pendingEntry(fr?.history);
  return (
    <section aria-labelledby="p-release-h" className="space-y-5">
      <div className={card}>
        <h2 id="p-release-h" className="text-base font-semibold">
          Release
        </h2>
        <p className="text-sm text-muted-foreground">
          The engine builds the release candidate only when the draft (G1), research (G2), images (G3) and the voice
          clearance allow it, and says what is missing. The final review (G4) is a named person&apos;s sign-off of that
          exact video. Approving does not publish; publishing is a separate step.
        </p>
        <p className="flex flex-wrap items-center gap-2 text-sm">
          <span>Final review (G4):</span>
          <StatusBadge presentation={g4Presentation(fr?.status)} prefix="G4" />
        </p>
        {recorded ? (
          <p role="status" className="rounded-lg border bg-surface-muted p-3 text-sm">
            Recorded: {recorded.decision === "approve" ? "approved" : "rejected"} by {recorded.reviewer}
            {recorded.history_entry.id ? ` (${recorded.history_entry.id})` : ""}.
            {recorded.decision === "approve" ? " Nothing has been published; use Publish final package… when you are ready." : ""}
            {recorded.observed_external_change ? " The engine also recorded that the review file had been changed outside the tool." : ""}
            {recorded.history_reset ? ` A damaged history was archived (${recorded.history_reset.damaged_file ?? "file"}) and a new one started.` : ""}
          </p>
        ) : null}
        {fr?.status === "final_review_rejected" && review && cand && review.candidate_manifest_sha256 !== cand.manifest_sha256 ? (
          <p className="rounded-lg border bg-surface-muted p-3 text-sm">
            The rejection was for an earlier candidate ({shortHash(review.candidate_manifest_sha256)}). The engine holds every
            candidate while the current decision is a rejection; this candidate ({shortHash(cand.manifest_sha256)}) has not been
            reviewed yet. Watch it and record a review.
          </p>
        ) : null}
        <Findings items={fr?.status === "candidate_missing" ? [] : (fr?.findings ?? [])} label="What G4 needs" />
        <div className="flex flex-wrap items-center gap-3">
          <Button onClick={() => onBuild("candidate")} disabled={Boolean(buildBlock)} title={buildBlock ?? undefined}>
            <Clapperboard aria-hidden /> Build release candidate…
          </Button>
          <Button variant="outline" onClick={onReview} disabled={Boolean(reviewBlock)} title={reviewBlock ?? undefined}>
            <UserCheck aria-hidden /> Review the final cut…
          </Button>
          <Button variant="outline" onClick={() => onBuild("publish")} disabled={Boolean(publishBlock)} title={publishBlock ?? undefined}>
            <PackageCheck aria-hidden /> Publish final package…
          </Button>
        </div>
        {buildBlock ? (
          <p className="text-sm text-muted-foreground">{buildBlock}</p>
        ) : (
          <ul className="space-y-1 text-sm text-muted-foreground">
            {reviewBlock && cand ? <li>Review: {reviewBlock}</li> : null}
            {publishBlock ? <li>Publish: {publishBlock}</li> : null}
          </ul>
        )}
      </div>
      <div className="grid grid-cols-[minmax(0,1fr)] gap-5 xl:grid-cols-2">
        <section aria-labelledby="p-candidate-h" className={card}>
          <h2 id="p-candidate-h" className="text-base font-semibold">
            Release candidate
          </h2>
          {!cand ? (
            <p className="text-sm text-muted-foreground">No release candidate has been built yet.</p>
          ) : cand.problem ? (
            <p className="text-sm text-danger">The engine reports the candidate manifest as not valid: {cand.problem}</p>
          ) : (
            <>
              <Hashes manifest={cand.manifest_sha256} video={cand.video?.sha256} />
              {!cand.current ? (
                <p className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
                  {approvalRecorded(view)
                    ? "The engine reports that files of this candidate changed after it was built, so it cannot be reviewed. A final-review approval is recorded: use Publish final package…, which rebuilds it and publishes only the approved candidate (otherwise it stops for a new review)."
                    : "The engine reports that files of this candidate changed after it was built. It cannot be reviewed or published; build the release candidate again."}
                </p>
              ) : null}
              {!video ? (
                <p className="text-sm text-danger">The engine reports the candidate video as missing or changed; it is not played.</p>
              ) : (
                <VideoWithCaptions
                  projectId={projectId}
                  mode="release"
                  video={video}
                  vtt={vtt}
                  label="Release candidate video player"
                  transcriptLabel="Release candidate transcript"
                  lang={view.language ?? "vi"}
                  onError={onError}
                />
              )}
              {video && !vtt ? <p className="text-sm text-danger">The candidate&apos;s captions file is missing or changed; no captions are shown.</p> : null}
            </>
          )}
          {pending && (pending.action === "approve" || pending.action === "reject") ? (
            <div className="space-y-1 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
              <p className="flex flex-wrap items-center gap-2">
                <span>Current decision (pending):</span>
                <StatusBadge presentation={reviewActionPresentation(pending.action)} prefix="Decision" />
                <span>
                  by {pending.by_reviewer}, {formatDateTime(pending.at)} ({pending.id})
                </span>
              </p>
              <p className="text-xs">
                Recorded in the history; its review file was not written. The engine completes it on its next run or review,
                and acts on it. For candidate{" "}
                <code title={pending.candidate_manifest_sha256 ?? undefined}>{shortHash(pending.candidate_manifest_sha256)}</code>
                {cand && pending.candidate_manifest_sha256 !== cand.manifest_sha256 ? " — not the current candidate" : ""}
              </p>
            </div>
          ) : null}
          {review ? (
            <div className="space-y-1 rounded-lg border bg-surface-muted p-3 text-sm">
              <p className="flex flex-wrap items-center gap-2">
                <span>{pending ? "Review file (not the current decision):" : "Current decision:"}</span>
                <StatusBadge presentation={reviewActionPresentation(review.decision)} prefix="Decision" />
                <span>
                  by {review.reviewer}, {formatDateTime(review.reviewed_at)}
                </span>
              </p>
              <p className="text-xs text-slate-700">
                For candidate <code title={review.candidate_manifest_sha256}>{shortHash(review.candidate_manifest_sha256)}</code>
                {cand && review.candidate_manifest_sha256 !== cand.manifest_sha256 ? " — not the current candidate" : ""}
              </p>
              {review.comment ? <p className="whitespace-pre-line break-words">{review.comment}</p> : null}
            </div>
          ) : null}
          <ReviewHistory history={fr?.history} />
        </section>
        <StagesPanel stages={view.modes.release?.stages ?? []} mode="release" />
      </div>
      {cand || view.package?.mode === "release" ? <QaPanel projectId={projectId} revision={view.revision} mode="release" /> : null}
    </section>
  );
}
