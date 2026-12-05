"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ShieldCheck, ShieldOff } from "lucide-react";
import { useId, useState } from "react";
import { toast } from "sonner";

import { LineField, REVIEWER_HINT, TextField, substantive } from "@/components/research/fields";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  ApiError,
  api,
  type NarrationStudio,
  type VoiceClearanceResult,
  type VoiceClearanceRevoke,
  type VoiceClearanceSet,
} from "@/lib/api";
import { NOT_CLEARABLE } from "@/lib/narration-status";
import { isAmbiguous, outcomeText, useReread, type Reread } from "@/lib/outcome";
import { qk } from "@/lib/queries";

/** What the dialog was opened on. It never follows a later view: if the voice, its model or
 * the narration revision changes, the dialog locks, so a clearance is recorded only for the
 * exact weights the reviewer saw (the engine refuses other weights: `target_changed`). */
export interface VoiceTarget {
  voice_id: string;
  provider: string;
  weights: string;
  revision: string;
}

export function voiceTarget(view: NarrationStudio): VoiceTarget | null {
  const v = view.voice;
  if (!v?.model_weights_sha256) return null;
  return { voice_id: v.id, provider: v.provider, weights: v.model_weights_sha256, revision: view.revision };
}

/** Why the bound target is no longer the one in the current view, or null. */
export function voiceTargetChange(t: VoiceTarget, view: NarrationStudio): string | null {
  const v = view.voice;
  if (!v || v.id !== t.voice_id || v.provider !== t.provider || v.model_weights_sha256 !== t.weights) {
    return "The project's voice or its installed model changed since the dialog opened. Close it and review the voice as it is now.";
  }
  if (view.revision !== t.revision) {
    return "The narration changed since the dialog opened (the CLI, a job or another tab). Close it and open it again.";
  }
  return null;
}

/** What a successful command result says, in words (UI-B-03). The command's own completion
 * fields decide the wording: a step the engine has not completed is never described as done. */
export function clearanceNotes(r: VoiceClearanceResult): string[] {
  const out: string[] = [];
  const what = r.status === "revoked" ? "The revocation" : "The clearance";
  if (r.reconcile_required) {
    out.push(
      `${what} is in effect. Its history entry is not written yet${r.reconcile_problem ? ` (${r.reconcile_problem})` : ""}; the next clearance command completes it.`,
    );
  }
  if (r.observed_external_change) out.push("A change made outside the tool was recorded in the history first, as observed.");
  if (r.superseded_pending) {
    out.push(
      "An earlier clearance change that could not be completed was set aside, unapplied and kept as a copy, before this revocation.",
    );
  }
  if (r.history_reset) {
    out.push(
      r.history_committed
        ? `The damaged history was kept as ${r.history_reset.damaged_file}, and a new history was started with this entry.`
        : `The damaged history is to be kept as ${r.history_reset.damaged_file} and a new history started; that step is not complete yet, and the next clearance command completes it.`,
    );
  }
  return out;
}

function useClearance(projectId: string, onDone: () => void) {
  const qc = useQueryClient();
  const reread = useReread(projectId);
  const m = useMutation({
    mutationFn: (body: VoiceClearanceSet | VoiceClearanceRevoke) => api.voiceClearance(projectId, body),
    onMutate: () => reread.reset(),
    onSuccess: (r) => {
      if (r.narration) qc.setQueryData(qk.studio(projectId), r.narration);
      else void qc.invalidateQueries({ queryKey: qk.studio(projectId) });
      toast.success(r.result.status === "revoked" ? "Voice clearance revoked" : "Voice clearance recorded");
      for (const note of clearanceNotes(r.result)) toast.info(note, { duration: 20_000 });
      onDone();
    },
    // UI-B-02: any failure may follow an engine change (an earlier interrupted transaction
    // completed first, or a write whose answer was lost): read the state again, always.
    onError: () => void reread.run(),
  });
  return { ...m, reread: reread.reread };
}

