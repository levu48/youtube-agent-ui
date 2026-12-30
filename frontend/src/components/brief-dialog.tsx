"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { FilePenLine, Info } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { ApiError, type BriefEditInput, type BriefView, api } from "@/lib/api";
import { languageName } from "@/lib/format";
import { qk } from "@/lib/queries";

type Values = { idea: string; audience: string; tone: string; guidance: string; minutes: string };
type Errors = Partial<Record<keyof Values, string>>;

function fromView(v: BriefView): Values {
  const b = v.brief;
  return {
    idea: b.idea ?? "",
    audience: b.audience ?? "",
    tone: b.tone ?? "",
    guidance: b.guidance ?? "",
    // Shown to 0.1 minute; unchanged, the stored seconds are kept (briefChanges compares this).
    minutes: b.duration_seconds ? String(Math.round(b.duration_seconds / 6) / 10) : "",
  };
}

const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

export function validateBrief(v: Values, limits: BriefView["limits"]): Errors {
  const e: Errors = {};
  const len = (k: "idea" | "audience" | "tone" | "guidance", value: string) => {
    const [lo, hi] = limits[k];
    const n = value.trim().length;
    if (n < lo) return lo <= 1 ? "Required." : `At least ${lo} characters.`;
    if (n > hi) return `At most ${hi} characters.`;
    if (CONTROL.test(value)) return "Remove control characters.";
    return undefined;
  };
  for (const k of ["idea", "audience", "tone", "guidance"] as const) {
    const msg = len(k, v[k]);
    if (msg) e[k] = msg;
  }
  const seconds = Math.round(Number(v.minutes) * 60);
  const [lo, hi] = limits.duration_seconds;
  if (!v.minutes.trim() || !Number.isFinite(seconds) || seconds < lo || seconds > hi) {
    e.minutes = `Between ${lo / 60} and ${hi / 60} minutes.`;
  }
  return e;
}

/** Only the fields that differ from the loaded brief (an emptied optional field is cleared). */
export function briefChanges(v: Values, loaded: Values): Omit<BriefEditInput, "expected_revision"> {
  const out: Omit<BriefEditInput, "expected_revision"> = {};
  if (v.idea.trim() !== loaded.idea.trim()) out.idea = v.idea.trim();
  if (v.tone.trim() !== loaded.tone.trim()) out.tone = v.tone.trim();
  if (v.audience.trim() !== loaded.audience.trim()) out.audience = v.audience.trim() || null;
  if (v.guidance.trim() !== loaded.guidance.trim()) out.guidance = v.guidance.trim() || null;
  if (Math.round(Number(v.minutes) * 60) !== Math.round(Number(loaded.minutes) * 60)) {
    out.duration_seconds = Math.round(Number(v.minutes) * 60);
  }
  return out;
}

const FIELD_NAMES: Record<string, string> = {
  idea: "topic",
  audience: "audience",
  tone: "tone",
  editorial_guidance: "guidance",
  target_duration_seconds: "duration",
};

/** "Edit brief…": the topic, audience, tone, guidance and duration the draft is written from. */
export function EditBriefButton({ projectId, size }: { projectId: string; size?: "sm" | "lg" }) {
  const [open, setOpen] = useState(false);
  const q = useQuery({ queryKey: qk.brief(projectId), queryFn: () => api.brief(projectId), enabled: open });
  return (
    <>
      <Button variant="outline" size={size} onClick={() => setOpen(true)}>
        <FilePenLine aria-hidden /> Edit brief…
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>Edit the brief</DialogTitle>
            <DialogDescription>
              The draft is written from this brief. Saving changes only the brief: the outline and script stay as
              they are until you generate the draft again.
            </DialogDescription>
          </DialogHeader>
          {q.isLoading ? <p className="text-sm text-muted-foreground">Loading the brief…</p> : null}
          {q.isError ? (
            <p role="alert" className="text-sm text-destructive">
              {q.error instanceof Error ? q.error.message : "The brief could not be loaded."}
            </p>
          ) : null}
          {q.data ? (
            <BriefForm key={q.data.revision ?? "none"} projectId={projectId} view={q.data} onDone={() => setOpen(false)} />
          ) : null}
        </DialogContent>
      </Dialog>
    </>
  );
}

