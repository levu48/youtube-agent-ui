"use client";

import { ShieldCheck } from "lucide-react";
import { useId, useState } from "react";
import { toast } from "sonner";

import { LineField, REVIEWER_HINT, TextField } from "@/components/research/fields";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { clearable, clearanceFor } from "@/components/visuals/candidate-gallery";
import { VisualsError } from "@/components/visuals/visuals-error";
import { useVisualsEdit } from "@/hooks/use-visuals-edit";
import { candidateImageUrl, type VisualCandidate, type VisualsOperation, type VisualsView } from "@/lib/api";
import { clearanceRefused, justificationOk, missingEvidence, waiverRefusal } from "@/lib/clearance";
import { CLEARANCE_BASIS } from "@/lib/status";

export { justificationOk };

/** The engine's limit on operations in one visuals-edit publication (MAX_OPERATIONS). */
export const MAX_OPERATIONS = 200;

const GENERATED_BASIS = "provider_terms_reviewed";

/** An image as it was when the dialog opened: a clearance is bound to these bytes and this
 * rights evidence (expected_candidate_sha256, expected_rights_fingerprint). */
export interface BulkTarget {
  candidate: VisualCandidate;
  sceneId: string;
  sha256: string;
  rights_fingerprint: string;
  /** Used as a shot in the saved selection. */
  used: boolean;
}

/** "waived": no evidence, under a reasoned waiver (engine D-132). */
export type EvidenceMode = "" | "source_page" | "one" | "waived";

const isHttps = (u: string | null | undefined) => {
  try {
    const p = new URL(u ?? "");
    return (p.protocol === "https:" || p.protocol === "http:") && p.hostname.includes(".");
  } catch {
    return false;
  }
};

/** Every image the engine would let a reviewer clear (as the gallery's "Clear rights…"), in
 * scene order, bound to the bytes and evidence shown now. */
export function bulkTargets(view: VisualsView, opts: { redoRefused?: boolean } = {}): { targets: BulkTarget[]; skipped: { candidate: VisualCandidate; reason: string }[] } {
  const used = new Set((view.selection?.scenes ?? []).flatMap((s) => s.shots.map((x) => x.candidate_id)));
  const targets: BulkTarget[] = [];
  const skipped: { candidate: VisualCandidate; reason: string }[] = [];
  if (!view.catalog_trusted) return { targets, skipped };
  for (const [sceneId, items] of Object.entries(view.candidates)) {
    for (const c of items) {
      if (!clearable(c)) continue;
      if (!c.sha256 || !c.rights_fingerprint) {
        skipped.push({ candidate: c, reason: "the engine reports no image hash or rights fingerprint for it" });
        continue;
      }
      const cl = clearanceFor(view, c.id);
      if (cl && cl.candidate_sha256 === c.sha256 && cl.rights_fingerprint === c.rights_fingerprint && !(opts.redoRefused && clearanceRefused(view, c.id))) {
        skipped.push({ candidate: c, reason: "already cleared" });
        continue;
      }
      targets.push({ candidate: c, sceneId, sha256: c.sha256, rights_fingerprint: c.rights_fingerprint, used: used.has(c.id) });
    }
  }
  return { targets, skipped };
}

/** Why a target cannot be selected with the choices made so far, or null. */
export function targetBlock(t: BulkTarget, basis: string, mode: EvidenceMode, shown: "loading" | "loaded" | "failed" | undefined): string | null {
  const generated = t.candidate.source_type === "generated";
  if (shown === "failed") return "the image could not be shown, so it cannot be cleared";
  if (shown !== "loaded") return "waiting for the image to be shown";
  if (basis && (basis === GENERATED_BASIS) !== generated)
    return generated ? "a generated image needs the basis “Generator terms reviewed”" : "this basis is for generated images only";
  if (mode === "source_page" && !isHttps(t.candidate.source_page_url)) return "no source page is recorded to use as its evidence";
  if (mode === "waived") return waiverRefusal(t.candidate);
  return null;
}

export function bulkClearanceOperations(
  targets: BulkTarget[],
  f: { reviewer: string; basis: string; justification: string; mode: EvidenceMode; evidence: string; waiver?: string },
  acknowledgement: string,
): VisualsOperation[] {
  return targets.map((t) => ({
    op: "clearance.set",
    candidate_id: t.candidate.id,
    expected_candidate_sha256: t.sha256,
    expected_rights_fingerprint: t.rights_fingerprint,
    reviewer: f.reviewer.trim(),
    basis: f.basis,
    justification: f.justification.trim(),
    // Under a waiver no evidence is sent (the engine's default is empty; it refuses a null).
    ...(f.mode === "waived"
      ? { evidence_waiver: (f.waiver ?? "").trim() }
      : { evidence: (f.mode === "source_page" ? t.candidate.source_page_url ?? "" : f.evidence).trim() }),
    acknowledgement,
  }));
}

