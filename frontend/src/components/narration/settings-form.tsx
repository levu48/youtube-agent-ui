"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Headphones, Save } from "lucide-react";
import { useId, useState } from "react";
import { toast } from "sonner";

import { overridesText, type PreviewControl } from "@/components/narration/preview";
import { StatusBadge } from "@/components/status-badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  ApiError,
  api,
  type CatalogVoice,
  type NarrationSettingChanges,
  type NarrationSettings,
  type NarrationStudio,
} from "@/lib/api";
import { rightsPresentation } from "@/lib/narration-status";
import { qk } from "@/lib/queries";

const selectClass =
  "h-10 w-full rounded-lg border border-input bg-surface px-3 text-sm focus-visible:outline-2 focus-visible:outline-focus disabled:opacity-60";

const NUMBERS: { key: keyof NarrationSettings; label: string; unit: string; step: number; help: string }[] = [
  { key: "speed", label: "Speed", unit: "×", step: 0.05, help: "Speaking speed." },
  { key: "pause_sentence_ms", label: "Pause after a sentence", unit: "ms", step: 50, help: "After . ! ? or …" },
  {
    key: "pause_paragraph_ms",
    label: "Pause between paragraphs",
    unit: "ms",
    step: 50,
    help: "Also at the end of every scene.",
  },
  { key: "pause_comma_ms", label: "Pause at a comma", unit: "ms", step: 10, help: "Between clauses of 3+ words; 0 is off." },
  {
    key: "pause_semicolon_ms",
    label: "Pause at a semicolon",
    unit: "ms",
    step: 10,
    help: "Between clauses of 3+ words; 0 is off.",
  },
  { key: "target_lufs", label: "Loudness target", unit: "LUFS", step: 0.5, help: "Integrated loudness (EBU R128)." },
];

/** The voices of a provider that speak the project's language, as the engine lists them. */
function voicesFor(view: NarrationStudio, provider: string): CatalogVoice[] {
  const cat = view.voices[provider];
  const lang = view.language;
  return (cat?.voices ?? []).filter((v) => !lang || v.language === lang);
}

/**
 * The project's narration settings (decision 4), written only by the engine
 * (`narration-settings`). Ranges are the engine's (`limits`); the engine validates every value
 * again and the CLI and `resume` use the same settings. Render it with `key={view.revision}`:
 * a new revision (another tab, the CLI, a job) starts the form afresh, while a refetch of the
 * same revision keeps what the reviewer is typing.
 */
