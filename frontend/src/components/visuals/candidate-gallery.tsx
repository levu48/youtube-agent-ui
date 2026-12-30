"use client";

import { Check, ExternalLink, Maximize2, PencilLine, Plus, ShieldCheck, ShieldOff, Trash2 } from "lucide-react";
import { useState } from "react";

import { StatusBadge } from "@/components/status-badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { candidateImageUrl, type RightsClearance, type VisualCandidate, type VisualsView } from "@/lib/api";
import { bypassStatus, waiverStatus } from "@/lib/clearance";
import { CLEARANCE_BASIS, IMAGE_INTEGRITY, humanize, rightsPresentation } from "@/lib/status";

export function clearanceFor(view: VisualsView, id: string): RightsClearance | null {
  return view.selection?.rights_clearances?.find((c) => c.candidate_id === id) ?? null;
}

/** A candidate a human may clear: the engine's `manual_review`, never test or mock images. */
export function clearable(c: VisualCandidate): boolean {
  // Engine D-140: a text slide's rights are the author's own (never cleared or bypassed).
  return c.rights?.status === "manual_review" && !c.placeholder && Boolean(c.sha256) && c.source_type !== "slide";
}

/** Whether the engine kept this import's original, so its details can be changed. */
export function editableImport(c: VisualCandidate, view: VisualsView): boolean {
  return (
    c.source_type === "import" &&
    c.provider === "import" &&
    Boolean(c.original_sha256) &&
    Boolean(c.sha256) &&
    view.catalog_trusted
  );
}

/** Whether the engine can remove this image: one of your own imports, from a trusted
 * catalogue, with an engine that has `visuals-remove` (D-130). Whether it is still used is
 * the engine's decision. */
export function removableImport(c: VisualCandidate, view: VisualsView): boolean {
  return c.source_type === "import" && c.provider === "import" && Boolean(c.sha256) && view.catalog_trusted && Boolean(view.editing?.remove);
}

function History({ view, id }: { view: VisualsView; id: string }) {
  const entries = (view.clearance_history?.entries ?? []).filter((e) => e.candidate_id === id);
  if (!entries.length) return null;
  return (
    <>
      <dt className="text-muted-foreground">History</dt>
      <dd className="min-w-0">
        <ol className="space-y-0.5">
          {entries.map((e) => (
            <li key={e.id} className="break-words">
              {humanize(e.action)} by {e.by_reviewer} on {e.at.slice(0, 10)}
              {e.reason ? `: ${e.reason}` : ""}
            </li>
          ))}
        </ol>
      </dd>
    </>
  );
}

/** Labels that must never be missed: test data is never publishable, generated images are
 * synthetic. */
function Labels({ c }: { c: VisualCandidate }) {
  return (
    <div className="flex flex-wrap gap-1">
      {c.placeholder ? (
        <span className="rounded border border-amber-300 bg-amber-50 px-1.5 text-xs font-medium text-warning">Test image: never publishable</span>
      ) : null}
      {c.synthetic ? (
        <span className="rounded border border-amber-300 bg-amber-50 px-1.5 text-xs font-medium text-warning">
          Generated image{c.disclosure_label ? `: ${c.disclosure_label}` : ""}
        </span>
      ) : null}
      {c.source_type === "import" ? <span className="rounded border px-1.5 text-xs">Imported by you</span> : null}
      {c.source_type === "slide" ? <span className="rounded border px-1.5 text-xs">Text slide (edit and place it under Slide)</span> : null}
      {!c.selectable ? <span className="rounded border px-1.5 text-xs">Not selectable ({humanize(c.status)})</span> : null}
    </div>
  );
}

/** What the engine's report says of a waived clearance, never the recorded clearance alone. */
const WAIVER_NOTE = {
  accepted: "The engine counts the rights as attested by the reviewer without complete evidence; the tool did not verify them.",
  refused: "The engine does not accept this clearance now: see the errors in the report.",
  unreported: "The engine reports on it once the image is used as a shot.",
} as const;

