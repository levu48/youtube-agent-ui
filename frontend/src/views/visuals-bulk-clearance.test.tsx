import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { justificationOk } from "@/components/visuals/bulk-clearance-dialog";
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
const WAIVER = "I confirm the rights to use this exact image although its licence details or documentary evidence are incomplete.";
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
const M2 = cand("s1-import", "scene-001", { sha256: sha("3"), source_type: "import", source_page_url: null,
  rights: { status: "manual_review", license_name: null, creator: null, reasons: [] } });
const GEN = cand("s2-generated", "scene-002", { sha256: sha("4"), source_type: "generated", source_page_url: null });
const DONE = cand("s2-cleared", "scene-002", { sha256: sha("5") });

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
    candidates: { "scene-001": [ACCEPTED, M1, M2], "scene-002": [GEN, DONE] },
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

const EDITED = { status: "published", dry_run: false, previous_revision: REV, revision: REV2, changed_files: ["visual-selection.json"], history: [], check: null };
const JUSTIFY = "Each image's Commons page states the licence, and the credit is recorded.";

function setup(v: View | (() => View) = view()) {
  const calls = mockFetch({
    "GET /projects/p1": () => ({ json: { id: "p1", display_name: "Dự án", language: "en" } }),
    "GET /projects/p1/visuals": () => ({ json: typeof v === "function" ? v() : v }),
    "POST /projects/p1/visuals/edit": () => ({ json: { result: EDITED, visuals: view() } }),
  });
  renderWithQuery(<VisualsView />);
  return { calls, user: userEvent.setup() };
}

async function open(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole("button", { name: /Clear image rights…/ }));
  return screen.findByRole("dialog", { name: "Clear image rights" });
}
const box = (d: HTMLElement, c: VisualCandidate) => within(d).getByRole("checkbox", { name: new RegExp(`Title ${c.id}`) });
const show = (d: HTMLElement, ...cs: VisualCandidate[]) =>
  cs.forEach((c) => fireEvent.load(within(d).getByRole("img", { name: `Title ${c.id}: the image being cleared` })));
const edits = (calls: ReturnType<typeof mockFetch>) => calls.filter((c) => c.method === "POST" && c.path === "/projects/p1/visuals/edit");

beforeEach(() => vi.clearAllMocks());

