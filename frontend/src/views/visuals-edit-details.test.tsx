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
    rights: { status: "manual_review", license_name: "CC BY 4.0", creator: "A. Photographer", reasons: [] },
    disclosure_label: null, review_reasons: [], warnings: [], rights_fingerprint: FP, ...over,
  };
}

const ACCEPTED = cand("s1-accepted", "scene-001", { rights: { status: "accepted", license_name: "CC0", creator: "x", reasons: [] } });
const M1 = cand("s1-commons", "scene-001", { sha256: sha("2") }); // used as a shot
const M2 = cand("s1-import", "scene-001", { sha256: sha("3"), source_type: "import", provider: "import", kind: "chart",
  original_sha256: sha("9"), source_page_url: null,
  rights: { status: "manual_review", license_name: "CC BY 4.0", license_url: "https://creativecommons.org/licenses/by/4.0/",
    creator: null, credit_line: "Chart by me", reasons: [] } });
const GEN = cand("s2-generated", "scene-002", { sha256: sha("4"), source_type: "generated", source_page_url: null });
const DONE = cand("s2-cleared", "scene-002", { sha256: sha("5"), source_type: "import", provider: "import", original_sha256: sha("8") });
const OLD = cand("s2-old-import", "scene-002", { sha256: sha("6"), source_type: "import", provider: "import", original_sha256: null });

function view(over: Partial<View> = {}): View {
  return {
    scheme: "m4-visuals-state-1", revision: REV, revision_scheme: "m4-visuals-revision-1", inputs: {}, evidence_inputs: {},
    pending_journals: [], recovery_required: false, catalog_trusted: true, catalog_problems: [],
    plan: { scenes: [
      { scene_id: "scene-001", section_id: "s", desired_kind: "archival", brief: "b", search_query: null, search_enabled: true,
        generation_enabled: false, requires_manual_asset: false, notes: "" },
      { scene_id: "scene-002", section_id: "s", desired_kind: "archival", brief: "b", search_query: null, search_enabled: true,
        generation_enabled: false, requires_manual_asset: false, notes: "" },
    ] },
    candidates: { "scene-001": [ACCEPTED, M1, M2], "scene-002": [GEN, DONE, OLD] },
    selection: {
      scenes: [{ scene_id: "scene-001", shots: [{ candidate_id: M1.id }] }, { scene_id: "scene-002", shots: [] }],
      rights_clearances: [{ candidate_id: DONE.id, decision: "cleared", reviewer: "Lan", decided_at: "2026-12-01T00:00:00Z", basis: "own_work",
        justification: "j", evidence: "https://x.org", acknowledgement: ACK, candidate_sha256: DONE.sha256!, rights_fingerprint: FP }],
    },
    clearance_history: null, applied: null, integrity: {},
    scenes: [
      { scene_id: "scene-001", apply_state: "none", draft_shots: [], selection_shots: null, applied_shots: null },
      { scene_id: "scene-002", apply_state: "none", draft_shots: [], selection_shots: null, applied_shots: null },
    ],
    assets: [],
    report: { render_ready: false, errors: [], warnings: [], unpublishable: [], image_integrity: [], scenes: [] },
    gates: { g1: { status: "approved", findings: [] }, g3: { status: "needs_review", findings: [] } },
    narration: {}, network: { enabled: true, search_provider: "wikimedia" },
    editing: { supported: true, reason: null, acknowledgement: ACK,
      bases: ["license_confirmed_at_source", "public_domain_confirmed", "permission_obtained", "own_work", "provider_terms_reviewed"],
      motions: ["static"], fits: ["auto"], max_shots: 20 },
    active_job_id: null,
    ...over,
  } as unknown as View;
}

const REIMPORTED = { candidate_id: M2.id, scene_id: "scene-001", sha256: M2.sha256, width: 640, height: 360, rights_status: "manual_review",
  warnings: [], revision: REV2, replaced: true };
const url = (c: VisualCandidate) => `/projects/p1/visuals/candidates/${c.id}/reimport`;

function setup(reply: () => { json: unknown; status?: number } = () => ({ json: { result: REIMPORTED, visuals: view({ revision: REV2 }) } })) {
  const calls = mockFetch({
    "GET /projects/p1": () => ({ json: { id: "p1", display_name: "Dự án", language: "en" } }),
    "GET /projects/p1/visuals": () => ({ json: view() }),
    [`POST ${url(M2)}`]: reply,
    [`POST ${url(DONE)}`]: reply,
  });
  renderWithQuery(<VisualsView />);
  return { calls, user: userEvent.setup() };
}

