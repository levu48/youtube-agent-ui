import Link from "next/link";
import { Play, RefreshCw } from "lucide-react";

import { Button } from "@/components/ui/button";
import type { VisualsView } from "@/lib/api";

/** The visual plan was made for another version of the draft (the engine's `plan_fresh`). */
export function planStale(view: VisualsView): boolean {
  return view.plan !== null && view.report.plan_fresh === false;
}

/** Selection entries for scenes the draft no longer has (engine D-138). */
export function unknownSelectionScenes(view: VisualsView): string[] {
  return Array.isArray(view.selection_unknown_scenes) ? view.selection_unknown_scenes : [];
}

/** Why visuals edits are refused while the plan is stale, or null. The engine refuses every
 * `visuals-edit` (shots, clearances, bypasses) until the plan matches the draft. */
export function planEditBlock(view: VisualsView): string | null {
  return planStale(view) ? "The visual plan is out of date: plan visuals again first (see the notice above)." : null;
}

/** Shown when the draft changed after the visuals were planned. "Plan visuals again" runs the
 * same `visuals-plan` job as the first plan; the engine (D-138) also removes selection entries
 * for scenes the draft no longer has and keeps every other choice. */
export function PlanOutdatedBanner({
  view,
  g1Current,
  draftHref,
  disabledReason,
  pending,
  onPlan,
}: {
  view: VisualsView;
  g1Current: boolean;
  draftHref: string;
  disabledReason: string | null;
  pending: boolean;
  onPlan: () => void;
}) {
  const stale = planStale(view);
  const unknown = unknownSelectionScenes(view);
  if (!view.plan || (!stale && unknown.length === 0)) return null;
  return (
    <section
      role="status"
      aria-labelledby="plan-outdated-h"
      className="space-y-2 rounded-[var(--radius-card)] border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950"
    >
      <h2 id="plan-outdated-h" className="flex items-center gap-2 text-base font-semibold">
        <RefreshCw aria-hidden className="size-5" />
        {stale ? "The visual plan is from an earlier version of the draft" : "The image selection lists scenes the draft no longer has"}
      </h2>
      {stale ? (
        <p>
          The draft changed after the visuals were planned, so the plan no longer matches its scenes. Until the visuals
          are planned again, the engine refuses every visuals edit: choosing images, clearing rights and bypasses.
        </p>
      ) : null}
      {unknown.length ? (
        <p>
          The image selection still lists {unknown.length === 1 ? "a scene" : "scenes"} the draft no longer has:{" "}
          <span className="font-mono">{unknown.join(", ")}</span>.
        </p>
      ) : null}
      <p>
        Planning again keeps your image choices for scenes that still exist and removes the others. Choices for a scene
        whose content changed are kept and checked again by the engine.
      </p>
      {g1Current ? (
        <Button onClick={onPlan} disabled={Boolean(disabledReason) || pending} title={disabledReason ?? undefined}>
          <Play aria-hidden /> {pending ? "Starting…" : "Plan visuals again"}
        </Button>
      ) : (
        <p className="flex flex-wrap items-center gap-2">
          The draft must be approved (gate G1) before the visuals can be planned again.
          <Button asChild variant="outline" size="sm">
            <Link href={draftHref}>Open the draft</Link>
          </Button>
        </p>
      )}
    </section>
  );
}