describe("Clear image rights", () => {
  it("lists only images that need clearing, each selectable once it has been shown", async () => {
    const { user } = setup();
    const d = await open(user);
    expect(within(d).queryByRole("checkbox", { name: /Title s1-accepted/ })).not.toBeInTheDocument(); // accepted: nothing to clear
    expect(within(d).queryByRole("checkbox", { name: /Title s2-cleared/ })).not.toBeInTheDocument(); // already cleared, for these bytes
    expect(within(d).getByRole("img", { name: /Title s1-commons/ })).toHaveAttribute(
      "src", `/api/v1/projects/p1/visuals/candidates/s1-commons/image?sha256=${sha("2")}`);
    expect(box(d, M1)).toBeDisabled();
    expect(box(d, M1)).toHaveAccessibleDescription(/Not selectable: waiting for the image to be shown/);
    show(d, M1);
    expect(box(d, M1)).toBeEnabled();
    expect(box(d, M1)).toHaveAccessibleDescription(/used as a shot/);
    fireEvent.error(within(d).getByRole("img", { name: /Title s1-import/ }));
    expect(box(d, M2)).toHaveAccessibleDescription(/the image could not be shown/);
    expect(within(d).getByText("0 selected")).toBeInTheDocument(); // nothing preselected
  });

  it("records one bound clearance per selected image, with one evidence, after a confirmation", async () => {
    const { calls, user } = setup();
    const d = await open(user);
    show(d, M1, M2, GEN);
    await user.click(within(d).getByRole("button", { name: "Select all shown (3)" }));
    await user.type(within(d).getByLabelText(/^Reviewer/), "Lan Nguyen");
    await user.selectOptions(within(d).getByLabelText(/^Basis/), "license_confirmed_at_source");
    // the basis is not for generated images: that one drops out
    expect(box(d, GEN)).toBeDisabled();
    expect(box(d, GEN)).toHaveAccessibleDescription(/a generated image needs the basis “Generator terms reviewed”/);
    expect(within(d).getByText("2 selected")).toBeInTheDocument();
    await user.type(within(d).getByLabelText(/^Justification/), JUSTIFY);
    await user.click(within(d).getByRole("radio", { name: /One document or link for all/ }));
    await user.type(within(d).getByLabelText(/^Evidence/), "permissions/licences.pdf");
    expect(within(d).getByText(/2 selected images are missing licence details/)).toBeInTheDocument();
    const next = within(d).getByRole("button", { name: "Review and record…" });
    expect(next).toBeDisabled(); // the statement
    await user.click(within(d).getByRole("checkbox", { name: /I make this statement/ }));
    await user.click(next);
    expect(edits(calls)).toHaveLength(0);
    expect(within(d).getByRole("alert")).toHaveTextContent("Record a rights clearance for 2 images?");
    await user.click(within(d).getByRole("button", { name: "Record 2 clearances" }));
    await waitFor(() => expect(edits(calls)).toHaveLength(1));
    const op = (c: VisualCandidate) => ({
      op: "clearance.set", candidate_id: c.id, expected_candidate_sha256: c.sha256, expected_rights_fingerprint: FP, reviewer: "Lan Nguyen",
      basis: "license_confirmed_at_source", justification: JUSTIFY, evidence: "permissions/licences.pdf", acknowledgement: ACK,
    });
    expect(edits(calls)[0].body).toEqual({ expected_revision: REV, operations: [op(M1), op(M2)] });
  });

  it("lists everything still needed; the missing-details warning does not block", async () => {
    const { user } = setup();
    const d = await open(user);
    show(d, M1, M2);
    const next = within(d).getByRole("button", { name: "Review and record…" });
    expect(next).toHaveAccessibleDescription(
      "Still needed: select at least one image; enter your name; choose the basis; explain the decision in the justification " +
        "(at least 40 characters and about six words); choose the evidence; tick “I make this statement”.",
    );
    await user.click(within(d).getByRole("button", { name: "Select all shown (2)" }));
    await user.type(within(d).getByLabelText(/^Reviewer/), "Lan Nguyen");
    await user.selectOptions(within(d).getByLabelText(/^Basis/), "license_confirmed_at_source");
    await user.type(within(d).getByLabelText(/^Justification/), "Too short.");
    await user.click(within(d).getByRole("radio", { name: /One document or link for all/ }));
    await user.type(within(d).getByLabelText(/^Evidence/), "permissions/licences.pdf");
    expect(within(d).getByText(/2 selected images are missing licence details .*This does not stop you recording/)).toBeInTheDocument();
    expect(next).toBeDisabled();
    expect(next).toHaveAccessibleDescription(/Still needed: explain the decision in the justification .*; tick “I make this statement”\./);
    await user.type(within(d).getByLabelText(/^Justification/), " Each Commons page states the licence and the credit.");
    await user.click(within(d).getByRole("checkbox", { name: /I make this statement/ }));
    expect(next).toBeEnabled(); // the warning remains, and does not block
    expect(within(d).getByText(/missing licence details/)).toBeInTheDocument();
  });

  it("uses each image's own source page as its evidence, and refuses an image without one", async () => {
    const { calls, user } = setup();
    const d = await open(user);
    show(d, M1, M2);
    await user.click(within(d).getByRole("button", { name: "Select images used as shots (1)" }));
    await user.click(box(d, M2));
    await user.click(within(d).getByRole("radio", { name: /Each image's own source page/ }));
    expect(box(d, M2)).toBeDisabled();
    expect(box(d, M2)).toHaveAccessibleDescription(/no source page is recorded to use as its evidence/);
    await user.type(within(d).getByLabelText(/^Reviewer/), "Lan Nguyen");
    await user.selectOptions(within(d).getByLabelText(/^Basis/), "license_confirmed_at_source");
    await user.type(within(d).getByLabelText(/^Justification/), JUSTIFY);
    await user.click(within(d).getByRole("checkbox", { name: /I make this statement/ }));
    await user.click(within(d).getByRole("button", { name: "Review and record…" }));
    await user.click(within(d).getByRole("button", { name: "Record 1 clearance" }));
    await waitFor(() => expect(edits(calls)).toHaveLength(1));
    const ops = (edits(calls)[0].body as { operations: { candidate_id: string; evidence: string }[] }).operations;
    expect(ops.map((o) => [o.candidate_id, o.evidence])).toEqual([[M1.id, M1.source_page_url]]);
  });

  it("locks when the visuals change while it is open", async () => {
    let current = view();
    const { calls, user } = setup(() => current);
    const d = await open(user);
    show(d, M1);
    await user.click(box(d, M1));
    current = view({ revision: REV2 });
    // A background refresh (the page's query) while the modal dialog is open.
    fireEvent.click(screen.getByRole("button", { name: /Check visuals/, hidden: true }));
    expect(await within(d).findByRole("alert")).toHaveTextContent("The visuals changed since the dialog opened");
    expect(within(d).getByRole("button", { name: "Review and record…" })).toBeDisabled();
    expect(edits(calls)).toHaveLength(0);
  });

  it("waives the evidence with a reason, the stronger statement and no evidence (engine D-132)", async () => {
    const { calls, user } = setup(view({ editing: { ...view().editing, waiver_acknowledgement: WAIVER } }));
    const d = await open(user);
    show(d, M1, M2, GEN);
    await user.type(within(d).getByLabelText(/^Reviewer/), "Lan Nguyen");
    await user.selectOptions(within(d).getByLabelText(/^Basis/), "permission_obtained");
    await user.type(within(d).getByLabelText(/^Justification/), JUSTIFY);
    await user.click(within(d).getByRole("radio", { name: /One document or link for all/ }));
    await user.click(within(d).getByRole("checkbox", { name: /I make this statement/ }));
    await user.click(within(d).getByRole("radio", { name: /Waive the evidence/ }));
    // The statement changed with the choice, so it is not confirmed any more.
    expect(within(d).getByRole("checkbox", { name: /I make this statement/ })).not.toBeChecked();
    expect(within(d).getByText(WAIVER)).toBeInTheDocument();
    expect(within(d).queryByText(ACK)).not.toBeInTheDocument();
    // A CC BY image without its attribution cannot be waived: the credit is still required.
    expect(box(d, M1)).toBeDisabled();
    expect(box(d, M1)).toHaveAccessibleDescription(/requires an attribution for its credit, which a waiver cannot replace: import the file yourself/);
    await user.click(box(d, M2));
    const next = within(d).getByRole("button", { name: "Review and record…" });
    expect(next).toHaveAccessibleDescription(/Still needed: say why the evidence is incomplete/);
    expect(within(d).queryByLabelText(/^Evidence/)).not.toBeInTheDocument();
    const reason = "The archive lost the licence record, but I hold the purchase receipt.";
    await user.type(within(d).getByLabelText(/^Why the evidence is incomplete/), reason);
    expect(within(d).getByText(/as verified on your word alone/)).toBeInTheDocument();
    await user.click(within(d).getByRole("checkbox", { name: /I make this statement/ }));
    await user.click(next);
    expect(within(d).getByRole("alert")).toHaveTextContent(/without complete evidence/);
    await user.click(within(d).getByRole("button", { name: "Record 1 clearance" }));
    await waitFor(() => expect(edits(calls)).toHaveLength(1));
    expect(edits(calls)[0].body).toEqual({ expected_revision: REV, operations: [{
      op: "clearance.set", candidate_id: M2.id, expected_candidate_sha256: M2.sha256, expected_rights_fingerprint: FP, reviewer: "Lan Nguyen",
      basis: "permission_obtained", justification: JUSTIFY, evidence_waiver: reason, acknowledgement: WAIVER,
    }] });
  });

  it("never lets an AI-generated image waive the evidence", async () => {
    const { user } = setup(view({ editing: { ...view().editing, waiver_acknowledgement: WAIVER } }));
    const d = await open(user);
    show(d, GEN);
    await user.selectOptions(within(d).getByLabelText(/^Basis/), "provider_terms_reviewed");
    await user.click(within(d).getByRole("radio", { name: /Waive the evidence/ }));
    expect(box(d, GEN)).toBeDisabled();
    expect(box(d, GEN)).toHaveAccessibleDescription(/an AI-generated image cannot waive the evidence/);
  });

  it("offers no waiver with an engine before D-132", async () => {
    const { user } = setup();
    const d = await open(user);
    expect(within(d).queryByRole("radio", { name: /Waive the evidence/ })).not.toBeInTheDocument();
  });

  it("follows the engine's justification rule", () => {
    expect(justificationOk("Too short to count here.")).toBe(false);
    // Words of one letter do not count, as the engine's two-letter words.
    expect(justificationOk("a b c d e f g h i j k l m n o p q r s t u v w x y z")).toBe(false);
    expect(justificationOk("Tôi tự chụp ảnh này năm 2024 cho chính dự án này.")).toBe(true);
    expect(justificationOk("one two three four five six but far too short")).toBe(true);
    expect(justificationOk("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa")).toBe(false);
  });
});
