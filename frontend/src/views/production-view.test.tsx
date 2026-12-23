import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { SidebarNav } from "@/components/sidebar-nav";
import { isPair, parseVtt, unpairedAdvice } from "@/components/production/player";
import type { BuildPlan, ProductionStage, ProductionStudio } from "@/lib/api";
import { gateStatePresentation } from "@/lib/production-status";
import { mockFetch, renderWithQuery } from "@/test/utils";
import { ProductionView, buildBlockReason } from "@/views/production-view";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => "/projects/p1/production",
  useParams: () => ({ projectId: "p1" }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() } }));

const REV = "a".repeat(64);
const MP4 = "c".repeat(64);
const VTT = "d".repeat(64);
const GATES = {
  "G1 editorial": "approved",
  "G2 research": "needs_review",
  "G3 visuals": "needs_review",
  voice: "not_cleared (not_applicable)",
  "G4 final cut": "not applicable (preview)",
};

function stage(name: string, status = "completed", over: Partial<ProductionStage> = {}): ProductionStage {
  return {
    stage: name, status, recorded_status: status, why: null, outputs_intact: true, error_code: null, blockers: [],
    next_action: null, started_at: null, finished_at: "2026-12-20T10:00:00Z", attempts: 1, ...over,
  };
}

function studio(over: Partial<ProductionStudio> = {}, built = true): ProductionStudio {
  const preview = built
    ? {
        // In order, as a build records them (engine timestamps carry microseconds).
        stages: ["narration", "render", "captions", "composite", "package"].map((n, i) =>
          stage(n, "completed", {
            started_at: `2026-12-20T10:0${2 * i}:00.000001+00:00`,
            finished_at: `2026-12-20T10:0${2 * i + 1}:00.654321+00:00`,
          }),
        ),
        voice: null,
        video: { path: "render/production/preview/preview.mp4", sha256: MP4, size: 2048, intact: true },
        captions: {
          files: { vtt: { path: "render/production/preview/captions.vtt", sha256: VTT, size: 100, intact: true } },
          report: { timing_method: "narration_segment_aligned", timing_note: "Spot-check by listening.", cues: 3,
            coverage_ok: true, problems: [], warnings: [] },
          status: "completed",
        },
        timeline: null,
        gates: GATES,
      }
    : { stages: [], voice: null, video: null, captions: null, timeline: null, gates: GATES };
  return {
    schema_version: "p1-production-state-1", project_id: "prj-1", language: "vi", target_duration_seconds: 60,
    run: null, recovery_required: false, recovery: [],
    modes: { preview, release: { ...preview, stages: [], video: null, captions: null } },
    package: null, package_problem: null, final_review: null, media_stages: [], last_failure: null,
    revision: REV, active_job_id: null, fixture_allowed: false, render: { workers: 1, max_work_disk_gb: null },
    ...over,
  } as ProductionStudio;
}

const QA = {
  schema_version: "m7-qa-1", mode: "preview", title: "T", technical_pass: true, release_ready: false,
  target_duration_seconds: 60, measured_duration_seconds: 62.4, caption_timing_method: "narration_segment_aligned",
  gates: GATES, blockers: [], info: [], note: "technical checks only",
  warnings: [{ severity: "warning", stage: "captions", code: "approximate_caption_timing", detail: "approximate timing",
    next_action: null }],
  duration: { acceptable_range_seconds: [54, 66] },
};

const METRICS = {
  runs: 1,
  latest: {
    run_id: "20261220T100000Z-1a2b3c4d", mode: "preview", started_at: null, finished_at: null, outcome: "completed",
    error_code: null, stopped_at: null, wall_seconds: 12.3,
    stages: [{ name: "render", status: "completed", wall_seconds: 4.2, reused: false }],
    scenes: { total: 3, render_cache_hits: 0, rendered: 3 }, tts: { cache_hits: 0, synthesized: 3, retries: 0 },
    providers: { estimated_usd: 0, known_billed_usd: null, pricing_basis: "", paid_calls: 0, network_requests: 0,
      generated_images: 0 },
  },
  history: [],
};

