"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { PencilLine, RefreshCw } from "lucide-react";
import { useId, useState } from "react";
import { toast } from "sonner";

import { LineField, TextField } from "@/components/research/fields";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { clearanceFor } from "@/components/visuals/candidate-gallery";
import { ApiError, IMPORT_KINDS, api, type VisualCandidate, type VisualsView } from "@/lib/api";
import { qk } from "@/lib/queries";
import { humanize } from "@/lib/status";

const OPTIONAL = ["title", "source_url", "creator", "license_name", "license_url", "attribution"] as const;
type Optional = (typeof OPTIONAL)[number];
type Kind = (typeof IMPORT_KINDS)[number];

/** What the dialog was opened on: a later change to the image or the visuals locks it. */
export interface DetailsTarget {
  candidate: VisualCandidate;
  sha256: string;
  revision: string;
}

function current(view: VisualsView, id: string): VisualCandidate | null {
  for (const items of Object.values(view.candidates)) for (const c of items) if (c.id === id) return c;
  return null;
}

export function detailsChange(t: DetailsTarget, view: VisualsView): string | null {
  const now = current(view, t.candidate.id);
  if (!now || now.sha256 !== t.sha256 || !view.catalog_trusted) {
    return "This image changed since the dialog opened. Close it and open it again.";
  }
  if (view.revision !== t.revision) {
    return "The visuals changed since the dialog opened (the CLI, a job or another tab). Close it and open it again.";
  }
  return null;
}

const https = (v: string) => !v.trim() || /^https:\/\/\S+$/i.test(v.trim());

/** Change an imported image's kind, provenance, creator, licence and links. The engine has no
 * edit for these: the backend imports the original the engine stored for this image again,
 * for the same scene, with the new details (`visuals-import --stdin`), which replaces the
 * candidate. Provenance and attribution are not in the engine's visuals state, so they are
 * asked for again rather than guessed. */
