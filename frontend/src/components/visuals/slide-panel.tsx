"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, Minus, Plus, Presentation, Save, Sparkles } from "lucide-react";
import { useId, useState } from "react";
import { toast } from "sonner";

import { REVIEWER_HINT } from "@/components/research/fields";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { VisualsError } from "@/components/visuals/visuals-error";
import { useVisualsEdit } from "@/hooks/use-visuals-edit";
import {
  ApiError,
  api,
  candidateImageUrl,
  type ShotChoice,
  type SlideLimits,
  type SlidePlacement,
  type VisualCandidate,
  type VisualsOperation,
  type VisualsView,
} from "@/lib/api";
import { qk, useConfig, useOllama } from "@/lib/queries";

/** The engine's limits (engine D-140) when an older backend does not report them. */
const FALLBACK_LIMITS: SlideLimits = { heading: 80, bullet: 90, bullets: 6, seconds: [2, 30], default_seconds: 5 };

const PLACES: { value: SlidePlacement; label: string }[] = [
  { value: "beginning", label: "Beginning of the scene" },
  { value: "end", label: "End of the scene" },
  { value: "whole", label: "Whole scene (the only image)" },
];

const selectClass =
  "h-9 w-full rounded-lg border border-input bg-surface px-3 text-sm focus-visible:outline-2 focus-visible:outline-focus disabled:opacity-60";

export function isSlide(c: Pick<VisualCandidate, "source_type">): boolean {
  return c.source_type === "slide";
}

/** The Markdown subset the engine accepts: one `# heading` and 1–6 `- bullet` lines. */
export function slideMarkdown(heading: string, bullets: string[]): string {
  const lines = [`# ${heading.trim()}`, ...bullets.map((b) => b.trim()).filter(Boolean).map((b) => `- ${b}`)];
  return `${lines.join("\n")}\n`;
}

/** The scene's slide the page works on: the one in the saved shots, else the newest one. */
export function currentSlide(view: VisualsView, sceneId: string): VisualCandidate | null {
  const slides = (view.candidates[sceneId] ?? []).filter(isSlide);
  const shots = savedShots(view, sceneId);
  return slides.find((c) => shots.some((s) => s.candidate_id === c.id)) ?? slides[slides.length - 1] ?? null;
}

function savedShots(view: VisualsView, sceneId: string): ShotChoice[] {
  return view.selection?.scenes.find((s) => s.scene_id === sceneId)?.shots ?? [];
}

/** Where the saved selection shows the slide, from the engine's own shot list. */
export function slidePlacement(shots: ShotChoice[], id: string): { place: SlidePlacement | null; seconds?: number } {
  const i = shots.findIndex((s) => s.candidate_id === id);
  if (i < 0) return { place: null };
  if (shots.length === 1) return { place: "whole" };
  return { place: i === 0 ? "beginning" : "end", seconds: shots[i].duration_seconds };
}

export function SlidePanel({
  view,
  projectId,
  sceneId,
  lang,
  block,
  editBlock,
  onStarted,
  onImageError,
}: {
  view: VisualsView;
  projectId: string;
  sceneId: string;
  lang?: string;
  /** Why no job can start now (a job runs, the project is archived…), or null. */
  block: string | null;
  /** Why no edit can be saved now, or null. */
  editBlock: string | null;
  onStarted: (jobId: string) => void;
  onImageError: (url: string) => void;
}) {
  const current = currentSlide(view, sceneId);
  // The editor starts from the current slide's text; a new slide from the engine resets it.
  return (
    <section aria-labelledby={`slide-${sceneId}`} className="space-y-3 rounded-lg border p-3">
      <h4 id={`slide-${sceneId}`} className="flex items-center gap-1.5 text-sm font-semibold">
        <Presentation aria-hidden className="size-4" /> Slide
      </h4>
      <p className="text-xs text-muted-foreground">
        A text slide (a heading and a few bullet points) shown at the beginning or the end of the scene, or for the whole scene.
        The engine draws it; the text is yours to edit.
      </p>
      <WriteWithModel view={view} projectId={projectId} sceneId={sceneId} block={block} onStarted={onStarted} />
      <SlideEditor
        key={current ? `${current.id}:${current.sha256}` : "new"}
        view={view}
        projectId={projectId}
        sceneId={sceneId}
        lang={lang}
        current={current}
        block={editBlock}
        onImageError={onImageError}
      />
    </section>
  );
}

