"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Archive, ArchiveRestore, Trash2 } from "lucide-react";
import { useParams, useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";

import { ConfirmDialog } from "@/components/confirm-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { type Project, api } from "@/lib/api";
import { qk, useEngine } from "@/lib/queries";

/** Engine D-135: deleting needs the engine's `project-delete`. */
export const ARCHIVED_REASON = "This project is archived and read-only. Unarchive it first.";

/** Whether the project is archived (from the shared project query; false until loaded). */
export function useProjectArchived(projectId: string): boolean {
  const q = useQuery({ queryKey: qk.project(projectId), queryFn: () => api.project(projectId), enabled: !!projectId });
  return Boolean(q.data?.archived_at);
}

export const DELETE_COMMAND = "project-delete";

function useRefreshProjects() {
  const qc = useQueryClient();
  return (p?: Project) => {
    if (p) qc.setQueryData(qk.project(p.id), p);
    void qc.invalidateQueries({ queryKey: qk.projects });
  };
}

function message(e: unknown, fallback: string) {
  return e instanceof Error ? e.message : fallback;
}

/** Archive / Delete… for an active project's header. */
export function ProjectManageActions({ project, size = "lg" }: { project: Project; size?: "sm" | "lg" }) {
  const [archiveOpen, setArchiveOpen] = useState(false);
  const refresh = useRefreshProjects();
  const archive = useMutation({
    mutationFn: () => api.archiveProject(project.id),
    onSuccess: (p) => {
      setArchiveOpen(false);
      refresh(p);
      toast.success("Project archived. It is read-only until you unarchive it.");
    },
    onError: (e) => toast.error(message(e, "Could not archive the project")),
  });
  if (project.archived_at) return null;
  return (
    <>
      <Button variant="outline" size={size} onClick={() => setArchiveOpen(true)} disabled={!!project.active_job}>
        <Archive aria-hidden /> Archive
      </Button>
      <DeleteProjectButton project={project} size={size} />
      <ConfirmDialog
        open={archiveOpen}
        onOpenChange={setArchiveOpen}
        title={`Archive ${project.slug}?`}
        description="The project moves to the Archived list and becomes read-only in the studio: you can still open and read it, but nothing can be run or changed until you unarchive it. Its files stay where they are, and the engine CLI can still use them."
        confirmLabel="Archive"
        cancelLabel="Cancel"
        pending={archive.isPending}
        onConfirm={() => archive.mutate()}
      />
    </>
  );
}

/** Shown on every page of an archived project. */
export function ArchivedBanner() {
  const { projectId } = useParams<{ projectId: string }>();
  const q = useQuery({
    queryKey: qk.project(projectId),
    queryFn: () => api.project(projectId),
    enabled: !!projectId,
  });
  const refresh = useRefreshProjects();
  const unarchive = useMutation({
    mutationFn: () => api.unarchiveProject(projectId),
    onSuccess: (p) => {
      refresh(p);
      toast.success("Project unarchived.");
    },
    onError: (e) => toast.error(message(e, "Could not unarchive the project")),
  });
  const p = q.data;
  if (!p?.archived_at) return null;
  return (
    <div
      role="status"
      className="mb-6 flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-card)] border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-950"
    >
      <p className="flex items-center gap-2">
        <Archive aria-hidden className="size-4 shrink-0" />
        <span>
          <span className="font-semibold">This project is archived.</span> It is read-only: nothing can be run or
          changed until you unarchive it.
        </span>
      </p>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="outline" disabled={unarchive.isPending} onClick={() => unarchive.mutate()}>
          <ArchiveRestore aria-hidden /> Unarchive
        </Button>
        <DeleteProjectButton project={p} size="sm" />
      </div>
    </div>
  );
}

export function DeleteProjectButton({ project, size = "lg" }: { project: Project; size?: "sm" | "lg" }) {
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState("");
  const router = useRouter();
  const qc = useQueryClient();
  const engine = useEngine();
  // Unknown capabilities (engine info not loaded) leave the button on: the backend refuses
  // an engine without project-delete before running anything.
  const supported = !engine.data?.available || engine.data.capabilities.includes(DELETE_COMMAND);
  const del = useMutation({
    mutationFn: () => api.deleteProject(project.id, typed.trim()),
    onSuccess: (res) => {
      setOpen(false);
      qc.removeQueries({ queryKey: qk.project(project.id) });
      void qc.invalidateQueries({ queryKey: qk.projects });
      void qc.invalidateQueries({ queryKey: ["jobs"] });
      toast.success(
        res.trashed_to
          ? `Deleted ${project.slug}. Its folder is in the Trash: ${res.trashed_to}`
          : `Removed ${project.slug} from the studio. Its folder was already gone.`,
      );
      router.push("/projects");
    },
    onError: (e) => toast.error(message(e, "Could not delete the project")),
  });
  const matches = typed.trim() === project.slug;
  return (
    <>
      <Button
        variant="outline"
        size={size}
        className="text-destructive"
        disabled={!supported || !!project.active_job}
        title={supported ? undefined : "This engine has no project-delete (engine D-135). Update youtube-agent."}
        onClick={() => {
          setTyped("");
          setOpen(true);
        }}
      >
        <Trash2 aria-hidden /> Delete…
      </Button>
      <ConfirmDialog
        open={open}
        onOpenChange={setOpen}
        title={`Delete ${project.slug}?`}
        description={
          <>
            The engine moves the project folder <span className="font-mono break-all">{project.location}</span> to
            the Trash, and the studio forgets the project and its job history. To get it back, drag the folder
            from the Trash into the projects folder (if the Trash added a date to its name, rename it back to{" "}
            <span className="font-mono">{project.slug}</span>), then use “Add to studio”.
          </>
        }
        confirmLabel="Delete project"
        cancelLabel="Cancel"
        destructive
        pending={del.isPending || !matches}
        onConfirm={() => matches && del.mutate()}
      >
        <div className="space-y-1.5">
          <Label htmlFor="delete-confirm">
            Type <span className="font-mono font-semibold">{project.slug}</span> to confirm
          </Label>
          <Input
            id="delete-confirm"
            autoComplete="off"
            spellCheck={false}
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && matches && !del.isPending) del.mutate();
            }}
          />
        </div>
      </ConfirmDialog>
    </>
  );
}
