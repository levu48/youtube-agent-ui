"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, Download, Eye, FilePen, FileUp, Plus, Trash2, Upload } from "lucide-react";
import { useRouter } from "next/navigation";
import { useId, useState } from "react";
import { toast } from "sonner";

import { ConfirmDialog } from "@/components/confirm-dialog";
import { ModelSelector } from "@/components/draft-panel";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  ApiError,
  api,
  type ImportLineError,
  type ImportMode,
  type DraftImportResult,
  type ImportRunResult,
  type ImportView,
} from "@/lib/api";
import {
  byteLength,
  composeMarkdown,
  downloadText,
  emptyComposer,
  emptySection,
  moveSection,
  type ComposerSection,
  type ComposerValues,
} from "@/lib/draft-import";
import { formatClock } from "@/lib/format";
import { qk, useConfig, useOllama } from "@/lib/queries";
import { cn } from "@/lib/utils";

export const MAX_IMPORT_BYTES = 256 * 1024;
export const MAX_NOTES_CHARS = 30_000;

export interface ImportComposerState {
  source: "upload" | "write";
  mode: ImportMode;
  file: { name: string; text: string } | null;
  fileError: string | null;
  write: ComposerValues;
  notes: string;
}

export function emptyImportState(mode: ImportMode = "script"): ImportComposerState {
  return { source: "write", mode, file: null, fileError: null, write: emptyComposer(), notes: "" };
}

/** The Markdown the engine would import, or null while there is nothing to import yet. */
export function composerMarkdown(s: ImportComposerState): string | null {
  if (s.source === "upload") return s.file?.text.trim() ? s.file.text : null;
  if (s.mode === "notes") return s.notes.trim() ? s.notes : null;
  const w = s.write;
  const anything = w.title.trim() || w.sections.some((x) => x.heading.trim() || x.narration.trim());
  return anything ? composeMarkdown(w) : null;
}

/** A first, local check; the engine's own parser decides. */
export function composerProblem(s: ImportComposerState): string | null {
  const md = composerMarkdown(s);
  if (md === null) return s.source === "upload" ? "Choose a Markdown file." : "Write the text first.";
  if (byteLength(md) > MAX_IMPORT_BYTES) return "The text is larger than 256 KiB.";
  if (s.mode === "notes" && md.trim().length > MAX_NOTES_CHARS) return "Notes are at most 30,000 characters.";
  return null;
}

const radioCls =
  "flex min-h-10 cursor-pointer items-start gap-2 rounded-lg border bg-surface px-3 py-2 text-sm has-[:checked]:border-primary has-[:checked]:ring-1 has-[:checked]:ring-primary";

