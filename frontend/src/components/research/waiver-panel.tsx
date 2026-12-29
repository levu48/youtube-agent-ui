"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ShieldAlert, ShieldOff, Zap } from "lucide-react";
import { useId, useState } from "react";
import { toast } from "sonner";

import { EditError } from "@/components/research/edit-error";
import { LineField, REVIEWER_HINT, TextField } from "@/components/research/fields";
import { StatusBadge } from "@/components/status-badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { api, type ResearchView } from "@/lib/api";
import { justificationOk } from "@/lib/clearance";
import { formatDateTime } from "@/lib/format";
import { qk } from "@/lib/queries";
import { BYPASS_ACTIVE, WAIVER_STATUS } from "@/lib/status";

/**
 * Publish without verified research (engine D-133): a named reviewer's recorded waiver passes G2
 * instead of approved research. The engine decides everything: whether a waiver is allowed now,
 * whether the reason and the acknowledgement are acceptable, and what the waiver's state is. This
 * panel shows what research-check reports and runs `research-waive` (or `--revoke`) at the
 * loaded revision. A one-click bypass (engine D-134, `research-waive --bypass`) records the same
 * waiver with only the reviewer's name, labelled "bypassed" by the engine.
 */
export function WaiverPanel({
  projectId,
  view,
  disabled,
  editorial,
}: {
  projectId: string;
  view: ResearchView;
  disabled: string | null;
  /** Why the draft's G1 is not current (the engine's item), if it is not: waiving needs it, revoking does not. */
  editorial: string | null;
}) {
  const qc = useQueryClient();
  // The dialog is bound to the revision it was opened at: a later change is the engine's
  // revision conflict, never a silently newer state.
  const [open, setOpen] = useState<{ kind: "waive" | "bypass" | "revoke"; revision: string } | null>(null);
  const report = view.report;
  const waiver = report?.waiver;
  if (!report || !waiver || !view.revision) return null; // an engine before D-133 reports none
  const record = waiver.record;
  const status = waiver.status;
  // The engine refuses a waiver only for research that is approved and still approvable.
  const approvedNow = report.approval_status === "approved" && report.approvable;
  const canRevoke = status === "active" || status === "stale" || status === "untrusted";
  const canWaive = !approvedNow && status !== "active" && !editorial;
  if (editorial && status === "none") return null; // nothing to show or do until G1 is current
  const done = (r: { research: ResearchView }) => {
    qc.setQueryData(qk.research(projectId), r.research);
    void qc.invalidateQueries({ queryKey: qk.projectStatus(projectId) });
    void qc.invalidateQueries({ queryKey: ["projects"] });
    setOpen(null);
  };

  return (
    <section aria-labelledby="waiver-h" className="space-y-3 rounded-lg border p-4">
      <h3 id="waiver-h" className="flex items-center gap-1.5 text-sm font-semibold">
        <ShieldAlert aria-hidden className="size-4" /> Publish without verified research
      </h3>
      {status === "none" ? (
        <p className="text-sm text-muted-foreground">
          Instead of verifying the research, a named reviewer can waive it with a reason, or bypass it with one click and only their
          name. The video then shows no source labels, and its credits, report and final-review checklist say that the research was not
          verified.
        </p>
      ) : (
        <div className="space-y-1 text-sm">
          <StatusBadge
            presentation={
              status === "active" && record?.bypass ? BYPASS_ACTIVE : (WAIVER_STATUS[status] ?? { label: status, tone: "neutral", icon: ShieldAlert })
            }
          />
          {record && status !== "untrusted" ? (
            record.bypass ? (
              <p>
                Bypassed by <strong>{record.reviewer}</strong>
                {record.waived_at ? ` on ${formatDateTime(record.waived_at)}` : ""} with one click, no reason given.
              </p>
            ) : (
              <p>
                Waived by <strong>{record.reviewer}</strong>
                {record.waived_at ? ` on ${formatDateTime(record.waived_at)}` : ""}: {record.reason}
              </p>
            )
          ) : null}
          {record?.revoked_by ? (
            <p>
              Revoked by <strong>{record.revoked_by}</strong>
              {record.revoked_at ? ` on ${formatDateTime(record.revoked_at)}` : ""}
              {record.revoke_reason ? `: ${record.revoke_reason}` : ""}
            </p>
          ) : null}
          {status === "active" ? (
            <p role="note" className="rounded border border-amber-300 bg-amber-50 px-2 py-1 text-warning">
              The waiver covers the draft and research exactly as they are now. Any change to them, including preparing claims, collecting
              sources or editing evidence, makes it out of date, and G2 is then blocked until it is waived again or the research is
              approved.
            </p>
          ) : null}
          {status === "stale" ? (
            <p role="note" className="rounded border border-amber-300 bg-amber-50 px-2 py-1 text-warning">
              The waiver no longer covers the current draft or research, so G2 is not passed by it. Waive again, or verify and approve the
              research.
            </p>
          ) : null}
          {status === "superseded" ? <p className="text-muted-foreground">The research was approved, so G2 depends on that approval.</p> : null}
        </div>
      )}
      {approvedNow ? (
        <p className="text-xs text-muted-foreground">The research is approved and current, so there is nothing to waive.</p>
      ) : null}
      {editorial && !approvedNow && status !== "active" ? (
        <p className="text-xs text-muted-foreground">Waiving needs a current draft approval (G1): {editorial}</p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        {canWaive ? (
          <Button size="sm" variant="outline" onClick={() => setOpen({ kind: "waive", revision: view.revision! })} disabled={Boolean(disabled)}>
            <ShieldAlert aria-hidden /> {status === "none" || status === "superseded" ? "Waive research…" : "Waive research again…"}
          </Button>
        ) : null}
        {canWaive ? (
          <Button size="sm" variant="outline" onClick={() => setOpen({ kind: "bypass", revision: view.revision! })} disabled={Boolean(disabled)}>
            <Zap aria-hidden /> Bypass research…
          </Button>
        ) : null}
        {canRevoke ? (
          <Button size="sm" variant="outline" onClick={() => setOpen({ kind: "revoke", revision: view.revision! })} disabled={Boolean(disabled)}>
            <ShieldOff aria-hidden /> {record?.bypass ? "Revoke the bypass…" : "Revoke the waiver…"}
          </Button>
        ) : null}
      </div>
      {disabled ? <p className="text-xs text-muted-foreground">{disabled}</p> : null}
      {open?.kind === "waive" ? (
        <WaiveDialog projectId={projectId} revision={open.revision} acknowledgement={waiver.acknowledgement} onClose={() => setOpen(null)} onDone={done} />
      ) : null}
      {open?.kind === "bypass" ? <BypassDialog projectId={projectId} revision={open.revision} onClose={() => setOpen(null)} onDone={done} /> : null}
      {open?.kind === "revoke" ? <RevokeDialog projectId={projectId} revision={open.revision} onClose={() => setOpen(null)} onDone={done} /> : null}
    </section>
  );
}

function WaiveDialog({
  projectId,
  revision,
  acknowledgement,
  onClose,
  onDone,
}: {
  projectId: string;
  revision: string;
  acknowledgement: string;
  onClose: () => void;
  onDone: (r: { research: ResearchView }) => void;
}) {
  const id = useId();
  const qc = useQueryClient();
  const [reviewer, setReviewer] = useState("");
  const [reason, setReason] = useState("");
  const [ack, setAck] = useState(false);
  const reasonOk = justificationOk(reason);
  const m = useMutation({
    mutationFn: () =>
      api.researchWaive(projectId, { expected_revision: revision, reviewer: reviewer.trim(), reason: reason.trim(), acknowledgement, confirm: true }),
    onSuccess: (r) => {
      onDone(r);
      toast.success(r.result.status === "already_waived" ? "The research was already waived" : `Research waived by ${r.result.waiver.reviewer}`);
    },
  });
  return (
    <Dialog open onOpenChange={(o) => (o ? null : onClose())}>
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <DialogTitle>Publish without verified research?</DialogTitle>
          <DialogDescription>
            G2 is then passed by your recorded decision instead of verified research. Nothing is verified: the video shows no source labels,
            the credits say NOT VERIFIED with your name and reason, and the final review asks you to accept the unverified claims.
          </DialogDescription>
        </DialogHeader>
        <LineField label="Reviewer" value={reviewer} onChange={setReviewer} required hint={REVIEWER_HINT} />
        <TextField
          label="Why this video is published without verified research"
          value={reason}
          onChange={setReason}
          required
          rows={3}
          max={2000}
          hint={`At least 40 characters and six words; the engine refuses placeholders.${reason && !reasonOk ? " Not enough yet." : ""}`}
        />
        <div className="space-y-1">
          <p id={`${id}-statement`} className="rounded border bg-surface-muted/50 p-2 text-sm">
            {acknowledgement}
          </p>
          <label htmlFor={`${id}-ack`} className="flex items-start gap-2 text-sm">
            <input id={`${id}-ack`} type="checkbox" aria-describedby={`${id}-statement`} checked={ack} onChange={(e) => setAck(e.target.checked)} className="mt-1" />I agree to
            the statement above, and I am the reviewer named here.
          </label>
        </div>
        <EditError error={m.error} onReload={() => qc.invalidateQueries({ queryKey: qk.research(projectId) })} />
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={() => m.mutate()} disabled={!reviewer.trim() || !reasonOk || !ack || m.isPending}>
            {m.isPending ? "Waiving…" : "Waive research"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** The one-click bypass (engine D-134): only the reviewer's name. */
function BypassDialog({
  projectId,
  revision,
  onClose,
  onDone,
}: {
  projectId: string;
  revision: string;
  onClose: () => void;
  onDone: (r: { research: ResearchView }) => void;
}) {
  const qc = useQueryClient();
  const [reviewer, setReviewer] = useState("");
  const m = useMutation({
    mutationFn: () => api.researchBypass(projectId, { expected_revision: revision, reviewer: reviewer.trim(), confirm: true }),
    onSuccess: (r) => {
      onDone(r);
      toast.success(r.result.status === "already_waived" ? "The research was already bypassed" : `Research bypassed by ${r.result.waiver.reviewer}`);
    },
  });
  const submit = () => {
    if (reviewer.trim() && !m.isPending) m.mutate();
  };
  return (
    <Dialog open onOpenChange={(o) => (o ? null : onClose())}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Bypass the research?</DialogTitle>
          <DialogDescription>
            G2 is passed with your name only: no reason and no statement. Nothing is verified: the video shows no source labels, and the
            credits and report say the research was bypassed with one click by you.
          </DialogDescription>
        </DialogHeader>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          <LineField label="Reviewer" value={reviewer} onChange={setReviewer} required hint={REVIEWER_HINT} />
        </form>
        <EditError error={m.error} onReload={() => qc.invalidateQueries({ queryKey: qk.research(projectId) })} />
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={submit} disabled={!reviewer.trim() || m.isPending}>
            <Zap aria-hidden /> {m.isPending ? "Bypassing…" : "Bypass research"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function RevokeDialog({
  projectId,
  revision,
  onClose,
  onDone,
}: {
  projectId: string;
  revision: string;
  onClose: () => void;
  onDone: (r: { research: ResearchView }) => void;
}) {
  const qc = useQueryClient();
  const [reviewer, setReviewer] = useState("");
  const [reason, setReason] = useState("");
  const m = useMutation({
    mutationFn: () =>
      api.researchWaiveRevoke(projectId, {
        expected_revision: revision,
        reviewer: reviewer.trim(),
        ...(reason.trim() ? { reason: reason.trim() } : {}),
        confirm: true,
      }),
    onSuccess: (r) => {
      onDone(r);
      toast.success(r.result.status === "already_revoked" ? "The waiver was already revoked" : "Research waiver revoked");
    },
  });
  return (
    <Dialog open onOpenChange={(o) => (o ? null : onClose())}>
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <DialogTitle>Revoke the research waiver?</DialogTitle>
          <DialogDescription>
            G2 then needs verified research again, so release and the final review are blocked until the research is approved or waived
            again. The record is kept, marked revoked.
          </DialogDescription>
        </DialogHeader>
        <LineField label="Reviewer" value={reviewer} onChange={setReviewer} required hint={REVIEWER_HINT} />
        <TextField label="Reason (optional)" value={reason} onChange={setReason} rows={2} max={2000} />
        <EditError error={m.error} onReload={() => qc.invalidateQueries({ queryKey: qk.research(projectId) })} />
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={() => m.mutate()} disabled={!reviewer.trim() || m.isPending}>
            {m.isPending ? "Revoking…" : "Revoke the waiver"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
