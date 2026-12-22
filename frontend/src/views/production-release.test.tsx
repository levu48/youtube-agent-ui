import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { approvalRecorded, approvesCurrent, publishBlockReason, reviewBlockReason } from "@/components/production/release";
import type { BuildPlan, FinalReviewHistoryEntry, ProductionStudio } from "@/lib/api";
import { g4Presentation, gateStatePresentation } from "@/lib/production-status";
import { mockFetch, renderWithQuery } from "@/test/utils";
import { ProductionView } from "@/views/production-view";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => "/projects/p1/production",
  useParams: () => ({ projectId: "p1" }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() } }));

const REV = "a".repeat(64);
const CAND = "4ae1faddc40c".padEnd(64, "1");
const VIDEO = "854ed4481798".padEnd(64, "2");
const VTT = "a6bd4a9995f4".padEnd(64, "3");
const VIDEO_PATH = "render/production/release/final-candidate.mp4";
const VTT_PATH = "render/production/release/captions.vtt";
const CHECKLIST = [
  "Watched and listened to the whole candidate video (exact file and digest below).",
  "Vietnamese pronunciation of names, dates and quotations is acceptable.",
  "Captions match the speech in order and timing; no cue is truncated.",
];
const GATES = {
  "G1 editorial": "approved",
  "G2 research": "approved",
  "G3 visuals": "ready",
  voice: "human_attestation (voice-clearance.json)",
};
const NEEDS = {
  severity: "blocker" as const, stage: "package", code: "needs_final_review", artifact: null,
  detail: "G4: no final human review of candidate 4ae1faddc40c (video 854ed4481798)",
  next_action: "watch render/production/release/final-candidate.mp4 completely, then ytagent production-review",
};

function entry(seq: number, action: "approve" | "reject", over: Partial<FinalReviewHistoryEntry> = {}): FinalReviewHistoryEntry {
  return {
    id: `fr-0000${seq}`, seq, action, at: `2026-12-22T04:2${seq}:35Z`, by_reviewer: "Nguyễn Thị Lan",
    comment: action === "reject" ? "Tên đọc sai" : null, candidate_manifest_sha256: CAND,
    candidate_video_sha256: VIDEO, checklist_confirmed: action === "approve", history_reset: null, ...over,
  };
}

function studio(g4 = "needs_final_review", over: Partial<ProductionStudio> = {}, candidate = CAND): ProductionStudio {
  const hasCandidate = g4 !== "candidate_missing";
  const entries = g4 === "approved" ? [entry(1, "reject"), entry(2, "approve")] : g4 === "final_review_rejected" ? [entry(1, "reject")] : [];
  const g4Gate = g4 === "approved" ? "approved by Nguyễn Thị Lan" : g4;
  const mode = (gates: Record<string, string>) => ({ stages: [], voice: null, video: null, captions: null, timeline: null, gates });
  return {
    schema_version: "p1-production-state-1", project_id: "prj-1", language: "vi", target_duration_seconds: 60,
    run: null, recovery_required: false, recovery: [],
    modes: {
      preview: mode({ ...GATES, "G4 final cut": "not applicable (preview)" }),
      release: {
        ...mode({ ...GATES, "G4 final cut": g4Gate }),
        stages: hasCandidate
          ? ["narration", "render", "captions", "composite"].map((stage) => ({
              stage, status: "completed", recorded_status: "completed", why: null, outputs_intact: true,
              error_code: null, blockers: [], next_action: null, started_at: null,
              finished_at: "2026-12-22T04:20:00Z", attempts: 1,
            }))
          : [],
      },
    },
    package: null, package_problem: null,
    candidate: hasCandidate
      ? {
          manifest: "render/production/release/candidate-manifest.json", manifest_sha256: candidate,
          video: { path: VIDEO_PATH, sha256: VIDEO, size: 3594226, intact: true },
          files: {
            [VIDEO_PATH]: { path: VIDEO_PATH, sha256: VIDEO, size: 3594226, intact: true },
            [VTT_PATH]: { path: VTT_PATH, sha256: VTT, size: 484, intact: true },
          },
          current: true,
        }
      : null,
    final_review: {
      status: g4,
      findings: g4 === "needs_final_review" ? [NEEDS] : [],
      review: entries.length
        ? {
            decision: entries.at(-1)!.action as "approve" | "reject", reviewer: "Nguyễn Thị Lan",
            reviewed_at: "2026-12-22T04:24:35Z", comment: entries.at(-1)!.comment, candidate_manifest_sha256: CAND,
            candidate_video_sha256: VIDEO,
          }
        : null,
      checklist: CHECKLIST,
      meaning: "A named reviewer watched and listened to this exact candidate video.",
      history: { file: "production-review-history.json", sha256: null, intact: true, problems: [], entries,
        pending: null, changed_outside_tool: false },
    },
    media_stages: [], last_failure: null, revision: REV, active_job_id: null, fixture_allowed: false,
    render: { workers: 1, max_work_disk_gb: null }, review_supported: true,
    ...over,
  } as ProductionStudio;
}