function ClearanceError({ error, reread }: { error: unknown; reread: Reread }) {
  if (!error) return null;
  const e = error as ApiError | Error;
  const problems = e instanceof ApiError && Array.isArray(e.details?.problems) ? (e.details.problems as string[]) : [];
  const reason = e instanceof ApiError && typeof e.details?.reason === "string" ? NOT_CLEARABLE[e.details.reason] : null;
  const ambiguous = isAmbiguous(e);
  return (
    <div role="alert" className="rounded-lg border border-red-300 bg-red-50 p-3 text-sm text-danger">
      <p>{ambiguous ? "The request did not complete normally." : "The engine refused."} {e.message}</p>
      {reason ? <p className="mt-1">The engine says {reason}.</p> : null}
      {problems.length ? (
        <ul className="mt-1 list-disc pl-5">
          {problems.map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>
      ) : null}
      {outcomeText(
        e,
        reread,
        "the engine may have recorded or withdrawn the clearance before the answer was lost. Check the voice rights, as read again, before trying again.",
      ).map((t) => (
        <p key={t} className="mt-1">
          {t}
        </p>
      ))}
    </div>
  );
}

const lines = (s: string) =>
  s
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);

export function VoiceClearanceDialog({
  target: opened,
  view,
  projectId,
  block,
  onClose,
}: {
  target: VoiceTarget;
  view: NarrationStudio;
  projectId: string;
  block: string | null;
  onClose: () => void;
}) {
  const id = useId();
  const save = useClearance(projectId, onClose);
  // The binding: what the reviewer saw. Re-binding to the current state keeps what was typed
  // but withdraws the statement, which must be confirmed again for the voice as shown now.
  const [target, setTarget] = useState(opened);
  const ack = view.voice_acknowledgement ?? "";
  const [f, setF] = useState({ reviewer: "", evidence: "", rationale: "", expires: "" });
  const [agreed, setAgreed] = useState(false);
  const changed = voiceTargetChange(target, view);
  const evidence = lines(f.evidence);
  const why = substantive(f.rationale, 12, 80);
  const problem = !f.reviewer.trim()
    ? "Enter your name."
    : !evidence.length
      ? "Name the evidence: an https link or a document in the project."
      : evidence.length > 20
        ? "Give at most 20 evidence items."
        : !why.ok
          ? "Explain the rights analysis (the engine expects at least 12 words and 80 characters)."
          : !ack
            ? "This engine did not provide its statement."
            : !agreed
              ? "Confirm the statement above."
              : null;
  const reason = block ?? changed ?? problem;

  const submit = () =>
    save.mutate({
      action: "set",
      expected_revision: target.revision,
      voice_id: target.voice_id,
      provider: target.provider,
      expected_weights_sha256: target.weights,
      reviewer: f.reviewer.trim(),
      evidence,
      rationale: f.rationale.trim(),
      acknowledgement: ack,
      ...(f.expires ? { expires_at: f.expires } : {}),
    });

  return (
    <Dialog open onOpenChange={(o) => (o ? null : onClose())}>
      <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Record a voice clearance</DialogTitle>
          <DialogDescription>
            For {target.provider}/{target.voice_id}. The engine binds the clearance to this exact model and keeps it in the
            clearance history. The release check (the voice gate) decides whether it clears the voice.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <p className="text-xs break-all text-muted-foreground">
            Model weights SHA-256: <code className="font-mono">{target.weights}</code>. Licence:{" "}
            {view.voice?.licence ?? "not recorded"}.
          </p>
          {view.voice?.notes ? <p className="text-sm text-muted-foreground">{view.voice.notes}</p> : null}
          {changed ? (
            <div role="alert" className="space-y-2 rounded border border-red-200 bg-red-50 p-2 text-sm text-danger">
              <p>{changed}</p>
              {voiceTarget(view) ? (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    setTarget(voiceTarget(view)!);
                    setAgreed(false);
                    save.reset();
                  }}
                >
                  Review the voice as it is now (keeps what you typed)
                </Button>
              ) : null}
            </div>
          ) : null}
          <LineField label="Reviewer" value={f.reviewer} onChange={(v) => setF({ ...f, reviewer: v })} required hint={REVIEWER_HINT} />
          <div className="space-y-1">
            <Label htmlFor={`${id}-ev`}>
              Licence and lineage evidence<span className="text-danger"> *</span>
            </Label>
            <Textarea
              id={`${id}-ev`}
              rows={3}
              value={f.evidence}
              maxLength={20 * 2001}
              placeholder={"https://…\nrights/voice-licence.pdf"}
              onChange={(e) => setF({ ...f, evidence: e.target.value })}
              aria-describedby={`${id}-ev-hint`}
            />
            <p id={`${id}-ev-hint`} className="text-xs text-muted-foreground">
              One per line ({evidence.length} of at most 20): an https link (never fetched; not an example or test address)
              or a document inside the project, which must exist.
            </p>
          </div>
          <TextField
            label="Rights analysis"
            value={f.rationale}
            onChange={(v) => setF({ ...f, rationale: v })}
            required
            rows={4}
            hint={`Why this voice may be published in this project (now ${why.words} words, ${why.chars} characters; the engine expects at least 12 words and 80 characters).`}
          />
          <div className="space-y-1">
            <Label htmlFor={`${id}-exp`}>Expires (optional)</Label>
            <Input
              id={`${id}-exp`}
              type="date"
              value={f.expires}
              onChange={(e) => setF({ ...f, expires: e.target.value })}
              aria-describedby={`${id}-exp-hint`}
              className="max-w-48"
            />
            <p id={`${id}-exp-hint`} className="text-xs text-muted-foreground">
              The clearance stops counting at the end of that day (UTC). Leave empty for no expiry.
            </p>
          </div>
          <div className="space-y-2 rounded-lg border p-3">
            <p className="text-sm font-medium">Statement (the engine&apos;s exact words)</p>
            <blockquote className="border-l-4 pl-3 text-sm">{ack || "Not provided by this engine."}</blockquote>
            <div className="flex items-start gap-2">
              <input
                id={`${id}-ack`}
                type="checkbox"
                checked={agreed}
                disabled={!ack}
                onChange={(e) => setAgreed(e.target.checked)}
                className="mt-1 size-4"
              />
              <Label htmlFor={`${id}-ack`} className="font-normal">
                I make this statement, as written above.
              </Label>
            </div>
          </div>
          <ClearanceError error={save.error} reread={save.reread} />
        </div>
        <DialogFooter>
          {reason ? <p className="mr-auto text-xs text-muted-foreground">{reason}</p> : null}
          <Button onClick={submit} disabled={Boolean(reason) || save.isPending}>
            <ShieldCheck aria-hidden /> {save.isPending ? "Recording…" : "Record clearance"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** The engine's explanation rule for a revocation reason (about six real words, 40 characters). */
const explained = (s: string) => {
  const flat = s.split(/\s+/).filter(Boolean).join(" ");
  return flat.length >= 40 && (flat.match(/\p{L}{2,}/gu) ?? []).length >= 6;
};

export function RevokeClearanceDialog({
  view,
  projectId,
  block,
  onClose,
}: {
  view: NarrationStudio;
  projectId: string;
  block: string | null;
  onClose: () => void;
}) {
  const save = useClearance(projectId, onClose);
  const [revision, setRevision] = useState(view.revision);
  const [f, setF] = useState({ reviewer: "", reason: "" });
  const changed =
    view.revision !== revision
      ? "The narration changed since the dialog opened (the CLI, a job or another tab). Close it and open it again."
      : null;
  const problem = !f.reviewer.trim()
    ? "Enter your name."
    : !explained(f.reason)
      ? "Explain why (the engine expects about six words or more)."
      : null;
  const reason = block ?? changed ?? problem;
  const c = view.voice_clearance?.clearance;
  return (
    <Dialog open onOpenChange={(o) => (o ? null : onClose())}>
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <DialogTitle>Revoke the voice clearance</DialogTitle>
          <DialogDescription>
            The engine removes <code>voice-clearance.json</code> and records the revocation in the history.
            {c ? ` It was recorded by ${c.reviewer} for ${c.provider}/${c.voice_id}.` : null}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          {changed ? (
            <div role="alert" className="space-y-2 rounded border border-red-200 bg-red-50 p-2 text-sm text-danger">
              <p>{changed}</p>
              {view.voice_clearance?.present ? (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    setRevision(view.revision);
                    save.reset();
                  }}
                >
                  Use the narration as it is now (keeps what you typed)
                </Button>
              ) : (
                <p>There is no clearance to revoke any more.</p>
              )}
            </div>
          ) : null}
          <LineField label="Reviewer" value={f.reviewer} onChange={(v) => setF({ ...f, reviewer: v })} required hint={REVIEWER_HINT} />
          <TextField
            label="Reason"
            value={f.reason}
            onChange={(v) => setF({ ...f, reason: v })}
            required
            hint="Why the clearance is withdrawn (kept in the history)."
          />
          <ClearanceError error={save.error} reread={save.reread} />
        </div>
        <DialogFooter>
          {reason ? <p className="mr-auto text-xs text-muted-foreground">{reason}</p> : null}
          <Button
            variant="destructive"
            onClick={() =>
              save.mutate({ action: "revoke", expected_revision: revision, reviewer: f.reviewer.trim(), reason: f.reason.trim() })
            }
            disabled={Boolean(reason) || save.isPending}
          >
            <ShieldOff aria-hidden /> {save.isPending ? "Revoking…" : "Revoke clearance"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
