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
const REV2 = "b".repeat(64);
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

const EDITED = { status: "published", dry_run: false, previous_revision: REV, revision: REV2, changed_files: ["visual-selection.json"], history: [], check: null };

function setup(v: View = view()) {
  const calls = mockFetch({
    "GET /projects/p1": () => ({ json: { id: "p1", display_name: "Dự án", language: "en" } }),
    "GET /projects/p1/visuals": () => ({ json: v }),
    "POST /projects/p1/visuals/edit": () => ({ json: { result: EDITED, visuals: view() } }),
  });
  renderWithQuery(<VisualsView />);
  return { calls, user: userEvent.setup() };
}

const op = (c: VisualCandidate) => ({
  op: "clearance.bypass", candidate_id: c.id, expected_candidate_sha256: c.sha256, expected_rights_fingerprint: FP, reviewer: "Lan Nguyen",
});

beforeEach(() => vi.clearAllMocks());

describe("Bypass image rights (engine D-134)", () => {
  it("bypasses the images used as shots with only a name, and lists those the engine would refuse", async () => {
    const { calls, user } = setup();
    await user.click(await screen.findByRole("button", { name: /Bypass image rights…/ }));
    const d = await screen.findByRole("dialog", { name: "Bypass image rights?" });
    const refused = within(d).getByRole("list", { name: "Images that cannot be bypassed" });
    expect(within(refused).getByText(/Title s2-generated.*AI-generated/)).toBeInTheDocument();
    expect(within(refused).getByText(/Title s2-ccby.*requires a creator for its credit, which a bypass cannot replace/)).toBeInTheDocument();
    expect(within(d).getByRole("radio", { name: /Images used as shots \(1\)/ })).toBeChecked();
    const submit = within(d).getByRole("button", { name: "Bypass 1 image" });
    expect(submit).toBeDisabled();
    await user.type(within(d).getByLabelText(/Reviewer/), "Lan Nguyen");
    await user.click(submit);
    await waitFor(() => expect(calls.some((c) => c.method === "POST")).toBe(true));
    expect(calls.find((c) => c.method === "POST")!.body).toEqual({ expected_revision: REV, operations: [op(USED)] });
  });

  it("can bypass every image that needs a clearance, with Enter", async () => {
    const { calls, user } = setup();
    await user.click(await screen.findByRole("button", { name: /Bypass image rights…/ }));
    const d = await screen.findByRole("dialog", { name: "Bypass image rights?" });
    await user.click(within(d).getByRole("radio", { name: /Every image that needs a clearance \(2\)/ }));
    expect(within(within(d).getByRole("list", { name: "Images to bypass" })).getAllByRole("listitem")).toHaveLength(2);
    await user.type(within(d).getByLabelText(/Reviewer/), "Lan Nguyen{Enter}");
    await waitFor(() => expect(calls.some((c) => c.method === "POST")).toBe(true));
    expect(calls.find((c) => c.method === "POST")!.body).toEqual({ expected_revision: REV, operations: [op(USED), op(BARE)] });
  });

  it("offers an image whose recorded clearance the engine refuses, and says how to fix a CC BY image", async () => {
    const cl = { candidate_id: USED.id, decision: "cleared", reviewer: "Lan", decided_at: "2026-12-01T00:00:00Z", basis: "own_work",
      justification: "j", evidence: "permissions/letter.pdf", candidate_sha256: USED.sha256!, rights_fingerprint: FP };
    const { user } = setup(view({
      selection: { scenes: [{ scene_id: "scene-001", shots: [{ candidate_id: USED.id }] }], rights_clearances: [cl] },
      report: { render_ready: false, warnings: [], unpublishable: [], image_integrity: [], scenes: [],
        errors: [`visual-selection.json: rights clearance for ${USED.id}: the evidence document changed since the clearance was recorded (evidence_sha256 does not match): review it and record a new clearance`] },
    } as Partial<View>));
    await user.click(await screen.findByRole("button", { name: /Bypass image rights…/ }));
    const d = await screen.findByRole("dialog", { name: "Bypass image rights?" });
    expect(within(within(d).getByRole("list", { name: "Images to bypass" })).getByText(/Title s1-commons.*replaces its clearance/)).toBeInTheDocument();
    expect(within(d).getByText(/Title s2-ccby.*import the file yourself with them/)).toBeInTheDocument();
  });

  it("keeps an image with a known bad file out of the batch", async () => {
    const { user } = setup(view({ integrity: { [USED.id]: "missing" } } as Partial<View>));
    await user.click(await screen.findByRole("button", { name: /Bypass image rights…/ }));
    const d = await screen.findByRole("dialog", { name: "Bypass image rights?" });
    expect(within(d).getByText(/Title s1-commons.*image file is missing or changed/)).toBeInTheDocument();
    expect(within(d).getByRole("radio", { name: /Every image that needs a clearance \(1\)/ })).toBeChecked();
  });

  it("labels a bypassed clearance as not reviewed", async () => {
    const cl = { candidate_id: USED.id, decision: "cleared", reviewer: "Lan Nguyen", decided_at: "2026-12-28T00:00:00Z", basis: "", justification: "",
      evidence: "", candidate_sha256: USED.sha256!, rights_fingerprint: FP, bypass: true };
    setup(view({
      selection: { scenes: [{ scene_id: "scene-001", shots: [{ candidate_id: USED.id }] }], rights_clearances: [cl] },
      report: { render_ready: false, errors: [], unpublishable: [], image_integrity: [], scenes: [],
        warnings: [`${USED.id}: rights NOT reviewed: bypassed with one click by Lan Nguyen (no reason, evidence or licence check)`] },
    } as Partial<View>));
    expect((await screen.findAllByText("Rights bypassed: NOT reviewed")).length).toBeGreaterThan(0);
  });
});
