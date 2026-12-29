import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ArchivedBanner, ProjectManageActions } from "@/components/project-manage";
import type { EngineInfo, Project, ProjectSummary } from "@/lib/api";
import { mockFetch, renderWithQuery } from "@/test/utils";
import { NextActionPanel } from "@/components/next-action-panel";
import { ProjectGrid } from "@/views/project-list";

const push = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push, replace: vi.fn(), back: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => "/projects/p1",
  useParams: () => ({ projectId: "p1" }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() } }));
import { toast } from "sonner";

function project(over: Partial<Project> = {}): Project {
  return {
    id: "p1", slug: "p1", display_name: "Project one", location: "~/projects/p1", created_at: "2026-12-01T00:00:00Z",
    updated_at: "2026-12-01T00:00:00Z", archived_at: null, idea: "An idea", language: "vi", duration_seconds: 180,
    audience: null, tone: null, guidance: null, input_error: null, last_activity: "2026-12-01T00:00:00Z", active_job: null,
    ...over,
  };
}

const engine = (caps: string[] = ["project-delete"]): EngineInfo => ({
  available: true, version: "0.1.0", repo: "~/e", reason: null, capabilities: caps,
});

function summary(over: Partial<Project> = {}): ProjectSummary {
  return { ...project(over), status: { available: false, error: "x" } as ProjectSummary["status"] };
}

beforeEach(() => {
  push.mockReset();
  vi.mocked(toast.success).mockReset();
  vi.mocked(toast.error).mockReset();
});