async function open(user: ReturnType<typeof userEvent.setup>, c: VisualCandidate) {
  await user.click(await screen.findByRole("button", { name: `Edit details…: ${c.title}` }));
  return screen.findByRole("dialog", { name: "Edit image details" });
}
const PROV = "A chart I drew from the ministry's 2024 report.";

describe("Edit details… for an imported image", () => {
  beforeEach(() => vi.clearAllMocks());

  it("is offered only for imports whose original the engine kept", async () => {
    setup();
    expect(await screen.findByRole("button", { name: `Edit details…: ${M2.title}` })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: `Edit details…: ${DONE.title}` })).toBeInTheDocument();
    for (const c of [ACCEPTED, M1, GEN, OLD]) {
      expect(screen.queryByRole("button", { name: `Edit details…: ${c.title}` })).not.toBeInTheDocument();
    }
  });

  it("pre-fills what the engine shows, asks for provenance again and re-imports with every field", async () => {
    const { calls, user } = setup();
    const d = await open(user, M2);
    expect(within(d).getByLabelText("Kind")).toHaveValue("chart");
    expect(within(d).getByLabelText("Title")).toHaveValue(M2.title);
    expect(within(d).getByLabelText("Licence name")).toHaveValue("CC BY 4.0");
    expect(within(d).getByLabelText("Licence URL")).toHaveValue("https://creativecommons.org/licenses/by/4.0/");
    expect(within(d).getByLabelText("Creator")).toHaveValue("");
    expect(within(d).getByText(/Current credit line: Chart by me/)).toBeInTheDocument();
    const save = within(d).getByRole("button", { name: /Save details/ });
    expect(save).toBeDisabled();
    expect(save).toHaveAccessibleDescription(/at least 10 characters/);

    await user.type(within(d).getByLabelText(/Provenance/), PROV);
    await user.type(within(d).getByLabelText("Creator"), "Lan Nguyen");
    await user.type(within(d).getByLabelText("Source URL"), "https://example.org/report");
    await user.clear(within(d).getByLabelText("Licence URL"));
    expect(save).toBeEnabled();
    await user.click(save);

    await waitFor(() => expect(calls.filter((c) => c.path === url(M2))).toHaveLength(1));
    expect(calls.find((c) => c.path === url(M2))!.body).toEqual({
      expected_revision: REV, expected_sha256: M2.sha256, kind: "chart", provenance: PROV, title: M2.title,
      source_url: "https://example.org/report", creator: "Lan Nguyen", license_name: "CC BY 4.0",
    });
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    const { toast } = await import("sonner");
    expect(toast.success).toHaveBeenCalledWith(expect.stringMatching(/needs a rights review again/));
  });

  it("warns that a recorded clearance stops counting", async () => {
    const { user } = setup();
    const d = await open(user, DONE);
    expect(within(d).getByRole("note")).toHaveTextContent(/clearance stops counting/);
  });

  it("refuses links that are not https", async () => {
    const { user } = setup();
    const d = await open(user, M2);
    await user.type(within(d).getByLabelText(/Provenance/), PROV);
    await user.type(within(d).getByLabelText("Source URL"), "http://example.org");
    expect(within(d).getByRole("button", { name: /Save details/ })).toBeDisabled();
    expect(within(d).getByText("Links must start with https://.")).toBeInTheDocument();
  });

  it("says so when the engine added a new candidate instead of replacing it", async () => {
    const { user } = setup(() => ({ json: { result: { ...REIMPORTED, candidate_id: "scene-001-imp-0000000000", replaced: false }, visuals: view() } }));
    const d = await open(user, M2);
    await user.type(within(d).getByLabelText(/Provenance/), PROV);
    await user.click(within(d).getByRole("button", { name: /Save details/ }));
    const { toast } = await import("sonner");
    await waitFor(() => expect(toast.warning).toHaveBeenCalledWith(expect.stringMatching(/new candidate, scene-001-imp-0000000000/)));
  });

  it("shows the engine's refusal and keeps the input", async () => {
    const { user } = setup(() => ({ status: 409, json: { error: { code: "image_changed", message: "The image changed since you loaded it." } } }));
    const d = await open(user, M2);
    await user.type(within(d).getByLabelText(/Provenance/), PROV);
    await user.click(within(d).getByRole("button", { name: /Save details/ }));
    expect(await within(d).findByRole("alert")).toHaveTextContent("The image changed since you loaded it.");
    expect(within(d).getByLabelText(/Provenance/)).toHaveValue(PROV);
  });
});