function WriteWithModel({
  view,
  projectId,
  sceneId,
  block,
  onStarted,
}: {
  view: VisualsView;
  projectId: string;
  sceneId: string;
  block: string | null;
  onStarted: (jobId: string) => void;
}) {
  const id = useId();
  const qc = useQueryClient();
  const ollama = useOllama();
  const config = useConfig();
  const providers = config.data?.providers ?? ["ollama"];
  const [provider, setProvider] = useState<"ollama" | "fixture">("ollama");
  const [chosenModel, setModel] = useState("");
  const info = ollama.data;
  const models = info?.models ?? [];
  const model =
    chosenModel ||
    (models.find((m) => m.name === info?.default_model || m.name === `${info?.default_model}:latest`)?.name ?? models[0]?.name ?? "");
  const start = useMutation({
    mutationFn: () =>
      api.visualsSlide(projectId, {
        expected_revision: view.revision,
        scene_id: sceneId,
        provider,
        ...(provider === "ollama" ? { model } : {}),
      }),
    onSuccess: (r) => {
      toast.success(`Writing a slide for ${sceneId}`);
      onStarted(r.job_id);
    },
    onError: (e) => {
      if (e instanceof ApiError && ["revision_conflict", "recovery_required"].includes(e.code)) {
        void qc.invalidateQueries({ queryKey: qk.visuals(projectId) });
      }
    },
  });
  const ready = provider !== "ollama" || (Boolean(info?.available) && Boolean(model));
  return (
    <div className="space-y-2">
      {providers.includes("fixture") ? (
        <fieldset className="flex flex-wrap gap-3 text-sm">
          <legend className="sr-only">Who writes the slide for {sceneId}</legend>
          <label className="flex items-center gap-1.5">
            <input type="radio" name={`${id}-provider`} checked={provider === "ollama"} onChange={() => setProvider("ollama")} />
            Local Ollama
          </label>
          <label className="flex items-center gap-1.5">
            <input type="radio" name={`${id}-provider`} checked={provider === "fixture"} onChange={() => setProvider("fixture")} />
            Offline fixture (test placeholder text, never publishable)
          </label>
        </fieldset>
      ) : null}
      {provider === "ollama" ? (
        info && !info.available ? (
          <p className="text-xs text-danger">Ollama is not reachable. Start it, then try again.</p>
        ) : (
          <div className="max-w-xs space-y-1">
            <Label htmlFor={`${id}-model`}>Model</Label>
            <select id={`${id}-model`} className={selectClass} value={model} onChange={(e) => setModel(e.target.value)} disabled={models.length === 0}>
              {models.length === 0 ? <option value="">No models installed</option> : null}
              {models.map((m) => (
                <option key={m.name} value={m.name}>
                  {m.name}
                </option>
              ))}
            </select>
          </div>
        )
      ) : null}
      <Button size="sm" variant="outline" onClick={() => start.mutate()} disabled={Boolean(block) || !ready || start.isPending} title={block ?? undefined}>
        <Sparkles aria-hidden /> Write with the model
        <span className="sr-only">: slide for {sceneId}</span>
      </Button>
      {start.error ? <p role="alert" className="text-sm text-danger">{(start.error as Error).message}</p> : null}
    </div>
  );
}