const PLAN: BuildPlan = {
  revision: REV, mode: "preview", chapters: false, stops_at: null, preflight: [], would_rebuild: true, run: null,
  fixture_refused: false, voice: { provider: "local", voice_id: "vi_VN-test", synthetic_placeholder: false },
  stages: [
    { stage: "narration", action: "run", reasons: ["never narrated in preview mode"] },
    { stage: "render", action: "after_upstream", reasons: ["decided after narration runs"] },
  ],
};

function setup(routes: Parameters<typeof mockFetch>[0] = {}, v: ProductionStudio = studio()) {
  const calls = mockFetch({
    "GET /projects/p1": () => ({ json: { id: "p1", display_name: "Dự án", language: "vi" } }),
    "GET /projects/p1/production": () => ({ json: v }),
    "GET /projects/p1/production/check": () => ({ json: QA }),
    "GET /projects/p1/production/metrics": () => ({ json: METRICS }),
    "GET /jobs/job-1": () => ({ json: { id: "job-1", project_id: "p1", type: "production-build", status: "queued", events: [] } }),
    ...routes,
  });
  renderWithQuery(<ProductionView />);
  return { calls, user: userEvent.setup() };
}

describe("production studio", () => {
  it("shows the engine's gates and stage states in words", async () => {
    setup({}, studio({}, true));
    const gates = await screen.findByRole("region", { name: "Preview stages table" });
    expect(within(gates).getByRole("rowheader", { name: "Composite video" })).toBeInTheDocument();
    expect(within(gates).getAllByText("Completed").length).toBe(5);
    expect(screen.getByRole("link", { name: "G2 research" })).toHaveAttribute("href", "/projects/p1/research");
    expect(screen.getByText("not cleared (not applicable)")).toBeInTheDocument();
    expect(screen.queryByText(/%/)).toBeNull();
  });

  it("plays the preview by hash with captions, labelled controls and no autoplay", async () => {
    setup();
    const video = (await screen.findByLabelText("Preview video player")) as HTMLVideoElement;
    expect(video.getAttribute("src")).toBe(`/api/v1/projects/p1/production/video/preview?sha256=${MP4}`);
    expect(video.hasAttribute("controls")).toBe(true);
    expect(video.autoplay).toBe(false);
    expect(video.getAttribute("preload")).toBe("metadata");
    const track = video.querySelector("track")!;
    expect(track.getAttribute("src")).toBe(`/api/v1/projects/p1/production/captions/preview?sha256=${VTT}`);
    expect(track.getAttribute("kind")).toBe("captions");
    expect(track.getAttribute("srclang")).toBe("vi");
  });

  it("never plays a video the engine reports as changed", async () => {
    const v = studio();
    v.modes.preview.video = { ...v.modes.preview.video!, intact: false };
    setup({}, v);
    expect(await screen.findByText(/reports the preview video as missing or changed/)).toBeInTheDocument();
    expect(screen.queryByLabelText("Preview video player")).toBeNull();
  });

  it("shows the QA report and the metrics from the engine", async () => {
    setup();
    expect(await screen.findByText("approximate caption timing")).toBeInTheDocument();
    expect(screen.getByText(/62\.4 s measured; target 60\.0 s \(accepted 54–66 s\)/)).toBeInTheDocument();
    expect(await screen.findByText("20261220T100000Z-1a2b3c4d")).toBeInTheDocument();
    expect(screen.getByText(/0 network request\(s\), 0 paid call\(s\)/)).toBeInTheDocument();
  });

  it("shows any network request or paid call as an error", async () => {
    const m = structuredClone(METRICS);
    m.latest.providers.network_requests = 2;
    setup({ "GET /projects/p1/production/metrics": () => ({ json: m }) });
    expect(await screen.findByText(/made 2 network request\(s\)/)).toHaveAttribute("role", "alert");
  });

  it("confirms the engine's dry run before building, under the loaded revision", async () => {
    const { calls, user } = setup({
      "POST /projects/p1/production/plan": () => ({ json: PLAN }),
      "POST /projects/p1/production/build": () => ({ status: 202, json: { job_id: "job-1", project_id: "p1", status: "queued" } }),
    }, studio({}, false));
    await user.click(await screen.findByRole("button", { name: /Build preview…/ }));
    const dialog = await screen.findByRole("dialog");
    expect(await within(dialog).findByText("never narrated in preview mode")).toBeInTheDocument();
    expect(within(dialog).getByText("Decided after an earlier stage")).toBeInTheDocument();
    await user.click(within(dialog).getByRole("checkbox", { name: /chapter markers/ }));
    await waitFor(() =>
      expect(calls.filter((c) => c.path === "/projects/p1/production/plan").at(-1)?.body).toMatchObject({ chapters: true }),
    );
    await user.click(await within(dialog).findByRole("button", { name: "Build preview" }));
    await waitFor(() => expect(calls.some((c) => c.method === "POST" && c.path === "/projects/p1/production/build")).toBe(true));
    const build = calls.find((c) => c.path === "/projects/p1/production/build")!;
    expect(build.body).toEqual({ mode: "preview", expected_revision: REV, chapters: true });
  });

  it("does not claim every stage is reused when the engine checks composite and package at run time", async () => {
    // R5 P2: the engine's plan after a CLI resume --through captions; a real build rebuilds
    // the composite, so the dialog must not say everything is current.
    const plan = { ...PLAN, would_rebuild: false, stages: [
      { stage: "narration", action: "reuse", reasons: [] },
      { stage: "render", action: "reuse", reasons: [] },
      { stage: "captions", action: "reuse", reasons: [] },
      { stage: "composite", action: "checked_at_run_time", reasons: ["the overlay plan is rebuilt and compared; an unchanged video is reused"] },
      { stage: "package", action: "checked_at_run_time", reasons: ["the package files are rebuilt in memory and published only if they differ"] },
    ] };
    const { user } = setup({ "POST /projects/p1/production/plan": () => ({ json: plan }) });
    await user.click(await screen.findByRole("button", { name: /Build preview…/ }));
    const dialog = await screen.findByRole("dialog");
    expect(await within(dialog).findByText(/No stage is known to need a rebuild; the composite video and the package are checked when the build runs/)).toBeInTheDocument();
    expect(dialog.textContent).not.toMatch(/Everything is current|would reuse every stage/);
    expect(within(dialog).getAllByText("Checked when it runs")).toHaveLength(2);
    expect(within(dialog).getByRole("button", { name: "Build preview" })).toBeEnabled();
  });

  it("does not offer a build the engine's plan says would stop", async () => {
    const plan = { ...PLAN, stops_at: "draft", preflight: [{ severity: "blocker", stage: "draft", code: "g1_not_current",
      detail: "G1: the draft is not approved", next_action: "ytagent draft-approve" }] };
    const { user } = setup({ "POST /projects/p1/production/plan": () => ({ json: plan }) });
    await user.click(await screen.findByRole("button", { name: /Build preview…/ }));
    const dialog = await screen.findByRole("dialog");
    expect(await within(dialog).findByText("G1: the draft is not approved")).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "Build preview" })).toBeDisabled();
  });

  it("disables building during recovery, another run, or without G1", async () => {
    expect(buildBlockReason(studio({ recovery_required: true }), false)).toMatch(/recovered/);
    expect(buildBlockReason(studio(), true)).toMatch(/job is running/);
    expect(buildBlockReason(studio({ run: { command: "narrate", pid: 1, started_at: null } }), false)).toMatch(/Another/);
    const noG1 = studio();
    noG1.modes.preview.gates = { ...GATES, "G1 editorial": "pending" };
    expect(buildBlockReason(noG1, false)).toMatch(/G1/);
    setup({}, studio({ recovery_required: true }));
    expect(await screen.findByText("An interrupted publication must be recovered first")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Build preview…/ })).toBeDisabled();
  });

  it("shows another engine run holding the lease, and the last failure", async () => {
    setup({}, studio({ run: { command: "narrate", pid: 4, started_at: null }, last_failure: "narration: interrupted" }));
    expect(await screen.findByText("Another engine run is using this project")).toBeInTheDocument();
    expect(screen.getByText("narration: interrupted")).toBeInTheDocument();
  });

  it("shows interrupted and out-of-date stages with the engine's reasons", async () => {
    const v = studio();
    v.modes.preview.stages = [
      stage("narration", "interrupted", { error_code: "KeyboardInterrupt" }),
      stage("render", "stale", { why: "the earlier narration stage is interrupted" }),
    ];
    setup({}, v);
    expect(await screen.findByText("Interrupted")).toBeInTheDocument();
    expect(screen.getByText("Out of date")).toBeInTheDocument();
    expect(screen.getByText("the earlier narration stage is interrupted")).toBeInTheDocument();
    expect(screen.getByText("error: KeyboardInterrupt")).toBeInTheDocument();
  });

  it("says an output file changed only for a stage that recorded outputs, and once", async () => {
    // R7 P2: the engine reports a stage with no recorded outputs (failed on its first run) as
    // not intact; no file was ever written, so the studio must not call it changed or removed.
    const v = studio();
    v.modes.preview.stages = [
      stage("narration", "completed", { outputs: { "a.wav": "1" } }),
      stage("render", "failed", { error_code: "internal_error", outputs_intact: false, outputs: {} }),
    ];
    setup({}, v);
    expect(await screen.findByText("error: internal_error")).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/changed or removed/);
  });

  it("names a changed output of a failed rerun, and leaves a stale row to the engine's reason", async () => {
    const v = studio();
    v.modes.preview.stages = [
      stage("narration", "completed", { outputs: { "a.wav": "1" } }),
      stage("render", "failed", { error_code: "internal_error", outputs_intact: false, outputs: { "b.mp4": "2" } }),
      stage("captions", "stale", { why: "its output files changed", outputs_intact: false, outputs: { "c.vtt": "3" } }),
    ];
    setup({}, v);
    expect(await screen.findByText("error: internal_error; an output file was changed or removed")).toBeInTheDocument();
    expect(screen.getByText("its output files changed")).toBeInTheDocument();
    expect(screen.getAllByText(/changed or removed/)).toHaveLength(1);
  });
});

