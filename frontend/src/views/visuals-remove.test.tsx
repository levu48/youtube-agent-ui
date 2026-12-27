import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { filesOutcome } from "@/components/visuals/remove-dialog";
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
      motions: ["static"], fits: ["auto"], max_shots: 20, remove: true },
    active_job_id: null,
    ...over,
  } as unknown as View;
}

const REMOVED = { candidate_id: M2.id, scene_id: "scene-001", revision: REV2,
  deleted_files: [`render/visuals/candidates/${sha("3")}.png`], kept_files: [], notes: [] };
const url = (c: VisualCandidate) => `/projects/p1/visuals/candidates/${c.id}/remove`;

function setup(reply: () => { json: unknown; status?: number } = () => ({ json: { result: REMOVED, visuals: view({ revision: REV2 }) } }),
  v: View = view()) {
  const calls = mockFetch({
    "GET /projects/p1": () => ({ json: { id: "p1", display_name: "Dự án", language: "en" } }),
    "GET /projects/p1/visuals": () => ({ json: v }),
    [`POST ${url(M2)}`]: reply,
    [`POST ${url(DONE)}`]: reply,
  });
  renderWithQuery(<VisualsView />);
  return { calls, user: userEvent.setup() };
}

async function open(user: ReturnType<typeof userEvent.setup>, c: VisualCandidate) {
  await user.click(await screen.findByRole("button", { name: `Remove…: ${c.title}` }));
  return screen.findByRole("dialog", { name: "Remove an imported image" });
}

