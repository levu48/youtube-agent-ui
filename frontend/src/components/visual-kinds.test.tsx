import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { DraftPanel } from "@/components/draft-panel";
import { SceneKindsPanel, kindChanges } from "@/components/draft/scene-kinds-panel";
import { ProjectCreateForm } from "@/components/project-create-form";
import type { EditableDraft } from "@/lib/api";
import { mockFetch, renderWithQuery } from "@/test/utils";

const toast = vi.hoisted(() => ({ success: vi.fn(), warning: vi.fn(), error: vi.fn() }));
vi.mock("sonner", () => ({ toast }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));

const REV = "b".repeat(64);
const config = { projects_root: "~/p", default_language: "vi", default_model: "qwen3:8b", providers: ["ollama", "fixture"] };
const engine = (caps: string[]) => ({ available: true, version: "x", repo: "~/e", reason: null, capabilities: caps });
const ollama = { available: true, base_url: "", models: [], default_model: "qwen3:8b", default_model_installed: false, reason: null };

function draft(over: Partial<EditableDraft> = {}): EditableDraft {
  return {
    available: true,
    outline: { state: "ok", error: null, data: null, markdown: null },
    script: { state: "ok", error: null, data: null, markdown: null },
    draft_check: null,
    draft_check_error: null,
    review_token: null,
    approval: null,
    active_job_id: null,
    visual_kinds_supported: true,
    scenes: [
      { id: "scene-001", outline_section_id: "sec-01", visual_kind: "illustration", description: "A harbour" },
      { id: "scene-002", outline_section_id: "sec-01", visual_kind: "chart", description: "Trade figures" },
    ],
    editing: { supported: true, can_edit: false, revision: REV, reason: "later work", reason_code: "downstream_artifacts", paths: [], limits: {} },
    ...over,
  } as EditableDraft;
}

beforeEach(() => vi.clearAllMocks());

describe("kindChanges", () => {
  it("lists only real changes", () => {
    const scenes = [
      { id: "a", visual_kind: "chart" },
      { id: "b", visual_kind: "illustration" },
    ];
    expect(kindChanges(scenes, { a: "chart", b: "archival" })).toEqual([{ id: "b", visual_kind: "archival" }]);
  });
});

describe("SceneKindsPanel", () => {
  it("saves kind changes through draft edit, even after later work", async () => {
    const calls = mockFetch({
      "POST /projects/p1/draft/edit": () => ({
        json: { result: { storyboard: { kinds_changed: ["scene-001"] } }, draft: draft() },
      }),
    });
    const user = userEvent.setup();
    renderWithQuery(<SceneKindsPanel projectId="p1" draft={draft()} unsaved={false} />);
    const select = screen.getByLabelText("Image kind for scene-001");
    // The current kind is shown but cannot be chosen.
    expect(screen.getByRole("option", { name: /Illustration/ })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Save kinds" })).toBeDisabled();
    await user.selectOptions(select, "archival");
    await user.click(screen.getByRole("button", { name: "Save kinds (1)" }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith(expect.stringMatching(/1 scene\. Approve the draft again/)));
    const post = calls.find((c) => c.method === "POST")!;
    expect(post.body).toEqual({ expected_revision: REV, storyboard: { scenes: [{ id: "scene-001", visual_kind: "archival" }] } });
  });

  it("waits for unsaved text edits and running jobs", () => {
    mockFetch({});
    const { unmount } = renderWithQuery(<SceneKindsPanel projectId="p1" draft={draft()} unsaved />);
    expect(screen.getByText(/Save or discard your text edits first/)).toBeInTheDocument();
    expect(screen.getByLabelText("Image kind for scene-002")).toBeDisabled();
    unmount();
    renderWithQuery(<SceneKindsPanel projectId="p1" draft={draft({ active_job_id: "j" })} unsaved={false} />);
    expect(screen.getByText(/A job is running/)).toBeInTheDocument();
  });

  it("is hidden on an engine without scene kinds", () => {
    mockFetch({});
    const { container } = renderWithQuery(
      <SceneKindsPanel projectId="p1" draft={draft({ visual_kinds_supported: false })} unsaved={false} />,
    );
    expect(container).toBeEmptyDOMElement();
  });
});

describe("Visual style", () => {
  it("is recorded at creation when the engine supports it", async () => {
    const calls = mockFetch({
      "GET /system/config": () => ({ json: config }),
      "GET /system/engine": () => ({ json: engine(["create", "visual-strategy"]) }),
      "POST /projects": () => ({ status: 201, json: { id: "x", status: "created", next_action: "generate_draft" } }),
    });
    const user = userEvent.setup();
    renderWithQuery(<ProjectCreateForm />);
    await user.type(screen.getByLabelText(/Documentary topic/), "A valid idea");
    await user.selectOptions(await screen.findByLabelText("Visual style"), "archival");
    await user.click(screen.getByRole("button", { name: "Create Project" }));
    await waitFor(() => expect(calls.some((c) => c.method === "POST")).toBe(true));
    expect(calls.find((c) => c.method === "POST")!.body).toMatchObject({ visual_strategy: "archival" });
  });

  it("is not offered by an older engine", async () => {
    mockFetch({
      "GET /system/config": () => ({ json: config }),
      "GET /system/engine": () => ({ json: engine(["create"]) }),
    });
    renderWithQuery(<ProjectCreateForm />);
    await screen.findByLabelText(/Documentary topic/);
    await waitFor(() => expect(screen.queryByLabelText("Visual style")).toBeNull());
  });

  it("defaults the draft run to the project's style and sends only a different one", async () => {
    const calls = mockFetch({
      "GET /system/config": () => ({ json: config }),
      "GET /system/ollama": () => ({ json: ollama }),
      "GET /projects/p1/brief": () => ({ json: { visual_strategy: "archival", visual_kinds_supported: true } }),
      "GET /projects/p1": () => ({ json: { id: "p1", archived_at: null } }),
      "POST /projects/p1/draft-jobs": () => ({ status: 202, json: { job_id: "j1", project_id: "p1", status: "queued" } }),
    });
    const user = userEvent.setup();
    renderWithQuery(<DraftPanel projectId="p1" hasActiveJob={false} draftExists onStarted={() => {}} />);
    const select = await screen.findByLabelText("Visual style");
    await waitFor(() => expect(select).toHaveValue("archival"));
    expect(screen.getByRole("option", { name: /archival\) \(project default\)/ })).toBeInTheDocument();
    await user.click(screen.getByLabelText(/Offline fixture/));
    await user.click(screen.getByRole("button", { name: "Generate Draft" }));
    await waitFor(() => expect(calls.filter((c) => c.method === "POST")).toHaveLength(1));
    expect(calls.find((c) => c.method === "POST")!.body).not.toHaveProperty("visual_strategy");
    await user.selectOptions(select, "mixed");
    await user.click(screen.getByRole("button", { name: "Generate Draft" }));
    await waitFor(() => expect(calls.filter((c) => c.method === "POST")).toHaveLength(2));
    expect(calls.filter((c) => c.method === "POST")[1].body).toMatchObject({ visual_strategy: "mixed" });
  });
});