const BYPASS_NOTE = {
  accepted: "The engine counts the rights as cleared, labelled NOT reviewed in its report and the credits.",
  refused: "The engine does not accept this bypass now: see the errors in the report.",
  unreported: "The engine reports on it once the image is used as a shot.",
} as const;

function WaiverBadge({ view, id }: { view: VisualsView; id: string }) {
  if (clearanceFor(view, id)?.bypass) {
    const status = bypassStatus(view, id);
    return status === "refused" ? (
      <span className="self-start rounded border border-red-200 bg-red-50 px-1.5 text-xs font-medium text-danger">Bypass not accepted by the engine</span>
    ) : (
      <span className="self-start rounded border border-amber-300 bg-amber-50 px-1.5 text-xs font-medium text-warning">Rights bypassed: NOT reviewed</span>
    );
  }
  if (!clearanceFor(view, id)?.evidence_waiver) return null;
  const status = waiverStatus(view, id);
  if (status === "refused")
    return (
      <span className="self-start rounded border border-red-200 bg-red-50 px-1.5 text-xs font-medium text-danger">
        Waived clearance not accepted by the engine
      </span>
    );
  return (
    <span className="self-start rounded border border-amber-300 bg-amber-50 px-1.5 text-xs font-medium text-warning">
      {status === "accepted" ? "Rights attested without complete evidence (waived)" : "Clearance waives the evidence"}
    </span>
  );
}

function altText(c: VisualCandidate, brief: string | undefined) {
  return `${c.title ?? c.id}${brief ? ` — candidate for: ${brief}` : ""}`;
}

