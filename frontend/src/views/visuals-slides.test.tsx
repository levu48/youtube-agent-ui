import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { slideMarkdown, slidePlacement } from "@/components/visuals/slide-panel";
import type { VisualCandidate, VisualsView as View } from "@/lib/api";
import { mockFetch, renderWithQuery } from "@/test/utils";
import { VisualsView } from "@/views/visuals-view";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => "/projects/p1/visuals",
  useParams: () => ({ projectId: "p1" }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() } }));

const REV = "a".repeat(64);
const REV2 = "b".repeat(64);
const SHA = "c".repeat(64);
const SLIDE_SHA = "d".repeat(64);
const PHOTO = "scene-001-cm-0123456789";
const SLIDE = "scene-001-slide-dddddddddd";

function photo(): VisualCandidate {
  return {
    id: PHOTO, scene_id: "scene-001", source_type: "commons", provider: "wikimedia-search", kind: "archival",
    title: "File:Harbour 1902.jpg", status: "available", selectable: true, placeholder: false, synthetic: false,
    local_path: `render/visuals/candidates/${SHA}.jpg`, sha256: SHA, width: 1600, height: 900, format: "jpg",
    source_page_url: "https://commons.wikimedia.org/wiki/File:Harbour_1902.jpg",
    rights: { status: "accepted", license_name: "CC BY 4.0", creator: "A. Photographer", reasons: [] },
    disclosure_label: null, review_reasons: [], warnings: [], rights_fingerprint: "f".repeat(64),
  } as VisualCandidate;
}

function slide(over: Partial<VisualCandidate> = {}, origin: "llm" | "human" = "llm"): VisualCandidate {
  return {
    ...photo(),
    id: SLIDE, source_type: "slide", provider: "slide", kind: "slide", title: "Slide: The harbour",
    local_path: `render/visuals/candidates/${SLIDE_SHA}.png`, sha256: SLIDE_SHA, format: "png", source_page_url: null,
    rights: { status: "accepted", license_name: "Own text slide", creator: null, reasons: [] },
    slide: {
      markdown: "# The harbour\n- Built in 1902\n- Rebuilt in 1950\n", heading: "The harbour", bullets: ["Built in 1902", "Rebuilt in 1950"],
      origin, renderer: "basic", author: origin === "human" ? "Lan" : null, provider: origin === "llm" ? "ollama" : null,
      model: origin === "llm" ? "qwen3:8b" : null, based_on: null,
    },
    ...over,
  } as VisualCandidate;
}

function view(over: Partial<View> = {}, slides = true): View {
  return {
    scheme: "m4-visuals-state-1", revision: REV, revision_scheme: "m4-visuals-revision-1", inputs: {}, evidence_inputs: {},
    pending_journals: [], recovery_required: false, catalog_trusted: true, catalog_problems: [],
    plan: { scenes: [
      { scene_id: "scene-001", section_id: "sec-01", desired_kind: "illustration", brief: "Harbour", search_query: "harbour 1902",
        search_enabled: true, generation_enabled: false, requires_manual_asset: false, notes: "" },
    ] },
    candidates: { "scene-001": [photo()] },
    selection: { scenes: [{ scene_id: "scene-001", shots: [] }], rights_clearances: [], slide_reviews: [] },
    clearance_history: null, applied: null, integrity: {},
    scenes: [{ scene_id: "scene-001", apply_state: "none", draft_shots: [], selection_shots: null, applied_shots: null }],
    assets: [],
    report: { render_ready: false, errors: [], warnings: [], unpublishable: [], image_integrity: [], scenes: [
      { scene_id: "scene-001", disposition: "candidates_available", messages: [], render_ready: false, ready_via: null,
        publication_blockers: [], next_action: "choose candidate id(s) in visual-selection.json" },
    ] },
    gates: { g1: { status: "approved", findings: [] }, g3: { status: "needs_review", findings: [] } },
    narration: {},
    network: { enabled: true, search_provider: "wikimedia" },
    editing: { supported: true, reason: null, acknowledgement: "ack", bases: [], motions: ["static"], fits: ["contain"], max_shots: 20,
      slides, slide_limits: { heading: 80, bullet: 90, bullets: 6, seconds: [2, 30], default_seconds: 5 } },
    active_job_id: null,
    ...over,
  } as View;
}

