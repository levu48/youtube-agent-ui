import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { BulkEditorialDialog, MAX_OPERATIONS, bulkEditorialOperations, editorialEligibility } from "@/components/research/bulk-editorial-dialog";
import type { PlanClaim, ResearchClaim, ResearchView as View } from "@/lib/api";
import { mockFetch, renderWithQuery } from "@/test/utils";
import { ResearchView } from "@/views/research-view";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => "/projects/p1/research",
  useParams: () => ({ projectId: "p1" }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() } }));

const REV = "a".repeat(64);

function claim(id: string, over: Partial<ResearchClaim> = {}): ResearchClaim {
  return {
    id, kind: "factual", assertion: `Assertion ${id}`, contested: false, flags: [], status: "unverified",
    suggested_status: "unverified", scenes: ["scene-001"], supports: [], contradicts: [], context: [],
    independent_roots: 0, quotation_basis: null, reviewer: null, rationale: null, review_outdated: [], outdated_review: null,
    ...over,
  };
}

function planClaim(c: ResearchClaim, excerpt: string): PlanClaim {
  return {
    id: c.id, assertion: c.assertion, kind: c.kind as PlanClaim["kind"], flags: [], contested: false, notes: "", origin: "rule",
    search_queries: [], anchors: [{ scene_id: "scene-001", start: 0, end: excerpt.length, excerpt, context: null }],
  };
}

// c1 factual, no fact markers: kind change + decision. c2 already editorial: decision only.
// c3 has a digit: not selectable. c4 already decided editorial: not selectable.
// c5 interpretation, verified earlier: decision only, replaces it.
const CLAIMS: [ResearchClaim, string][] = [
  [claim("clm-1"), "Một nhà lãnh đạo được nhiều người kính trọng"],
  [claim("clm-2", { kind: "editorial" }), "Câu chuyện bắt đầu từ đây"],
  [claim("clm-3"), "Năm 1945 là một bước ngoặt"],
  [claim("clm-4", { kind: "editorial", status: "editorial_nonfactual", reviewer: "Lan" }), "Hãy cùng nhìn lại"],
  [claim("clm-5", { kind: "interpretation", status: "verified", reviewer: "Lan" }), "Một cách nhìn khác về lịch sử"],
];

function view(): View {
  return {
    report: {
      approvable: false, approval_status: "not_approved", applied: false, counts: {}, items: [],
      claims: CLAIMS.map(([c]) => c), coverage: { sentences: 5, covered: 5, uncovered: [] }, revision: REV,
    },
    report_error: null, revision: REV, started: true, sources: [], snapshots: [], evidence: [], records_error: null, stage: null,
    network: { enabled: true, search_provider: "wikipedia" }, active_job_id: null,
    plan: { language: "vi", leads: [], claims: CLAIMS.map(([c, x]) => planClaim(c, x)) },
    review: { present: true, schema_version: "m5-review-0.2", supported: true, reviews: [], completeness: null, source_rechecks: [],
      primary_source_attestations: [], history_summary: { count: 0, last_seq: null } },
    scenes: [{ id: "scene-001", section_id: "s1", narration: "…" }],
    editing: { supported: true, reason: null, migration_required: false, legacy_ids: false },
  } as unknown as View;
}

const RATIONALE = "These spans frame the story and state no checkable fact at all.";

describe("editorialEligibility", () => {
  const c = claim("clm-x");
  it("follows the engine's editorial_hides_fact markers", () => {
    expect(editorialEligibility(c, planClaim(c, "không có số")).ok).toBe(true);
    expect(editorialEligibility(c, planClaim(c, "năm 1945")).ok).toBe(false);
    expect(editorialEligibility(c, planClaim(c, "năm ١٩٤٥")).ok).toBe(false); // any Unicode digit, as Python's \d
    expect(editorialEligibility(c, planClaim(c, "ông nói «độc lập»")).ok).toBe(false);
    expect(editorialEligibility(c, planClaim(c, "ông nói “độc lập”")).ok).toBe(false);
    expect(editorialEligibility(c, planClaim(c, 'ông nói "độc lập"')).ok).toBe(false);
  });
  it("offers an outdated editorial decision again, but not a current one", () => {
    const done = claim("clm-y", { status: "editorial_nonfactual" });
    expect(editorialEligibility(done, planClaim(done, "x")).ok).toBe(false);
    const outdated = claim("clm-z", { status: "editorial_nonfactual", review_outdated: ["claim"] });
    expect(editorialEligibility(outdated, planClaim(outdated, "x")).ok).toBe(true);
  });
});