/** Script or notes, then a file or the section editor. Controlled. */
export function ImportComposer({
  value,
  onChange,
  disabled,
  scriptBlocked,
}: {
  value: ImportComposerState;
  onChange: (next: ImportComposerState) => void;
  disabled?: boolean;
  /** The engine's reason a script import is refused now (later-stage work). */
  scriptBlocked?: string | null;
}) {
  const uid = useId();
  const set = (patch: Partial<ImportComposerState>) => onChange({ ...value, ...patch });
  const template = useMutation({
    mutationFn: api.importTemplate,
    onSuccess: (r) => downloadText("draft-template.md", r.markdown),
    onError: (e) => toast.error(e instanceof Error ? e.message : "The template could not be loaded."),
  });

  const readFile = async (file: File | undefined) => {
    if (!file) return;
    if (file.size > MAX_IMPORT_BYTES) {
      set({ file: null, fileError: `${file.name} is larger than 256 KiB.` });
      return;
    }
    try {
      set({ file: { name: file.name, text: await file.text() }, fileError: null });
    } catch {
      set({ file: null, fileError: `${file.name} could not be read.` });
    }
  };

  return (
    <div className="space-y-4">
      <fieldset className="space-y-1.5" disabled={disabled}>
        <legend className="text-sm font-medium">The text is</legend>
        <div className="grid gap-2 sm:grid-cols-2">
          <label className={radioCls}>
            <input
              type="radio"
              name={`${uid}-mode`}
              value="script"
              checked={value.mode === "script"}
              onChange={() => set({ mode: "script" })}
              className="mt-1"
            />
            <span>
              <span className="font-medium">My script</span>
              <span className="block text-xs text-muted-foreground">
                Used word for word as the outline and script. No model writes it.
              </span>
            </span>
          </label>
          <label className={radioCls}>
            <input
              type="radio"
              name={`${uid}-mode`}
              value="notes"
              checked={value.mode === "notes"}
              onChange={() => set({ mode: "notes" })}
              className="mt-1"
            />
            <span>
              <span className="font-medium">Notes for the model</span>
              <span className="block text-xs text-muted-foreground">
                Source material: the model writes the draft from it and stays close to it.
              </span>
            </span>
          </label>
        </div>
        {value.mode === "script" && scriptBlocked ? (
          <p role="status" className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-950">
            <strong>A script cannot be imported now.</strong> {scriptBlocked}
          </p>
        ) : null}
      </fieldset>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div role="tablist" aria-label="Where the text comes from" className="inline-flex rounded-lg border bg-surface p-0.5">
          {(
            [
              ["write", "Write"],
              ["upload", "Upload .md"],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              id={`${uid}-tab-${id}`}
              aria-selected={value.source === id}
              aria-controls={`${uid}-panel-${id}`}
              disabled={disabled}
              onClick={() => set({ source: id })}
              className={cn(
                "rounded-md px-3 py-1.5 text-sm font-medium",
                value.source === id ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground",
              )}
            >
              {label}
            </button>
          ))}
        </div>
        <Button type="button" variant="link" size="sm" onClick={() => template.mutate()} disabled={template.isPending}>
          <Download aria-hidden /> {template.isPending ? "Loading…" : "Download template"}
        </Button>
      </div>

      <div role="tabpanel" id={`${uid}-panel-${value.source}`} aria-labelledby={`${uid}-tab-${value.source}`}>
        {value.source === "upload" ? (
          <div className="space-y-2">
            <Label htmlFor={`${uid}-file`}>Markdown file</Label>
            <Input
              id={`${uid}-file`}
              type="file"
              accept=".md,.markdown,.txt,text/markdown,text/plain"
              disabled={disabled}
              onChange={(e) => void readFile(e.target.files?.[0])}
              aria-describedby={`${uid}-file-help`}
            />
            <p id={`${uid}-file-help`} className="text-xs text-muted-foreground">
              {value.mode === "script"
                ? "A # title, then a ## heading per section (at least two) followed by its narration. Read in this browser; nothing is uploaded until you import."
                : "Any Markdown, up to 30,000 characters. Read in this browser; nothing is uploaded until you import."}
            </p>
            {value.fileError ? (
              <p role="alert" className="text-sm text-danger">
                {value.fileError}
              </p>
            ) : null}
            {value.file ? (
              <details className="rounded-md border bg-surface-muted p-2 text-sm">
                <summary className="cursor-pointer">
                  <FileUp aria-hidden className="mr-1 inline size-4" />
                  {value.file.name} ({value.file.text.length.toLocaleString()} characters)
                </summary>
                <pre className="mt-2 max-h-60 overflow-auto text-xs whitespace-pre-wrap">{value.file.text}</pre>
              </details>
            ) : null}
          </div>
        ) : value.mode === "notes" ? (
          <div className="space-y-1.5">
            <Label htmlFor={`${uid}-notes`}>Your notes</Label>
            <Textarea
              id={`${uid}-notes`}
              rows={10}
              value={value.notes}
              disabled={disabled}
              onChange={(e) => set({ notes: e.target.value })}
              aria-describedby={`${uid}-notes-help`}
            />
            <p id={`${uid}-notes-help`} className="text-xs text-muted-foreground">
              Facts, quotes, sources, the order you want. Any Markdown, up to 30,000 characters (
              {value.notes.trim().length.toLocaleString()} now).
            </p>
          </div>
        ) : (
          <SectionComposer value={value.write} onChange={(write) => set({ write })} disabled={disabled} />
        )}
      </div>
    </div>
  );
}

