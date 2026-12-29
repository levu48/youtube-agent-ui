import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import type { ResearchView as View, ResearchWaiverView } from "@/lib/api";
import { qk } from "@/lib/queries";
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
const REV2 = "c".repeat(64);
const ACK = "I am publishing this video without verified research. I take personal responsibility for its factual claims.";
const REASON = "A personal travel diary video: the narration is my own recollection, not history.";
const RECORD = {
  status: "active" as const, reviewer: "Trần Thị B", waived_at: "2026-11-23T12:00:00Z", reason: REASON,
  revoked_by: null, revoked_at: null, revoke_reason: null, superseded_at: null,
};

function view(waiver: ResearchWaiverView | undefined, over: Partial<View> = {}, report: Partial<NonNullable<View["report"]>> = {}): View {
  return {
    report: {
      approvable: false, approval_status: "not_approved", applied: false, counts: {},
      items: [{ code: "plan_missing", claim_id: null, detail: "research-plan.json is missing", blocking: true }],
      claims: [], coverage: { sentences: 0, covered: 0, uncovered: [] }, revision: REV,
      ...(waiver ? { waiver } : {}), ...report,
    },
    report_error: null, revision: REV, started: false, sources: [], snapshots: [], evidence: [], records_error: null,
    stage: null, network: { enabled: false, search_provider: "wikipedia" }, active_job_id: null,
    gates: { g1: "approved", g2: waiver?.status === "active" ? "waived" : "pending" },
    ...over,
  } as View;
}

function setup(v: View, routes: Parameters<typeof mockFetch>[0] = {}) {
  const calls = mockFetch({
    "GET /projects/p1": () => ({ json: { id: "p1", display_name: "Dự án", language: "vi" } }),
    "GET /projects/p1/research": () => ({ json: v }),
    ...routes,
  });
  renderWithQuery(<ResearchView />);
  return { calls, user: userEvent.setup() };
}

