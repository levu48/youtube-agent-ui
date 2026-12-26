"use client";

import { useId, useState } from "react";
import { toast } from "sonner";

import { EditError } from "@/components/research/edit-error";
import { LineField, MIN, REVIEWER_HINT, TextField } from "@/components/research/fields";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useResearchEdit } from "@/hooks/use-research-edit";
import type { EditOperation, PlanClaim, ResearchClaim } from "@/lib/api";
import { claimPresentation, humanize } from "@/lib/status";

/** The engine's limit on operations in one research-edit publication (MAX_OPERATIONS). */
export const MAX_OPERATIONS = 200;

/** Kinds the engine accepts for an editorial_nonfactual decision (research checks.py). */
const EDITORIAL_KINDS = new Set(["editorial", "interpretation"]);

/** The engine refuses an editorial_nonfactual decision on a span containing digits or quotation
 * marks (`editorial_hides_fact`, research checks.py: `\d|“|"|«` over the anchors' excerpts).
 * Shown before anything is recorded; research-check still decides. */
const FACT_MARKERS = /\p{Nd}|“|"|«/u;

export type Eligibility = { ok: true } | { ok: false; reason: string };

export function editorialEligibility(c: ResearchClaim, plan: PlanClaim | undefined): Eligibility {
  if (c.status === "editorial_nonfactual" && !(c.review_outdated ?? []).length)
    return { ok: false, reason: "already recorded as editorial" };
  const text = (plan?.anchors ?? []).map((a) => a.excerpt).join(" ");
  if (FACT_MARKERS.test(text))
    return { ok: false, reason: "its narration contains numbers or quotation marks, which the engine never accepts as editorial; split the claim first" };
  return { ok: true };
}

/** Why nothing can be selected, counted by reason ("29 already recorded as editorial"). */
function notSelectable(es: Eligibility[]): string {
  const by = new Map<string, number>();
  for (const e of es) if (!e.ok) by.set(e.reason, (by.get(e.reason) ?? 0) + 1);
  const short = (r: string) => (r.startsWith("its narration") ? "contain numbers or quotation marks" : r);
  return [...by].map(([r, n]) => `${n} ${short(r)}`).join("; ") || "there are no claims";
}

/** The operations, in order: the kind change (if needed) before the decision, so the decision is
 * made on the changed claim. */
export function bulkEditorialOperations(claims: ResearchClaim[], reviewer: string, rationale: string): EditOperation[] {
  return claims.flatMap((c): EditOperation[] => [
    ...(EDITORIAL_KINDS.has(c.kind) ? [] : [{ op: "claims.update", id: c.id, kind: "editorial" }]),
    { op: "reviews.set", claim_id: c.id, status: "editorial_nonfactual", reviewer: reviewer.trim(), rationale },
  ]);
}

/**
 * Mark many claims as editorial at once: one research-edit publication under the loaded
 * revision, all or nothing. Each selected claim gets the kind "editorial" (unless it is already
 * editorial or interpretation) and an "editorial / nonfactual" decision by the named reviewer,
 * with one rationale. It is the same record as deciding each claim by hand; earlier decisions
 * move to the history.
 */