function SectionComposer({
  value,
  onChange,
  disabled,
}: {
  value: ComposerValues;
  onChange: (v: ComposerValues) => void;
  disabled?: boolean;
}) {
  const uid = useId();
  const setSection = (i: number, patch: Partial<ComposerSection>) =>
    onChange({ ...value, sections: value.sections.map((s, j) => (j === i ? { ...s, ...patch } : s)) });
  const n = value.sections.length;
  return (
    <div className="space-y-4">
      <div className="grid gap-3 md:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor={`${uid}-title`}>Title</Label>
          <Input id={`${uid}-title`} value={value.title} disabled={disabled} maxLength={200}
            onChange={(e) => onChange({ ...value, title: e.target.value })} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor={`${uid}-thesis`}>
            Thesis or question <span className="font-normal text-muted-foreground">(optional)</span>
          </Label>
          <Input id={`${uid}-thesis`} value={value.thesis} disabled={disabled} maxLength={600}
            onChange={(e) => onChange({ ...value, thesis: e.target.value })} />
        </div>
      </div>
      <ol className="space-y-3" aria-label="Sections">
        {value.sections.map((s, i) => {
          const id = `${uid}-${s.key}`;
          return (
            <li key={s.key} className="space-y-3 rounded-lg border bg-surface p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-sm font-semibold">
                  Section {i + 1}
                  {i === 0 ? " (opening)" : i === n - 1 && n > 1 ? " (conclusion)" : ""}
                </p>
                <div className="flex gap-1">
                  <Button type="button" variant="ghost" size="sm" disabled={disabled || i === 0}
                    aria-label={`Move section ${i + 1} up`}
                    onClick={() => onChange({ ...value, sections: moveSection(value.sections, i, -1) })}>
                    <ArrowUp aria-hidden />
                  </Button>
                  <Button type="button" variant="ghost" size="sm" disabled={disabled || i === n - 1}
                    aria-label={`Move section ${i + 1} down`}
                    onClick={() => onChange({ ...value, sections: moveSection(value.sections, i, 1) })}>
                    <ArrowDown aria-hidden />
                  </Button>
                  <Button type="button" variant="ghost" size="sm" disabled={disabled || n <= 2}
                    aria-label={`Remove section ${i + 1}`}
                    onClick={() => onChange({ ...value, sections: value.sections.filter((_, j) => j !== i) })}>
                    <Trash2 aria-hidden />
                  </Button>
                </div>
              </div>
              <div className="grid gap-3 md:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor={`${id}-heading`}>Heading</Label>
                  <Input id={`${id}-heading`} value={s.heading} disabled={disabled} maxLength={200}
                    onChange={(e) => setSection(i, { heading: e.target.value })} />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor={`${id}-purpose`}>
                    Purpose <span className="font-normal text-muted-foreground">(optional)</span>
                  </Label>
                  <Input id={`${id}-purpose`} value={s.purpose} disabled={disabled} maxLength={600}
                    onChange={(e) => setSection(i, { purpose: e.target.value })} />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor={`${id}-points`}>
                    Key points <span className="font-normal text-muted-foreground">(optional, one per line)</span>
                  </Label>
                  <Textarea id={`${id}-points`} rows={2} value={s.keyPoints} disabled={disabled}
                    onChange={(e) => setSection(i, { keyPoints: e.target.value })} />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor={`${id}-claims`}>
                    Claims to check <span className="font-normal text-muted-foreground">(optional, one per line)</span>
                  </Label>
                  <Textarea id={`${id}-claims`} rows={2} value={s.claims} disabled={disabled}
                    onChange={(e) => setSection(i, { claims: e.target.value })} />
                </div>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor={`${id}-narration`}>Narration</Label>
                <Textarea id={`${id}-narration`} rows={5} value={s.narration} disabled={disabled}
                  onChange={(e) => setSection(i, { narration: e.target.value })}
                  aria-describedby={`${id}-narration-help`} />
                <p id={`${id}-narration-help`} className="text-xs text-muted-foreground">
                  Exactly as it will be spoken. Separate paragraphs with a blank line; no links or images.
                </p>
              </div>
            </li>
          );
        })}
      </ol>
      <Button type="button" variant="outline" size="sm" disabled={disabled || n >= 40}
        onClick={() => onChange({ ...value, sections: [...value.sections, emptySection()] })}>
        <Plus aria-hidden /> Add section
      </Button>
    </div>
  );
}

