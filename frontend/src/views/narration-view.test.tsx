import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SidebarNav } from "@/components/sidebar-nav";
import type { NarrationScene, NarrationStudio } from "@/lib/api";
import { mockFetch, renderWithQuery } from "@/test/utils";
import { PlanDialog } from "@/components/narration/plan-dialog";
import { NarrationView } from "@/views/narration-view";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => "/projects/p1/narration",
  useParams: () => ({ projectId: "p1" }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() } }));

const REV = "a".repeat(64);
const WAV = "b".repeat(64);

function scene(over: Partial<NarrationScene> = {}): NarrationScene {
  return {
    scene_id: "scene-001", index: 1, narration: "Ngày 2 tháng 9 năm 1945.", characters: 24,
    estimated_duration_seconds: 20, problems: [], state: "current", reasons: [], next: "reuse",
    cached_audio_path: null, pause_plan: { segments: 1, boundaries: ["sentence"], inserted_pause_seconds: 0.8 },
    published: {
      audio_path: `assets/audio/scene-001-${WAV.slice(0, 12)}.wav`, audio_sha256: WAV, duration_seconds: 19.6,
      integrated_lufs: -16, true_peak_dbtp: -2, voice_id: "vi_VN-vais1000-medium", speed: 1, provider: "local",
    },
    published_file: "ok",
    ...over,
  };
}

function studio(over: Partial<NarrationStudio> = {}): NarrationStudio {
  return {
    scheme: "m5-narration-state-1", revision: REV, recovery_required: false, tts_pending: [], language: "vi",
    gates: { g1: { status: "approved", findings: [] } },
    settings: { provider: "local", voice: "default", speed: 1, pause_sentence_ms: 400, pause_paragraph_ms: 800,
      pause_comma_ms: 50, pause_semicolon_ms: 0, target_lufs: -16 },
    settings_source: "file", settings_problem: null,
    limits: {
      speed: { range: [0.5, 2], default: 1 }, pause_sentence_ms: { range: [0, 3000], default: 400 },
      pause_paragraph_ms: { range: [0, 5000], default: 800 }, pause_comma_ms: { range: [0, 3000], default: 50 },
      pause_semicolon_ms: { range: [0, 3000], default: 0 }, target_lufs: { range: [-40, -5], default: -16 },
    },
    provider: { name: "local", ready: true, problem: null, synthetic_placeholder: false },
    voice: {
      id: "vi_VN-vais1000-medium", provider: "local", language: "vi", locale: "vi_VN", description: "Vietnamese",
      default: true, installed: true, rights: "manual_review", licence: "VAIS-1000 corpus, CC BY 4.0", attribution: null,
      notes: "", synthetic_placeholder: false, model_id: "piper", model_weights_sha256: "1".repeat(64),
      release: { basis: "not_cleared (manual_review)", ok: false, findings: [{ code: "voice_rights_not_cleared" }] },
    },
    voice_problem: null, tools: { ffmpeg: true, problem: null },
    scenes: [scene(), scene({ scene_id: "scene-002", index: 2, state: "stale", reasons: ["pauses"], next: "synthesise" })],
    publication: { status: "stale", stale_reasons: ["audio"], audio_current: false, source_current: true, eligible: false,
      ineligible_reasons: ["publication_stale"] },
    timing: { target_seconds: 60, acceptable_range_seconds: [54, 66], soft_range_seconds: [57, 63], estimated_seconds: 40,
      measured_narration_seconds: null, published_narration_seconds: 39.2, inserted_pause_seconds: null,
      narration_verdict: null, basis: "the sum of the scenes' measured narration audio" },
    narratable: true, blockers: [], publication_note: "Successful narration does not imply permission to publish.",
    voices: { local: { provider: "local", voices: [
      { id: "vi_VN-vais1000-medium", provider: "local", language: "vi", locale: "vi_VN", description: "", default: true,
        installed: true, rights: "manual_review", licence: "CC BY 4.0", attribution: null, notes: "",
        synthetic_placeholder: false, model_id: null, model_weights_sha256: null },
      { id: "en_US-ljspeech-high", provider: "local", language: "en", locale: "en_US", description: "", default: true,
        installed: true, rights: "accepted", licence: "PD", attribution: null, notes: "", synthetic_placeholder: false,
        model_id: null, model_weights_sha256: null },
    ] } },
    fixture_allowed: false, active_job_id: null,
    ...over,
  };
}

function setup(routes: Parameters<typeof mockFetch>[0] = {}, v: NarrationStudio = studio()) {
  const calls = mockFetch({
    "GET /projects/p1": () => ({ json: { id: "p1", display_name: "Dự án", language: "vi" } }),
    "GET /projects/p1/narration": () => ({ json: v }),
    "GET /jobs/job-1": () => ({ json: { id: "job-1", project_id: "p1", type: "narrate", status: "queued", events: [] } }),
    ...routes,
  });
  renderWithQuery(<NarrationView />);
  return { calls, user: userEvent.setup() };
}

function renderPlan(routes: Parameters<typeof mockFetch>[0]) {
  mockFetch(routes);
  return renderWithQuery(
    <PlanDialog view={studio()} projectId="p1" sceneIds={[]} onClose={() => undefined} onStarted={() => undefined} />,
  );
}

beforeEach(() => vi.clearAllMocks());
afterEach(() => vi.unstubAllGlobals());