describe("research waiver (engine D-133)", () => {
  it("waives with the loaded revision, the engine's exact acknowledgement and a real reason", async () => {
    const after = view({ status: "active", record: RECORD, acknowledgement: ACK }, { revision: REV2 });
    const { calls, user } = setup(view({ status: "none", record: null, acknowledgement: ACK }), {
      "POST /projects/p1/research/waive": () => ({ json: { result: { status: "waived", revision: REV2, waiver: RECORD }, research: after } }),
    });
    await user.click(await screen.findByRole("button", { name: /Waive research…/ }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText(ACK)).toBeInTheDocument();
    const submit = within(dialog).getByRole("button", { name: "Waive research" });
    await user.type(within(dialog).getByLabelText(/Reviewer/), "Trần Thị B");
    await user.type(within(dialog).getByLabelText(/Why this video/), "too short");
    await user.click(within(dialog).getByRole("checkbox"));
    expect(submit).toBeDisabled(); // the reason is too thin
    await user.clear(within(dialog).getByLabelText(/Why this video/));
    await user.type(within(dialog).getByLabelText(/Why this video/), REASON);
    expect(submit).toBeEnabled();
    await user.click(submit);
    await waitFor(() => expect(calls.find((c) => c.method === "POST")).toBeTruthy());
    expect(calls.find((c) => c.method === "POST")!.body).toEqual({
      expected_revision: REV, reviewer: "Trần Thị B", reason: REASON, acknowledgement: ACK, confirm: true,
    });
    const panel = screen.getByRole("region", { name: "Publish without verified research" });
    expect(await within(panel).findByText("Waived: G2 passed without verified research")).toBeInTheDocument();
    expect(screen.getByText(/covers the draft and research exactly as they are now/)).toBeInTheDocument();
    expect(screen.getByText(/Preparing claims changes the research/)).toBeInTheDocument();
  });

  it("needs the acknowledgement ticked", async () => {
    const { user } = setup(view({ status: "none", record: null, acknowledgement: ACK }));
    await user.click(await screen.findByRole("button", { name: /Waive research…/ }));
    const dialog = await screen.findByRole("dialog");
    await user.type(within(dialog).getByLabelText(/Reviewer/), "Trần Thị B");
    await user.type(within(dialog).getByLabelText(/Why this video/), REASON);
    expect(within(dialog).getByRole("button", { name: "Waive research" })).toBeDisabled();
  });

  it("shows an active waiver and revokes it without a reason when none is given", async () => {
    const revoked = { ...RECORD, status: "revoked" as const, revoked_by: "Nguyễn Văn A", revoked_at: "2026-11-24T08:00:00Z" };
    const after = view({ status: "revoked", record: revoked, acknowledgement: ACK });
    const { calls, user } = setup(view({ status: "active", record: RECORD, acknowledgement: ACK }), {
      "POST /projects/p1/research/waive/revoke": () => ({ json: { result: { status: "revoked", revision: REV, waiver: revoked }, research: after } }),
    });
    expect(await screen.findByText(REASON, { exact: false })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Waive research/ })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Revoke the waiver…/ }));
    const dialog = await screen.findByRole("dialog");
    await user.type(within(dialog).getByLabelText(/Reviewer/), "Nguyễn Văn A");
    await user.click(within(dialog).getByRole("button", { name: "Revoke the waiver" }));
    await waitFor(() => expect(calls.find((c) => c.method === "POST")).toBeTruthy());
    expect(calls.find((c) => c.method === "POST")!.body).toEqual({ expected_revision: REV, reviewer: "Nguyễn Văn A", confirm: true });
    expect(await screen.findByText("Waiver revoked")).toBeInTheDocument();
    expect(screen.getByText(/Revoked by/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Waive research again…/ })).toBeInTheDocument();
  });

  it("says a stale waiver passes nothing and offers to waive again or revoke", async () => {
    setup(view({ status: "stale", record: RECORD, acknowledgement: ACK }));
    expect(await screen.findByText("Waiver out of date: the draft or research changed")).toBeInTheDocument();
    expect(screen.getByText(/no longer covers the current draft or research/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Waive research again…/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Revoke the waiver…/ })).toBeInTheDocument();
  });

  it("offers no waiver for approved, current research", async () => {
    setup(view({ status: "superseded", record: { ...RECORD, status: "superseded" }, acknowledgement: ACK }, {}, { approval_status: "approved", approvable: true }));
    expect(await screen.findByText("Waiver replaced by a research approval")).toBeInTheDocument();
    expect(screen.getByText(/nothing to waive/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Waive research/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Revoke/ })).not.toBeInTheDocument();
  });

  it("shows nothing without a current draft approval, or with an engine before D-133", async () => {
    setup(view({ status: "none", record: null, acknowledgement: ACK }, {}, {
      items: [{ code: "editorial_not_current", claim_id: null, detail: "M3 editorial approval: none", blocking: true }],
    }));
    expect(await screen.findByRole("link", { name: "Open the draft" })).toBeInTheDocument();
    expect(screen.queryByText("Publish without verified research")).not.toBeInTheDocument();
  });

  it("still shows a waiver and offers to revoke it when G1 is not current, but not to waive", async () => {
    setup(view({ status: "active", record: RECORD, acknowledgement: ACK }, {}, {
      items: [{ code: "editorial_not_current", claim_id: null, detail: "M3 editorial approval: stale", blocking: true }],
    }));
    const panel = await screen.findByRole("region", { name: "Publish without verified research" });
    expect(within(panel).getByRole("button", { name: /Revoke the waiver…/ })).toBeInTheDocument();
    expect(within(panel).queryByRole("button", { name: /Waive research/ })).not.toBeInTheDocument();
  });

  it("offers no waiver without a current G1, but still the revoke of a stale one, and says why", async () => {
    setup(view({ status: "stale", record: RECORD, acknowledgement: ACK }, {}, {
      items: [{ code: "editorial_not_current", claim_id: null, detail: "M3 editorial approval: stale", blocking: true }],
    }));
    const panel = await screen.findByRole("region", { name: "Publish without verified research" });
    expect(within(panel).getByRole("button", { name: /Revoke the waiver…/ })).toBeInTheDocument();
    expect(within(panel).queryByRole("button", { name: /Waive research/ })).not.toBeInTheDocument();
    expect(within(panel).getByText(/Waiving needs a current draft approval \(G1\)/)).toBeInTheDocument();
  });

  it("says G2 is waived in the header when approved research is no longer approvable", async () => {
    setup(view({ status: "active", record: RECORD, acknowledgement: ACK }, {}, { approval_status: "approved", approvable: false }));
    expect((await screen.findAllByText("Waived: G2 passed without verified research")).length).toBeGreaterThanOrEqual(2);
    expect(screen.queryByText("G2 approved")).not.toBeInTheDocument();
  });

  it("offers a waiver for approved research that is no longer approvable, as the engine allows", async () => {
    setup(view({ status: "none", record: null, acknowledgement: ACK }, {}, { approval_status: "approved", approvable: false }));
    expect(await screen.findByRole("button", { name: /Waive research…/ })).toBeInTheDocument();
    expect(screen.queryByText(/nothing to waive/)).not.toBeInTheDocument();
  });

  it("says in the page header that G2 is waived", async () => {
    setup(view({ status: "active", record: RECORD, acknowledgement: ACK }));
    const badges = await screen.findAllByText("Waived: G2 passed without verified research");
    expect(badges.length).toBeGreaterThanOrEqual(2); // the header and the panel
    expect(screen.queryByText("G2 not approved")).not.toBeInTheDocument();
  });

  it("waives at the revision the dialog was opened at, even after the page reloads a newer one", async () => {
    let n = 0;
    const calls = mockFetch({
      "GET /projects/p1": () => ({ json: { id: "p1", display_name: "Dự án", language: "vi" } }),
      "GET /projects/p1/research": () => ({
        json: n++ === 0 ? view({ status: "none", record: null, acknowledgement: ACK }) : view({ status: "none", record: null, acknowledgement: ACK }, { revision: REV2 }),
      }),
      "POST /projects/p1/research/waive": () => ({ status: 409, json: { error: { code: "revision_conflict", message: "The research changed since you loaded it." } } }),
    });
    const { client } = renderWithQuery(<ResearchView />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: /Waive research…/ }));
    await act(() => client.invalidateQueries({ queryKey: qk.research("p1") })); // a newer revision loads
    await waitFor(() => expect(calls.filter((c) => c.method === "GET" && c.path === "/projects/p1/research").length).toBeGreaterThan(1));
    const dialog = await screen.findByRole("dialog");
    await user.type(within(dialog).getByLabelText(/Reviewer/), "Trần Thị B");
    await user.type(within(dialog).getByLabelText(/Why this video/), REASON);
    await user.click(within(dialog).getByRole("checkbox"));
    await user.click(within(dialog).getByRole("button", { name: "Waive research" }));
    await waitFor(() => expect(calls.find((c) => c.method === "POST")).toBeTruthy());
    expect(calls.find((c) => c.method === "POST")!.body).toMatchObject({ expected_revision: REV });
  });

  it("shows nothing when the engine reports no waiver", async () => {
    setup(view(undefined));
    expect(await screen.findByRole("button", { name: /Prepare claims/ })).toBeInTheDocument();
    expect(screen.queryByText("Publish without verified research")).not.toBeInTheDocument();
  });
});