export function BulkEditorialDialog({
  open,
  onOpenChange,
  projectId,
  revision,
  claims,
  plan,
  lang,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  projectId: string;
  revision: string | null;
  claims: ResearchClaim[];
  plan: PlanClaim[];
  lang?: string;
}) {
  const edit = useResearchEdit(projectId, revision);
  const id = useId();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [reviewer, setReviewer] = useState("");
  const [rationale, setRationale] = useState("");
  const [confirming, setConfirming] = useState(false);

  const planById = new Map(plan.map((p) => [p.id, p]));
  const rows = claims.map((c) => ({ c, e: editorialEligibility(c, planById.get(c.id)) }));
  const eligible = rows.filter((r) => r.e.ok).map((r) => r.c);
  const chosen = eligible.filter((c) => selected.has(c.id));
  const operations = bulkEditorialOperations(chosen, reviewer, rationale);
  const kindChanges = chosen.filter((c) => !EDITORIAL_KINDS.has(c.kind)).length;
  const replacing = chosen.filter((c) => c.reviewer || (c.review_outdated ?? []).length).length;
  const tooMany = operations.length > MAX_OPERATIONS;
  const ready = chosen.length > 0 && reviewer.trim() && rationale.trim() && !tooMany;

  const toggle = (cid: string, on: boolean) =>
    setSelected((s) => {
      const n = new Set(s);
      if (on) n.add(cid);
      else n.delete(cid);
      return n;
    });
  const close = (o: boolean) => {
    if (!o) {
      setConfirming(false);
      edit.reset();
    }
    onOpenChange(o);
  };
  const save = async () => {
    try {
      await edit.run(operations);
      toast.success(`${chosen.length} claim${chosen.length === 1 ? "" : "s"} recorded as editorial`);
      setSelected(new Set());
      close(false);
    } catch {
      setConfirming(false); /* shown by EditError; the selection and fields are kept */
    }
  };

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Mark claims as editorial</DialogTitle>
          <DialogDescription>
            Records an &ldquo;editorial / nonfactual&rdquo; decision for each selected claim: your attestation that its narration states no
            checkable fact. It needs no evidence, and the video shows no source label for it. Earlier decisions move to the history.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          {!eligible.length ? (
            <p role="status" className="rounded-lg border bg-surface-muted/50 p-3 text-sm">
              No claim can be selected: {notSelectable(rows.map((r) => r.e))}. Each claim below says why.
            </p>
          ) : null}
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" variant="outline" onClick={() => setSelected(new Set(eligible.map((c) => c.id)))} disabled={!eligible.length}>
              Select all ({eligible.length})
            </Button>
            <Button size="sm" variant="outline" onClick={() => setSelected(new Set())} disabled={!selected.size}>
              Select none
            </Button>
            <span className="text-sm text-muted-foreground" aria-live="polite">
              {chosen.length} selected
            </span>
          </div>
          <div role="region" aria-label="Claims" tabIndex={0} className="max-h-72 overflow-auto rounded-lg border">
            <ul className="divide-y">
              {rows.map(({ c, e }) => (
                <li key={c.id} className="p-2">
                  <label className={`flex items-start gap-2 text-sm ${e.ok ? "cursor-pointer" : "cursor-not-allowed opacity-70"}`}>
                    <input type="checkbox" className="mt-1" checked={e.ok && selected.has(c.id)} disabled={!e.ok}
                      onChange={(ev) => toggle(c.id, ev.target.checked)} aria-describedby={`${id}-${c.id}-meta`} />
                    <span className="space-y-0.5">
                      <span lang={lang} className={e.ok ? "" : "text-muted-foreground"}>
                        {c.assertion}
                      </span>
                      <span id={`${id}-${c.id}-meta`} className="block text-xs text-muted-foreground">
                        <code>{c.id}</code> · {humanize(c.kind)} · Status: {claimPresentation(c.status).label}
                        {e.ok ? "" : ` · Not selectable: ${e.reason}`}
                      </span>
                    </span>
                  </label>
                </li>
              ))}
            </ul>
          </div>
          <LineField label="Reviewer" value={reviewer} onChange={setReviewer} required hint={REVIEWER_HINT} />
          <TextField label="Rationale" value={rationale} onChange={setRationale} min={MIN.rationale} required lang={lang}
            hint="Why these spans state no checkable fact. The same rationale is recorded for every selected claim." />
          {chosen.length ? (
            <p className="text-sm" aria-live="polite">
              {chosen.length} decision{chosen.length === 1 ? "" : "s"}
              {kindChanges ? `; ${kindChanges} kind change${kindChanges === 1 ? "" : "s"} to editorial` : ""}
              {replacing ? `; ${replacing} replace${replacing === 1 ? "s" : ""} an earlier decision (kept in the history)` : ""}.
            </p>
          ) : null}
          {tooMany ? (
            <p role="alert" className="text-sm text-danger">
              That is {operations.length} operations; the engine applies at most {MAX_OPERATIONS} at once. Select fewer claims.
            </p>
          ) : null}
          {confirming ? (
            <div role="alert" className="space-y-1 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
              <p className="font-medium">Record {chosen.length} claim{chosen.length === 1 ? "" : "s"} as editorial?</p>
              <p>
                This is your own judgement as the named reviewer. A claim that does state a fact must be verified with evidence instead;
                the research check (and the release) relies on this attestation.
              </p>
            </div>
          ) : null}
          <EditError error={edit.error} onReload={edit.reload} />
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => (confirming ? setConfirming(false) : close(false))}>
            {confirming ? "Go back" : "Cancel"}
          </Button>
          {confirming ? (
            <Button onClick={() => void save()} disabled={!ready || edit.pending || !revision}>
              {edit.pending ? "Recording…" : `Record ${chosen.length} as editorial`}
            </Button>
          ) : (
            <Button onClick={() => setConfirming(true)} disabled={!ready || !revision}>
              Review and record…
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