const VERDICT: Record<string, { label: string; cls: string }> = {
  within_soft_range: { label: "Fits the target", cls: "text-success" },
  within_range: { label: "Within the accepted range", cls: "text-foreground" },
  out_of_range: { label: "Outside the accepted range", cls: "text-danger" },
};

/** What the engine would write (or wrote): sections, scenes, claims, duration, warnings. */
export function ImportPreview({ result }: { result: DraftImportResult }) {
  const d = result.duration;
  return (
    <section aria-label="Import preview" className="space-y-3 rounded-lg border bg-surface p-3 text-sm">
      {result.mode === "notes" ? (
        <p>
          <strong>Notes:</strong> {result.notes_characters?.toLocaleString() ?? "?"} characters, saved as the project&apos;s
          source notes. The model then writes the outline and script from them.
        </p>
      ) : (
        <>
          <p>
            <strong>{result.title}</strong>
            {result.thesis ? <span className="text-muted-foreground"> · {result.thesis}</span> : null}
          </p>
          <p>
            {result.sections.length} sections, {result.scenes} scenes, {result.claims} claim{result.claims === 1 ? "" : "s"} for
            research.
          </p>
          <table className="w-full text-left text-xs">
            <thead className="text-muted-foreground">
              <tr>
                <th className="py-1 pr-2 font-medium">Section</th>
                <th className="py-1 pr-2 font-medium">Role</th>
                <th className="py-1 pr-2 font-medium">Scenes</th>
                <th className="py-1 font-medium">Estimated</th>
              </tr>
            </thead>
            <tbody>
              {result.sections.map((s) => (
                <tr key={s.id} className="border-t align-top">
                  <td className="py-1 pr-2">
                    {s.heading}
                    {!s.purpose_given || !s.key_points_given ? (
                      <span className="block text-muted-foreground">
                        {[!s.purpose_given ? "purpose from the heading" : null, !s.key_points_given ? "key point from the first sentence" : null]
                          .filter(Boolean)
                          .join("; ")}
                      </span>
                    ) : null}
                  </td>
                  <td className="py-1 pr-2">{s.role}</td>
                  <td className="py-1 pr-2">{s.scenes ?? "?"}</td>
                  <td className="py-1">{s.estimated_seconds != null ? formatClock(s.estimated_seconds) : "?"}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {d && d.verdict ? (
            <p>
              Estimated narration <strong>{d.estimated_seconds != null ? formatClock(d.estimated_seconds) : "?"}</strong> for a{" "}
              {d.target_seconds != null ? formatClock(d.target_seconds) : "?"} target:{" "}
              <span className={cn("font-medium", VERDICT[d.verdict]?.cls)}>{VERDICT[d.verdict]?.label}</span>
              {d.acceptable_range_seconds.length === 2
                ? ` (accepted ${Math.round(d.acceptable_range_seconds[0])}–${Math.round(d.acceptable_range_seconds[1])} s).`
                : "."}{" "}
              The estimate comes from a speaking rate; the narration audio decides.
            </p>
          ) : null}
        </>
      )}
      {result.replaced_edits.length ? (
        <p className="text-warning">Replaces a person&apos;s edits in: {result.replaced_edits.join(", ")}.</p>
      ) : null}
      {result.warnings.length ? (
        <div>
          <p className="font-medium">The engine warns:</p>
          <ul className="list-disc pl-5">
            {result.warnings.map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  );
}

export function ImportLineErrors({ errors }: { errors: ImportLineError[] }) {
  if (!errors.length) return null;
  return (
    <ul className="list-disc pl-5">
      {errors.map((e, i) => (
        <li key={`${e.line}-${e.code}-${i}`}>
          {e.line > 0 ? <span className="font-mono">Line {e.line}: </span> : null}
          {e.msg}
        </li>
      ))}
    </ul>
  );
}

export function lineErrors(err: unknown): ImportLineError[] {
  if (!(err instanceof ApiError) || !Array.isArray(err.details?.errors)) return [];
  return (err.details.errors as ImportLineError[]).filter((e) => e && typeof e.msg === "string");
}

export function ImportErrorBox({ error }: { error: unknown }) {
  if (!error) return null;
  const message = error instanceof Error ? error.message : "The import failed.";
  const paths = error instanceof ApiError && Array.isArray(error.details?.paths) ? (error.details.paths as string[]) : [];
  return (
    <div role="alert" className="space-y-1 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-danger">
      <p className="font-medium">{message}</p>
      <ImportLineErrors errors={lineErrors(error)} />
      {paths.length ? <p>Depends on the draft: {paths.join(", ")}</p> : null}
    </div>
  );
}

export interface FollowUpChoice {
  enabled: boolean;
  provider: "ollama" | "fixture";
  model: string;
}

/** The draft job queued after the import, with the same provider choice as Generate Draft. */
export function useFollowUp() {
  const config = useConfig();
  const ollama = useOllama();
  const [enabled, setEnabled] = useState(true);
  const [provider, setProvider] = useState<"ollama" | "fixture">("ollama");
  const [chosen, setModel] = useState("");
  const info = ollama.data;
  const defaultModel =
    info?.models.find((m) => m.name === info.default_model || m.name === `${info.default_model}:latest`)?.name ??
    info?.models[0]?.name ??
    "";
  const model = chosen || defaultModel;
  const providers = config.data?.providers ?? ["ollama"];
  const ready = !enabled || provider === "fixture" || (!!info?.available && !!model);
  return {
    enabled, setEnabled, provider, setProvider, model, setModel, info, providers, ready,
    body: enabled ? { provider, model: provider === "ollama" ? model : null } : null,
  };
}

export function FollowUpChooser({
  followUp,
  mode,
  disabled,
  fixed,
}: {
  followUp: ReturnType<typeof useFollowUp>;
  mode: ImportMode;
  disabled?: boolean;
  /** Only the provider and model (the job always runs). */
  fixed?: boolean;
}) {
  const uid = useId();
  const f = followUp;
  return (
    <fieldset className="space-y-2 rounded-lg border p-3" disabled={disabled}>
      <legend className="px-1 text-sm font-medium">{fixed ? "Model" : "After the import"}</legend>
      <label className={cn("flex items-start gap-2 text-sm", fixed && "hidden")}>
        <input type="checkbox" className="mt-1" checked={f.enabled} onChange={(e) => f.setEnabled(e.target.checked)} />
        <span>
          {mode === "script"
            ? "Then have the model write each scene's visual description (your narration is kept as written)."
            : "Then have the model write the outline and script from the notes."}
        </span>
      </label>
      {f.enabled ? (
        <>
          {f.providers.includes("fixture") ? (
            <div className="flex flex-wrap gap-3 text-sm">
              <label className="flex items-center gap-2">
                <input type="radio" name={`${uid}-provider`} checked={f.provider === "ollama"} onChange={() => f.setProvider("ollama")} />
                Local Ollama
              </label>
              <label className="flex items-center gap-2">
                <input type="radio" name={`${uid}-provider`} checked={f.provider === "fixture"} onChange={() => f.setProvider("fixture")} />
                Offline fixture (test placeholder text)
              </label>
            </div>
          ) : null}
          {f.provider === "ollama" ? (
            f.info && !f.info.available ? (
              <p className="text-sm text-danger">{f.info.reason ?? "Ollama is not available."} The import itself still works.</p>
            ) : (
              <ModelSelector info={f.info} value={f.model} onChange={f.setModel} />
            )
          ) : null}
        </>
      ) : (
        <p className="text-xs text-muted-foreground">
          You can start it later with Generate Draft ({mode === "script" ? "Storyboard only" : "Outline"}).
        </p>
      )}
    </fieldset>
  );
}

/** "Import text…" on the Draft page. */
export function ImportTextButton({
  projectId,
  size,
  initial,
  defaultOpen = false,
}: {
  projectId: string;
  size?: "sm" | "lg";
  /** Text handed over by the New project form after a refused import. */
  initial?: { mode: ImportMode; markdown: string } | null;
  defaultOpen?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <>
      <Button variant="outline" size={size} onClick={() => setOpen(true)}>
        <Upload aria-hidden /> Import text…
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-3xl">
          <DialogHeader>
            <DialogTitle>Import your own text</DialogTitle>
            <DialogDescription>
              Your script becomes the draft word for word, or your notes become the material the model writes the draft
              from. The engine checks the text first; nothing is written until you import.
            </DialogDescription>
          </DialogHeader>
          {open ? <ImportForm projectId={projectId} initial={initial ?? null} onDone={() => setOpen(false)} /> : null}
        </DialogContent>
      </Dialog>
    </>
  );
}

function initialState(initial: { mode: ImportMode; markdown: string } | null): ImportComposerState {
  if (!initial) return emptyImportState();
  return { ...emptyImportState(initial.mode), source: "upload", file: { name: "your text", text: initial.markdown } };
}

function ImportForm({
  projectId,
  initial,
  onDone,
}: {
  projectId: string;
  initial: { mode: ImportMode; markdown: string } | null;
  onDone: () => void;
}) {
  const qc = useQueryClient();
  const router = useRouter();
  const view = useQuery({ queryKey: qk.importView(projectId), queryFn: () => api.importView(projectId) });
  const [state, setState] = useState<ImportComposerState>(() => initialState(initial));
  const [previewed, setPreviewed] = useState<{ key: string; result: DraftImportResult } | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [confirmingNotes, setConfirmingNotes] = useState(false);
  const followUp = useFollowUp();
  const v: ImportView | undefined = view.data;
  const markdown = composerMarkdown(state);
  const key = `${state.mode}\u0000${markdown ?? ""}\u0000${v?.revision ?? ""}`;
  const fresh = previewed?.key === key ? previewed.result : null;
  const problem = composerProblem(state);
  const blocked = state.mode === "script" && v?.script_blocked ? v.script_blocked.reason : null;

  const preview = useMutation({
    mutationFn: () =>
      api.importPreview(projectId, { expected_revision: v!.revision!, mode: state.mode, markdown: markdown! }),
    onSuccess: (r) => setPreviewed({ key, result: r.result }),
  });
  // Notes with the draft step over a person's outline/script: the person confirms the files.
  const replacesEdits = state.mode === "notes" && followUp.enabled && (v?.protected.length ?? 0) > 0;
  const run = useMutation({
    mutationFn: () =>
      api.importText(projectId, {
        expected_revision: v!.revision!,
        mode: state.mode,
        markdown: markdown!,
        confirm_replace: state.mode === "script" && !!v?.draft_exists,
        ...(replacesEdits ? { confirm_replace_edits: true } : {}),
        follow_up: followUp.body,
      }),
    onSuccess: (r) => {
      setConfirming(false);
      setConfirmingNotes(false);
      void qc.invalidateQueries({ queryKey: qk.project(projectId) });
      void qc.invalidateQueries({ queryKey: qk.projects });
      void qc.invalidateQueries({ queryKey: ["jobs"] });
      announce(r);
      onDone();
      if (r.follow_up) router.push(`/projects/${encodeURIComponent(projectId)}?job=${r.follow_up.job_id}`);
    },
    onError: () => {
      setConfirming(false);
      setConfirmingNotes(false);
    },
  });

  const canAct = !!v?.can_import && !!v.revision && !problem && !blocked && !run.isPending;
  const startImport = () =>
    state.mode === "script" && v?.draft_exists
      ? setConfirming(true)
      : replacesEdits
        ? setConfirmingNotes(true)
        : run.mutate();

  return (
    <div className="space-y-4">
      {view.isLoading ? <p className="text-sm text-muted-foreground">Checking the project…</p> : null}
      {view.isError ? <ImportErrorBox error={view.error} /> : null}
      {v && !v.can_import ? (
        <p role="status" className="rounded-md border bg-muted px-3 py-2 text-sm">
          <strong>Importing is not available.</strong> {v.reason}
        </p>
      ) : null}
      {v?.source_notes?.state === "changed" || v?.source_notes?.state === "missing" ? (
        <p role="status" className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-950">
          The project&apos;s source notes were {v.source_notes.state === "changed" ? "changed" : "removed"} outside the
          engine. Import notes again before generating the draft.
        </p>
      ) : null}
      <ImportComposer
        value={state}
        onChange={setState}
        disabled={run.isPending}
        scriptBlocked={v?.script_blocked ? `${v.script_blocked.reason}${v.script_blocked.paths.length ? ` (${v.script_blocked.paths.join(", ")})` : ""}` : null}
      />
      {replacesEdits ? (
        <p role="status" className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-950">
          A person wrote or edited this project&apos;s draft ({v!.protected.join(", ")}). Writing the draft from your
          notes replaces it: you will be asked to confirm.
        </p>
      ) : null}
      <FollowUpChooser followUp={followUp} mode={state.mode} disabled={run.isPending} />
      {preview.error ? <ImportErrorBox error={preview.error} /> : null}
      {run.error ? <ImportErrorBox error={run.error} /> : null}
      {fresh ? <ImportPreview result={fresh} /> : null}
      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" variant="outline" disabled={!canAct || preview.isPending} onClick={() => preview.mutate()}>
          <Eye aria-hidden /> {preview.isPending ? "Checking…" : "Preview"}
        </Button>
        <Button type="button" disabled={!canAct || !followUp.ready} onClick={startImport}>
          <Upload aria-hidden /> {run.isPending ? "Importing…" : state.mode === "script" ? "Import script" : "Import notes"}
        </Button>
      </div>
      {problem && markdown !== null ? <p className="text-right text-sm text-danger">{problem}</p> : null}
      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title="Replace the current draft?"
        description="Importing your script replaces the project's outline, script and storyboard draft. An approval becomes out of date. Nothing else is deleted."
        confirmLabel="Replace the draft"
        cancelLabel="Cancel"
        destructive
        pending={run.isPending}
        onConfirm={() => run.mutate()}
      >
        {fresh?.replaced_edits.length ? (
          <p className="text-sm">Your own edits in {fresh.replaced_edits.join(", ")} will be replaced.</p>
        ) : v?.edited.length ? (
          <p className="text-sm">The draft has a person&apos;s edits in {v.edited.join(", ")}; they will be replaced.</p>
        ) : null}
      </ConfirmDialog>
      <ReplaceEditsConfirm
        open={confirmingNotes}
        onOpenChange={setConfirmingNotes}
        files={v?.protected ?? []}
        pending={run.isPending}
        onConfirm={() => run.mutate()}
      />
    </div>
  );
}

/** The confirmed exception (owner decision, 2026-12-31): a model draft from the notes replaces
 * the files a person wrote or edited. */
export function ReplaceEditsConfirm({
  open,
  onOpenChange,
  files,
  pending,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  files: string[];
  pending?: boolean;
  onConfirm: () => void;
}) {
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={onOpenChange}
      title="Replace your script with a draft from your notes?"
      description="This replaces your script (and outline) with a new model draft written from your notes."
      confirmLabel="Replace and draft"
      cancelLabel="Cancel"
      destructive
      pending={pending}
      onConfirm={onConfirm}
    >
      <p className="text-sm">Files replaced: {files.join(", ")}</p>
    </ConfirmDialog>
  );
}

/** "Write the draft from notes…" on the Draft page, when the project has usable source notes. */
export function RegenerateFromNotesButton({ projectId, size }: { projectId: string; size?: "sm" | "lg" }) {
  const view = useQuery({ queryKey: qk.importView(projectId), queryFn: () => api.importView(projectId) });
  const [open, setOpen] = useState(false);
  if (view.data?.source_notes?.state !== "ok") return null;
  return (
    <>
      <Button variant="outline" size={size} onClick={() => setOpen(true)}>
        <FilePen aria-hidden /> Write the draft from notes…
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-xl">
          <DialogHeader>
            <DialogTitle>Write the draft from your notes</DialogTitle>
            <DialogDescription>
              The model writes a new outline and script from the project&apos;s source notes (
              {view.data.source_notes.characters?.toLocaleString() ?? "?"} characters), then the storyboard.
            </DialogDescription>
          </DialogHeader>
          {open ? <RegenerateForm projectId={projectId} view={view.data} onDone={() => setOpen(false)} /> : null}
        </DialogContent>
      </Dialog>
    </>
  );
}

function RegenerateForm({ projectId, view, onDone }: { projectId: string; view: ImportView; onDone: () => void }) {
  const qc = useQueryClient();
  const router = useRouter();
  const followUp = useFollowUp();
  const [confirming, setConfirming] = useState(false);
  const files = view.protected;
  const run = useMutation({
    mutationFn: () =>
      api.regenerateFromNotes(projectId, {
        expected_revision: view.revision!,
        provider: followUp.provider,
        model: followUp.provider === "ollama" ? followUp.model : null,
        ...(files.length ? { confirm_replace_edits: true } : {}),
      }),
    onSuccess: (r) => {
      setConfirming(false);
      void qc.invalidateQueries({ queryKey: qk.project(projectId) });
      void qc.invalidateQueries({ queryKey: ["jobs"] });
      toast.success("Writing the draft from your notes…");
      onDone();
      router.push(`/projects/${encodeURIComponent(projectId)}?job=${r.job_id}`);
    },
    onError: () => setConfirming(false),
  });
  const ready = !!view.can_import && !!view.revision && (followUp.provider === "fixture" || (!!followUp.info?.available && !!followUp.model));
  return (
    <div className="space-y-4">
      {!view.can_import ? (
        <p role="status" className="rounded-md border bg-muted px-3 py-2 text-sm">
          {view.reason}
        </p>
      ) : null}
      {files.length ? (
        <p role="status" className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-950">
          A person wrote or edited this draft ({files.join(", ")}). It will be replaced: you will be asked to confirm.
        </p>
      ) : null}
      <FollowUpChooser followUp={followUp} mode="notes" disabled={run.isPending} fixed />
      {run.error ? <ImportErrorBox error={run.error} /> : null}
      <div className="flex justify-end">
        <Button type="button" disabled={!ready || run.isPending} onClick={() => (files.length ? setConfirming(true) : run.mutate())}>
          {run.isPending ? "Starting…" : "Write the draft"}
        </Button>
      </div>
      <ReplaceEditsConfirm open={confirming} onOpenChange={setConfirming} files={files} pending={run.isPending} onConfirm={() => run.mutate()} />
    </div>
  );
}

/** A short, truthful summary toast of an import (and its follow-up job). */
export function announce(r: ImportRunResult) {
  const parts = [
    r.result.status === "already_current"
      ? "Nothing changed: the draft already has this text."
      : r.result.mode === "notes"
        ? "Notes imported."
        : `Script imported: ${r.result.sections.length} sections, ${r.result.scenes} scenes.`,
  ];
  if (r.follow_up) {
    parts.push(r.follow_up.from_stage === "storyboard" ? "Writing the scenes' visual descriptions…" : "Writing the draft from your notes…");
    if (r.follow_up.replaced_edits.length) parts.push(`It replaces ${r.follow_up.replaced_edits.join(", ")}.`);
  }
  if (r.follow_up_error) {
    toast.warning(`${parts.join(" ")} The next step did not start: ${r.follow_up_error.message}`, { duration: 15_000 });
    return;
  }
  toast.success(parts.join(" "), { duration: 10_000 });
}
