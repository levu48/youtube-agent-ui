import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { VisualCandidate, VisualsView as View } from "@/lib/api";
import { mockFetch, renderWithQuery } from "@/test/utils";
import { leftoverClearances } from "@/components/visuals/leftover-clearances";
import { sceneApplyPresentation } from "@/lib/status";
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

const EDITED = { status: "published", dry_run: false, previous_revision: REV, revision: "b".repeat(64), changed_files: ["visual-selection.json"], history: [], check: null };

function setup(v: View) {
  const calls = mockFetch({
    "GET /projects/p1": () => ({ json: { id: "p1", display_name: "Dự án", language: "en" } }),
    "GET /projects/p1/visuals": () => ({ json: v }),
    "POST /projects/p1/visuals/edit": () => ({ json: { result: EDITED, visuals: view() } }),
  });
  renderWithQuery(<VisualsView />);
  return { calls, user: userEvent.setup() };
}

const clearance = (candidate_id: string) => ({ candidate_id, decision: "cleared", reviewer: "A" });
const LEFTOVER = () =>
  view({
    selection: {
      scenes: [{ scene_id: "scene-001", shots: [{ candidate_id: USED.id }] }, { scene_id: "scene-002", shots: [] }],
      rights_clearances: [clearance(USED.id), clearance("scene-001-cm-gone1"), clearance("scene-001-cm-gone2")],
    },
  } as Partial<View>);

beforeEach(() => vi.clearAllMocks());

describe("Leftover rights clearances", () => {
  it("lists only clearances whose candidate the engine no longer has", () => {
    expect(leftoverClearances(LEFTOVER())).toEqual(["scene-001-cm-gone1", "scene-001-cm-gone2"]);
    expect(leftoverClearances(view())).toEqual([]);
  });

  it("revokes them in one engine edit at the loaded revision", async () => {
    const { calls, user } = setup(LEFTOVER());
    const banner = await screen.findByRole("status", { name: /2 rights clearances are left over/ });
    expect(within(banner).getByText("scene-001-cm-gone1, scene-001-cm-gone2")).toBeInTheDocument();
    await user.click(within(banner).getByRole("button", { name: /Remove leftover clearances/ }));
    const dialog = await screen.findByRole("dialog");
    const remove = within(dialog).getByRole("button", { name: "Remove clearances" });
    expect(remove).toBeDisabled();
    await user.type(within(dialog).getByLabelText(/Reviewer/), "Lê Văn B");
    await user.click(remove);
    await waitFor(() => expect(calls.some((c) => c.method === "POST" && c.path.endsWith("/visuals/edit"))).toBe(true));
    const post = calls.find((c) => c.method === "POST" && c.path.endsWith("/visuals/edit"))!;
    expect(post.body).toMatchObject({
      expected_revision: REV,
      operations: ["scene-001-cm-gone1", "scene-001-cm-gone2"].map((candidate_id) => ({
        op: "clearance.revoke", candidate_id, reviewer: "Lê Văn B", reason: expect.stringMatching(/no longer exists/),
      })),
    });
  });

  it("shows nothing when every clearance has its candidate", async () => {
    setup(view());
    await screen.findByRole("button", { name: /Bypass image rights…/ });
    expect(screen.queryByText(/left over/)).not.toBeInTheDocument();
  });
});

describe("Apply state after a regenerated draft", () => {
  it("does not call a regenerated draft a hand edit", () => {
    const shot = { asset_id: "img-1" };
    expect(sceneApplyPresentation({ apply_state: "draft_edited", draft_shots: [], applied_shots: [shot] }).label).toBe(
      "Draft regenerated: apply again",
    );
    expect(sceneApplyPresentation({ apply_state: "draft_edited", draft_shots: [shot], applied_shots: [] }).label).toBe(
      "Images edited by hand in the draft",
    );
    expect(sceneApplyPresentation({ apply_state: "none", draft_shots: [], applied_shots: null }).label).toBe("No images yet");
  });
});