const EDITED = { status: "published", dry_run: false, previous_revision: REV, revision: REV2, changed_files: [], history: [], check: null };

function setup(v: View, routes: Parameters<typeof mockFetch>[0] = {}) {
  const calls = mockFetch({
    "GET /projects/p1": () => ({ json: { id: "p1", display_name: "P", language: "en" } }),
    "GET /projects/p1/visuals": () => ({ json: v }),
    "GET /system/config": () => ({ json: { projects_root: "/x", default_language: "en", default_model: "qwen3:8b", providers: ["ollama", "fixture"] } }),
    "GET /system/ollama": () => ({
      json: { available: true, base_url: "http://127.0.0.1:11434", models: [{ name: "qwen3:8b" }], default_model: "qwen3:8b", default_model_installed: true, reason: null },
    }),
    "POST /projects/p1/visuals/edit": () => ({ json: { result: EDITED, visuals: v } }),
    ...routes,
  });
  renderWithQuery(<VisualsView />);
  return { calls, user: userEvent.setup() };
}

const posts = (calls: ReturnType<typeof mockFetch>, path: string) => calls.filter((c) => c.method === "POST" && c.path === path);
const section = async () => (await screen.findByRole("heading", { name: "Slide", level: 4 })).closest("section")!;

beforeEach(() => vi.clearAllMocks());
afterEach(() => vi.unstubAllGlobals());

describe("slide helpers", () => {
  it("writes the engine's Markdown subset and skips empty bullets", () => {
    expect(slideMarkdown(" Title ", ["one", " ", " two "])).toBe("# Title\n- one\n- two\n");
  });
  it("reads the placement from the saved shots", () => {
    expect(slidePlacement([{ candidate_id: SLIDE }], SLIDE)).toEqual({ place: "whole" });
    expect(slidePlacement([{ candidate_id: SLIDE, duration_seconds: 6 }, { candidate_id: PHOTO }], SLIDE)).toEqual({ place: "beginning", seconds: 6 });
    expect(slidePlacement([{ candidate_id: PHOTO }, { candidate_id: SLIDE }], SLIDE).place).toBe("end");
    expect(slidePlacement([{ candidate_id: PHOTO }], SLIDE).place).toBeNull();
  });
});