describe("review round 1", () => {
  it("shows every engine gate value with its own tone, never a cleared voice as waiting", () => {
    expect(gateStatePresentation("voice", "catalog_accepted").tone).toBe("success");
    expect(gateStatePresentation("voice", "human_attestation (voice-clearance.json)").tone).toBe("success");
    expect(gateStatePresentation("voice", "not_cleared (manual_review)").tone).toBe("warning");
    expect(gateStatePresentation("G3 visuals", "ready").tone).toBe("success");
    expect(gateStatePresentation("G1 editorial", "missing").tone).toBe("neutral");
    expect(gateStatePresentation("G1 editorial", "invalid").tone).toBe("danger");
    expect(gateStatePresentation("G1 editorial", "stale").tone).toBe("warning");
    expect(gateStatePresentation("G2 research", "approved_not_applied").tone).toBe("warning");
    expect(gateStatePresentation("G4 final cut", "approved by Nguyễn Văn A").tone).toBe("success");
    expect(gateStatePresentation("G4 final cut", "needs_final_review").tone).toBe("warning");
    expect(gateStatePresentation("G3 visuals", "something_new").tone).toBe("neutral");
    expect(gateStatePresentation("voice", "not_cleared (rejected)").tone).toBe("danger");
    expect(gateStatePresentation("voice", "not_cleared (not_applicable)").tone).toBe("danger");
    expect(gateStatePresentation("G4 final cut", "final_review_rejected").tone).toBe("danger");
    expect(gateStatePresentation("voice", "catalog_accepted").label).toBe("catalog accepted");
  });

  it("says the cost is unknown when the engine has no estimate", async () => {
    const m = structuredClone(METRICS) as unknown as { latest: { providers: { estimated_usd: number | null } } };
    m.latest.providers.estimated_usd = null;
    setup({ "GET /projects/p1/production/metrics": () => ({ json: m }) });
    expect(await screen.findByText(/estimated cost unknown/)).toBeInTheDocument();
  });

  it("never pairs a video with captions from another build", async () => {
    const v = studio();
    v.modes.preview.stages = v.modes.preview.stages.map((s) => (s.stage === "composite" ? { ...s, status: "failed" } : s));
    setup({}, v);
    const video = await screen.findByLabelText("Preview video player");
    expect(video.querySelector("track")).toBeNull();
    expect(screen.getByText(/do not show this video and the captions as made from the same render/)).toBeInTheDocument();
    expect(screen.getByText(/As the engine reports them: composite/)).toHaveTextContent("composite video Failed, captions Completed");
    expect(screen.queryByText("Transcript")).toBeNull();
  });

  it("withholds captions when the composite started before the render finished (a CLI --through captions)", async () => {
    const v = studio();
    v.modes.preview.stages = v.modes.preview.stages.map((s) =>
      s.stage === "render" ? { ...s, finished_at: "2026-12-20T11:00:00.123456+00:00" } : s,
    );
    setup({}, v);
    const video = await screen.findByLabelText("Preview video player");
    expect(video.querySelector("track")).toBeNull();
    expect(screen.getByText(/do not show this video and the captions as made from the same render/)).toBeInTheDocument();
    expect(screen.getByText(/Building the preview again normally rebuilds it/)).toBeInTheDocument();
    expect(screen.queryByText(/updates them only if its plan shows/)).toBeNull();
  });

  it("advises from the stage records why captions are withheld, never against the build that fixes it", () => {
    const st = (status: string, started: string | null, finished: string | null = null) => ({ status, started_at: started, finished_at: finished });
    const render = st("completed", "2026-12-20T10:00:00+00:00", "2026-12-20T10:05:00+00:00");
    const capNew = st("completed", null, "2026-12-20T10:06:00+00:00");
    const compNew = st("completed", "2026-12-20T10:07:00+00:00");
    const old = "2026-12-20T09:00:00+00:00";
    // composite before the render (a CLI --through captions): a build rebuilds it
    const a = unpairedAdvice(render, capNew, st("completed", old));
    expect(a).toMatch(/Building the preview again normally rebuilds it/);
    expect(a).toMatch(/checked at run time, not as a stage to run/);
    expect(a).not.toMatch(/captions were made before/);
    // captions before the render: the plan shows them to run
    const b = unpairedAdvice(render, st("completed", null, old), compNew);
    expect(b).toMatch(/the engine's plan shows the captions stage to run/);
    expect(b).toMatch(/or to be decided after an earlier stage runs/);
    expect(b).not.toMatch(/composited before/);
    // both, and the known limit is stated each time
    const c = unpairedAdvice(render, st("completed", null, old), st("completed", old));
    expect(c).toMatch(/composited before/);
    expect(c).toMatch(/captions were made before/);
    for (const x of [a, b, c]) expect(x).toMatch(/a known limit/);
    for (const x of [a, b, c]) expect(x).toMatch(/If a build has run, its log shows every stage reused/);
    // a stage not completed: the plan says what runs
    expect(unpairedAdvice(render, capNew, st("failed", old))).toBe("Build preview… shows which of these stages the engine would run.");
  });

  it("pairs captions rebuilt after a reused composite when both come from the same render", () => {
    const st = (status: string, started_at: string | null, finished_at: string | null) => ({
      status,
      started_at,
      finished_at,
    });
    const render = st("completed", "2026-12-20T10:00:00+00:00", "2026-12-20T10:04:00.654321+00:00");
    // the composite was reused (old times); the captions were rebuilt later from the same render
    const composite = st("completed", "2026-12-20T10:06:00+00:00", "2026-12-20T10:07:00+00:00");
    const captions = st("completed", "2026-12-21T09:00:00+00:00", "2026-12-21T09:00:01+00:00");
    expect(isPair(render, captions, composite)).toBe(true);
  });

  it("pairs only completed stages made after the render finished", () => {
    const st = (status: string, started_at: string | null, finished_at: string | null = null) => ({
      status,
      started_at,
      finished_at,
    });
    const render = st("completed", "2026-12-20T10:00:00+00:00", "2026-12-20T10:05:00.654321+00:00");
    // as engine bf795b5 reports captions: no started_at, only finished_at
    const cap = st("completed", null, "2026-12-20T10:05:00.654999+00:00");
    const comp = st("completed", "2026-12-20T10:06:00+00:00");
    expect(isPair(render, cap, comp)).toBe(true); // a tie at millisecond precision is one build
    expect(isPair(render, cap, st("completed", "2026-12-20T10:04:00+00:00"))).toBe(false);
    expect(isPair(render, st("completed", null, "2026-12-20T10:04:00+00:00"), comp)).toBe(false);
    expect(isPair(render, st("completed", null, null), comp)).toBe(false);
    expect(isPair(render, cap, st("completed", null))).toBe(false);
    expect(isPair(st("completed", "2026-12-20T10:00:00+00:00", null), cap, comp)).toBe(false);
    expect(isPair(st("stale", "2026-12-20T10:00:00+00:00", "2026-12-20T10:05:00+00:00"), cap, comp)).toBe(false);
    expect(isPair(render, cap, st("stale", "2026-12-20T10:06:00+00:00"))).toBe(false);
    expect(isPair(null, cap, comp)).toBe(false);
    expect(isPair(render, null, comp)).toBe(false);
  });

  it("pairs the times engine bf795b5 reported for a real preview build", () => {
    const st = (started_at: string | null, finished_at: string) => ({ status: "completed", started_at, finished_at });
    expect(
      isPair(
        st("2026-12-21T01:33:07.880072+00:00", "2026-12-21T01:33:16.907933+00:00"),
        st(null, "2026-12-21T01:33:16.926147+00:00"),
        st("2026-12-21T01:33:16.941799+00:00", "2026-12-21T01:33:21.260197+00:00"),
      ),
    ).toBe(true);
  });

  it("says when the video could not be loaded", async () => {
    setup();
    const video = await screen.findByLabelText("Preview video player");
    fireEvent.error(video);
    expect(await screen.findByText(/The video could not be loaded/)).toHaveAttribute("role", "alert");
  });

  it("does not offer a build on any preflight finding, as the backend refuses it", async () => {
    const plan = { ...PLAN, preflight: [{ severity: "info", stage: "draft", code: "something", detail: "a finding",
      next_action: null }] };
    const { user } = setup({ "POST /projects/p1/production/plan": () => ({ json: plan }) });
    await user.click(await screen.findByRole("button", { name: /Build preview…/ }));
    const dialog = await screen.findByRole("dialog");
    expect(await within(dialog).findByText("a finding")).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "Build preview" })).toBeDisabled();
  });
});

describe("captions transcript", () => {
  it("decodes the basic entities as text", () => {
    expect(parseVtt("WEBVTT\n\n00:00:00.000 --> 00:00:01.000\nA &amp; B &lt;i&gt;\n")[0].text).toBe("A & B <i>");
  });

  it("reads cues as text, without markup", () => {
    const cues = parseVtt("\uFEFFWEBVTT\n\n1\n00:00:00.000 --> 00:00:04.000\nXin <b>chào</b>\n\n00:00:04.000 --> 00:00:08.500 align:start\nDòng hai\n");
    expect(cues).toEqual([
      { start: "00:00:00.000", end: "00:00:04.000", text: "Xin chào" },
      { start: "00:00:04.000", end: "00:00:08.500", text: "Dòng hai" },
    ]);
  });
});

describe("sidebar", () => {
  it("links the production studio inside a project", () => {
    renderWithQuery(<SidebarNav pathname="/projects/p1/production" />);
    const link = screen.getByRole("link", { name: "Production" });
    expect(link).toHaveAttribute("href", "/projects/p1/production");
    expect(link).toHaveAttribute("aria-current", "page");
  });
});