describe("Archive", () => {
  it("archives after a confirmation that says the project becomes read-only", async () => {
    const calls = mockFetch({
      "GET /system/engine": () => ({ json: engine() }),
      "POST /projects/p1/archive": () => ({ json: project({ archived_at: "2026-12-29T00:00:00Z" }) }),
    });
    renderWithQuery(<ProjectManageActions project={project()} />);
    await userEvent.click(screen.getByRole("button", { name: /Archive/ }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent(/read-only/);
    expect(dialog).toHaveTextContent(/files stay where they are/);
    await userEvent.click(within(dialog).getByRole("button", { name: "Archive" }));
    await waitFor(() => expect(calls.some((c) => c.method === "POST" && c.path === "/projects/p1/archive")).toBe(true));
    expect(toast.success).toHaveBeenCalled();
  });

  it("offers no Archive or Delete while a job is running", () => {
    mockFetch({ "GET /system/engine": () => ({ json: engine() }) });
    const running = project({ active_job: { id: "j", status: "running" } as Project["active_job"] });
    renderWithQuery(<ProjectManageActions project={running} />);
    expect(screen.getByRole("button", { name: /Archive/ })).toBeDisabled();
    expect(screen.getByRole("button", { name: /Delete/ })).toBeDisabled();
  });

  it("shows a read-only banner with Unarchive on an archived project", async () => {
    const calls = mockFetch({
      "GET /system/engine": () => ({ json: engine() }),
      "GET /projects/p1": () => ({ json: project({ archived_at: "2026-12-29T00:00:00Z" }) }),
      "POST /projects/p1/unarchive": () => ({ json: project() }),
    });
    renderWithQuery(<ArchivedBanner />);
    expect(await screen.findByText(/This project is archived/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /Unarchive/ }));
    await waitFor(() => expect(calls.some((c) => c.path === "/projects/p1/unarchive")).toBe(true));
    await waitFor(() => expect(screen.queryByText(/This project is archived/)).not.toBeInTheDocument());
  });

  it("shows no banner on an active project", async () => {
    const calls = mockFetch({ "GET /projects/p1": () => ({ json: project() }) });
    renderWithQuery(<ArchivedBanner />);
    await waitFor(() => expect(calls.some((c) => c.path === "/projects/p1")).toBe(true));
    expect(screen.queryByText(/This project is archived/)).not.toBeInTheDocument();
  });
});

describe("Delete", () => {
  it("needs the exact folder name, then deletes and goes back to the projects list", async () => {
    const calls = mockFetch({
      "GET /system/engine": () => ({ json: engine() }),
      "POST /projects/p1/delete": () => ({ json: { id: "p1", trashed_to: "~/.Trash/p1" } }),
    });
    renderWithQuery(<ProjectManageActions project={project()} />);
    await userEvent.click(screen.getByRole("button", { name: /Delete/ }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent(/to the Trash/);
    const confirm = within(dialog).getByRole("button", { name: "Delete project" });
    expect(confirm).toBeDisabled();
    const input = within(dialog).getByLabelText(/to confirm/);
    await userEvent.type(input, "p2");
    expect(confirm).toBeDisabled();
    await userEvent.clear(input);
    await userEvent.type(input, "p1");
    expect(confirm).toBeEnabled();
    await userEvent.click(confirm);
    await waitFor(() => expect(push).toHaveBeenCalledWith("/projects"));
    const del = calls.find((c) => c.path === "/projects/p1/delete");
    expect(del?.body).toEqual({ confirm_name: "p1" });
    expect(vi.mocked(toast.success).mock.calls[0][0]).toMatch(/Trash: ~\/\.Trash\/p1/);
  });

  it("shows the engine's refusal and stays on the project", async () => {
    mockFetch({
      "GET /system/engine": () => ({ json: engine() }),
      "POST /projects/p1/delete": () => ({
        status: 409, json: { error: { code: "project_busy", message: "another run holds the project", details: {} } },
      }),
    });
    renderWithQuery(<ProjectManageActions project={project()} />);
    await userEvent.click(screen.getByRole("button", { name: /Delete/ }));
    await userEvent.type(await screen.findByLabelText(/to confirm/), "p1{Enter}");
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("another run holds the project"));
    expect(push).not.toHaveBeenCalled();
  });

  it("is unavailable with an engine that has no project-delete", async () => {
    mockFetch({ "GET /system/engine": () => ({ json: engine([]) }) });
    renderWithQuery(<ProjectManageActions project={project()} />);
    await waitFor(() => expect(screen.getByRole("button", { name: /Delete/ })).toBeDisabled());
  });
});

describe("Project list", () => {
  it("hides archived projects behind an Archived filter", async () => {
    mockFetch({
      "GET /projects": () => ({ json: [summary(), summary({ id: "p2", slug: "p2", display_name: "Old one", archived_at: "2026-12-29T00:00:00Z" })] }),
    });
    renderWithQuery(<ProjectGrid />);
    expect(await screen.findByText("Project one")).toBeInTheDocument();
    expect(screen.queryByText("Old one")).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Archived (1)" }));
    expect(screen.getByText("Old one")).toBeInTheDocument();
    expect(screen.queryByText("Project one")).not.toBeInTheDocument();
    expect(screen.getByText("Archived", { selector: "span" })).toBeInTheDocument();
  });

  it("shows no filter when nothing is archived", async () => {
    mockFetch({ "GET /projects": () => ({ json: [summary()] }) });
    renderWithQuery(<ProjectGrid />);
    expect(await screen.findByText("Project one")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Archived/ })).not.toBeInTheDocument();
  });
});

describe("Read-only when archived", () => {
  it("the next action says to unarchive instead of offering an action", async () => {
    mockFetch({ "GET /projects/p1": () => ({ json: project({ archived_at: "2026-12-29T00:00:00Z" }) }) });
    renderWithQuery(<NextActionPanel projectId="p1" status={undefined} activeJob={null} draftAvailable={false} />);
    expect(await screen.findByRole("heading", { name: "Unarchive to continue" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /Generate Draft/ })).not.toBeInTheDocument();
  });

  it("an active project keeps its next action", async () => {
    const calls = mockFetch({ "GET /projects/p1": () => ({ json: project() }) });
    renderWithQuery(<NextActionPanel projectId="p1" status={undefined} activeJob={null} draftAvailable={false} />);
    await waitFor(() => expect(calls.some((c) => c.path === "/projects/p1")).toBe(true));
    expect(screen.queryByRole("heading", { name: "Unarchive to continue" })).not.toBeInTheDocument();
  });
});