function BriefForm({ projectId, view, onDone }: { projectId: string; view: BriefView; onDone: () => void }) {
  const qc = useQueryClient();
  const [loaded] = useState(() => fromView(view));
  const [values, setValues] = useState<Values>(loaded);
  const [errors, setErrors] = useState<Errors>({});
  const set = (k: keyof Values, value: string) => setValues((v) => ({ ...v, [k]: value }));
  const changes = briefChanges(values, loaded);
  const dirty = Object.keys(changes).length > 0;

  const save = useMutation({
    mutationFn: () => api.editBrief(projectId, { expected_revision: view.revision!, ...changes }),
    onSuccess: (res) => {
      qc.setQueryData(qk.brief(projectId), res.brief);
      // The project's display details, status and draft checks read input.json too.
      void qc.invalidateQueries({ queryKey: qk.project(projectId) });
      void qc.invalidateQueries({ queryKey: qk.projects });
      const changed = res.result.changed.map((c) => FIELD_NAMES[c] ?? c).join(", ");
      const parts = [changed ? `Brief saved (${changed}).` : "Nothing changed."];
      if (res.result.draft_needs_regeneration) {
        parts.push("The draft was written from the earlier brief: generate the draft again to use the new one.");
      }
      if (res.result.approval_stale) parts.push("The draft approval is out of date and must be given again.");
      toast.success(parts.join(" "), { duration: 12_000 });
      onDone();
    },
  });
  const err = save.error instanceof ApiError ? save.error : null;
  // A conflict keeps the person's values on screen; reloading (which replaces them with the
  // current brief) is their explicit choice, so a save never lands on a brief they did not see.
  const conflict = err?.code === "revision_conflict";
  const engineErrors = Array.isArray(err?.details?.errors) ? (err.details.errors as string[]) : [];

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    // Only what is being changed: a stored value the person leaves alone never blocks a save.
    const sent = new Set(Object.keys(changes).map((k) => (k === "duration_seconds" ? "minutes" : k)));
    const found = Object.fromEntries(
      Object.entries(validateBrief(values, view.limits)).filter(([k]) => sent.has(k)),
    ) as Errors;
    setErrors(found);
    if (Object.keys(found).length === 0 && dirty) save.mutate();
  };

  const disabled = !view.supported || save.isPending;
  const field = (k: keyof Values, label: string, help: string, multiline = false) => (
    <div className="space-y-1.5">
      <Label htmlFor={`brief-${k}`}>{label}</Label>
      {multiline ? (
        <Textarea
          id={`brief-${k}`}
          rows={k === "idea" ? 3 : 4}
          value={values[k]}
          disabled={disabled}
          onChange={(e) => set(k, e.target.value)}
          aria-invalid={!!errors[k]}
          aria-describedby={`brief-${k}-help${errors[k] ? ` brief-${k}-error` : ""}`}
        />
      ) : (
        <Input
          id={`brief-${k}`}
          value={values[k]}
          disabled={disabled}
          onChange={(e) => set(k, e.target.value)}
          aria-invalid={!!errors[k]}
          aria-describedby={`brief-${k}-help${errors[k] ? ` brief-${k}-error` : ""}`}
          {...(k === "minutes" ? { type: "number", inputMode: "decimal" as const, min: 1, max: 60, step: 0.5, className: "max-w-40" } : {})}
        />
      )}
      <p id={`brief-${k}-help`} className="text-xs text-muted-foreground">
        {help}
      </p>
      {errors[k] ? (
        <p id={`brief-${k}-error`} className="text-xs text-destructive">
          {errors[k]}
        </p>
      ) : null}
    </div>
  );

  return (
    <form onSubmit={submit} noValidate className="space-y-4">
      {!view.supported ? (
        <p role="status" className="flex items-start gap-2 rounded-md border bg-muted px-3 py-2 text-sm">
          <Info aria-hidden className="mt-0.5 size-4 shrink-0" /> {view.reason}
        </p>
      ) : null}
      {view.input_changed_since_draft ? (
        <p className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-950">
          The current draft was written from an earlier brief.
        </p>
      ) : null}
      {field("idea", "Documentary topic / idea", "What the documentary is about. Sent to the model as data, not instructions.", true)}
      <div className="grid gap-4 md:grid-cols-2">
        {field("audience", "Audience", "Who the video is for. Leave empty for a general audience.")}
        {field("tone", "Tone", view.brief.tone ? "For example: balanced documentary." : "Not set: the engine uses “balanced documentary”.")}
      </div>
      {field("guidance", "Editorial guidance", "Anything the writer should follow. Leave empty for none.", true)}
      {field("minutes", "Target duration (minutes)", "Between 1 and 60 minutes.")}
      <p className="text-sm text-muted-foreground">
        Language: <span className="font-medium text-foreground">{languageName(view.brief.language)}</span> (fixed for
        a project)
      </p>
      {err ? (
        <div role="alert" className="rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-sm">
          <p>{err.message}</p>
          {conflict ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="mt-2"
              onClick={() => void qc.invalidateQueries({ queryKey: qk.brief(projectId) })}
            >
              Reload the brief (replaces your changes)
            </Button>
          ) : null}
          {engineErrors.length ? (
            <ul className="mt-1 list-disc pl-5">
              {engineErrors.map((m) => (
                <li key={m}>{m}</li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
      <DialogFooter>
        <DialogClose asChild>
          <Button type="button" variant="outline">
            Cancel
          </Button>
        </DialogClose>
        <Button type="submit" disabled={disabled || !dirty || conflict}>
          {save.isPending ? "Saving…" : "Save brief"}
        </Button>
      </DialogFooter>
    </form>
  );
}

/** Shown on the project page while the draft is older than the brief. */
export function BriefChangedNotice({ projectId }: { projectId: string }) {
  const q = useQuery({ queryKey: qk.brief(projectId), queryFn: () => api.brief(projectId) });
  if (!q.data?.input_changed_since_draft) return null;
  return (
    <p role="status" className="rounded-md border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-950">
      <span className="font-semibold">The brief changed after this draft was written.</span> Until the draft is
      generated again, the engine treats it as out of date: it cannot be edited or approved. Generate the draft again
      from the Outline stage to use the new brief. If you edited the outline by hand, generate from the Script stage
      instead to keep it. The engine never overwrites hand edits: a hand-edited script cannot be regenerated here.
      Images and research links applied to scenes are not carried over to the new draft (the image files are kept):
      apply them again afterwards.
    </p>
  );
}