/**
 * Record rights clearances for many images at once: one visuals-edit publication under the
 * revision the dialog opened on, all or nothing. As with one image, the reviewer clears only
 * images the browser has shown (hash-verified bytes), and each clearance is bound to those bytes
 * and that rights evidence; a change locks the dialog.
 */
export function BulkClearanceDialog({
  view,
  projectId,
  block,
  onClose,
}: {
  view: VisualsView;
  projectId: string;
  block: string | null;
  onClose: () => void;
}) {
  const id = useId();
  // A clearance the engine's report refuses still needs a new one (it blocks G3).
  const [opened] = useState(() => ({ revision: view.revision, ...bulkTargets(view, { redoRefused: true }) }));
  const edit = useVisualsEdit(projectId, opened.revision);
  const plainAck = view.editing.acknowledgement ?? "";
  const waiverAck = view.editing.waiver_acknowledgement ?? "";
  const bases = view.editing.bases ?? [];
  const [shown, setShown] = useState<Record<string, "loaded" | "failed">>({});
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [f, setF] = useState({ reviewer: "", basis: "", justification: "", mode: "" as EvidenceMode, evidence: "", waiver: "" });
  const [agreed, setAgreed] = useState(false);
  const [confirming, setConfirming] = useState(false);

  const blocks = new Map(opened.targets.map((t) => [t.candidate.id, targetBlock(t, f.basis, f.mode, shown[t.candidate.id])]));
  const selectable = opened.targets.filter((t) => !blocks.get(t.candidate.id));
  const chosen = selectable.filter((t) => selected.has(t.candidate.id));
  const waived = f.mode === "waived";
  const ack = waived ? waiverAck : plainAck;
  const operations = bulkClearanceOperations(chosen, f, ack);
  const changed = view.revision !== opened.revision ? "The visuals changed since the dialog opened (the CLI, a job or another tab). Close it and open it again." : null;
  // Everything still needed before recording, all at once (not one at a time).
  const needed = [
    !chosen.length && "select at least one image",
    operations.length > MAX_OPERATIONS && `select fewer images (that is ${operations.length} clearances; the engine records at most ${MAX_OPERATIONS} at once)`,
    !f.reviewer.trim() && "enter your name",
    !f.basis && "choose the basis",
    !justificationOk(f.justification) && "explain the decision in the justification (at least 40 characters and about six words)",
    !f.mode && "choose the evidence",
    f.mode === "one" && !f.evidence.trim() && "name the evidence: a document in the project or an https link",
    waived && !justificationOk(f.waiver) && "say why the evidence is incomplete (at least 40 characters and about six words)",
    !agreed && "tick “I make this statement”",
  ].filter((x): x is string => Boolean(x));
  const problem = needed.length ? `Still needed: ${needed.join("; ")}.` : null;
  const reason = block ?? changed ?? problem;
  const missingCount = chosen.filter((t) => missingEvidence(t.candidate).length).length;

  // The statement changes with the evidence choice, so it must be confirmed again.
  const setMode = (mode: EvidenceMode) => {
    setF({ ...f, mode });
    setAgreed(false);
  };
  const toggle = (cid: string, on: boolean) =>
    setSelected((s) => {
      const n = new Set(s);
      if (on) n.add(cid);
      else n.delete(cid);
      return n;
    });
  const submit = async () => {
    try {
      await edit.run(operations);
      toast.success(`Rights clearance recorded for ${chosen.length} image${chosen.length === 1 ? "" : "s"}`);
      onClose();
    } catch {
      setConfirming(false); /* shown below in the engine's words; the choices are kept */
    }
  };
  const byScene = new Map<string, BulkTarget[]>();
  for (const t of opened.targets) byScene.set(t.sceneId, [...(byScene.get(t.sceneId) ?? []), t]);

  return (
    <Dialog open onOpenChange={(o) => (o ? null : onClose())}>
      <DialogContent className="max-h-[90vh] max-w-3xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Clear image rights</DialogTitle>
          <DialogDescription>
            Records a rights clearance for each selected image, as &ldquo;Clear rights…&rdquo; does for one. Each is bound to the exact image
            shown here and its rights evidence, and kept in the clearance history. You can select an image only once it has been shown.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          {changed ? (
            <p role="alert" className="rounded border border-red-200 bg-red-50 p-2 text-sm text-danger">
              {changed}
            </p>
          ) : null}
          {!opened.targets.length ? (
            <p role="status" className="rounded-lg border bg-surface-muted/50 p-3 text-sm">
              No image needs a clearance
              {opened.skipped.length ? `: ${opened.skipped.length} already cleared or without the engine's image facts` : ""}.
            </p>
          ) : null}
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" variant="outline" onClick={() => setSelected(new Set(selectable.map((t) => t.candidate.id)))} disabled={!selectable.length}>
              Select all shown ({selectable.length})
            </Button>
            <Button size="sm" variant="outline" onClick={() => setSelected(new Set(selectable.filter((t) => t.used).map((t) => t.candidate.id)))}
              disabled={!selectable.some((t) => t.used)}>
              Select images used as shots ({selectable.filter((t) => t.used).length})
            </Button>
            <Button size="sm" variant="outline" onClick={() => setSelected(new Set())} disabled={!selected.size}>
              Select none
            </Button>
            <span className="text-sm text-muted-foreground" aria-live="polite">
              {chosen.length} selected
            </span>
          </div>
          {opened.targets.length ? (
            <div role="region" aria-label="Images" tabIndex={0} className="max-h-96 space-y-3 overflow-auto rounded-lg border p-2">
              {[...byScene].map(([sceneId, ts]) => (
                <section key={sceneId} aria-label={`Scene ${sceneId}`}>
                  <h3 className="text-xs font-semibold text-muted-foreground">{sceneId}</h3>
                  <ul className="divide-y">
                    {ts.map((t) => {
                      const c = t.candidate;
                      const why = blocks.get(c.id);
                      const url = candidateImageUrl(projectId, { id: c.id, sha256: t.sha256 });
                      const missing = missingEvidence(c);
                      return (
                        <li key={c.id} className="flex items-start gap-3 py-2">
                          <div className="flex h-16 w-24 shrink-0 items-center justify-center overflow-hidden rounded bg-surface-muted">
                            {url && shown[c.id] !== "failed" ? (
                              // eslint-disable-next-line @next/next/no-img-element -- verified bytes from the backend, by hash
                              <img src={url} alt={`${c.title ?? c.id}: the image being cleared`} loading="lazy" className="max-h-full object-contain"
                                onLoad={() => setShown((s) => ({ ...s, [c.id]: "loaded" }))}
                                onError={() => {
                                  setShown((s) => ({ ...s, [c.id]: "failed" }));
                                  toggle(c.id, false);
                                }} />
                            ) : null}
                          </div>
                          <label className={`flex flex-1 items-start gap-2 text-sm ${why ? "cursor-not-allowed opacity-70" : "cursor-pointer"}`}>
                            <input type="checkbox" className="mt-1" checked={!why && selected.has(c.id)} disabled={Boolean(why)}
                              onChange={(e) => toggle(c.id, e.target.checked)} aria-describedby={`${id}-${c.id}-meta`} />
                            <span className="space-y-0.5">
                              <span>{c.title ?? c.id}</span>
                              <span id={`${id}-${c.id}-meta`} className="block text-xs text-muted-foreground">
                                <code>{t.sha256.slice(0, 12)}</code> · Licence: {c.rights?.license_name || "not recorded"} · Creator:{" "}
                                {c.rights?.creator || "not recorded"} · Source: {c.source_page_url || "not recorded"}
                                {t.used ? " · used as a shot" : ""}
                                {missing.length ? ` · Missing for verified rights: ${missing.join(", ")}` : ""}
                                {why ? ` · Not selectable: ${why}` : ""}
                              </span>
                            </span>
                          </label>
                        </li>
                      );
                    })}
                  </ul>
                </section>
              ))}
            </div>
          ) : null}
          <LineField label="Reviewer" value={f.reviewer} onChange={(v) => setF({ ...f, reviewer: v })} required hint={REVIEWER_HINT} />
          <div className="space-y-1">
            <Label htmlFor={`${id}-basis`}>
              Basis<span className="text-danger"> *</span>
            </Label>
            <select id={`${id}-basis`} value={f.basis} onChange={(e) => setF({ ...f, basis: e.target.value })}
              className="w-full rounded-md border bg-surface px-2 py-1.5 text-sm" aria-describedby={`${id}-basis-hint`}>
              <option value="">Choose…</option>
              {bases.map((b) => (
                <option key={b} value={b}>
                  {CLEARANCE_BASIS[b] ?? b}
                </option>
              ))}
            </select>
            <p id={`${id}-basis-hint`} className="text-xs text-muted-foreground">
              One basis for every selected image. Generated images and other images need different bases, so clear them separately.
            </p>
          </div>
          <TextField label="Justification" value={f.justification} onChange={(v) => setF({ ...f, justification: v })} required
            hint="Why you may use these exact images. The same justification is recorded for each one." />
          <fieldset className="space-y-1.5">
            <legend className="text-sm font-medium">
              Evidence<span className="text-danger"> *</span>
            </legend>
            <label className="flex items-start gap-2 text-sm">
              <input type="radio" name={`${id}-mode`} className="mt-1" checked={f.mode === "source_page"} onChange={() => setMode("source_page")} />
              <span>Each image&apos;s own source page (its recorded source URL, never fetched)</span>
            </label>
            <label className="flex items-start gap-2 text-sm">
              <input type="radio" name={`${id}-mode`} className="mt-1" checked={f.mode === "one"} onChange={() => setMode("one")} />
              <span>One document or link for all of them</span>
            </label>
            {waiverAck ? (
              <label className="flex items-start gap-2 text-sm">
                <input type="radio" name={`${id}-mode`} className="mt-1" checked={waived} onChange={() => setMode("waived")} />
                <span>
                  Waive the evidence: I confirm the rights without complete licence details or a document. Only for images with
                  something missing; never for AI-generated images, or where a CC BY licence still lacks its credit.
                </span>
              </label>
            ) : null}
          </fieldset>
          {f.mode === "one" ? (
            <LineField label="Evidence" value={f.evidence} onChange={(v) => setF({ ...f, evidence: v })} required max={2000}
              placeholder="permissions/letter.pdf or https://…"
              hint="A document inside the project, or an https link (never fetched). A document's bytes are bound: if it changes, the clearances stop counting." />
          ) : null}
          {waived ? (
            <TextField label="Why the evidence is incomplete" value={f.waiver} onChange={(v) => setF({ ...f, waiver: v })} required
              hint="The same reason is recorded for each image and shown in the reports (at least 40 characters and about six words)." />
          ) : null}
          {waived && chosen.length ? (
            <p className="rounded border border-amber-200 bg-amber-50 p-2 text-sm text-warning">
              The engine will count the rights of {chosen.length === 1 ? "this image" : `these ${chosen.length} images`} as verified on your
              word alone, and say so in every report and in the release check (&ldquo;without complete evidence&rdquo;). The tool does not
              verify it.
            </p>
          ) : missingCount ? (
            <p className="rounded border border-amber-200 bg-amber-50 p-2 text-sm text-warning">
              {missingCount} selected image{missingCount === 1 ? " is" : "s are"} missing licence details (a licence name, licence URL,
              creator, source URL or credit line). This does not stop you recording, but the engine counts a clearance as verified
              rights only with complete evidence
              {waiverAck ? ", unless you waive the evidence with a reason (the last evidence choice)" : ""}.
            </p>
          ) : null}
          <div className="space-y-2 rounded-lg border p-3">
            <p className="text-sm font-medium">
              Statement (the engine&apos;s exact words{waived ? ", for a clearance that waives the evidence" : ""}), made for each selected image
            </p>
            <blockquote className="border-l-4 pl-3 text-sm">{ack}</blockquote>
            <div className="flex items-start gap-2">
              <input id={`${id}-ack`} type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} className="mt-1 size-4" />
              <Label htmlFor={`${id}-ack`} className="font-normal">
                I make this statement, as written above, for each image I selected.
              </Label>
            </div>
          </div>
          {confirming ? (
            <div role="alert" className="space-y-1 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
              <p className="font-medium">
                Record a rights clearance for {chosen.length} image{chosen.length === 1 ? "" : "s"}?
              </p>
              <p>
                {waived
                  ? "This is your own attestation for each image, without complete evidence: the engine records your reason and labels the rights as attested without complete evidence."
                  : "This is your own attestation for each image. The engine checks the form of the evidence, not its truth."}
              </p>
            </div>
          ) : null}
          <VisualsError error={edit.error} onReload={() => void edit.reload()} />
        </div>
        <DialogFooter>
          {reason ? (
            <p id={`${id}-reason`} role="status" className="mr-auto text-sm font-medium text-foreground">
              {reason}
            </p>
          ) : null}
          <Button variant="outline" onClick={() => (confirming ? setConfirming(false) : onClose())}>
            {confirming ? "Go back" : "Cancel"}
          </Button>
          {confirming ? (
            <Button onClick={() => void submit()} disabled={Boolean(reason) || edit.pending}>
              <ShieldCheck aria-hidden /> {edit.pending ? "Recording…" : `Record ${chosen.length} clearance${chosen.length === 1 ? "" : "s"}`}
            </Button>
          ) : (
            <Button onClick={() => setConfirming(true)} disabled={Boolean(reason)} aria-describedby={reason ? `${id}-reason` : undefined}>
              Review and record…
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