function SlideEditor({
  view,
  projectId,
  sceneId,
  lang,
  current,
  block,
  onImageError,
}: {
  view: VisualsView;
  projectId: string;
  sceneId: string;
  lang?: string;
  current: VisualCandidate | null;
  block: string | null;
  onImageError: (url: string) => void;
}) {
  const id = useId();
  const limits = view.editing?.slide_limits ?? FALLBACK_LIMITS;
  const [min, max] = limits.seconds;
  const edit = useVisualsEdit(projectId, view.revision);
  const shots = savedShots(view, sceneId);
  const placed = current ? slidePlacement(shots, current.id) : { place: null };
  const others = shots.filter((s) => s.candidate_id !== current?.id && !(view.candidates[sceneId] ?? []).some((c) => c.id === s.candidate_id && isSlide(c)));
  const [heading, setHeading] = useState(current?.slide?.heading ?? "");
  const [bullets, setBullets] = useState<string[]>(current?.slide?.bullets.length ? current.slide.bullets : [""]);
  const [place, setPlace] = useState<SlidePlacement>(placed.place ?? (others.length ? "end" : "whole"));
  const [seconds, setSeconds] = useState(String(placed.seconds ?? limits.default_seconds));
  const [reviewer, setReviewer] = useState("");

  const slide = current?.slide;
  const filled = bullets.map((b) => b.trim()).filter(Boolean);
  const md = slideMarkdown(heading, bullets);
  const changed = !current || md !== slideMarkdown(slide?.heading ?? "", slide?.bullets ?? []);
  const timed = place !== "whole" && others.length > 0;
  const secs = Number(seconds);
  const secondsOk = !timed || (seconds.trim() !== "" && Number.isFinite(secs) && secs >= min && secs <= max);
  const textOk =
    heading.trim().length > 0 &&
    heading.trim().length <= limits.heading &&
    filled.length >= 1 &&
    filled.length <= limits.bullets &&
    filled.every((b) => b.length <= limits.bullet);
  const named = reviewer.trim().length > 0;
  const reviewed = Boolean(
    current && view.selection?.slide_reviews?.some((r) => r.candidate_id === current.id && r.candidate_sha256 === current.sha256),
  );
  const needsReview = Boolean(current && slide?.origin === "llm" && !current.placeholder && !reviewed);
  const off = Boolean(block) || edit.pending;
  const url = current && view.catalog_trusted ? candidateImageUrl(projectId, current) : null;
  const placement = (): Pick<Extract<VisualsOperation, { op: "slide.place" }>, "place" | "duration_seconds"> =>
    timed ? { place, duration_seconds: secs } : { place };

  const run = async (ops: VisualsOperation[], done: string) => {
    try {
      await edit.run(ops);
      toast.success(done);
    } catch {
      /* the error is shown below in the engine's words; the input is kept */
    }
  };
  const save = () =>
    run(
      [
        {
          op: "slide.set",
          scene_id: sceneId,
          markdown: md,
          reviewer: reviewer.trim(),
          ...(current ? { based_on: current.id } : {}),
          ...placement(),
        },
      ],
      `Slide saved for ${sceneId}`,
    );
  const move = () => current && run([{ op: "slide.place", candidate_id: current.id, ...placement() }], `Slide placed for ${sceneId}`);
  const review = () =>
    current?.sha256 &&
    run(
      [{ op: "slide.review", candidate_id: current.id, expected_candidate_sha256: current.sha256, reviewer: reviewer.trim() }],
      `Slide text reviewed for ${sceneId}`,
    );

  return (
    <div className="space-y-3">
      {current ? (
        <div className="flex flex-wrap items-start gap-3">
          <div className="flex h-28 w-48 items-center justify-center overflow-hidden rounded border bg-surface-muted">
            {url ? (
              // eslint-disable-next-line @next/next/no-img-element -- verified bytes from the backend, by hash
              <img src={url} alt={`Slide for ${sceneId}: ${slide?.heading ?? ""}`} className="max-h-full object-contain" onError={() => onImageError(url)} />
            ) : (
              <span className="px-2 text-center text-xs">No stored image</span>
            )}
          </div>
          <div className="space-y-1 text-xs">
            {current.placeholder ? (
              <span className="inline-block rounded border border-amber-300 bg-amber-50 px-1.5 font-medium text-warning">
                Test text from the offline fixture: never publishable. Write your own text and save it.
              </span>
            ) : slide?.origin === "llm" ? (
              <span className={`inline-block rounded border px-1.5 font-medium ${reviewed ? "" : "border-amber-300 bg-amber-50 text-warning"}`}>
                {reviewed ? "Written by the model — reviewed" : "Written by the model — needs your review"}
              </span>
            ) : (
              <span className="inline-block rounded border px-1.5 font-medium">Your text{slide?.author ? ` (${slide.author})` : ""}</span>
            )}
            <p className="text-muted-foreground">
              {placed.place
                ? `In the saved shots: ${PLACES.find((p) => p.value === placed.place)!.label.toLowerCase()}${placed.seconds ? `, ${placed.seconds} s` : ""}`
                : "Not in the saved shots"}
            </p>
            <p className="break-all text-muted-foreground">{current.id}</p>
          </div>
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">No slide for {sceneId} yet. Write one with the model, or type it below.</p>
      )}

      <div className="space-y-1">
        <Label htmlFor={`${id}-heading`}>Heading</Label>
        <Input
          id={`${id}-heading`}
          value={heading}
          lang={lang}
          maxLength={limits.heading}
          onChange={(e) => setHeading(e.target.value.replace(/[\r\n]/g, " "))}
          aria-describedby={`${id}-heading-count`}
        />
        <p id={`${id}-heading-count`} className="text-xs text-muted-foreground">
          {heading.trim().length}/{limits.heading} characters
        </p>
      </div>
      <fieldset className="space-y-2">
        <legend className="text-sm font-medium">Bullet points (1–{limits.bullets})</legend>
        {bullets.map((b, i) => (
          <div key={i} className="flex items-start gap-2">
            <div className="flex-1 space-y-0.5">
              <Input
                aria-label={`Bullet ${i + 1}`}
                value={b}
                lang={lang}
                maxLength={limits.bullet}
                onChange={(e) => setBullets(bullets.map((x, j) => (j === i ? e.target.value.replace(/[\r\n]/g, " ") : x)))}
              />
              <p className="text-xs text-muted-foreground">
                {b.trim().length}/{limits.bullet} characters
              </p>
            </div>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => setBullets(bullets.filter((_, j) => j !== i))}
              disabled={bullets.length <= 1}
              aria-label={`Remove bullet ${i + 1}`}
            >
              <Minus aria-hidden />
            </Button>
          </div>
        ))}
        <Button size="sm" variant="outline" onClick={() => setBullets([...bullets, ""])} disabled={bullets.length >= limits.bullets}>
          <Plus aria-hidden /> Add a bullet
        </Button>
      </fieldset>

      <fieldset className="space-y-1">
        <legend className="text-sm font-medium">Placement</legend>
        <div className="flex flex-wrap gap-3 text-sm">
          {PLACES.map((p) => (
            <label key={p.value} className="flex items-center gap-1.5">
              <input type="radio" name={`${id}-place`} value={p.value} checked={place === p.value} onChange={() => setPlace(p.value)} />
              {p.label}
            </label>
          ))}
        </div>
        {place === "whole" ? (
          <p className="text-xs text-muted-foreground">The slide replaces the scene&apos;s other shots and is shown for the whole scene.</p>
        ) : others.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            {sceneId} has no other saved shot: the slide is shown for the whole scene until you choose other images.
          </p>
        ) : (
          <div className="max-w-[10rem] space-y-1">
            <Label htmlFor={`${id}-seconds`}>Seconds on screen</Label>
            <Input id={`${id}-seconds`} type="number" min={min} max={max} step={0.5} value={seconds} onChange={(e) => setSeconds(e.target.value)} />
            <p className="text-xs text-muted-foreground">
              {min}–{max} s
            </p>
          </div>
        )}
      </fieldset>

      <div className="max-w-sm space-y-1">
        <Label htmlFor={`${id}-reviewer`}>Your name</Label>
        <Input id={`${id}-reviewer`} value={reviewer} maxLength={120} onChange={(e) => setReviewer(e.target.value)} aria-describedby={`${id}-reviewer-hint`} />
        <p id={`${id}-reviewer-hint`} className="text-xs text-muted-foreground">
          {REVIEWER_HINT}
        </p>
      </div>

      <div className="flex flex-wrap gap-2">
        <Button size="sm" onClick={save} disabled={off || !textOk || !secondsOk || !named || !view.catalog_trusted} title={block ?? undefined}>
          <Save aria-hidden /> {current ? "Save the slide" : "Save as a slide"}
          <span className="sr-only">: {sceneId}</span>
        </Button>
        {current && !changed ? (
          <Button size="sm" variant="outline" onClick={move} disabled={off || !secondsOk || !view.catalog_trusted} title={block ?? undefined}>
            Place the slide<span className="sr-only">: {sceneId}</span>
          </Button>
        ) : null}
        {needsReview ? (
          <Button size="sm" variant="outline" onClick={review} disabled={off || changed || !named || !current?.sha256} title={block ?? undefined}>
            <CheckCircle2 aria-hidden /> I reviewed this slide&apos;s text<span className="sr-only">: {sceneId}</span>
          </Button>
        ) : null}
      </div>
      {needsReview && changed ? (
        <p className="text-xs text-muted-foreground">You changed the text: saving it records it as your text, which needs no review.</p>
      ) : null}
      <VisualsError error={edit.error} onReload={() => void edit.reload()} />
    </div>
  );
}