describe("slide section", () => {
  it("is hidden when the engine has no visuals-slide", async () => {
    setup(view({}, false));
    await screen.findByRole("heading", { name: "scene-001", level: 3 });
    expect(screen.queryByRole("heading", { name: "Slide", level: 4 })).not.toBeInTheDocument();
  });

  it("starts a slide job with the chosen provider under the loaded revision", async () => {
    const { calls, user } = setup(view(), { "POST /projects/p1/visuals/slides": () => ({ status: 202, json: { job_id: "j1" } }) });
    const s = await section();
    await user.click(await within(s).findByLabelText(/Offline fixture/));
    await user.click(within(s).getByRole("button", { name: /Write with the model/ }));
    await waitFor(() => expect(posts(calls, "/projects/p1/visuals/slides")).toHaveLength(1));
    expect(posts(calls, "/projects/p1/visuals/slides")[0].body).toEqual({ expected_revision: REV, scene_id: "scene-001", provider: "fixture" });
  });

  it("sends the Ollama model when the model writes", async () => {
    const { calls, user } = setup(view(), { "POST /projects/p1/visuals/slides": () => ({ status: 202, json: { job_id: "j1" } }) });
    const s = await section();
    await waitFor(() => expect(within(s).getByLabelText("Model")).toHaveValue("qwen3:8b"));
    await user.click(within(s).getByRole("button", { name: /Write with the model/ }));
    await waitFor(() => expect(posts(calls, "/projects/p1/visuals/slides")).toHaveLength(1));
    expect(posts(calls, "/projects/p1/visuals/slides")[0].body).toMatchObject({ provider: "ollama", model: "qwen3:8b" });
  });

  it("types a new slide with counts and saves it as slide.set at the end of the scene", async () => {
    const v = view({ selection: { scenes: [{ scene_id: "scene-001", shots: [{ candidate_id: PHOTO }] }], rights_clearances: [] } });
    const { calls, user } = setup(v);
    const s = await section();
    expect(within(s).getByText(/No slide for scene-001 yet/)).toBeInTheDocument();
    await user.type(within(s).getByLabelText("Heading"), "Harbour");
    expect(within(s).getByText("7/80 characters")).toBeInTheDocument();
    await user.type(within(s).getByLabelText("Bullet 1"), "Built in 1902");
    await user.click(within(s).getByRole("button", { name: /Add a bullet/ }));
    await user.type(within(s).getByLabelText("Bullet 2"), "Rebuilt");
    await user.click(within(s).getByRole("button", { name: "Remove bullet 2" }));
    expect(within(s).getByLabelText("End of the scene")).toBeChecked();
    await user.clear(within(s).getByLabelText("Seconds on screen"));
    await user.type(within(s).getByLabelText("Seconds on screen"), "7");
    const save = within(s).getByRole("button", { name: /Save as a slide/ });
    expect(save).toBeDisabled(); // a name is required
    await user.type(within(s).getByLabelText("Your name"), "Lan");
    await user.click(save);
    await waitFor(() => expect(posts(calls, "/projects/p1/visuals/edit")).toHaveLength(1));
    expect(posts(calls, "/projects/p1/visuals/edit")[0].body).toEqual({
      expected_revision: REV,
      operations: [
        { op: "slide.set", scene_id: "scene-001", markdown: "# Harbour\n- Built in 1902\n", reviewer: "Lan", place: "end", duration_seconds: 7 },
      ],
    });
  });

  it("a model slide shows its badge and preview; the review names the reviewer and the exact image", async () => {
    const v = view({
      candidates: { "scene-001": [photo(), slide()] },
      selection: { scenes: [{ scene_id: "scene-001", shots: [{ candidate_id: SLIDE }] }], rights_clearances: [], slide_reviews: [] },
    });
    const { calls, user } = setup(v);
    const s = await section();
    expect(within(s).getByText("Written by the model — needs your review")).toBeInTheDocument();
    expect(within(s).getByRole("img", { name: /Slide for scene-001: The harbour/ })).toHaveAttribute(
      "src",
      expect.stringContaining(`/visuals/candidates/${SLIDE}/image?sha256=${SLIDE_SHA}`),
    );
    expect(within(s).getByLabelText("Heading")).toHaveValue("The harbour");
    expect(within(s).getByLabelText("Whole scene (the only image)")).toBeChecked();
    await user.type(within(s).getByLabelText("Your name"), "Lan");
    await user.click(within(s).getByRole("button", { name: /I reviewed this slide's text/ }));
    await waitFor(() => expect(posts(calls, "/projects/p1/visuals/edit")).toHaveLength(1));
    expect(posts(calls, "/projects/p1/visuals/edit")[0].body).toEqual({
      expected_revision: REV,
      operations: [{ op: "slide.review", candidate_id: SLIDE, expected_candidate_sha256: SLIDE_SHA, reviewer: "Lan" }],
    });
  });

  it("an edited model slide saves as slide.set based on it; a reviewed slide offers no review", async () => {
    const v = view({
      candidates: { "scene-001": [photo(), slide()] },
      selection: {
        scenes: [{ scene_id: "scene-001", shots: [{ candidate_id: SLIDE }] }],
        rights_clearances: [],
        slide_reviews: [{ candidate_id: SLIDE, candidate_sha256: SLIDE_SHA, reviewer: "Lan", reviewed_at: "2026-12-30T00:00:00Z" }],
      },
    });
    const { calls, user } = setup(v);
    const s = await section();
    expect(within(s).getByText("Written by the model — reviewed")).toBeInTheDocument();
    expect(within(s).queryByRole("button", { name: /I reviewed/ })).not.toBeInTheDocument();
    await user.clear(within(s).getByLabelText("Bullet 2"));
    await user.type(within(s).getByLabelText("Bullet 2"), "Rebuilt in 1951");
    await user.type(within(s).getByLabelText("Your name"), "Lan");
    await user.click(within(s).getByRole("button", { name: /Save the slide/ }));
    await waitFor(() => expect(posts(calls, "/projects/p1/visuals/edit")).toHaveLength(1));
    expect(posts(calls, "/projects/p1/visuals/edit")[0].body).toMatchObject({
      operations: [
        { op: "slide.set", scene_id: "scene-001", markdown: "# The harbour\n- Built in 1902\n- Rebuilt in 1951\n", reviewer: "Lan", based_on: SLIDE, place: "whole" },
      ],
    });
  });

  it("moves a saved slide to the beginning with slide.place", async () => {
    const v = view({
      candidates: { "scene-001": [photo(), slide({}, "human")] },
      selection: { scenes: [{ scene_id: "scene-001", shots: [{ candidate_id: PHOTO }, { candidate_id: SLIDE }] }], rights_clearances: [] },
    });
    const { calls, user } = setup(v);
    const s = await section();
    expect(within(s).getByText("Your text (Lan)")).toBeInTheDocument();
    expect(within(s).getByLabelText("End of the scene")).toBeChecked();
    await user.click(within(s).getByLabelText("Beginning of the scene"));
    await user.click(within(s).getByRole("button", { name: /Place the slide/ }));
    await waitFor(() => expect(posts(calls, "/projects/p1/visuals/edit")).toHaveLength(1));
    expect(posts(calls, "/projects/p1/visuals/edit")[0].body).toMatchObject({
      operations: [{ op: "slide.place", candidate_id: SLIDE, place: "beginning", duration_seconds: 5 }],
    });
  });

  it("a placeholder slide is labelled never publishable and offers no review", async () => {
    const v = view({ candidates: { "scene-001": [slide({ placeholder: true })] } });
    setup(v);
    const s = await section();
    expect(within(s).getByText(/Test text from the offline fixture: never publishable/)).toBeInTheDocument();
    expect(within(s).queryByRole("button", { name: /I reviewed/ })).not.toBeInTheDocument();
  });

  it("the gallery labels a slide and offers no Clear rights or Use as a shot for it", async () => {
    const v = view({ candidates: { "scene-001": [slide({ rights: { status: "manual_review", license_name: null, creator: null, reasons: [] } })] } });
    setup(v);
    const c = (await screen.findByRole("heading", { name: "scene-001", level: 3 })).closest("li")!;
    expect(within(c).getByText(/Text slide \(edit and place it under Slide\)/)).toBeInTheDocument();
    expect(within(c).queryByRole("button", { name: /Clear rights/ })).not.toBeInTheDocument();
    expect(within(c).queryByRole("button", { name: /Use as a shot/ })).not.toBeInTheDocument();
  });

  it("shows the engine's refusal and keeps the input", async () => {
    const v = view({ selection: { scenes: [{ scene_id: "scene-001", shots: [{ candidate_id: PHOTO }] }], rights_clearances: [] } });
    const { user } = setup(v, {
      "POST /projects/p1/visuals/edit": () => ({
        status: 422,
        json: { error: { code: "slide_invalid", message: "The engine refused the slide.", details: { errors: ["heading: links are not allowed"] } } },
      }),
    });
    const s = await section();
    await user.type(within(s).getByLabelText("Heading"), "See http://x");
    await user.type(within(s).getByLabelText("Bullet 1"), "One");
    await user.type(within(s).getByLabelText("Your name"), "Lan");
    await user.click(within(s).getByRole("button", { name: /Save as a slide/ }));
    expect(await within(s).findByRole("alert")).toHaveTextContent("heading: links are not allowed");
    expect(within(s).getByLabelText("Heading")).toHaveValue("See http://x");
  });
});