export function SettingsForm({
  view,
  projectId,
  block,
  preview = null,
  previewBlock = null,
}: {
  view: NarrationStudio;
  projectId: string;
  block: string | null;
  /** Hear unsaved settings on one scene (engine D-126): sent as overrides, never saved. */
  preview?: PreviewControl | null;
  previewBlock?: string | null;
}) {
  const id = useId();
  const [previewScene, setPreviewScene] = useState(view.scenes[0]?.scene_id ?? "");
  const [askedHere, setAskedHere] = useState<string | null>(null);
  const qc = useQueryClient();
  const current = view.settings;
  const [draft, setDraft] = useState<NarrationSettings | null>(current);
  const save = useMutation({
    mutationFn: (changes: NarrationSettingChanges) =>
      api.narrationSettings(projectId, { expected_revision: view.revision, settings: changes }),
    onSuccess: (r) => {
      if (r.narration) qc.setQueryData(qk.studio(projectId), r.narration);
      else void qc.invalidateQueries({ queryKey: qk.studio(projectId) });
      toast.success(r.result.status === "already_current" ? "No change: the settings were already these." : "Narration settings saved");
      if (r.result.refresh_required) toast.info("Saved. Reloading the studio to read the new state.");
    },
    onError: (e) => {
      if (e instanceof ApiError && ["revision_conflict", "recovery_required"].includes(e.code)) {
        void qc.invalidateQueries({ queryKey: qk.studio(projectId) });
      }
    },
  });
  if (!draft || !current) {
    return (
      <p className="text-sm text-danger">
        The project&apos;s narration settings cannot be read: {view.settings_problem ?? "unknown problem"}. Fix them in the CLI
        (<code>ytagent narration-settings --reset</code>).
      </p>
    );
  }
  // A project saved with the fixture engine while fixture providers are now refused: the saved
  // value is shown (disabled, so the select never holds a value it does not list), and saving
  // is allowed only once the reviewer switches to Local. Nothing fixture can be run or chosen.
  const fixtureRefused = !view.fixture_allowed;
  const stuckOnFixture = fixtureRefused && current.provider === "fixture";
  const providers = view.fixture_allowed || stuckOnFixture ? ["local", "fixture"] : ["local"];
  const voices = voicesFor(view, draft.provider);
  const savedVoiceUnlisted = draft.voice !== "default" && !voices.some((v) => v.id === draft.voice);
  const fixtureDraft = fixtureRefused && draft.provider === "fixture";
  const useLocal = () => setDraft({ ...draft, provider: "local", voice: "default" });
  const changes: NarrationSettingChanges = {};
  for (const k of Object.keys(draft) as (keyof NarrationSettings)[]) {
    if (k in current && draft[k] !== current[k]) (changes as Record<string, unknown>)[k] = draft[k];
  }
  const dirty = Object.keys(changes).length > 0;
  const limit = (k: string) => view.limits[k]?.range ?? [null, null];
  const invalid = fixtureDraft || NUMBERS.some(({ key }) => {
    const v = draft[key] as number;
    const [lo, hi] = limit(key);
    return !Number.isFinite(v) || (lo !== null && v < lo) || (hi !== null && v > hi);
  });
  const set = <K extends keyof NarrationSettings>(k: K, v: NarrationSettings[K]) => setDraft({ ...draft, [k]: v });
  const chosen = voices.find((v) => v.id === draft.voice) ?? voices.find((v) => v.default && draft.voice === "default");
  const err = save.error instanceof ApiError ? save.error : null;

  return (
    <form
      aria-labelledby={`${id}-h`}
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (dirty && !invalid) save.mutate(changes);
      }}
    >
      <h2 id={`${id}-h`} className="text-base font-semibold">
        Voice and settings
      </h2>
      <p className="text-sm text-muted-foreground">
        Saved in the project for the engine; the CLI and <code>resume</code> narrate with the same settings.
        {view.settings_source === "default" ? " The engine's defaults are in use." : null}
      </p>
      {fixtureDraft ? (
        <div role="status" className="space-y-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
          <p>
            This project is saved with the fixture voice engine (test tones), which this app does not allow
            (<code>YTA_ALLOW_FIXTURE_PROVIDER</code> is off). Nothing can be narrated with it. Switch to Local and save to
            narrate with Piper.
          </p>
          <Button type="button" variant="outline" size="sm" onClick={useLocal} disabled={Boolean(block) || save.isPending}>
            Switch to Local (Piper)
          </Button>
        </div>
      ) : null}
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor={`${id}-provider`}>Voice engine</Label>
          <select
            id={`${id}-provider`}
            className={selectClass}
            value={draft.provider}
            disabled={Boolean(block) || save.isPending}
            onChange={(e) => setDraft({ ...draft, provider: e.target.value as NarrationSettings["provider"], voice: "default" })}
          >
            {providers.map((p) => (
              <option key={p} value={p} disabled={p === "fixture" && fixtureRefused}>
                {p === "local"
                  ? "Local (Piper, offline)"
                  : fixtureRefused
                    ? "Fixture (saved; not allowed here)"
                    : "Fixture (test tones, never publishable)"}
              </option>
            ))}
          </select>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor={`${id}-voice`}>Voice</Label>
          <select
            id={`${id}-voice`}
            className={selectClass}
            value={draft.voice}
            disabled={Boolean(block) || save.isPending}
            aria-describedby={`${id}-voice-facts`}
            onChange={(e) => set("voice", e.target.value)}
          >
            <option value="default">Default for the language</option>
            {savedVoiceUnlisted ? (
              <option value={draft.voice} disabled>
                {draft.voice} (saved; not offered here)
              </option>
            ) : null}
            {voices.map((v) => (
              <option key={v.id} value={v.id}>
                {v.id}
                {v.installed ? "" : " (not installed)"}
              </option>
            ))}
          </select>
          <div id={`${id}-voice-facts`} className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            {chosen ? (
              <>
                <StatusBadge presentation={rightsPresentation(chosen.rights)} prefix="Voice rights" />
                <span>{chosen.installed ? "Installed" : "Not installed"}</span>
                <span>{chosen.licence}</span>
              </>
            ) : null}
          </div>
        </div>
        {NUMBERS.map(({ key, label, unit, step, help }) => {
          const [lo, hi] = limit(key);
          return (
            <div key={key} className="space-y-1.5">
              <Label htmlFor={`${id}-${key}`}>
                {label} ({unit})
              </Label>
              <Input
                id={`${id}-${key}`}
                type="number"
                inputMode="decimal"
                step={step}
                min={lo ?? undefined}
                max={hi ?? undefined}
                value={Number.isFinite(draft[key] as number) ? String(draft[key]) : ""}
                disabled={Boolean(block) || save.isPending}
                aria-describedby={`${id}-${key}-help`}
                onChange={(e) => set(key, (e.target.value === "" ? Number.NaN : Number(e.target.value)) as never)}
              />
              <p id={`${id}-${key}-help`} className="text-xs text-muted-foreground">
                {help} Engine range {lo ?? "…"} to {hi ?? "…"}
                {view.limits[key]?.default !== undefined ? `, default ${view.limits[key]?.default}` : ""}.
              </p>
            </div>
          );
        })}
      </div>
      {err ? (
        <div role="alert" className="rounded-lg border border-red-300 bg-red-50 p-3 text-sm text-danger">
          {err.message}
        </div>
      ) : null}
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" disabled={!dirty || invalid || Boolean(block) || save.isPending} title={block ?? undefined}>
          <Save aria-hidden /> {save.isPending ? "Saving…" : "Save settings"}
        </Button>
        {dirty ? (
          <Button type="button" variant="outline" onClick={() => setDraft(current)} disabled={save.isPending}>
            Discard changes
          </Button>
        ) : null}
        {invalid && !fixtureDraft ? <span className="text-sm text-danger">A value is outside the engine&apos;s range.</span> : null}
      </div>
      {preview && dirty && !invalid && view.scenes.length ? (
        <div className="space-y-2 rounded-lg border border-dashed p-3">
          <p className="text-sm">
            Hear these unsaved settings ({overridesText(changes)}) on one scene before saving. They are used for this preview
            only and never saved; the preview appears under its scene.
          </p>
          <div className="flex flex-wrap items-end gap-3">
            <div className="space-y-1.5">
              <Label htmlFor={`${id}-pscene`}>Scene</Label>
              <select
                id={`${id}-pscene`}
                className={`${selectClass} min-w-40`}
                value={previewScene}
                onChange={(e) => setPreviewScene(e.target.value)}
              >
                {view.scenes.map((sc) => (
                  <option key={sc.scene_id} value={sc.scene_id}>
                    {sc.index}. {sc.scene_id}
                  </option>
                ))}
              </select>
            </div>
            <Button
              type="button"
              variant="outline"
              disabled={Boolean(previewBlock) || preview.pending !== null || !previewScene}
              title={previewBlock ?? undefined}
              onClick={() => {
                setAskedHere(previewScene);
                preview.run(previewScene, changes);
              }}
            >
              <Headphones aria-hidden /> {preview.pending && askedHere === preview.pending ? "Synthesising…" : "Preview with these settings"}
            </Button>
          </div>
          {preview.error && askedHere === preview.error.sceneId ? (
            <p role="alert" className="text-sm text-danger">
              The preview was not made: {preview.error.error.message}
            </p>
          ) : null}
        </div>
      ) : null}
    </form>
  );
}