describe("narration studio", () => {
  it("shows each scene's engine state, reasons and labelled audio by hash, with no autoplay", async () => {
    setup();
    const first = (await screen.findByRole("heading", { name: "1. scene-001" })).closest("li")!;
    expect(within(first).getByText("Current")).toBeInTheDocument();
    const audio = within(first).getByLabelText("Published narration of scene-001") as HTMLAudioElement;
    expect(audio.getAttribute("src")).toBe(`/api/v1/projects/p1/narration/scenes/scene-001/audio?sha256=${WAV}`);
    expect(audio.autoplay).toBe(false);
    expect(audio.getAttribute("preload")).toBe("none");
    const second = screen.getByRole("heading", { name: "2. scene-002" }).closest("li")!;
    expect(within(second).getByText("Out of date")).toBeInTheDocument();
    expect(within(second).getByText("pauses changed")).toBeInTheDocument();
  });

  it("separates freshness from eligibility and shows the engine's timing verdict only", async () => {
    setup();
    const pub = (await screen.findByRole("heading", { name: "Published narration" })).closest("section")!;
    expect(within(pub).getByText("Published narration is out of date")).toBeInTheDocument();
    expect(within(pub).getByText("Not usable yet")).toBeInTheDocument();
    expect(within(pub).getByText(/Not usable because the published narration is out of date/)).toBeInTheDocument();
    expect(screen.getByText("Not measured: narrate every scene first")).toBeInTheDocument();
  });

  it("shows the voice's rights and its release basis from the engine", async () => {
    setup();
    const voice = (await screen.findByRole("heading", { name: "Voice rights" })).closest("section")!;
    expect(within(voice).getByText("Needs a rights decision")).toBeInTheDocument();
    expect(within(voice).getByText("Release: not cleared")).toBeInTheDocument();
    expect(within(voice).getByText(/not_cleared \(manual_review\)/)).toBeInTheDocument();
  });

  it("offers only voices of the project's language and no fixture voices without the setting", async () => {
    setup();
    const voice = (await screen.findByLabelText("Voice")) as HTMLSelectElement;
    const options = Array.from(voice.options).map((o) => o.value);
    expect(options).toEqual(["default", "vi_VN-vais1000-medium"]);
    const engine = screen.getByLabelText("Voice engine") as HTMLSelectElement;
    expect(Array.from(engine.options).map((o) => o.value)).toEqual(["local"]);
  });

  it("saves only the changed settings, under the loaded revision", async () => {
    const { calls, user } = setup({
      "POST /projects/p1/narration/settings": () => ({
        json: { result: { status: "written", settings: null, previous_revision: REV, revision: REV, refresh_required: false, warnings: [] }, narration: studio() },
      }),
    });
    const input = await screen.findByLabelText("Pause after a sentence (ms)");
    await user.clear(input);
    await user.type(input, "600");
    await user.click(screen.getByRole("button", { name: "Save settings" }));
    await waitFor(() => expect(calls.some((c) => c.method === "POST")).toBe(true));
    const post = calls.find((c) => c.method === "POST")!;
    expect(post.body).toEqual({ expected_revision: REV, settings: { pause_sentence_ms: 600 } });
  });

  it("refuses a value outside the engine's range before sending it", async () => {
    const { calls, user } = setup();
    const input = await screen.findByLabelText("Pause between paragraphs (ms)");
    await user.clear(input);
    await user.type(input, "6000");
    expect(screen.getByText("A value is outside the engine's range.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save settings" })).toBeDisabled();
    expect(calls.some((c) => c.method === "POST")).toBe(false);
  });

  it("confirms the engine's whole dry-run plan before narrating a single scene", async () => {
    const { calls, user } = setup({
      "POST /projects/p1/narration/plan": () => ({
        json: { revision: REV, would_synthesise: 2, would_reuse: 0, scene_ids: ["scene-001"], plan: [
          { scene_id: "scene-001", action: "synthesise", reasons: ["forced"] },
          { scene_id: "scene-002", action: "synthesise", reasons: ["pauses"] },
        ] },
      }),
      "POST /projects/p1/narration/narrate": () => ({ status: 202, json: { job_id: "job-1", project_id: "p1", status: "queued" } }),
    });
    const first = (await screen.findByRole("heading", { name: "1. scene-001" })).closest("li")!;
    await user.click(within(first).getByRole("button", { name: /Regenerate this scene/ }));
    const dialog = await screen.findByRole("dialog");
    expect(await within(dialog).findByText("regenerate requested")).toBeInTheDocument();
    expect(within(dialog).getByText(/Other out-of-date scenes are narrated too/)).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "Narrate" }));
    await waitFor(() => expect(calls.some((c) => c.path === "/projects/p1/narration/narrate")).toBe(true));
    const post = calls.find((c) => c.path === "/projects/p1/narration/narrate")!;
    expect(post.body).toEqual({ expected_revision: REV, scene_ids: ["scene-001"] });
  });

  it("re-enables every action once the narration job it started has finished (no remount)", async () => {
    // UI27-01: the job started here is shown until the page is left, but blocks actions only
    // while its record is not terminal and the backend reports no active job.
    let job = "running";
    let v = studio({ active_job_id: null });
    const plan = { revision: REV, would_synthesise: 1, would_reuse: 1, scene_ids: [], plan: [
      { scene_id: "scene-001", action: "reuse", reasons: [] },
      { scene_id: "scene-002", action: "synthesise", reasons: ["pauses"] },
    ] };
    let narrated = 0;
    const { calls, user } = setup({
      "GET /projects/p1/narration": () => ({ json: v }),
      "GET /jobs/job-1": () => ({ json: { id: "job-1", project_id: "p1", type: "narrate", status: job, events: [] } }),
      "GET /jobs/job-1/events/page": () => ({ json: { events: [], has_more: false, status: job } }),
      "GET /jobs/job-2": () => ({ json: { id: "job-2", project_id: "p1", type: "narrate", status: "queued", events: [] } }),
      "GET /jobs/job-2/events/page": () => ({ json: { events: [], has_more: false, status: "queued" } }),
      "POST /projects/p1/narration/plan": () => ({ json: plan }),
      "POST /projects/p1/narration/narrate": () => {
        narrated += 1;
        v = studio({ active_job_id: `job-${narrated}` });
        return { status: 202, json: { job_id: `job-${narrated}`, project_id: "p1", status: "queued" } };
      },
      "POST /projects/p1/narration/settings": () => ({
        json: { result: { status: "written", settings: null, previous_revision: REV, revision: "c".repeat(64), refresh_required: false, warnings: [] },
          narration: studio({ revision: "c".repeat(64) }) },
      }),
    });
    await user.click(await screen.findByRole("button", { name: "Narrate…" }));
    await user.click(await within(await screen.findByRole("dialog")).findByRole("button", { name: "Narrate" }));
    expect(await screen.findByText("Narration job")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("button", { name: "Narrate…" })).toBeDisabled());
    expect(screen.getByLabelText("Speed (×)")).toBeDisabled();

    // The job finishes: the job card's polling sees it terminal and refreshes the job record
    // and the studio (which now reports no active job). No reload, no remount.
    job = "succeeded";
    v = studio({ active_job_id: null });
    await waitFor(() => expect(screen.getByRole("button", { name: "Narrate…" })).toBeEnabled(), { timeout: 6000 });
    expect(screen.getByText("Narration job")).toBeInTheDocument(); // still shown, for its outcome

    // Change a setting and narrate again, in the same mounted page.
    const input = screen.getByLabelText("Pause after a sentence (ms)");
    expect(input).toBeEnabled();
    await user.clear(input);
    await user.type(input, "600");
    await user.click(screen.getByRole("button", { name: "Save settings" }));
    await waitFor(() => expect(calls.some((c) => c.path === "/projects/p1/narration/settings")).toBe(true));
    await user.click(await screen.findByRole("button", { name: "Narrate…" }));
    await user.click(await within(await screen.findByRole("dialog")).findByRole("button", { name: "Narrate" }));
    await waitFor(() => expect(narrated).toBe(2));
  }, 15_000);

  it("shows a job started elsewhere after its own job has finished", async () => {
    // UI27-R2-03: the backend's active job is preferred over the finished local one.
    let job = "running";
    let v = studio({ active_job_id: null });
    const plan = { revision: REV, would_synthesise: 1, would_reuse: 1, scene_ids: [], plan: [
      { scene_id: "scene-002", action: "synthesise", reasons: ["pauses"] }] };
    const { calls: log, user } = setup({
      "GET /projects/p1/narration": () => ({ json: v }),
      "GET /jobs/job-1": () => ({ json: { id: "job-1", project_id: "p1", type: "narrate", status: job, events: [] } }),
      "GET /jobs/job-1/events/page": () => ({ json: { events: [], has_more: false, status: job } }),
      "GET /jobs/job-9": () => ({ json: { id: "job-9", project_id: "p1", type: "visuals-acquire", status: "running", events: [] } }),
      "GET /jobs/job-9/events/page": () => ({ json: { events: [], has_more: false, status: "running" } }),
      "POST /projects/p1/narration/plan": () => ({ json: plan }),
      "POST /projects/p1/narration/narrate": () => {
        v = studio({ active_job_id: "job-1" });
        return { status: 202, json: { job_id: "job-1", project_id: "p1", status: "queued" } };
      },
    });
    await user.click(await screen.findByRole("button", { name: "Narrate…" }));
    await user.click(await within(await screen.findByRole("dialog")).findByRole("button", { name: "Narrate" }));
    job = "succeeded";
    v = studio({ active_job_id: null });
    await waitFor(() => expect(screen.getByRole("button", { name: "Narrate…" })).toBeEnabled(), { timeout: 6000 });

    // Another job starts outside this page (the CLI-driven UI elsewhere, another tab).
    v = studio({ active_job_id: "job-9" });
    await user.click(screen.getByRole("button", { name: "Check narration" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Narrate…" })).toBeDisabled());
    await waitFor(() => expect(log.some((c) => c.path === "/jobs/job-9")).toBe(true));
    expect(await screen.findByText("Visuals job")).toBeInTheDocument();
    expect(screen.queryByText("Narration job")).toBeNull();
  }, 15_000);

  it("never stays blocked by a local job whose completion was not processed before another job took over", async () => {
    // Round 4, item 2: job-1 (started here) finishes, but before the job card processes its
    // completion the backend reports an external job-9 active, so job-1's card unmounts with
    // a stale "running" record. job-9 then finishes. The actions must come back.
    let job1 = "running";
    let job9 = "running";
    let v = studio({ active_job_id: null });
    const plan = { revision: REV, would_synthesise: 1, would_reuse: 1, scene_ids: [], plan: [
      { scene_id: "scene-002", action: "synthesise", reasons: ["pauses"] }] };
    const job1Events = { status: "running" };
    const { user } = setup({
      "GET /projects/p1/narration": () => ({ json: v }),
      "GET /jobs/job-1": () => ({ json: { id: "job-1", project_id: "p1", type: "narrate", status: job1, events: [] } }),
      "GET /jobs/job-1/events/page": () => ({ json: { events: [], has_more: false, status: job1Events.status } }),
      "GET /jobs/job-9": () => ({ json: { id: "job-9", project_id: "p1", type: "visuals-acquire", status: job9, events: [] } }),
      "GET /jobs/job-9/events/page": () => ({ json: { events: [], has_more: false, status: job9 } }),
      "POST /projects/p1/narration/plan": () => ({ json: plan }),
      "POST /projects/p1/narration/narrate": () => {
        v = studio({ active_job_id: "job-1" });
        return { status: 202, json: { job_id: "job-1", project_id: "p1", status: "queued" } };
      },
    });
    await user.click(await screen.findByRole("button", { name: "Narrate…" }));
    await user.click(await within(await screen.findByRole("dialog")).findByRole("button", { name: "Narrate" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Narrate…" })).toBeDisabled());

    // job-1 finishes on the backend, but its card has not seen it yet (its events still say
    // running), and job-9 is already active: the card switches to job-9.
    job1 = "succeeded";
    v = studio({ active_job_id: "job-9" });
    await user.click(screen.getByRole("button", { name: "Check narration" }));
    expect(await screen.findByText("Visuals job")).toBeInTheDocument(); // titled by its type
    expect(screen.queryByText("Narration job")).toBeNull();
    expect(screen.getByRole("button", { name: "Narrate…" })).toBeDisabled();

    // job-9 finishes. Nothing is running: the actions come back without a reload.
    job9 = "succeeded";
    v = studio({ active_job_id: null });
    await user.click(screen.getByRole("button", { name: "Check narration" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Narrate…" })).toBeEnabled(), { timeout: 8000 });
  }, 20_000);

  it("lets a fixture project move to Local when fixture voices are not allowed", async () => {
    // UI27-03: the saved fixture engine is shown (disabled), nothing fixture can be saved or
    // narrated, and switching to Local is offered and saved through the engine.
    const { calls, user } = setup({
      "POST /projects/p1/narration/settings": () => ({
        json: { result: { status: "written", settings: null, previous_revision: REV, revision: REV, refresh_required: false, warnings: [] }, narration: studio() },
      }),
    }, studio({
      fixture_allowed: false,
      settings: { provider: "fixture", voice: "fixture-vi", speed: 1, pause_sentence_ms: 400, pause_paragraph_ms: 800,
        pause_comma_ms: 50, pause_semicolon_ms: 0, target_lufs: -16 },
    }));
    const engine = (await screen.findByLabelText("Voice engine")) as HTMLSelectElement;
    expect(engine.value).toBe("fixture");
    const fixture = Array.from(engine.options).find((o) => o.value === "fixture")!;
    expect(fixture.disabled).toBe(true);
    const voice = screen.getByLabelText("Voice") as HTMLSelectElement;
    expect(voice.value).toBe("fixture-vi");
    expect(screen.getByRole("button", { name: "Narrate…" })).toBeDisabled();
    expect(screen.getByRole("status")).toHaveTextContent(/fixture voice engine/);
    // Still on fixture: a changed pause cannot be saved.
    const input = screen.getByLabelText("Pause after a sentence (ms)");
    await user.clear(input);
    await user.type(input, "600");
    expect(screen.getByRole("button", { name: "Save settings" })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "Switch to Local (Piper)" }));
    expect(engine.value).toBe("local");
    expect(voice.value).toBe("default");
    await user.click(screen.getByRole("button", { name: "Save settings" }));
    await waitFor(() => expect(calls.some((c) => c.method === "POST")).toBe(true));
    expect(calls.find((c) => c.method === "POST")!.body).toEqual({
      expected_revision: REV, settings: { provider: "local", voice: "default", pause_sentence_ms: 600 },
    });
  });

  it("refuses to confirm a plan whose latest request failed", async () => {
    // UI27-05: React Query keeps the earlier plan after a failed refetch; it is not confirmable.
    let fail = false;
    const { client } = renderPlan({
      "POST /projects/p1/narration/plan": () =>
        fail
          ? { status: 503, json: { error: { code: "state_unavailable", message: "The engine's narration state could not be read." } } }
          : { json: { revision: REV, would_synthesise: 1, would_reuse: 1, scene_ids: [], plan: [
            { scene_id: "scene-002", action: "synthesise", reasons: ["pauses"] }] } },
    });
    const dialog = await screen.findByRole("dialog");
    expect(await within(dialog).findByRole("button", { name: "Narrate" })).toBeEnabled();
    fail = true;
    await client.refetchQueries().catch(() => undefined);
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("could not be read");
    expect(within(dialog).getByRole("button", { name: "Narrate" })).toBeDisabled();
    expect(within(dialog).queryByRole("region", { name: "Narration plan" })).toBeNull();
  });

  it("shows the engine's blockers and offers no narration while it cannot narrate", async () => {
    setup({}, studio({
      narratable: false,
      blockers: [{ code: "voice_not_installed", message: "voice vi_VN-vais1000-medium is not installed" }],
    }));
    expect(await screen.findByText("The voice is not installed")).toBeInTheDocument();
    expect(screen.getByText("voice vi_VN-vais1000-medium is not installed")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Narrate/ })).toBeDisabled();
  });

  it("disables every action while a publication is pending", async () => {
    setup({}, studio({ recovery_required: true, tts_pending: ["run-1"] }));
    expect(await screen.findByRole("alert")).toHaveTextContent("An interrupted publication must be recovered first");
    expect(screen.getByRole("button", { name: /Narrate/ })).toBeDisabled();
    expect(screen.getByLabelText("Speed (×)")).toBeDisabled();
    for (const b of screen.getAllByRole("button", { name: /Regenerate this scene/ })) expect(b).toBeDisabled();
  });

  it("never offers to replace audio changed by hand", async () => {
    setup({}, studio({
      scenes: [scene({ state: "modified", next: "blocked", published_file: "modified" })],
      narratable: false, blockers: [{ code: "audio_modified", message: "changed", scenes: ["scene-001"] }],
    }));
    const row = (await screen.findByRole("heading", { name: "1. scene-001" })).closest("li")!;
    expect(within(row).getByText("Changed by hand")).toBeInTheDocument();
    expect(within(row).getByText(/never replaced from the browser/)).toBeInTheDocument();
    expect(within(row).getByText("No playable audio")).toBeInTheDocument();
    expect(within(row).getByRole("button", { name: /Regenerate this scene/ })).toBeDisabled();
    expect(screen.queryByText(/replace-modified/)).toBeNull();
  });

  it("asks for an approved draft first", async () => {
    setup({}, studio({ gates: { g1: { status: "not_approved", findings: [] } }, narratable: false,
      blockers: [{ code: "g1_not_current", message: "G1 is not_approved" }] }));
    expect(await screen.findByText("Narration needs an approved draft")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Open the draft" })).toHaveAttribute("href", "/projects/p1/draft");
  });
});

describe("sidebar", () => {
  it("links the narration studio inside a project", () => {
    renderWithQuery(<SidebarNav pathname="/projects/p1/narration" />);
    const link = screen.getByRole("link", { name: "Narration" });
    expect(link).toHaveAttribute("href", "/projects/p1/narration");
    expect(link).toHaveAttribute("aria-current", "page");
  });
});

// ---------------------------------------------------------------------- UI-B (engine D-126)

const PREV = "d".repeat(64);
const ACK = "I understand this is my rights attestation, not tool-verified legal advice.";

function kept(over: Partial<NonNullable<NarrationStudio["previews"]>[number]> = {}) {
  return {
    scene_id: "scene-001", audio_sha256: PREV, duration_seconds: 4.2, integrated_lufs: -16, true_peak_dbtp: -2,
    settings: {}, overrides: {}, voice: { id: "vi_VN-vais1000-medium" }, created_at: "2026-12-05T00:00:00+00:00",
    current: true, ...over,
  };
}

function n2(over: Partial<NarrationStudio> = {}): NarrationStudio {
  return studio({
    n2: { preview: true, clearance: true }, voice_acknowledgement: ACK, previews: [], previews_problem: null,
    voice_clearance: { file: "voice-clearance.json", present: false, sha256: null, clearance: null, problem: null,
      source: "none", history_file: "render/tts/voice-clearance-history.json", history_problems: [], history: [],
      pending: false },
    ...over,
  });
}

const previewOk = (v: NarrationStudio) => () => ({
  json: { result: { status: "synthesised", scene_id: "scene-001", preview: kept(), matches_project_settings: true,
    revision: REV }, narration: v },
});

describe("narration studio: single-scene preview (UI-B)", () => {
  it("previews one scene with the saved settings, then plays it by hash, labelled and never autoplayed", async () => {
    const after = n2({ previews: [kept()] });
    const { calls, user } = setup({ "POST /projects/p1/narration/preview": previewOk(after) }, n2());
    const first = (await screen.findByRole("heading", { name: "1. scene-001" })).closest("li")!;
    await user.click(within(first).getByRole("button", { name: "Preview this scene" }));
    await waitFor(() => expect(calls.some((c) => c.path === "/projects/p1/narration/preview")).toBe(true));
    expect(calls.find((c) => c.path === "/projects/p1/narration/preview")!.body).toEqual({
      expected_revision: REV, scene_id: "scene-001",
    });
    const audio = (await within(first).findByLabelText("Preview of scene-001 (not published)")) as HTMLAudioElement;
    expect(audio.getAttribute("src")).toBe(`/api/v1/projects/p1/narration/preview/${PREV}`);
    expect(audio.autoplay).toBe(false);
    expect(audio.getAttribute("preload")).toBe("none");
    expect(within(first).getByText(/Narrating now would produce the same audio/)).toBeInTheDocument();
    expect(within(first).getByText(/never used as narration/)).toBeInTheDocument();
  });

  it("is not offered by an engine before D-126", async () => {
    setup({}, studio());
    await screen.findByRole("heading", { name: "1. scene-001" });
    expect(screen.queryByRole("button", { name: "Preview this scene" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Record voice clearance/ })).not.toBeInTheDocument();
  });

  it("is disabled while a job runs or a publication must be recovered", async () => {
    setup({}, n2({ recovery_required: true }));
    const first = (await screen.findByRole("heading", { name: "1. scene-001" })).closest("li")!;
    expect(within(first).getByRole("button", { name: "Preview this scene" })).toBeDisabled();
  });

  it("shows the engine's refusal next to the scene", async () => {
    const { user } = setup({
      "POST /projects/p1/narration/preview": () => ({
        status: 409, json: { error: { code: "preview_running", message: "Another preview of this project is being made." } },
      }),
    }, n2());
    const first = (await screen.findByRole("heading", { name: "1. scene-001" })).closest("li")!;
    await user.click(within(first).getByRole("button", { name: "Preview this scene" }));
    expect(await within(first).findByRole("alert")).toHaveTextContent("Another preview of this project is being made.");
  });

  it("previews unsaved settings as overrides, without saving them", async () => {
    const { calls, user } = setup({ "POST /projects/p1/narration/preview": previewOk(n2()) }, n2());
    const input = await screen.findByLabelText("Pause at a comma (ms)");
    await user.clear(input);
    await user.type(input, "300");
    await user.selectOptions(screen.getByLabelText("Scene"), "scene-002");
    await user.click(screen.getByRole("button", { name: "Preview with these settings" }));
    await waitFor(() => expect(calls.some((c) => c.path === "/projects/p1/narration/preview")).toBe(true));
    expect(calls.find((c) => c.path === "/projects/p1/narration/preview")!.body).toEqual({
      expected_revision: REV, scene_id: "scene-002", overrides: { pause_comma_ms: 300 },
    });
    expect(calls.some((c) => c.path === "/projects/p1/narration/settings")).toBe(false);
    expect(screen.getByLabelText("Pause at a comma (ms)")).toHaveValue(300); // the draft is kept
  });

  it("says when a kept preview no longer matches what narrating would produce", async () => {
    setup({}, n2({ previews: [kept({ current: false, overrides: { speed: 1.5 } })] }));
    const first = (await screen.findByRole("heading", { name: "1. scene-001" })).closest("li")!;
    expect(await within(first).findByText(/Unsaved settings: speed 1.5/)).toBeInTheDocument();
    expect(within(first).getByText(/Narrating now would differ/)).toBeInTheDocument();
  });
});

describe("narration studio: voice clearance (UI-B)", () => {
  const W = "1".repeat(64);
  const RATIONALE =
    "The VAIS-1000 corpus is licensed CC BY 4.0 and the base model's research licence was reviewed with counsel for us.";

  async function fill(user: ReturnType<typeof userEvent.setup>) {
    const dialog = await screen.findByRole("dialog");
    await user.type(within(dialog).getByLabelText(/Reviewer/), "Nguyễn Thị B");
    await user.type(within(dialog).getByLabelText(/Licence and lineage evidence/), "https://huggingface.co/x/MODEL_CARD");
    await user.type(within(dialog).getByLabelText(/Rights analysis/), RATIONALE);
    return dialog;
  }

  it("records a clearance bound to the weights shown, with the engine's statement verbatim", async () => {
    const after = n2({
      voice: { ...studio().voice!, release: { basis: "human_attestation (voice-clearance.json)", ok: true, findings: [] } },
    });
    const { calls, user } = setup({
      "POST /projects/p1/narration/voice-clearance": () => ({
        json: { result: { status: "recorded", action: "set", history_committed: true, reconcile_required: false,
          reconcile_problem: null, observed_external_change: false, history_reset: null, superseded_pending: false,
          revision: REV, refresh_required: false, release: { basis: "human_attestation", ok: true } }, narration: after },
      }),
    }, n2());
    await user.click(await screen.findByRole("button", { name: "Record voice clearance…" }));
    const dialog = await fill(user);
    expect(within(dialog).getByText(ACK)).toBeInTheDocument();
    expect(within(dialog).getByText(W)).toBeInTheDocument();
    const record = within(dialog).getByRole("button", { name: /Record clearance/ });
    expect(record).toBeDisabled(); // the statement is not confirmed yet
    await user.click(within(dialog).getByLabelText("I make this statement, as written above."));
    await user.type(within(dialog).getByLabelText("Expires (optional)"), "2030-01-31");
    await user.click(record);
    await waitFor(() => expect(calls.some((c) => c.path === "/projects/p1/narration/voice-clearance")).toBe(true));
    expect(calls.find((c) => c.path === "/projects/p1/narration/voice-clearance")!.body).toEqual({
      action: "set", expected_revision: REV, voice_id: "vi_VN-vais1000-medium", provider: "local",
      expected_weights_sha256: W, reviewer: "Nguyễn Thị B", evidence: ["https://huggingface.co/x/MODEL_CARD"],
      rationale: RATIONALE, acknowledgement: ACK, expires_at: "2030-01-31",
    });
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(screen.getByText("Release: allowed")).toBeInTheDocument();
  });

  it("refuses a thin rights analysis before sending it", async () => {
    const { calls, user } = setup({}, n2());
    await user.click(await screen.findByRole("button", { name: "Record voice clearance…" }));
    const dialog = await screen.findByRole("dialog");
    await user.type(within(dialog).getByLabelText(/Reviewer/), "Nguyễn Thị B");
    await user.type(within(dialog).getByLabelText(/Licence and lineage evidence/), "https://x.org/a");
    await user.type(within(dialog).getByLabelText(/Rights analysis/), "Looks fine.");
    await user.click(within(dialog).getByLabelText("I make this statement, as written above."));
    expect(within(dialog).getByRole("button", { name: /Record clearance/ })).toBeDisabled();
    expect(within(dialog).getByText(/^Explain the rights analysis/)).toBeInTheDocument();
    expect(calls.some((c) => c.path === "/projects/p1/narration/voice-clearance")).toBe(false);
  });

  it("shows the engine's problems when it refuses the clearance", async () => {
    const { user } = setup({
      "POST /projects/p1/narration/voice-clearance": () => ({
        status: 422, json: { error: { code: "clearance_invalid", message: "The engine would not accept this clearance.",
          details: { problems: ["evidence 'https://example.com' is a placeholder"] } } },
      }),
    }, n2());
    await user.click(await screen.findByRole("button", { name: "Record voice clearance…" }));
    const dialog = await fill(user);
    await user.click(within(dialog).getByLabelText("I make this statement, as written above."));
    await user.click(within(dialog).getByRole("button", { name: /Record clearance/ }));
    const alert = await within(dialog).findByRole("alert");
    expect(alert).toHaveTextContent("evidence 'https://example.com' is a placeholder");
  });

  it("locks the dialog when the installed model changes while it is open", async () => {
    let v = n2();
    const { user } = setup({ "GET /projects/p1/narration": () => ({ json: v }) }, v);
    await user.click(await screen.findByRole("button", { name: "Record voice clearance…" }));
    const dialog = await fill(user);
    await user.click(within(dialog).getByLabelText("I make this statement, as written above."));
    v = n2({ revision: "e".repeat(64), voice: { ...studio().voice!, model_weights_sha256: "9".repeat(64) } });
    // The modal makes the page inert to the pointer: refresh the studio as a focus refetch would.
    fireEvent.click(screen.getByRole("button", { name: /Check narration/, hidden: true }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(/installed model changed since the dialog opened/);
    expect(within(dialog).getByRole("button", { name: /Record clearance/ })).toBeDisabled();
  });

  it("offers no clearance for a voice that needs none or can never have one", async () => {
    setup({}, n2({ voice: { ...studio().voice!, rights: "accepted" } }));
    await screen.findByRole("heading", { name: "Voice rights" });
    expect(screen.queryByRole("button", { name: /Record voice clearance/ })).not.toBeInTheDocument();
  });

  it("shows the clearance, its history (observed entries marked) and revokes it with a reason", async () => {
    const vc = {
      file: "voice-clearance.json", present: true, sha256: "f".repeat(64), source: "voice_clearance", problem: null,
      clearance: { voice_id: "vi_VN-vais1000-medium", provider: "local", model_weights_sha256: W,
        licence_and_lineage_evidence: ["https://huggingface.co/x/MODEL_CARD"], decision: "cleared_for_project_publication",
        reviewer: "Nguyễn Thị B", reviewed_at: "2026-12-05T00:00:00+00:00", expires_at: null, rationale: RATIONALE },
      history_file: "render/tts/voice-clearance-history.json", history_problems: [], pending: false,
      history: [
        { id: "h1", seq: 1, action: "external_change", at: "2026-12-04T00:00:00+00:00", by_reviewer: null, observed: true },
        { id: "h2", seq: 2, action: "set", at: "2026-12-05T00:00:00+00:00", by_reviewer: "Nguyễn Thị B", observed: false },
      ],
    };
    const { calls, user } = setup({
      "POST /projects/p1/narration/voice-clearance": () => ({
        json: { result: { status: "revoked", action: "revoked", history_committed: true, reconcile_required: false,
          reconcile_problem: null, observed_external_change: false, history_reset: null, superseded_pending: false,
          revision: REV, refresh_required: false, release: null }, narration: n2() },
      }),
    }, n2({ voice_clearance: vc }));
    const panel = (await screen.findByRole("heading", { name: "Voice rights" })).closest("section")!;
    expect(within(panel).getByText(/Recorded with the voice-clearance command/)).toBeInTheDocument();
    expect(within(panel).getByText("No expiry")).toBeInTheDocument();
    expect(within(panel).getByText("1. Change observed outside the tool")).toBeInTheDocument();
    expect(within(panel).getByText(/observed, no reviewer/)).toBeInTheDocument();
    await user.click(within(panel).getByRole("button", { name: "Revoke clearance…" }));
    const dialog = await screen.findByRole("dialog");
    await user.type(within(dialog).getByLabelText(/Reviewer/), "Nguyễn Thị B");
    const revoke = within(dialog).getByRole("button", { name: /Revoke clearance/ });
    await user.type(within(dialog).getByLabelText(/Reason/), "Too short");
    expect(revoke).toBeDisabled();
    await user.type(within(dialog).getByLabelText(/Reason/), " because the base model's licence terms changed again.");
    await user.click(revoke);
    await waitFor(() => expect(calls.some((c) => c.path === "/projects/p1/narration/voice-clearance")).toBe(true));
    expect(calls.find((c) => c.path === "/projects/p1/narration/voice-clearance")!.body).toEqual({
      action: "revoke", expected_revision: REV, reviewer: "Nguyễn Thị B",
      reason: "Too short because the base model's licence terms changed again.",
    });
  });

  it("shows a damaged history", async () => {
    setup({}, n2({ voice_clearance: { ...n2().voice_clearance!, history_problems: ["entry 2 does not chain to entry 1"] } }));
    expect(await screen.findByText("entry 2 does not chain to entry 1")).toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------- UI-B round 1 (review)

describe("narration studio: pending recovery and ambiguous outcomes (UI-B round 1)", () => {
  const W = "1".repeat(64);
  const cleared = (over: Partial<NonNullable<NarrationStudio["voice_clearance"]>> = {}) => ({
    ...n2().voice_clearance!,
    present: true,
    source: "voice_clearance",
    clearance: { voice_id: "vi_VN-vais1000-medium", provider: "local", model_weights_sha256: W,
      licence_and_lineage_evidence: ["https://x.org/a"], decision: "cleared_for_project_publication",
      reviewer: "Nguyễn Thị B", reviewed_at: "2026-12-05T00:00:00+00:00", expires_at: null, rationale: "r" },
    ...over,
  });
  const releaseOk = { ...studio().voice!, release: { basis: "human_attestation (voice-clearance.json)", ok: true, findings: [] } };

  it.each([
    ["a pending grant (clearance present)", { voice: releaseOk, voice_clearance: cleared({ pending: true }) }, "Release: allowed"],
    ["a pending revocation (no clearance)", { voice_clearance: { ...n2().voice_clearance!, pending: true } }, "Release: not cleared"],
    ["a conflicting journal (damaged history)",
      { voice_clearance: cleared({ pending: true, history_problems: ["the journal does not continue the history"] }) },
      "Release: not cleared"],
  ])("UI-B-01: %s is described neutrally; the release status stays the gate's", async (_name, over, release) => {
    setup({}, n2(over as Partial<NarrationStudio>));
    const panel = (await screen.findByRole("heading", { name: "Voice rights" })).closest("section")!;
    expect(within(panel).getByText(/An interrupted clearance change is pending recovery\. Whether it took effect is not shown here/))
      .toBeInTheDocument();
    expect(within(panel).queryByText(/is in effect/)).not.toBeInTheDocument();
    expect(within(panel).getByText(release)).toBeInTheDocument();
  });

  it("UI-B-01/03: a successful command result's notes follow its completion fields", async () => {
    const { clearanceNotes } = await import("@/components/narration/clearance-dialog");
    const base = { status: "recorded" as const, action: "set", history_committed: true, reconcile_required: false,
      reconcile_problem: null, observed_external_change: false, history_reset: null, superseded_pending: false,
      revision: REV, refresh_required: false, release: null };
    expect(clearanceNotes(base)).toEqual([]);
    expect(clearanceNotes({ ...base, history_committed: false, reconcile_required: true, reconcile_problem: "disk full" })).toEqual([
      "The clearance is in effect. Its history entry is not written yet (disk full); the next clearance command completes it.",
    ]);
    const revoked = { ...base, status: "revoked" as const, action: "revoked", superseded_pending: true,
      history_reset: { damaged_file: "render/tts/h.damaged.json", problems: ["x"] } };
    expect(clearanceNotes(revoked)).toEqual([
      "An earlier clearance change that could not be completed was set aside, unapplied and kept as a copy, before this revocation.",
      "The damaged history was kept as render/tts/h.damaged.json, and a new history was started with this entry.",
    ]);
    const pendingReset = clearanceNotes({ ...revoked, history_committed: false, reconcile_required: true });
    expect(pendingReset[0]).toMatch(/^The revocation is in effect\. Its history entry is not written yet/);
    expect(pendingReset[2]).toMatch(/is to be kept as render\/tts\/h\.damaged\.json and a new history started; that step is not complete yet/);
    expect(pendingReset.join(" ")).not.toMatch(/was started/);
  });

  it("UI-B-02: a refusal after the engine reconciled an earlier change reads the state again", async () => {
    let v = n2({ voice: releaseOk, voice_clearance: cleared() });
    const { calls, user } = setup({
      "GET /projects/p1/narration": () => ({ json: v }),
      "POST /projects/p1/narration/voice-clearance": () => {
        // the engine completed an earlier interrupted revocation, then found nothing to revoke
        v = n2({ revision: "e".repeat(64) });
        return { status: 409, json: { error: { code: "unknown_clearance", message: "there is no voice-clearance.json to revoke" } } };
      },
    }, v);
    const panel = (await screen.findByRole("heading", { name: "Voice rights" })).closest("section")!;
    await user.click(within(panel).getByRole("button", { name: "Revoke clearance…" }));
    const dialog = await screen.findByRole("dialog");
    await user.type(within(dialog).getByLabelText(/Reviewer/), "Nguyễn Thị B");
    await user.type(within(dialog).getByLabelText(/Reason/), "The base model's licence terms changed again this week.");
    const gets = calls.filter((c) => c.method === "GET" && c.path === "/projects/p1/narration").length;
    await user.click(within(dialog).getByRole("button", { name: /Revoke clearance/ }));
    const alert = await within(dialog).findByText(/The engine refused\. there is no voice-clearance\.json to revoke/);
    expect(alert).toBeInTheDocument();
    await waitFor(() => expect(within(dialog).getByText(/The engine's state was read again/)).toBeInTheDocument());
    expect(calls.filter((c) => c.method === "GET" && c.path === "/projects/p1/narration").length).toBeGreaterThan(gets);
    expect(within(dialog).getByText("There is no clearance to revoke any more.")).toBeInTheDocument();
    expect(within(dialog).queryByText(/The outcome is not known/)).not.toBeInTheDocument();
    expect(screen.getByText("Release: not cleared")).toBeInTheDocument();
  });

  it("UI-B-02: a timeout is an unknown outcome; the state is read again and the input kept for a re-bound retry", async () => {
    let v = n2();
    const { user } = setup({
      "GET /projects/p1/narration": () => ({ json: v }),
      "POST /projects/p1/narration/voice-clearance": () => {
        v = n2({ revision: "e".repeat(64), voice: releaseOk, voice_clearance: cleared() }); // it was recorded
        return { status: 504, json: { error: { code: "engine_timeout", message: "The engine did not finish in time." } } };
      },
    }, v);
    await user.click(await screen.findByRole("button", { name: "Record voice clearance…" }));
    const dialog = await screen.findByRole("dialog");
    await user.type(within(dialog).getByLabelText(/Reviewer/), "Nguyễn Thị B");
    await user.type(within(dialog).getByLabelText(/Licence and lineage evidence/), "https://x.org/a");
    await user.type(within(dialog).getByLabelText(/Rights analysis/),
      "The VAIS-1000 corpus is licensed CC BY 4.0 and the base model's research licence was reviewed with counsel for us.");
    await user.click(within(dialog).getByLabelText("I make this statement, as written above."));
    await user.click(within(dialog).getByRole("button", { name: /Record clearance/ }));
    expect(await within(dialog).findByText(/The outcome is not known: the engine may have recorded or withdrawn the clearance/))
      .toBeInTheDocument();
    await waitFor(() => expect(within(dialog).getByText(/The engine's state was read again/)).toBeInTheDocument());
    expect(screen.getByText("Release: allowed")).toBeInTheDocument(); // the engine's account, read again
    // The revision moved: the dialog locks, and can be re-bound without losing the text.
    await user.click(within(dialog).getByRole("button", { name: /Review the voice as it is now/ }));
    expect(within(dialog).getByLabelText(/Reviewer/)).toHaveValue("Nguyễn Thị B");
    expect(within(dialog).getByLabelText("I make this statement, as written above.")).not.toBeChecked();
  });

  it("UI-B-02: when the state cannot be read again, the page says the release status is not re-verified", async () => {
    let fail = false;
    const { user } = setup({
      "GET /projects/p1/narration": () =>
        fail ? { status: 503, json: { error: { code: "state_unavailable", message: "The engine's narration state could not be read." } } }
          : { json: n2() },
      "POST /projects/p1/narration/voice-clearance": () => {
        fail = true;
        return { status: 504, json: { error: { code: "engine_timeout", message: "The engine did not finish in time." } } };
      },
    }, n2());
    await user.click(await screen.findByRole("button", { name: "Record voice clearance…" }));
    const dialog = await screen.findByRole("dialog");
    await user.type(within(dialog).getByLabelText(/Reviewer/), "Nguyễn Thị B");
    await user.type(within(dialog).getByLabelText(/Licence and lineage evidence/), "https://x.org/a");
    await user.type(within(dialog).getByLabelText(/Rights analysis/),
      "The VAIS-1000 corpus is licensed CC BY 4.0 and the base model's research licence was reviewed with counsel for us.");
    await user.click(within(dialog).getByLabelText("I make this statement, as written above."));
    await user.click(within(dialog).getByRole("button", { name: /Record clearance/ }));
    expect(await within(dialog).findByText(/could not be read again, so what the page shows \(including the release status\) has not been re-verified/,
      {}, { timeout: 5000 })).toBeInTheDocument();
    expect(within(dialog).getByLabelText(/Reviewer/)).toHaveValue("Nguyễn Thị B"); // input kept
    expect(screen.getByText(/including the voice release status, is the last state read and has not been re-verified/))
      .toBeInTheDocument();
  });

  it("UI-B-04: a preview timeout is not reported as nothing made; the list is read again", async () => {
    let v = n2();
    const { user } = setup({
      "GET /projects/p1/narration": () => ({ json: v }),
      "POST /projects/p1/narration/preview": () => {
        v = n2({ previews: [kept()] }); // the engine kept it; the answer was lost
        return { status: 504, json: { error: { code: "engine_timeout", message: "The engine did not finish in time." } } };
      },
    }, v);
    const first = (await screen.findByRole("heading", { name: "1. scene-001" })).closest("li")!;
    await user.click(within(first).getByRole("button", { name: "Preview this scene" }));
    const alert = await within(first).findByRole("alert");
    expect(alert).toHaveTextContent("The preview request did not complete normally");
    expect(alert).toHaveTextContent("The outcome is not known: the engine may have made the preview");
    expect(alert).not.toHaveTextContent("The preview was not made");
    expect(await within(first).findByLabelText("Preview of scene-001 (not published)")).toBeInTheDocument();
  });

  it("round 2: a lost connection on a clearance is an unknown outcome, never a refusal", async () => {
    let v = n2();
    const { user } = setup({
      "GET /projects/p1/narration": () => ({ json: v }),
      "POST /projects/p1/narration/voice-clearance": () => {
        v = n2({ revision: "e".repeat(64), voice: releaseOk, voice_clearance: cleared() }); // it was recorded
        throw new TypeError("Failed to fetch"); // the connection dropped before the answer
      },
    }, v);
    await user.click(await screen.findByRole("button", { name: "Record voice clearance…" }));
    const dialog = await screen.findByRole("dialog");
    await user.type(within(dialog).getByLabelText(/Reviewer/), "Nguyễn Thị B");
    await user.type(within(dialog).getByLabelText(/Licence and lineage evidence/), "https://x.org/a");
    await user.type(within(dialog).getByLabelText(/Rights analysis/),
      "The VAIS-1000 corpus is licensed CC BY 4.0 and the base model's research licence was reviewed with counsel for us.");
    await user.click(within(dialog).getByLabelText("I make this statement, as written above."));
    await user.click(within(dialog).getByRole("button", { name: /Record clearance/ }));
    expect(await within(dialog).findByText(/The request did not complete normally/)).toBeInTheDocument();
    expect(within(dialog).getByText(/The outcome is not known: the engine may have recorded or withdrawn the clearance/))
      .toBeInTheDocument();
    expect(within(dialog).queryByText(/The engine refused/)).not.toBeInTheDocument();
    await waitFor(() => expect(within(dialog).getByText(/The engine's state was read again/)).toBeInTheDocument());
    expect(screen.getByText("Release: allowed")).toBeInTheDocument();
    expect(within(dialog).getByLabelText(/Reviewer/)).toHaveValue("Nguyễn Thị B");
  });

  it("round 2: a lost connection on a preview is not reported as nothing made; the list is read again", async () => {
    let v = n2();
    const { user } = setup({
      "GET /projects/p1/narration": () => ({ json: v }),
      "POST /projects/p1/narration/preview": () => {
        v = n2({ previews: [kept()] }); // the engine kept it
        throw new TypeError("Failed to fetch");
      },
    }, v);
    const first = (await screen.findByRole("heading", { name: "1. scene-001" })).closest("li")!;
    await user.click(within(first).getByRole("button", { name: "Preview this scene" }));
    const alert = await within(first).findByRole("alert");
    expect(alert).toHaveTextContent("The preview request did not complete normally");
    expect(alert).toHaveTextContent("The outcome is not known: the engine may have made the preview");
    expect(alert).not.toHaveTextContent("The preview was not made");
    expect(await within(first).findByLabelText("Preview of scene-001 (not published)")).toBeInTheDocument();
  });

  it("UI-B-04: a definite refusal says no preview was made", async () => {
    setup({
      "POST /projects/p1/narration/preview": () => ({
        status: 409, json: { error: { code: "tts_failed", message: "scene scene-001: boom" } },
      }),
    }, n2());
    const user = userEvent.setup();
    const first = (await screen.findByRole("heading", { name: "1. scene-001" })).closest("li")!;
    await user.click(within(first).getByRole("button", { name: "Preview this scene" }));
    const alert = await within(first).findByRole("alert");
    expect(alert).toHaveTextContent("The preview was not made: scene scene-001: boom");
    expect(alert).not.toHaveTextContent("The outcome is not known");
  });
});