describe("Mark claims as editorial", () => {
  it("records the kind change and the decision for every selected claim in one edit", async () => {
    const calls = mockFetch({
      "GET /projects/p1": () => ({ json: { id: "p1", display_name: "Dự án", language: "vi" } }),
      "GET /projects/p1/research": () => ({ json: view() }),
      "POST /projects/p1/research/edit": () => ({ json: { result: { status: "published", created: [], occurrences: [] }, research: view() } }),
    });
    renderWithQuery(<ResearchView />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: /Mark claims as editorial…/ }));
    const dialog = await screen.findByRole("dialog", { name: "Mark claims as editorial" });

    // ineligible claims are listed, disabled, with the reason
    const box = (id: string) => within(dialog).getByRole("checkbox", { name: new RegExp(`Assertion ${id}`) });
    expect(box("clm-3")).toBeDisabled();
    expect(box("clm-3")).toHaveAccessibleDescription(/Not selectable: its narration contains numbers or quotation marks/);
    expect(box("clm-4")).toBeDisabled();
    expect(box("clm-4")).toHaveAccessibleDescription(/Not selectable: already recorded as editorial/);

    // nothing is preselected; Select all takes the three eligible claims
    expect(within(dialog).getByText("0 selected")).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "Select all (3)" }));
    expect(within(dialog).getByText("3 selected")).toBeInTheDocument();
    const next = within(dialog).getByRole("button", { name: "Review and record…" });
    expect(next).toBeDisabled(); // reviewer and rationale are required
    await user.type(within(dialog).getByLabelText(/Reviewer/), "Trần Thị B");
    await user.type(within(dialog).getByLabelText(/Rationale/), RATIONALE);
    expect(within(dialog).getByText(/3 decisions; 1 kind change to editorial; 1 replaces an earlier decision/)).toBeInTheDocument();

    // a confirmation step before anything is written
    await user.click(next);
    expect(calls.filter((c) => c.method === "POST")).toHaveLength(0);
    expect(within(dialog).getByRole("alert")).toHaveTextContent("Record 3 claims as editorial?");
    await user.click(within(dialog).getByRole("button", { name: "Record 3 as editorial" }));

    const posts = calls.filter((c) => c.method === "POST" && c.path === "/projects/p1/research/edit");
    expect(posts).toHaveLength(1);
    const review = (id: string) => ({ op: "reviews.set", claim_id: id, status: "editorial_nonfactual", reviewer: "Trần Thị B", rationale: RATIONALE });
    expect(posts[0].body).toEqual({
      expected_revision: REV,
      operations: [{ op: "claims.update", id: "clm-1", kind: "editorial" }, review("clm-1"), review("clm-2"), review("clm-5")],
    });
  });

  it("refuses a selection over the engine's operation limit", async () => {
    const many = Array.from({ length: 101 }, (_, i) => claim(`clm-${i}`));
    renderWithQuery(
      <BulkEditorialDialog open onOpenChange={() => {}} projectId="p1" revision={REV} claims={many}
        plan={many.map((c) => planClaim(c, "không có số"))} />,
    );
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Select all (101)" }));
    await user.type(screen.getByLabelText(/Reviewer/), "Trần Thị B");
    await user.type(screen.getByLabelText(/Rationale/), RATIONALE);
    expect(screen.getByRole("alert")).toHaveTextContent(`That is 202 operations; the engine applies at most ${MAX_OPERATIONS} at once`);
    expect(screen.getByRole("button", { name: "Review and record…" })).toBeDisabled();
  });

  it("selects and clears a single claim by its checkbox or its text", async () => {
    const two = [claim("clm-a"), claim("clm-b")];
    renderWithQuery(
      <BulkEditorialDialog open onOpenChange={() => {}} projectId="p1" revision={REV} claims={two} plan={two.map((c) => planClaim(c, "không có số"))} />,
    );
    const user = userEvent.setup();
    const a = screen.getByRole("checkbox", { name: /Assertion clm-a/ });
    await user.click(a);
    expect(a).toBeChecked();
    await user.click(screen.getByText("Assertion clm-b"));
    expect(screen.getByRole("checkbox", { name: /Assertion clm-b/ })).toBeChecked();
    expect(screen.getByText("2 selected")).toBeInTheDocument();
    await user.click(a);
    expect(a).not.toBeChecked();
    expect(screen.getByText("1 selected")).toBeInTheDocument();
  });

  it("says why nothing can be selected", () => {
    const done = [claim("clm-a", { status: "editorial_nonfactual" }), claim("clm-b", { status: "editorial_nonfactual" }), claim("clm-c")];
    renderWithQuery(
      <BulkEditorialDialog open onOpenChange={() => {}} projectId="p1" revision={REV} claims={done}
        plan={[planClaim(done[0], "a"), planClaim(done[1], "b"), planClaim(done[2], "năm 1945")]} />,
    );
    expect(screen.getByRole("status")).toHaveTextContent(
      "No claim can be selected: 2 already recorded as editorial; 1 contain numbers or quotation marks. Each claim below says why.",
    );
    expect(screen.getByRole("button", { name: "Select all (0)" })).toBeDisabled();
  });

  it("puts each kind change before its decision", () => {
    const ops = bulkEditorialOperations([claim("a"), claim("b", { kind: "interpretation" })], " Lan ", RATIONALE);
    expect(ops.map((o) => `${o.op}:${(o.id ?? o.claim_id) as string}`)).toEqual(["claims.update:a", "reviews.set:a", "reviews.set:b"]);
    expect(ops[1].reviewer).toBe("Lan");
  });
});