const QA = {
  schema_version: "m7-qa-1", mode: "release", title: "T", technical_pass: true, release_ready: false,
  target_duration_seconds: 60, measured_duration_seconds: 58, caption_timing_method: "narration_segment_aligned",
  gates: GATES, blockers: [NEEDS], warnings: [], info: [], note: null, duration: null,
};

function plan(over: Partial<BuildPlan> = {}): BuildPlan {
  return {
    revision: REV, mode: "release", chapters: false, stops_at: null, preflight: [], would_rebuild: false, run: null,
    fixture_refused: false, voice: { provider: "local", voice_id: "vi_VN-test", synthetic_placeholder: false },
    stages: [
      { stage: "reconcile", action: "reuse", reasons: [] },
      { stage: "package", action: "checked_at_run_time", reasons: ["G4 now: needs_final_review"] },
    ],
    publish: false, would_publish: false, ...over,
  };
}

function setup(v: ProductionStudio | (() => ProductionStudio), routes: Parameters<typeof mockFetch>[0] = {}) {
  const get = typeof v === "function" ? v : () => v;
  const calls = mockFetch({
    "GET /projects/p1": () => ({ json: { id: "p1", display_name: "Dự án", language: "vi" } }),
    "GET /projects/p1/production": () => ({ json: get() }),
    "GET /projects/p1/production/check": (_b, q) => ({ json: { ...QA, mode: q?.get("mode") ?? "preview" } }),
    "GET /projects/p1/production/metrics": () => ({ json: { runs: 0, latest: null, history: [] } }),
    "GET /jobs/job-1": () => ({ json: { id: "job-1", project_id: "p1", type: "production-candidate", status: "queued", events: [] } }),
    ...routes,
  });
  renderWithQuery(<ProductionView />);
  return { calls, user: userEvent.setup() };
}

const release = () => screen.findByRole("heading", { name: "Release" });
const button = (name: RegExp | string) => screen.getByRole("button", { name });

