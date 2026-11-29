import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SidebarNav } from "@/components/sidebar-nav";
import type { NarrationScene, NarrationStudio } from "@/lib/api";
import { mockFetch, renderWithQuery } from "@/test/utils";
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