export function EditDetailsDialog({
  target,
  view,
  projectId,
  block,
  onClose,
}: {
  target: DetailsTarget;
  view: VisualsView;
  projectId: string;
  block: string | null;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const id = useId();
  const c = target.candidate;
  const r = c.rights ?? { status: "" };
  const [kind, setKind] = useState<Kind>((IMPORT_KINDS as readonly string[]).includes(c.kind) ? (c.kind as Kind) : "archival");
  const [provenance, setProvenance] = useState("");
  const [opt, setOpt] = useState<Record<Optional, string>>({
    title: c.title ?? "",
    source_url: c.source_page_url ?? "",
    creator: r.creator ?? "",
    license_name: r.license_name ?? "",
    license_url: r.license_url ?? "",
    attribution: "",
  });
  const [fields, setFields] = useState<Record<string, string>>({});
  const set = (k: Optional, v: string) => setOpt((o) => ({ ...o, [k]: v }));
  const cleared = clearanceFor(view, c.id);
  const changed = detailsChange(target, view);

  const problem =
    block ??
    changed ??
    (provenance.trim().length < 10
      ? "Describe where the image comes from (at least 10 characters)."
      : !https(opt.source_url) || !https(opt.license_url)
        ? "Links must start with https://."
        : null);

  const m = useMutation({
    mutationFn: () => {
      const extra: Partial<Record<Optional, string>> = {};
      for (const k of OPTIONAL) if (opt[k].trim()) extra[k] = opt[k].trim();
      return api.visualsReimport(projectId, c.id, {
        expected_revision: target.revision,
        expected_sha256: target.sha256,
        kind,
        provenance: provenance.trim(),
        ...extra,
      });
    },
    onSuccess: (res) => {
      qc.setQueryData(qk.visuals(projectId), res.visuals);
      if (res.result.replaced) {
        toast.success(`Details of ${c.id} changed; it needs a rights review again`);
      } else {
        toast.warning(
          `The engine stored the image as a new candidate, ${res.result.candidate_id}; ${c.id} is unchanged. Check both in ${res.result.scene_id}.`,
        );
      }
      onClose();
    },
    onError: (e) => {
      setFields(e instanceof ApiError ? e.fields : {});
      if (e instanceof ApiError && ["revision_conflict", "recovery_required", "image_changed"].includes(e.code)) {
        void qc.invalidateQueries({ queryKey: qk.visuals(projectId) });
      }
    },
  });

  return (
    <Dialog open onOpenChange={(o) => (o ? null : onClose())}>
      <DialogContent className="max-h-[90vh] max-w-xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Edit image details</DialogTitle>
          <DialogDescription>
            {c.title ?? c.id} in {c.scene_id}. The engine imports the original it stored for this image again, with these
            details, and replaces the candidate. Empty fields are cleared.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          {cleared ? (
            <p role="note" className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-warning">
              This image has a recorded rights clearance. New details change its rights evidence, so that clearance stops
              counting: record a new one afterwards.
            </p>
          ) : (
            <p className="text-sm text-muted-foreground">The image stays in manual review: clear its rights afterwards.</p>
          )}
          <div className="space-y-1">
            <Label htmlFor={`${id}-kind`}>Kind</Label>
            <select
              id={`${id}-kind`}
              value={kind}
              onChange={(e) => setKind(e.target.value as Kind)}
              className="w-full rounded-md border bg-surface px-2 py-1.5 text-sm"
            >
              {IMPORT_KINDS.map((k) => (
                <option key={k} value={k}>
                  {humanize(k)}
                </option>
              ))}
            </select>
            {fields.kind ? <p className="text-xs text-danger">{fields.kind}</p> : null}
          </div>
          <TextField
            label="Provenance"
            value={provenance}
            onChange={setProvenance}
            required
            rows={2}
            max={2000}
            hint="Where the image comes from and why you may use it (at least 10 characters). The engine does not show the provenance recorded before, so write it again."
          />
          {fields.provenance ? <p className="text-xs text-danger">{fields.provenance}</p> : null}
          <div className="grid gap-3 sm:grid-cols-2">
            <LineField label="Title" value={opt.title} onChange={(v) => set("title", v)} />
            <LineField label="Creator" value={opt.creator} onChange={(v) => set("creator", v)} max={300} />
            <LineField label="Source URL" value={opt.source_url} onChange={(v) => set("source_url", v)} max={2000} placeholder="https://" />
            <LineField label="Licence name" value={opt.license_name} onChange={(v) => set("license_name", v)} />
            <LineField label="Licence URL" value={opt.license_url} onChange={(v) => set("license_url", v)} max={2000} placeholder="https://" />
            <LineField
              label="Attribution"
              value={opt.attribution}
              onChange={(v) => set("attribution", v)}
              max={1000}
              hint={r.credit_line ? `Current credit line: ${r.credit_line}` : "Not shown by the engine; leave empty for none."}
            />
          </div>
          {Object.entries(fields)
            .filter(([k]) => k !== "provenance" && k !== "kind")
            .map(([k, msg]) => (
              <p key={k} className="text-xs text-danger">
                {humanize(k)}: {msg}
              </p>
            ))}
        </div>
        {m.error ? (
          <div role="alert" className="space-y-2 text-sm text-danger">
            <p>{(m.error as Error).message}</p>
            {m.error instanceof ApiError && ["revision_conflict", "image_changed"].includes(m.error.code) ? (
              <Button size="sm" variant="outline" onClick={onClose}>
                <RefreshCw aria-hidden /> Close and check the latest visuals
              </Button>
            ) : null}
          </div>
        ) : null}
        <DialogFooter>
          {problem ? (
            <p id={`${id}-problem`} role="status" className="mr-auto text-xs text-muted-foreground">
              {problem}
            </p>
          ) : null}
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            onClick={() => m.mutate()}
            disabled={Boolean(problem) || m.isPending}
            aria-describedby={problem ? `${id}-problem` : undefined}
          >
            <PencilLine aria-hidden /> {m.isPending ? "Saving…" : "Save details"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