describe("release and the final review (G4)", () => {
  it("without a candidate: build offered, review and publish not", async () => {
    setup(studio("candidate_missing"));
    await release();
    expect(screen.getByText("No release candidate has been built yet.")).toBeInTheDocument();
    expect(button(/Build release candidate/)).toBeEnabled();
    expect(button(/Review the final cut/)).toBeDisabled();
    expect(button(/Publish final package/)).toBeDisabled();
    expect(screen.getByText(/Publish: Publishing needs a recorded final-review \(G4\) approval/)).toBeInTheDocument();
  });

  it("shows the engine's release blockers and refuses the build", async () => {
    const blockers = [
      { severity: "blocker" as const, stage: "reconcile", code: "research_gate_open", artifact: null,
        detail: "G2 research review is not complete", next_action: "ytagent research-check" },
    ];
    const { calls, user } = setup(studio("candidate_missing"), {
      "POST /projects/p1/production/plan": () => ({ json: plan({ stops_at: "reconcile", preflight: blockers }) }),
    });
    await release();
    await user.click(button(/Build release candidate/));
    const dialog = await screen.findByRole("dialog", { name: "Build the release candidate" });
    expect(await within(dialog).findByText("G2 research review is not complete")).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: /^Build release candidate$/ })).toBeDisabled();
    expect(calls.find((c) => c.path === "/projects/p1/production/plan")?.body).toEqual({
      mode: "release", expected_revision: REV, chapters: false,
    });
  });

  it("builds the candidate under the plan's revision, with chapters", async () => {
    const { calls, user } = setup(studio("candidate_missing"), {
      "POST /projects/p1/production/plan": () => ({ json: plan() }),
      "POST /projects/p1/production/build": () => ({ status: 202, json: { job_id: "job-1", project_id: "p1", status: "queued" } }),
    });
    await release();
    await user.click(button(/Build release candidate/));
    const dialog = await screen.findByRole("dialog", { name: "Build the release candidate" });
    await user.click(within(dialog).getByRole("checkbox", { name: /chapter markers.*needs a new final review/ }));
    await waitFor(() => expect(within(dialog).getByRole("button", { name: /^Build release candidate$/ })).toBeEnabled());
    await user.click(within(dialog).getByRole("button", { name: /^Build release candidate$/ }));
    await waitFor(() => expect(calls.some((c) => c.method === "POST" && c.path === "/projects/p1/production/build")).toBe(true));
    expect(calls.find((c) => c.path === "/projects/p1/production/build")!.body).toEqual({
      mode: "release", expected_revision: REV, chapters: true,
    });
  });

  it("plays the candidate by its hashes, with its own captions", async () => {
    const { user } = setup(studio());
    const player = await screen.findByLabelText("Release candidate video player");
    expect(player).toHaveAttribute("src", `/api/v1/projects/p1/production/video/release?sha256=${VIDEO}`);
    expect(player).not.toHaveAttribute("autoplay");
    expect(player.querySelector("track")).toHaveAttribute("src", `/api/v1/projects/p1/production/captions/release?sha256=${VTT}`);
    const section = screen.getByRole("region", { name: "Release candidate" });
    expect(within(section).getByText("4ae1faddc40c")).toBeInTheDocument();
    await user.click(within(section).getAllByRole("button", { name: "Show full hashes" })[0]);
    expect(within(section).getByText(CAND)).toBeInTheDocument();
    expect(screen.getAllByText(NEEDS.detail).length).toBeGreaterThan(0);
    expect(button(/Review the final cut/)).toBeEnabled();
    expect(button(/Publish final package/)).toBeDisabled();
  });

  it("approving needs a name and every checklist item, and is bound to the candidate", async () => {
    let approved = false;
    const { calls, user } = setup(() => studio(approved ? "approved" : "needs_final_review"), {
      "POST /projects/p1/production/review": () => {
        approved = true;
        return {
          json: {
            result: {
              decision: "approve", reviewer: "Nguyễn Thị Lan", reviewed_at: "2026-12-22T04:24:35Z",
              candidate_manifest_sha256: CAND, candidate_video_sha256: VIDEO, checklist_confirmed: true,
              history_entry: { id: "fr-00002", seq: 2, action: "approve" }, observed_external_change: false,
              completed_pending: null, history_reset: null, previous_revision: REV, revision: "b".repeat(64), meaning: null,
            },
            production: studio("approved"),
          },
        };
      },
    });
    await release();
    await user.click(button(/Review the final cut/));
    const dialog = await screen.findByRole("dialog", { name: "Review the final cut (G4)" });
    expect(within(dialog).getByText(/Approving does\s+not publish/)).toBeInTheDocument();
    const approve = within(dialog).getByRole("button", { name: /Approve/ });
    const reject = within(dialog).getByRole("button", { name: "Reject" });
    expect(approve).toBeDisabled();
    expect(reject).toBeDisabled();
    await user.type(within(dialog).getByRole("textbox", { name: /Your name/ }), "Nguyễn Thị Lan");
    expect(reject).toBeEnabled();
    const boxes = within(dialog).getAllByRole("checkbox");
    expect(boxes).toHaveLength(CHECKLIST.length);
    for (const b of boxes.slice(0, -1)) await user.click(b);
    expect(approve).toBeDisabled();
    await user.click(boxes.at(-1)!);
    expect(approve).toBeEnabled();
    await user.click(approve);
    await waitFor(() => expect(calls.some((c) => c.path === "/projects/p1/production/review")).toBe(true));
    expect(calls.find((c) => c.path === "/projects/p1/production/review")!.body).toEqual({
      expected_revision: REV, expected_candidate: CAND, decision: "approve", reviewer: "Nguyễn Thị Lan", comment: null,
      confirmed_checklist: CHECKLIST, shown_checklist: CHECKLIST,
    });
    const status = await screen.findByText(/Recorded: approved by Nguyễn Thị Lan \(fr-00002\)/);
    expect(status).toHaveTextContent("Nothing has been published");
    expect(button(/Publish final package/)).toBeEnabled();
    const history = screen.getByRole("list", { name: "Final-review decisions, newest first" });
    const items = within(history).getAllByRole("listitem");
    expect(items[0]).toHaveTextContent("fr-00002");
    expect(items[1]).toHaveTextContent("Tên đọc sai");
  });

  it("locks when the candidate changed (the engine or the backend refuses)", async () => {
    let changed = false;
    const { user } = setup(() => studio("needs_final_review", {}, changed ? "9".repeat(64) : CAND), {
      "POST /projects/p1/production/review": () => {
        changed = true;
        return { status: 409, json: { error: { code: "candidate_changed", message: "The release candidate is no longer the one you watched." } } };
      },
    });
    await release();
    await user.click(button(/Review the final cut/));
    const dialog = await screen.findByRole("dialog", { name: "Review the final cut (G4)" });
    await user.type(within(dialog).getByRole("textbox", { name: /Your name/ }), "Lan");
    await user.click(within(dialog).getByRole("button", { name: "Reject" }));
    expect(await within(dialog).findByText(/no longer the one you watched/)).toBeInTheDocument();
    expect(await within(dialog).findByText(/changed since you opened this review/)).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "Reject" })).toBeDisabled();
  });

  it("a lost answer is an unknown outcome, and the state is read again", async () => {
    const { calls, user } = setup(studio(), {
      "POST /projects/p1/production/review": () => ({
        status: 504, json: { error: { code: "engine_timeout", message: "The engine did not answer in time." } },
      }),
    });
    await release();
    await user.click(button(/Review the final cut/));
    const dialog = await screen.findByRole("dialog", { name: "Review the final cut (G4)" });
    await user.type(within(dialog).getByRole("textbox", { name: /Your name/ }), "Lan");
    const before = calls.filter((c) => c.method === "GET" && c.path === "/projects/p1/production").length;
    await user.click(within(dialog).getByRole("button", { name: "Reject" }));
    expect(await within(dialog).findByText(/whether your decision was recorded is unknown/)).toBeInTheDocument();
    await waitFor(() =>
      expect(calls.filter((c) => c.method === "GET" && c.path === "/projects/p1/production").length).toBeGreaterThan(before),
    );
  });

  it("shows the engine's release checks when it refuses an approval", async () => {
    const { user } = setup(studio(), {
      "POST /projects/p1/production/review": () => ({
        status: 409,
        json: { error: { code: "release_blocked", message: "The engine's objective release checks fail.", details: { findings: [
          { severity: "blocker", stage: "reconcile", code: "research_gate_open", detail: "G2 research review is not complete", next_action: null },
        ] } } },
      }),
    });
    await release();
    await user.click(button(/Review the final cut/));
    const dialog = await screen.findByRole("dialog", { name: "Review the final cut (G4)" });
    await user.type(within(dialog).getByRole("textbox", { name: /Your name/ }), "Lan");
    for (const b of within(dialog).getAllByRole("checkbox")) await user.click(b);
    await user.click(within(dialog).getByRole("button", { name: /Approve/ }));
    expect(await within(dialog).findByText("G2 research review is not complete")).toBeInTheDocument();
  });

  it("publishes the approved candidate as its own job; a plan that would rebuild says what the engine then does", async () => {
    let rebuild = false;
    const { calls, user } = setup(studio("approved"), {
      "POST /projects/p1/production/plan": () => ({ json: plan({ publish: true, would_rebuild: rebuild }) }),
      "POST /projects/p1/production/build": () => ({ status: 202, json: { job_id: "job-1", project_id: "p1", status: "queued" } }),
      "GET /jobs/job-1": () => ({ json: { id: "job-1", project_id: "p1", type: "production-publish", status: "succeeded", events: [] } }),
    });
    await release();
    expect(button(/Build release candidate/)).toBeEnabled();
    await user.click(button(/Publish final package/));
    let dialog = await screen.findByRole("dialog", { name: "Publish the final package" });
    expect(within(dialog).queryByRole("checkbox")).not.toBeInTheDocument();
    const go = within(dialog).getByRole("button", { name: /^Publish final package$/ });
    await waitFor(() => expect(go).toBeEnabled());
    await user.click(go);
    await waitFor(() => expect(calls.some((c) => c.method === "POST" && c.path === "/projects/p1/production/build")).toBe(true));
    expect(calls.find((c) => c.path === "/projects/p1/production/build")!.body).toEqual({
      mode: "release", expected_revision: REV, publish: true,
    });
    rebuild = true;
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    await user.click(button(/Publish final package/));
    dialog = await screen.findByRole("dialog", { name: "Publish the final package" });
    expect(await within(dialog).findByText(/publishes only if the result is the candidate the final review approved/)).toBeInTheDocument();
    // The engine publishes only the identical, approved candidate, else stops for a new review: allowed.
    expect(within(dialog).getByRole("button", { name: /^Publish final package$/ })).toBeEnabled();
  });

  it("a release plan with nothing to rebuild says composite and package are checked at run time", async () => {
    const { user } = setup(studio(), { "POST /projects/p1/production/plan": () => ({ json: plan() }) });
    await release();
    await user.click(button(/Build release candidate/));
    const dialog = await screen.findByRole("dialog", { name: "Build the release candidate" });
    expect(
      await within(dialog).findByText(
        "No stage is known to need a rebuild; the composite video and the package are checked when the build runs (the package against G4).",
      ),
    ).toBeInTheDocument();
  });

  it("a candidate build that could publish the approved candidate is refused in the dialog", async () => {
    const { user } = setup(studio("approved"), {
      "POST /projects/p1/production/plan": () => ({ json: plan({ would_publish: true }) }),
    });
    await release();
    await user.click(button(/Build release candidate/));
    const dialog = await screen.findByRole("dialog", { name: "Build the release candidate" });
    expect(await within(dialog).findByText(/a build that reproduces the approved candidate would publish it/)).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: /^Build release candidate$/ })).toBeDisabled();
  });

  it("a damaged history is reported, and an engine without P2 records no review", async () => {
    const damaged = studio();
    damaged.final_review!.history = { ...damaged.final_review!.history!, intact: false, problems: ["entry fr-00001: prev_sha256 does not chain"] };
    setup(damaged);
    expect(await screen.findByText("entry fr-00001: prev_sha256 does not chain")).toBeInTheDocument();
    const old = studio("needs_final_review", { review_supported: false });
    expect(reviewBlockReason(old, false)).toMatch(/G4 contract, P2/);
    expect(reviewBlockReason(studio(), true)).toBe("A job is running for this project.");
    expect(reviewBlockReason({ ...studio(), candidate: { ...studio().candidate!, current: false } }, false)).toMatch(/changed since it was built/);
    expect(publishBlockReason(studio("final_review_rejected"), false)).toMatch(/recorded final-review \(G4\) approval/);
    // An approval of another candidate (stale) or a changed candidate: Publish rebuilds, and the
    // engine publishes only the approved candidate.
    const stale = studio("approved", {}, "9b0c11aa22bb".padEnd(64, "4"));
    stale.final_review!.status = "final_review_stale";
    expect(publishBlockReason(stale, false)).toBeNull();
    const changedFiles = { ...studio("approved"), candidate: { ...studio("approved").candidate!, current: false } };
    expect(publishBlockReason(changedFiles, false)).toBeNull();
    expect(reviewBlockReason(changedFiles, false)).toMatch(/Use Publish final package/);
    expect(publishBlockReason(studio("approved"), false)).toBeNull();
  });

  it("after a rejection, a new candidate is said to be unreviewed (the engine still reports it rejected)", async () => {
    const NEW = "9b0c11aa22bb".padEnd(64, "4");
    setup(studio("final_review_rejected", {}, NEW));
    expect(await screen.findByText(/this candidate \(9b0c11aa22bb\) has not been reviewed yet/)).toBeInTheDocument();
    expect(screen.getByText(/The rejection was for an earlier candidate \(4ae1faddc40c\)/)).toBeInTheDocument();
    expect(button(/Review the final cut/)).toBeEnabled();
  });

  it("the rejected candidate itself gets no such note", async () => {
    setup(studio("final_review_rejected"));
    await release();
    expect(screen.queryByText(/has not been reviewed yet/)).not.toBeInTheDocument();
  });

  it("publishing is not offered again while the engine reports the current candidate published and release ready", async () => {
    const published = (cand = CAND) =>
      studio("approved", {
        package: {
          mode: "release", built_at: "2026-12-22T04:24:35Z", title: "T", measured_duration_seconds: 58.5, outputs: {},
          intact: true, qa: { technical_pass: true, release_ready: true, blockers: [] }, notice: null,
          candidate_manifest_sha256: cand, final_reviewer: "Nguyễn Thị Lan",
        },
      });
    const ready = { release_ready: true, blockers: [] };
    expect(publishBlockReason(published(), false, ready)).toMatch(/nothing new to publish/);
    expect(publishBlockReason(published("0".repeat(64)), false, ready)).toBeNull();
    expect(publishBlockReason(published(), false, undefined)).toBeNull();
    // Re-approved after publishing: the package keeps its old verdict, but the engine's release check
    // reports final_review_changed, and publishing again is what it needs.
    const changed = { release_ready: false, blockers: [{ ...NEEDS, code: "final_review_changed" }] };
    expect(publishBlockReason(published(), false, changed)).toBeNull();

    setup(published(), { "GET /projects/p1/production/check": () => ({ json: { ...QA, release_ready: true, blockers: [] } }) });
    await release();
    await waitFor(() => expect(button(/Publish final package/)).toBeDisabled());
    expect(screen.getByText(/Publish: The engine reports this approved candidate published/)).toBeInTheDocument();
  });

  it("a re-approval after publishing leaves Publish available (the engine's check reports final_review_changed)", async () => {
    const view = studio("approved", {
      package: {
        mode: "release", built_at: "2026-12-22T04:24:35Z", title: "T", measured_duration_seconds: 58.5, outputs: {},
        intact: true, qa: { technical_pass: true, release_ready: true, blockers: [] }, notice: null,
        candidate_manifest_sha256: CAND, final_reviewer: "Someone Else",
      },
    });
    setup(view, {
      "GET /projects/p1/production/check": () => ({
        json: { ...QA, release_ready: false, blockers: [{ ...NEEDS, code: "final_review_changed" }] },
      }),
    });
    await release();
    expect(await screen.findAllByText("Not release ready")).not.toHaveLength(0);
    expect(button(/Publish final package/)).toBeEnabled();
  });

  it("the review dialog locks when the engine's checklist changed while it was open", async () => {
    let changed = false;
    const view = () => {
      const v = studio();
      if (changed) v.final_review!.checklist = [...CHECKLIST, "A new item from an engine update."];
      return v;
    };
    const { user, calls } = setup(view, {
      "POST /projects/p1/production/review": () => {
        changed = true;
        return { status: 409, json: { error: { code: "checklist_changed", message: "The engine's final-review checklist changed since you opened the review." } } };
      },
    });
    await release();
    await user.click(button(/Review the final cut/));
    const dialog = await screen.findByRole("dialog", { name: "Review the final cut (G4)" });
    await user.type(within(dialog).getByRole("textbox", { name: /Your name/ }), "Lan");
    for (const b of within(dialog).getAllByRole("checkbox")) await user.click(b);
    await user.click(within(dialog).getByRole("button", { name: "Approve" }));
    expect(await within(dialog).findByText(/open the review again to confirm the current checklist/)).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "Approve" })).toBeDisabled();
    expect(calls.find((c) => c.path === "/projects/p1/production/review")!.body).toMatchObject({ shown_checklist: CHECKLIST });
  });

  it("a pending decision is the one the engine acts on (an interrupted approval or rejection)", async () => {
    const pendingApprove = studio("final_review_pending", {
      effective_decision: { decision: "approve", candidate_manifest_sha256: CAND, pending: true },
    });
    pendingApprove.final_review!.review = { ...pendingApprove.final_review!.review!, decision: "reject" } as never;
    expect(approvalRecorded(pendingApprove)).toBe(true);
    expect(approvesCurrent(pendingApprove)).toBe(true);
    expect(publishBlockReason(pendingApprove, false)).toBeNull();
    const pendingReject = studio("approved", {
      effective_decision: { decision: "reject", candidate_manifest_sha256: CAND, pending: true },
    });
    expect(approvalRecorded(pendingReject)).toBe(false);
    expect(publishBlockReason(pendingReject, false)).toMatch(/recorded final-review \(G4\) approval/);
  });

  it("a pending approval over a rejection is shown as the current decision; the review file is labelled", async () => {
    const v = studio("final_review_pending", {
      effective_decision: { decision: "approve", candidate_manifest_sha256: CAND, pending: true },
    });
    v.final_review!.review = { ...v.final_review!.review!, decision: "reject" } as never;
    v.final_review!.history = { ...v.final_review!.history!, entries: [entry(1, "reject"), entry(2, "approve")], pending: "fr-00002" };
    setup(v);
    await release();
    const current = screen.getByText("Current decision (pending):").closest("div")!;
    expect(within(current).getByText("Approved")).toBeInTheDocument();
    expect(within(current).getByText(/fr-00002/)).toBeInTheDocument();
    const file = screen.getByText("Review file (not the current decision):").closest("div")!;
    expect(within(file).getByText("Rejected")).toBeInTheDocument();
    expect(screen.queryByText("Current decision:")).not.toBeInTheDocument();
    expect(screen.getByText(/An approval by Nguyễn Thị Lan \(fr-00002\) is pending\./)).toBeInTheDocument();
    expect(button(/Publish final package/)).toBeEnabled();
  });

  it("a first decision pending, with no review file yet: only the pending decision is shown", async () => {
    const v = studio("final_review_pending", {
      effective_decision: { decision: "approve", candidate_manifest_sha256: CAND, pending: true },
    });
    v.final_review!.review = null;
    v.final_review!.history = { ...v.final_review!.history!, entries: [entry(1, "approve")], pending: "fr-00001" };
    setup(v);
    await release();
    const current = screen.getByText("Current decision (pending):").closest("div")!;
    expect(within(current).getByText("Approved")).toBeInTheDocument();
    expect(screen.queryByText(/Review file \(not the current decision\)/)).not.toBeInTheDocument();
    expect(screen.queryByText("Current decision:")).not.toBeInTheDocument();
    expect(button(/Publish final package/)).toBeEnabled();
  });

  it("the Publish dialog states the current candidate's chapters only for a valid candidate", async () => {
    const v = studio("approved", { effective_decision: { decision: "approve", candidate_manifest_sha256: "0".repeat(64), pending: false } });
    v.final_review!.status = "final_review_stale";
    v.candidate = { manifest: "render/production/release/candidate-manifest.json", manifest_sha256: CAND, problem: "the candidate manifest is not valid" };
    const { user } = setup(v, { "POST /projects/p1/production/plan": () => ({ json: plan({ publish: true }) }) });
    await release();
    await user.click(button(/Publish final package/));
    const dialog = await screen.findByRole("dialog", { name: "Publish the final package" });
    expect(within(dialog).getByText(/The recorded approval is for an earlier candidate/)).toBeInTheDocument();
    expect(dialog.textContent).not.toMatch(/was built (with|without) chapter markers/);
  });

  it("a pending rejection over an approval is the current decision: Publish refused", async () => {
    const w = studio("final_review_pending", {
      effective_decision: { decision: "reject", candidate_manifest_sha256: CAND, pending: true },
    });
    w.final_review!.review = { ...w.final_review!.review!, decision: "approve" } as never;
    w.final_review!.history = { ...w.final_review!.history!, entries: [entry(1, "approve"), entry(2, "reject")], pending: "fr-00002" };
    setup(w);
    await release();
    const cur = screen.getByText("Current decision (pending):").closest("div")!;
    expect(within(cur).getByText("Rejected")).toBeInTheDocument();
    expect(within(screen.getByText("Review file (not the current decision):").closest("div")!).getByText("Approved")).toBeInTheDocument();
    expect(screen.getByText(/A rejection by Nguyễn Thị Lan \(fr-00002\) is pending\./)).toBeInTheDocument();
    expect(button(/Publish final package/)).toBeDisabled();
  });

  it("Publish lets the reviewer choose the chapters when the approval is for an earlier candidate", async () => {
    const NEW = "9b0c11aa22bb".padEnd(64, "4");
    const v = studio("approved", { effective_decision: { decision: "approve", candidate_manifest_sha256: CAND, pending: false } }, NEW);
    v.final_review!.status = "final_review_stale";
    const { calls, user } = setup(v, {
      "POST /projects/p1/production/plan": () => ({ json: plan({ publish: true }) }),
      "POST /projects/p1/production/build": () => ({ status: 202, json: { job_id: "job-1", project_id: "p1", status: "queued" } }),
    });
    await release();
    await user.click(button(/Publish final package/));
    const dialog = await screen.findByRole("dialog", { name: "Publish the final package" });
    expect(within(dialog).getByText(/The recorded approval is for an earlier candidate/)).toBeInTheDocument();
    expect(dialog.textContent).toMatch(/was built without chapter markers/);
    const box = within(dialog).getByRole("checkbox", { name: /Add chapter markers/ });
    await user.click(box);
    const go = within(dialog).getByRole("button", { name: /^Publish final package$/ });
    await waitFor(() => expect(go).toBeEnabled());
    await user.click(go);
    await waitFor(() => expect(calls.some((c) => c.method === "POST" && c.path === "/projects/p1/production/build")).toBe(true));
    expect(calls.find((c) => c.path === "/projects/p1/production/build")!.body).toEqual({
      mode: "release", expected_revision: REV, publish: true, chapters: true,
    });
  });

  it("a candidate with changed files and an approval points to Publish", async () => {
    const v = studio("approved", { effective_decision: { decision: "approve", candidate_manifest_sha256: CAND, pending: false } });
    v.candidate = { ...v.candidate!, current: false };
    v.final_review!.status = "candidate_changed";
    setup(v);
    await release();
    expect(screen.getByText(/A final-review approval is recorded: use Publish final package…/)).toBeInTheDocument();
  });

  it("G4 is shown in words with its tone, never by colour alone", async () => {
    expect(g4Presentation("needs_final_review")).toMatchObject({ label: "Needs the final review", tone: "warning" });
    expect(g4Presentation("final_review_rejected")).toMatchObject({ tone: "danger" });
    expect(g4Presentation("approved")).toMatchObject({ tone: "success" });
    expect(gateStatePresentation("G4 final cut", "approved by Nguyễn Thị Lan")).toMatchObject({ tone: "success" });
    expect(gateStatePresentation("G4 final cut", "final_review_stale")).toMatchObject({ tone: "warning" });
    setup(studio("approved"));
    expect(await screen.findByRole("link", { name: "G4 final cut" })).toHaveAttribute("href", "#p-release-h");
    expect(screen.getByText("approved by Nguyễn Thị Lan")).toBeInTheDocument();
  });
});