function Details({ c, view }: { c: VisualCandidate; view: VisualsView }) {
  const r = c.rights ?? { status: "" };
  const integrity = view.integrity[c.id];
  const cleared = clearanceFor(view, c.id);
  const evidence = cleared?.evidence?.trim();
  const local = evidence && !/^https?:\/\//i.test(evidence);
  return (
    <dl className="grid grid-cols-[auto_1fr] gap-x-2 gap-y-0.5 text-xs">
      <dt className="text-muted-foreground">Source</dt>
      <dd className="min-w-0 break-words">
        {c.source_page_url ? (
          <a href={c.source_page_url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 underline">
            {humanize(c.source_type)} page <ExternalLink aria-hidden className="size-3" />
            <span className="sr-only">(opens in a new tab)</span>
          </a>
        ) : (
          humanize(c.source_type)
        )}
      </dd>
      <dt className="text-muted-foreground">Creator</dt>
      <dd className="min-w-0 break-words">{r.creator || "Not recorded"}</dd>
      <dt className="text-muted-foreground">Licence</dt>
      <dd className="min-w-0 break-words">
        {r.license_name ? (
          r.license_url ? (
            <a href={r.license_url} target="_blank" rel="noopener noreferrer" className="underline">
              {r.license_name}
            </a>
          ) : (
            r.license_name
          )
        ) : (
          "Not recorded"
        )}
      </dd>
      {r.credit_line ? (
        <>
          <dt className="text-muted-foreground">Credit</dt>
          <dd className="min-w-0 break-words">{r.credit_line}</dd>
        </>
      ) : null}
      {r.restrictions?.length ? (
        <>
          <dt className="text-muted-foreground">Restrictions</dt>
          <dd className="min-w-0 break-words">{r.restrictions.join("; ")}</dd>
        </>
      ) : null}
      {r.reasons?.length ? (
        <>
          <dt className="text-muted-foreground">Engine</dt>
          <dd className="min-w-0 break-words">{r.reasons.join("; ")}</dd>
        </>
      ) : null}
      {[...(c.review_reasons ?? []), ...(c.warnings ?? [])].length ? (
        <>
          <dt className="text-muted-foreground">Notes</dt>
          <dd className="min-w-0 break-words">{[...(c.review_reasons ?? []), ...(c.warnings ?? [])].join("; ")}</dd>
        </>
      ) : null}
      {integrity ? (
        <>
          <dt className="text-muted-foreground">File</dt>
          <dd className={integrity === "ok" ? "" : "font-medium text-danger"}>{IMAGE_INTEGRITY[integrity]}</dd>
        </>
      ) : null}
      {cleared ? (
        <>
          <dt className="text-muted-foreground">Clearance</dt>
          <dd className="min-w-0 break-words">
            {cleared.bypass ? "Bypassed with one click" : "Recorded"}
            {cleared.reviewer ? ` by ${cleared.reviewer}` : ""}
            {cleared.bypass ? `, with no reason, evidence or licence check. ${BYPASS_NOTE[bypassStatus(view, c.id)]}` : ""}
            {cleared.basis ? ` (${CLEARANCE_BASIS[cleared.basis] ?? humanize(cleared.basis)})` : ""}
            {cleared.bypass ? "" : "."}
            {cleared.justification ? ` ${cleared.justification}` : ""}
            {cleared.evidence_waiver ? ` Evidence waived: ${cleared.evidence_waiver} ${WAIVER_NOTE[waiverStatus(view, c.id)]}` : ""}
            {local
              ? ` Evidence ${evidence}: ${view.evidence_inputs[evidence!] ? "found" : "missing or refused"}.${cleared.evidence_sha256 ? " Its bytes are bound: if the document changes, the clearance no longer counts." : " Written by hand: the engine checks only that the document exists."}`
              : evidence
                ? ` Evidence: ${evidence} (a link, never fetched).`
                : ""}
          </dd>
        </>
      ) : null}
      <History view={view} id={c.id} />
    </dl>
  );
}

export interface GalleryEditing {
  /** Candidate IDs in the scene's unsaved shot list, in order. */
  chosen: string[];
  onToggle: (c: VisualCandidate) => void;
  onClear: (c: VisualCandidate) => void;
  onRevoke: (c: VisualCandidate) => void;
  /** Change an imported image's details; absent where the page does not offer it. */
  onEditDetails?: (c: VisualCandidate) => void;
  /** Remove an unused import (engine D-130); absent where the page does not offer it. */
  onRemove?: (c: VisualCandidate) => void;
  /** Why editing is unavailable (recovery, a job), or null. */
  block: string | null;
  /** Why the shot toggles alone are unavailable (a save of this scene is running), or null. */
  selectBlock?: string | null;
}

export function CandidateGallery({
  view,
  projectId,
  sceneId,
  brief,
  onImageError,
  editing,
}: {
  view: VisualsView;
  projectId: string;
  sceneId: string;
  brief?: string;
  onImageError: (url: string) => void;
  editing?: GalleryEditing;
}) {
  const [open, setOpen] = useState<VisualCandidate | null>(null);
  const cands = view.candidates[sceneId] ?? [];
  if (!cands.length) return <p className="text-sm text-muted-foreground">No candidates yet.</p>;
  const openUrl = open ? candidateImageUrl(projectId, open) : null;
  return (
    <>
      <ul aria-label={`Candidates for ${sceneId}`} className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {cands.map((c) => {
          const url = view.catalog_trusted ? candidateImageUrl(projectId, c) : null;
          return (
            <li key={c.id} className="flex flex-col gap-2 rounded-lg border bg-surface p-2">
              <div className="flex aspect-video items-center justify-center overflow-hidden rounded bg-surface-muted">
                {url ? (
                  // eslint-disable-next-line @next/next/no-img-element -- verified bytes from the backend, by hash
                  <img src={url} alt={altText(c, brief)} loading="lazy" className="max-h-full object-contain" onError={() => onImageError(url)} />
                ) : (
                  <span className="px-2 text-center text-xs text-slate-700">
                    {view.catalog_trusted ? "No stored image" : "Catalogue not trusted: not shown"}
                  </span>
                )}
              </div>
              <p className="line-clamp-2 text-sm font-medium break-words">{c.title ?? c.id}</p>
              <StatusBadge presentation={rightsPresentation(c.rights?.status)} prefix="Rights evidence" className="self-start" />
              <WaiverBadge view={view} id={c.id} />
              <Labels c={c} />
              <Details c={c} view={view} />
              <div className="mt-auto flex flex-wrap gap-1">
                {url ? (
                  <Button size="sm" variant="outline" onClick={() => setOpen(c)}>
                    <Maximize2 aria-hidden /> View larger<span className="sr-only">: {c.title ?? c.id}</span>
                  </Button>
                ) : null}
                {editing ? <EditActions c={c} view={view} editing={editing} /> : null}
              </div>
            </li>
          );
        })}
      </ul>
      {editing && editing.chosen.length ? (
        <p className="text-xs text-muted-foreground">
          {editing.chosen.length} shot(s) chosen for {sceneId}; save them in the shot list above.
        </p>
      ) : null}
      <Dialog open={open !== null} onOpenChange={(o) => (o ? null : setOpen(null))}>
        <DialogContent className="max-w-4xl">
          <DialogHeader>
            <DialogTitle>{open?.title ?? open?.id}</DialogTitle>
            <DialogDescription>
              {open?.width && open?.height ? `${open.width}×${open.height} pixels. ` : ""}
              The engine&apos;s stored image, verified against its recorded hash.
            </DialogDescription>
          </DialogHeader>
          {open && openUrl ? (
            <div className="space-y-3">
              {/* eslint-disable-next-line @next/next/no-img-element -- verified bytes from the backend, by hash */}
              <img src={openUrl} alt={altText(open, brief)} className="mx-auto max-h-[60vh] object-contain" onError={() => onImageError(openUrl)} />
              <Labels c={open} />
              <Details c={open} view={view} />
            </div>
          ) : null}
        </DialogContent>
      </Dialog>
    </>
  );
}

function EditActions({ c, view, editing }: { c: VisualCandidate; view: VisualsView; editing: GalleryEditing }) {
  const pos = editing.chosen.indexOf(c.id);
  // A text slide is placed from the scene's Slide section (beginning, end or whole scene).
  const usable = c.selectable && c.status === "available" && Boolean(c.sha256) && view.catalog_trusted && c.source_type !== "slide";
  const cleared = clearanceFor(view, c.id);
  const off = Boolean(editing.block);
  return (
    <>
      {usable ? (
        <Button
          size="sm"
          variant={pos >= 0 ? "default" : "outline"}
          aria-pressed={pos >= 0}
          onClick={() => editing.onToggle(c)}
          disabled={off || Boolean(editing.selectBlock)}
          title={editing.block ?? editing.selectBlock ?? undefined}
        >
          {pos >= 0 ? <Check aria-hidden /> : <Plus aria-hidden />}
          {pos >= 0 ? `Shot ${pos + 1} (remove)` : "Use as a shot"}
          <span className="sr-only">: {c.title ?? c.id}</span>
        </Button>
      ) : null}
      {clearable(c) && view.catalog_trusted ? (
        <>
          <Button size="sm" variant="outline" onClick={() => editing.onClear(c)} disabled={off}>
            <ShieldCheck aria-hidden /> {cleared ? "Record a new clearance…" : "Clear rights…"}
            <span className="sr-only">: {c.title ?? c.id}</span>
          </Button>
          {cleared ? (
            <Button size="sm" variant="outline" onClick={() => editing.onRevoke(c)} disabled={off}>
              <ShieldOff aria-hidden /> Revoke clearance…<span className="sr-only">: {c.title ?? c.id}</span>
            </Button>
          ) : null}
        </>
      ) : null}
      {editing.onEditDetails && editableImport(c, view) ? (
        <Button size="sm" variant="outline" onClick={() => editing.onEditDetails?.(c)} disabled={off} title={editing.block ?? undefined}>
          <PencilLine aria-hidden /> Edit details…<span className="sr-only">: {c.title ?? c.id}</span>
        </Button>
      ) : null}
      {editing.onRemove && removableImport(c, view) ? (
        <Button size="sm" variant="outline" onClick={() => editing.onRemove?.(c)} disabled={off} title={editing.block ?? undefined}>
          <Trash2 aria-hidden /> Remove…<span className="sr-only">: {c.title ?? c.id}</span>
        </Button>
      ) : null}
    </>
  );
}