describe("one-click research bypass (engine D-134)", () => {
  const BYPASSED = { ...RECORD, reason: "", bypass: true };

  it("bypasses with only the reviewer's name, at the loaded revision", async () => {
    const after = view({ status: "active", record: BYPASSED, acknowledgement: ACK }, { revision: REV2 });
    const { calls, user } = setup(view({ status: "none", record: null, acknowledgement: ACK }), {
      "POST /projects/p1/research/bypass": () => ({ json: { result: { status: "waived", revision: REV2, waiver: BYPASSED }, research: after } }),
    });
    await user.click(await screen.findByRole("button", { name: /Bypass research…/ }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).queryByRole("checkbox")).not.toBeInTheDocument();
    expect(within(dialog).getAllByRole("textbox")).toHaveLength(1);
    const submit = within(dialog).getByRole("button", { name: "Bypass research" });
    expect(submit).toBeDisabled();
    await user.type(within(dialog).getByLabelText(/Reviewer/), "Trần Thị B");
    await user.click(submit);
    await waitFor(() => expect(calls.find((c) => c.method === "POST")).toBeTruthy());
    expect(calls.find((c) => c.method === "POST")!.body).toEqual({ expected_revision: REV, reviewer: "Trần Thị B", confirm: true });
    const panel = screen.getByRole("region", { name: "Publish without verified research" });
    expect(await within(panel).findByText("Bypassed: G2 passed without verified research")).toBeInTheDocument();
    expect(within(panel).getByText(/with one click, no reason given/)).toBeInTheDocument();
    expect(within(panel).getByRole("button", { name: /Revoke the bypass…/ })).toBeInTheDocument();
  });

  it("is offered only where a waiver is", async () => {
    setup(view({ status: "active", record: BYPASSED, acknowledgement: ACK }));
    expect(await screen.findByRole("button", { name: /Revoke the bypass…/ })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Bypass research…/ })).not.toBeInTheDocument();
  });
});
