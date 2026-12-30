import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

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
const FP = "f".repeat(64);
const ACK = "I reviewed the source and licence of this exact image and take responsibility for this rights decision.";
const sha = (ch: string) => ch.repeat(64);

function cand(id: string, scene: string, over: Partial<VisualCandidate> = {}): VisualCandidate {
  return {
    id, scene_id: scene, source_type: "commons", provider: "wikimedia-search", kind: "archival", title: `Title ${id}`, status: "available",
    selectable: true, placeholder: false, synthetic: false, local_path: null, sha256: sha("1"), source_page_url: `https://commons.wikimedia.org/wiki/${id}`,
    rights: { status: "manual_review", license_name: "CC BY 4.0", creator: "A. Photographer", credit_line: "A. Photographer, CC BY 4.0", reasons: [] },
    disclosure_label: null, review_reasons: [], warnings: [], rights_fingerprint: FP, ...over,
  } as VisualCandidate;
}

const USED = cand("s1-commons", "scene-001", { sha256: sha("2") }); // used as a shot
const BARE = cand("s1-import", "scene-001", { sha256: sha("3"), source_type: "import", source_page_url: null,
  rights: { status: "manual_review", license_name: null, creator: null, reasons: [] } });
const GEN = cand("s2-generated", "scene-002", { sha256: sha("4"), source_type: "generated", source_page_url: null });
const NO_CREATOR = cand("s2-ccby", "scene-002", { sha256: sha("5"), rights: { status: "manual_review", license_name: "CC BY 4.0", creator: null,
  credit_line: "Unknown, CC BY 4.0", reasons: [] } as VisualCandidate["rights"] });

function view(over: Partial<View> = {}): View {
  return {
    scheme: "m4-visuals-state-1", revision: REV, revision_scheme: "m4-visuals-revision-1", inputs: {}, evidence_inputs: {},
    pending_journals: [], recovery_required: false, catalog_trusted: true, catalog_problems: [],
    plan: { scenes: ["scene-001", "scene-002"].map((scene_id) => ({ scene_id, section_id: "s", desired_kind: "archival", brief: "b",
      search_query: null, search_enabled: true, generation_enabled: false, requires_manual_asset: false, notes: "" })) },
    candidates: { "scene-001": [USED, BARE], "scene-002": [GEN, NO_CREATOR] },
    selection: { scenes: [{ scene_id: "scene-001", shots: [{ candidate_id: USED.id }] }, { scene_id: "scene-002", shots: [] }], rights_clearances: [] },
    clearance_history: null, applied: null, integrity: {},
    scenes: ["scene-001", "scene-002"].map((scene_id) => ({ scene_id, apply_state: "none", draft_shots: [], selection_shots: null, applied_shots: null })),
    assets: [],
    report: { render_ready: false, errors: [], warnings: [], unpublishable: [], image_integrity: [], scenes: [] },
    gates: { g1: { status: "approved", findings: [] }, g3: { status: "needs_review", findings: [] } },
    narration: {}, network: { enabled: true, search_provider: "wikimedia" },
    editing: { supported: true, reason: null, acknowledgement: ACK, bases: ["own_work"], motions: ["static"], fits: ["auto"], max_shots: 20 },
    active_job_id: null,
    ...over,
  } as unknown as View;
}

function setup(v: View) {
  const calls = mockFetch({
    "GET /projects/p1": () => ({ json: { id: "p1", display_name: "Dự án", language: "en" } }),
    "GET /projects/p1/visuals": () => ({ json: v }),
    "POST /projects/p1/visuals/plan": () => ({ status: 202, json: { job_id: "j1" } }),
    "GET /jobs/j1": () => ({ json: { id: "j1", project_id: "p1", job_type: "visuals-plan", status: "running" } }),
  });
  renderWithQuery(<VisualsView />);
  return { calls, user: userEvent.setup() };
}

const STALE = (over: Partial<View> = {}) =>
  view({
    report: { render_ready: false, plan_fresh: false, errors: [], warnings: [], unpublishable: [], image_integrity: [], scenes: [] },
    selection_unknown_scenes: ["scene-005"],
    ...over,
  } as Partial<View>);

beforeEach(() => vi.clearAllMocks());

describe("Plan visuals again (engine D-138)", () => {
  it("explains a stale plan, blocks the edits the engine refuses, and plans again at the loaded revision", async () => {
    const { calls, user } = setup(STALE());
    const banner = await screen.findByRole("status", { name: /from an earlier version of the draft/ });
    expect(within(banner).getByText(/the engine refuses every visuals edit/)).toBeInTheDocument();
    expect(within(banner).getByText("scene-005")).toBeInTheDocument();
    for (const name of [/Bypass image rights…/, /Clear image rights…/, /Search .*…/, /Import image…/]) {
      expect(screen.getByRole("button", { name })).toBeDisabled();
    }
    expect(screen.getByRole("button", { name: /Bypass image rights…/ })).toHaveAttribute("title", expect.stringMatching(/plan visuals again first/));
    await user.click(within(banner).getByRole("button", { name: /Plan visuals again/ }));
    await waitFor(() => expect(calls.some((c) => c.method === "POST" && c.path.endsWith("/visuals/plan"))).toBe(true));
    const post = calls.find((c) => c.method === "POST" && c.path.endsWith("/visuals/plan"))!;
    expect(post.body).toEqual({ expected_revision: REV });
  });

  it("offers planning again for leftover selection scenes even when the plan itself is current, without blocking edits", async () => {
    setup(view({ selection_unknown_scenes: ["scene-005"] } as Partial<View>));
    const banner = await screen.findByRole("status", { name: /lists scenes the draft no longer has/ });
    expect(within(banner).getByRole("button", { name: /Plan visuals again/ })).toBeEnabled();
    expect(screen.getByRole("button", { name: /Bypass image rights…/ })).toBeEnabled();
  });

  it("shows nothing when the plan is current and the selection matches (or the engine predates D-138)", async () => {
    setup(view());
    await screen.findByRole("button", { name: /Bypass image rights…/ });
    expect(screen.queryByText(/Plan visuals again/)).not.toBeInTheDocument();
  });

  it("asks for the draft approval first when G1 is not current", async () => {
    setup(STALE({ gates: { g1: { status: "not_approved", findings: [] }, g3: { status: "needs_review", findings: [] } } } as Partial<View>));
    const banner = await screen.findByRole("status", { name: /from an earlier version of the draft/ });
    expect(within(banner).queryByRole("button", { name: /Plan visuals again/ })).not.toBeInTheDocument();
    expect(within(banner).getByRole("link", { name: "Open the draft" })).toHaveAttribute("href", "/projects/p1/draft");
  });
});