describe("Remove… for an imported image", () => {
  beforeEach(() => vi.clearAllMocks());

  it("is offered for imports only, and only when the engine has visuals-remove", async () => {
    setup();
    expect(await screen.findByRole("button", { name: `Remove…: ${M2.title}` })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: `Remove…: ${OLD.title}` })).toBeInTheDocument();
    for (const c of [ACCEPTED, M1, GEN]) {
      expect(screen.queryByRole("button", { name: `Remove…: ${c.title}` })).not.toBeInTheDocument();
    }
  });

  it("is not offered by an engine without visuals-remove", async () => {
    const v = view();
    setup(undefined, { ...v, editing: { ...v.editing, remove: false } } as View);
    expect(await screen.findByRole("button", { name: `Edit details…: ${M2.title}` })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Remove…/ })).not.toBeInTheDocument();
  });

  it("removes an unused import, bound to the revision and the image shown", async () => {
    const { calls, user } = setup();
    const d = await open(user, M2);
    expect(within(d).getByText(/From engine D-131 on, the engine deletes its image files unless/)).toBeInTheDocument();
    await user.click(within(d).getByRole("button", { name: /Remove image/ }));
    await waitFor(() => expect(calls.filter((c) => c.path === url(M2))).toHaveLength(1));
    expect(calls.find((c) => c.path === url(M2))!.body).toEqual({ expected_revision: REV, expected_sha256: M2.sha256 });
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    const { toast } = await import("sonner");
    expect(toast.success).toHaveBeenCalledWith(expect.stringMatching(/Its image files were deleted\./));
  });

  it("says what the engine did with the files, its own notes included, for every result", () => {
    const img = `render/visuals/candidates/${sha("3")}.png`;
    const orig = `render/visuals/originals/${sha("4")}.png`;
    const untouched = `${orig}: left untouched (not a regular file with the bytes its name says)`;
    const used = `${orig}: kept, still used by scene-002-imp-0123456789`;
    expect(filesOutcome({ deleted_files: [img, orig], kept_files: [], notes: [] })).toEqual({ sentence: "Its image files were deleted.", notes: [] });
    // Deleted, but the original was altered: never "were deleted", and the engine's reason is kept.
    expect(filesOutcome({ deleted_files: [img], kept_files: [], notes: [untouched] })).toEqual({
      sentence: "Some of its image files were deleted; the engine says why the others were not:", notes: [untouched] });
    // Nothing deleted, one file still used and one left untouched: each reason as the engine gave it.
    expect(filesOutcome({ deleted_files: [], kept_files: [orig], notes: [used, untouched] })).toEqual({
      sentence: "Its image files were not deleted. The engine says why:", notes: [used, untouched] });
    expect(filesOutcome({ deleted_files: [], kept_files: [], notes: [] }).sentence).toBe("It had no image files left to delete.");
    // A kept file without its note (never from the pinned engine): never "were deleted", and no invented reason.
    expect(filesOutcome({ deleted_files: [img], kept_files: [orig], notes: [] }).sentence).toBe("Some of its image files were deleted; the engine kept the others.");
    expect(filesOutcome({ deleted_files: [], kept_files: [orig], notes: [] }).sentence).toBe("The engine kept its image files.");
    // An engine before D-131 reports no deletions at all: it keeps every file, for no other reason.
    expect(filesOutcome({ deleted_files: null, kept_files: [img, orig], notes: [] })).toEqual({ sentence: "This engine version keeps the image files.", notes: [] });
  });

  it("shows the engine's notes under the success message", async () => {
    const note = `render/visuals/originals/${sha("4")}.png: left untouched (not a regular file with the bytes its name says)`;
    const result = { ...REMOVED, deleted_files: [`render/visuals/candidates/${sha("3")}.png`], notes: [note] };
    const { user } = setup(() => ({ json: { result, visuals: view({ revision: REV2 }) } }));
    const d = await open(user, M2);
    const { toast } = await import("sonner");
    vi.mocked(toast.success).mockClear();
    await user.click(within(d).getByRole("button", { name: /Remove image/ }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(1));
    const [message, opts] = vi.mocked(toast.success).mock.calls[0];
    expect(message).toMatch(/Some of its image files were deleted; the engine says why the others were not:$/);
    expect((opts as { duration: number }).duration).toBe(20_000); // shown nowhere else: time to read
    const { container } = renderWithQuery(<>{(opts as { description: React.ReactNode }).description}</>);
    expect(within(container).getByRole("listitem")).toHaveTextContent(note);
  });

  it("says what to undo first for a use the page can see, and records nothing", async () => {
    const { calls, user } = setup();
    const d = await open(user, DONE);
    expect(within(d).getByRole("note")).toHaveTextContent("Has a recorded rights clearance: revoke it first.");
    const btn = within(d).getByRole("button", { name: /Remove image/ });
    expect(btn).toBeDisabled();
    expect(btn).toHaveAccessibleDescription("Undo the uses listed above first.");
    expect(calls.some((c) => c.method === "POST")).toBe(false);
  });

  it("counts an unsaved pick as a use, which the engine cannot see", async () => {
    const { calls, user } = setup();
    await user.click(await screen.findByRole("button", { name: `Use as a shot: ${M2.title}` }));
    expect(screen.getByRole("button", { name: `Shot 2 (remove): ${M2.title}` })).toBeInTheDocument();
    const d = await open(user, M2);
    expect(within(d).getByRole("note")).toHaveTextContent(
      "In your unsaved shot list for scene-001: remove it there, or discard the change, first.",
    );
    expect(within(d).getByRole("button", { name: /Remove image/ })).toBeDisabled();
    expect(calls.some((c) => c.method === "POST")).toBe(false);
  });

  it("lists every use the engine reports when it refuses", async () => {
    const { user } = setup(() => ({ status: 409, json: { error: { code: "candidate_in_use", message: "still used",
      details: { uses: [{ kind: "applied", scene_ids: ["scene-001"],
        message: "shown by the draft in scene-001 (apply a selection without it first)" }] } } } }));
    const d = await open(user, M2);
    await user.click(within(d).getByRole("button", { name: /Remove image/ }));
    const alert = await within(d).findByRole("alert");
    expect(alert).toHaveTextContent(/The engine did not remove it/);
    // The engine's own advice, once, as a sentence.
    expect(within(alert).getByRole("listitem")).toHaveTextContent(/^Shown by the draft in scene-001 \(apply a selection without it first\)\.$/);
  });

  it("shows any other refusal in the engine's words", async () => {
    const { user } = setup(() => ({ status: 409, json: { error: { code: "revision_conflict", message: "The visuals changed since you loaded them." } } }));
    const d = await open(user, M2);
    await user.click(within(d).getByRole("button", { name: /Remove image/ }));
    expect(await within(d).findByRole("alert")).toHaveTextContent("The visuals changed since you loaded them.");
    expect(within(d).getByRole("button", { name: /Close and check the latest visuals/ })).toBeInTheDocument();
  });
});
