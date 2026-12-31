import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  ImportTextButton,
  RegenerateFromNotesButton,
  composerMarkdown,
  emptyImportState,
} from "@/components/draft/import-text";
import { ProjectCreateForm } from "@/components/project-create-form";
import type { DraftImportResult, ImportView } from "@/lib/api";
import { composeMarkdown, ideaFromMarkdown, moveSection, type ComposerValues } from "@/lib/draft-import";
import { mockFetch, renderWithQuery } from "@/test/utils";

const toast = vi.hoisted(() => ({ success: vi.fn(), warning: vi.fn(), error: vi.fn() }));
vi.mock("sonner", () => ({ toast }));
const push = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));

const REV = "c".repeat(64);
const config = { projects_root: "~/p", default_language: "vi", default_model: "qwen3:8b", providers: ["ollama", "fixture"] };
const ollama = { available: false, base_url: "", models: [], default_model: "qwen3:8b", default_model_installed: false, reason: "Ollama is not running." };
const engine = (caps: string[]) => ({ available: true, version: "x", repo: "~/e", reason: null, capabilities: caps });

function view(over: Partial<ImportView> = {}): ImportView {
  return {
    supported: true, can_import: true, reason: null, reason_code: null, revision: REV, draft_exists: false,
    edited: [], protected: [], script_blocked: null, source_notes: null,
    limits: { max_bytes: 262144, max_notes_characters: 30000, min_sections: 2, max_sections: 40 },
    ...over,
  };
}

function result(over: Partial<DraftImportResult> = {}): DraftImportResult {
  return {
    mode: "script", status: "would_publish", dry_run: true, previous_revision: REV, revision: REV, changed_files: [],
    replaced_edits: [], title: "Thử nghiệm", thesis: "Liệu có ổn?",
    sections: [
      { id: "sec-01", role: "opening", heading: "Mở đầu", line: 5, purpose: "Mở đầu", purpose_given: false, key_points: ["a"],
        key_points_given: true, claims: [], paragraphs: 2, scenes: 2, target_seconds: 30, estimated_seconds: 8 },
      { id: "sec-02", role: "conclusion", heading: "Kết luận", line: 12, purpose: "x", purpose_given: true, key_points: ["b"],
        key_points_given: true, claims: [], paragraphs: 1, scenes: 1, target_seconds: 30, estimated_seconds: 4 },
    ],
    scenes: 3, claims: 0,
    duration: { target_seconds: 60, estimated_seconds: 12, acceptable_range_seconds: [54, 66], soft_range_seconds: [57, 63], verdict: "out_of_range" },
    notes_characters: null, warnings: ["no Claims: listed"], check: { ok: true, errors: [], warnings: [] },
    approval_status: "not_approved", next: { from_stage: "storyboard", reason: "write the briefs" },
    ...over,
  };
}

const composed: ComposerValues = {
  title: "  Thử   nghiệm ",
  thesis: "Liệu có ổn?",
  sections: [
    { key: "a", heading: "Mở đầu", purpose: "Giới thiệu", keyPoints: "- Một\nHai\n", claims: "Ngày 25/12/2026", narration: "Đoạn một.\ndòng tiếp.\n\n\nĐoạn hai." },
    { key: "b", heading: "Kết luận", purpose: "", keyPoints: "", claims: "", narration: "Tóm lại." },
  ],
};

beforeEach(() => vi.clearAllMocks());

describe("the composer's Markdown", () => {
  it("writes the engine's template from the section cards", () => {
    expect(composeMarkdown(composed)).toBe(
      [
        "# Thử nghiệm", "", "Thesis: Liệu có ổn?", "", "## Mở đầu", "", "Purpose: Giới thiệu", "",
        "Key points:", "- Một", "- Hai", "", "Claims:", "- Ngày 25/12/2026", "",
        "Đoạn một.\ndòng tiếp.", "", "Đoạn hai.", "", "## Kết luận", "", "Tóm lại.", "",
      ].join("\n"),
    );
  });

  it("moves sections and finds a topic for a new project", () => {
    const moved = moveSection(composed.sections, 1, -1);
    expect(moved.map((s) => s.key)).toEqual(["b", "a"]);
    expect(moveSection(composed.sections, 0, -1)).toBe(composed.sections);
    expect(ideaFromMarkdown("# Tiêu đề\n\nLuận điểm: Câu hỏi chính\n\n## A\n")).toBe("Câu hỏi chính");
    expect(ideaFromMarkdown("# Tiêu đề\n\n## A\nThesis: not this\n")).toBe("Tiêu đề");
  });

  it("has nothing to import until something is written", () => {
    const s = emptyImportState();
    expect(composerMarkdown(s)).toBeNull();
    expect(composerMarkdown({ ...s, mode: "notes", notes: "Ghi chú" })).toBe("Ghi chú");
    expect(composerMarkdown({ ...s, source: "upload", file: { name: "a.md", text: "# T" } })).toBe("# T");
  });
});

async function openDialog(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: /Import text/ }));
  return screen.findByRole("dialog", { name: "Import your own text" });
}

async function writeScript(user: ReturnType<typeof userEvent.setup>, dialog: HTMLElement) {
  await user.type(within(dialog).getByLabelText("Title"), "Thử nghiệm");
  const headings = within(dialog).getAllByLabelText("Heading");
  const narrations = within(dialog).getAllByLabelText("Narration");
  await user.type(headings[0], "Mở đầu");
  await user.type(narrations[0], "Đoạn một.");
  await user.type(headings[1], "Kết luận");
  await user.type(narrations[1], "Tóm lại.");
}

describe("Import text… on the Draft page", () => {
  it("previews, then imports the script and opens the follow-up job", async () => {
    const calls = mockFetch({
      "GET /system/config": () => ({ json: config }),
      "GET /system/ollama": () => ({ json: ollama }),
      "GET /projects/p1/draft/import": () => ({ json: view() }),
      "POST /projects/p1/draft/import/preview": () => ({ json: { result: result() } }),
      "POST /projects/p1/draft/import": () => ({
        json: { result: result({ status: "published", dry_run: false }), follow_up: { job_id: "j9", from_stage: "storyboard", replaced_edits: [] },
          follow_up_error: null, import: view({ draft_exists: true }) },
      }),
    });
    const user = userEvent.setup();
    renderWithQuery(<ImportTextButton projectId="p1" />);
    const dialog = await openDialog(user);
    await writeScript(user, dialog);
    await user.click(within(dialog).getByLabelText(/Offline fixture/));
    await user.click(within(dialog).getByRole("button", { name: "Preview" }));
    const preview = await within(dialog).findByRole("region", { name: "Import preview" });
    expect(within(preview).getByText(/2 sections, 3 scenes, 0 claims/)).toBeInTheDocument();
    expect(within(preview).getByText("Outside the accepted range")).toBeInTheDocument();
    expect(within(preview).getByText("no Claims: listed")).toBeInTheDocument();
    expect(within(preview).getByText(/purpose from the heading/)).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "Import script" }));
    await waitFor(() => expect(push).toHaveBeenCalledWith("/projects/p1?job=j9"));
    const posts = calls.filter((c) => c.method === "POST" && c.path !== "/session");
    expect(posts[0].body).toMatchObject({ expected_revision: REV, mode: "script" });
    expect(posts[1].body).toMatchObject({
      expected_revision: REV, mode: "script", confirm_replace: false, follow_up: { provider: "fixture", model: null },
    });
    expect((posts[1].body as { markdown: string }).markdown).toMatch(/^# Thử nghiệm\n\n## Mở đầu\n\nĐoạn một\./);
    expect(toast.success.mock.calls[0][0]).toMatch(/Script imported: 2 sections, 3 scenes\. Writing the scenes/);
  });

  it("shows the engine's refusals with their line numbers", async () => {
    mockFetch({
      "GET /system/config": () => ({ json: config }),
      "GET /system/ollama": () => ({ json: ollama }),
      "GET /projects/p1/draft/import": () => ({ json: view() }),
      "POST /projects/p1/draft/import/preview": () => ({
        status: 422,
        json: { error: { code: "invalid_import", message: "The engine cannot import this text. Nothing was written.",
          details: { errors: [{ line: 4, code: "link", msg: "links are not accepted" }, { line: 0, code: "section_count", msg: "2 sections are needed" }] } } },
      }),
    });
    const user = userEvent.setup();
    renderWithQuery(<ImportTextButton projectId="p1" />);
    const dialog = await openDialog(user);
    await writeScript(user, dialog);
    await user.click(within(dialog).getByRole("button", { name: "Preview" }));
    const alert = await within(dialog).findByRole("alert");
    expect(alert).toHaveTextContent("The engine cannot import this text");
    expect(alert).toHaveTextContent("Line 4: links are not accepted");
    expect(alert).toHaveTextContent("2 sections are needed");
  });

  it("asks before replacing a draft and sends the confirmation", async () => {
    const calls = mockFetch({
      "GET /system/config": () => ({ json: config }),
      "GET /system/ollama": () => ({ json: ollama }),
      "GET /projects/p1/draft/import": () => ({ json: view({ draft_exists: true, edited: ["script.json"] }) }),
      "POST /projects/p1/draft/import": () => ({
        json: { result: result({ status: "published" }), follow_up: null, follow_up_error: null, import: view() },
      }),
    });
    const user = userEvent.setup();
    renderWithQuery(<ImportTextButton projectId="p1" />);
    const dialog = await openDialog(user);
    await writeScript(user, dialog);
    await user.click(within(dialog).getByLabelText(/Then have the model/));
    await user.click(within(dialog).getByRole("button", { name: "Import script" }));
    const confirm = await screen.findByRole("dialog", { name: "Replace the current draft?" });
    expect(confirm).toHaveTextContent("edits in script.json");
    expect(calls.some((c) => c.path === "/projects/p1/draft/import" && c.method === "POST")).toBe(false);
    await user.click(within(confirm).getByRole("button", { name: "Replace the draft" }));
    await waitFor(() => expect(calls.some((c) => c.path === "/projects/p1/draft/import" && c.method === "POST")).toBe(true));
    const post = calls.find((c) => c.path === "/projects/p1/draft/import" && c.method === "POST")!;
    expect(post.body).toMatchObject({ confirm_replace: true, follow_up: null });
    expect(push).not.toHaveBeenCalled();
  });

  it("explains why a script cannot be imported now", async () => {
    mockFetch({
      "GET /system/config": () => ({ json: config }),
      "GET /system/ollama": () => ({ json: ollama }),
      "GET /projects/p1/draft/import": () => ({
        json: view({ draft_exists: true, script_blocked: { reason: "Later-stage work depends on it.", reason_code: "downstream_artifacts", paths: ["visuals.json"] } }),
      }),
    });
    const user = userEvent.setup();
    renderWithQuery(<ImportTextButton projectId="p1" />);
    const dialog = await openDialog(user);
    expect(await within(dialog).findByText(/A script cannot be imported now/)).toBeInTheDocument();
    expect(within(dialog).getByText(/visuals\.json/)).toBeInTheDocument();
    await writeScript(user, dialog);
    expect(within(dialog).getByRole("button", { name: "Import script" })).toBeDisabled();
    await user.click(within(dialog).getByLabelText(/Notes for the model/));
    await user.type(within(dialog).getByLabelText("Your notes"), "Ghi chú");
    await user.click(within(dialog).getByLabelText(/Then have the model/));
    expect(within(dialog).getByRole("button", { name: "Import notes" })).toBeEnabled();
  });

  it("asks before notes replace a person's script, then sends the confirmation", async () => {
    const calls = mockFetch({
      "GET /system/config": () => ({ json: config }),
      "GET /system/ollama": () => ({ json: ollama }),
      "GET /projects/p1/draft/import": () => ({
        json: view({ draft_exists: true, edited: ["outline.json", "script.json"], protected: ["outline.json", "script.json"] }),
      }),
      "POST /projects/p1/draft/import": () => ({
        json: { result: result({ mode: "notes", status: "published", notes_characters: 7, next: { from_stage: "outline", reason: "r" } }),
          follow_up: { job_id: "j3", from_stage: "outline", replaced_edits: ["outline.json", "script.json"] }, follow_up_error: null, import: view() },
      }),
    });
    const user = userEvent.setup();
    renderWithQuery(<ImportTextButton projectId="p1" />);
    const dialog = await openDialog(user);
    await user.click(within(dialog).getByLabelText(/Notes for the model/));
    await user.type(within(dialog).getByLabelText("Your notes"), "Ghi chú");
    await user.click(within(dialog).getByLabelText(/Offline fixture/));
    expect(await within(dialog).findByText(/you will be asked to confirm/)).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "Import notes" }));
    const confirm = await screen.findByRole("dialog", { name: "Replace your script with a draft from your notes?" });
    expect(confirm).toHaveTextContent("This replaces your script (and outline) with a new model draft written from your notes.");
    expect(confirm).toHaveTextContent("Files replaced: outline.json, script.json");
    expect(calls.some((c) => c.method === "POST" && c.path === "/projects/p1/draft/import")).toBe(false);
    await user.click(within(confirm).getByRole("button", { name: "Cancel" }));
    expect(calls.some((c) => c.method === "POST" && c.path === "/projects/p1/draft/import")).toBe(false);
    await user.click(within(dialog).getByRole("button", { name: "Import notes" }));
    await user.click(within(await screen.findByRole("dialog", { name: /Replace your script/ })).getByRole("button", { name: "Replace and draft" }));
    await waitFor(() => expect(push).toHaveBeenCalledWith("/projects/p1?job=j3"));
    const post = calls.find((c) => c.method === "POST" && c.path === "/projects/p1/draft/import")!;
    expect(post.body).toMatchObject({ mode: "notes", confirm_replace_edits: true, follow_up: { provider: "fixture" } });
    expect(toast.success.mock.calls[0][0]).toMatch(/It replaces outline\.json, script\.json/);
  });

  it("notes without the draft step never send the confirmation", async () => {
    const calls = mockFetch({
      "GET /system/config": () => ({ json: config }),
      "GET /system/ollama": () => ({ json: ollama }),
      "GET /projects/p1/draft/import": () => ({ json: view({ draft_exists: true, protected: ["script.json"] }) }),
      "POST /projects/p1/draft/import": () => ({
        json: { result: result({ mode: "notes", status: "published" }), follow_up: null, follow_up_error: null, import: view() },
      }),
    });
    const user = userEvent.setup();
    renderWithQuery(<ImportTextButton projectId="p1" />);
    const dialog = await openDialog(user);
    await user.click(within(dialog).getByLabelText(/Notes for the model/));
    await user.type(within(dialog).getByLabelText("Your notes"), "Ghi chú");
    await user.click(within(dialog).getByLabelText(/Then have the model/));
    await user.click(within(dialog).getByRole("button", { name: "Import notes" }));
    await waitFor(() => expect(calls.some((c) => c.method === "POST" && c.path === "/projects/p1/draft/import")).toBe(true));
    const post = calls.find((c) => c.method === "POST" && c.path === "/projects/p1/draft/import")!;
    expect(post.body).not.toHaveProperty("confirm_replace_edits");
  });

  it("refuses a file over 256 KiB in the browser", async () => {
    mockFetch({
      "GET /system/config": () => ({ json: config }),
      "GET /system/ollama": () => ({ json: ollama }),
      "GET /projects/p1/draft/import": () => ({ json: view() }),
    });
    const user = userEvent.setup();
    renderWithQuery(<ImportTextButton projectId="p1" />);
    const dialog = await openDialog(user);
    await user.click(within(dialog).getByRole("tab", { name: "Upload .md" }));
    const big = new File(["x".repeat(256 * 1024 + 1)], "big.md", { type: "text/markdown" });
    await user.upload(within(dialog).getByLabelText("Markdown file"), big);
    expect(await within(dialog).findByText("big.md is larger than 256 KiB.")).toBeInTheDocument();
  });
});

describe("New project from my text", () => {
  it("creates the project, imports the text and opens the follow-up job", async () => {
    const calls = mockFetch({
      "GET /system/config": () => ({ json: config }),
      "GET /system/ollama": () => ({ json: ollama }),
      "GET /system/engine": () => ({ json: engine(["create", "draft-import"]) }),
      "POST /projects": () => ({ status: 201, json: { id: "thu-nghiem", status: "created", next_action: "generate_draft" } }),
      "GET /projects/thu-nghiem/draft/import": () => ({ json: view() }),
      "POST /projects/thu-nghiem/draft/import": () => ({
        json: { result: result({ status: "published" }), follow_up: { job_id: "j1", from_stage: "storyboard", replaced_edits: [] }, follow_up_error: null, import: view() },
      }),
    });
    const user = userEvent.setup();
    renderWithQuery(<ProjectCreateForm />);
    await user.click(await screen.findByLabelText("My own text"));
    const form = screen.getByRole("button", { name: "Create Project and Import" }).closest("form")!;
    await user.type(within(form).getByLabelText("Title"), "Thử nghiệm nhập");
    await user.type(within(form).getByLabelText(/Thesis or question/), "Liệu nhập văn bản có ổn?");
    expect(within(form).getByLabelText(/Documentary topic/)).toHaveValue("Liệu nhập văn bản có ổn?");
    const headings = within(form).getAllByLabelText("Heading");
    const narrations = within(form).getAllByLabelText("Narration");
    await user.type(headings[0], "Mở đầu");
    await user.type(narrations[0], "Đoạn một.");
    await user.type(headings[1], "Kết luận");
    await user.type(narrations[1], "Tóm lại.");
    await user.click(within(form).getByLabelText(/Offline fixture/));
    await user.clear(within(form).getByLabelText(/Project slug/));
    await user.type(within(form).getByLabelText(/Project slug/), "thu-nghiem");
    await user.click(screen.getByRole("button", { name: "Create Project and Import" }));
    await waitFor(() => expect(push).toHaveBeenCalledWith("/projects/thu-nghiem?job=j1"));
    const created = calls.find((c) => c.method === "POST" && c.path === "/projects")!;
    expect(created.body).toMatchObject({ slug: "thu-nghiem", idea: "Liệu nhập văn bản có ổn?" });
    const imported = calls.find((c) => c.method === "POST" && c.path === "/projects/thu-nghiem/draft/import")!;
    expect(imported.body).toMatchObject({ expected_revision: REV, mode: "script", follow_up: { provider: "fixture" } });
  });

  it("hands a refused text to the project's Draft page", async () => {
    mockFetch({
      "GET /system/config": () => ({ json: config }),
      "GET /system/ollama": () => ({ json: ollama }),
      "GET /system/engine": () => ({ json: engine(["create", "draft-import"]) }),
      "POST /projects": () => ({ status: 201, json: { id: "bad", status: "created", next_action: "generate_draft" } }),
      "GET /projects/bad/draft/import": () => ({ json: view() }),
      "POST /projects/bad/draft/import": () => ({
        status: 422, json: { error: { code: "invalid_import", message: "The engine cannot import this text.", details: { errors: [] } } },
      }),
    });
    const user = userEvent.setup();
    renderWithQuery(<ProjectCreateForm />);
    await user.click(await screen.findByLabelText("My own text"));
    await user.click(screen.getByRole("tab", { name: "Upload .md" }));
    await user.upload(screen.getByLabelText("Markdown file"), new File(["# Một tiêu đề dài\n\n## A\nx\n"], "a.md"));
    await waitFor(() => expect(screen.getByLabelText(/Documentary topic/)).toHaveValue("Một tiêu đề dài"));
    await user.click(screen.getByLabelText(/Then have the model/));
    await user.clear(screen.getByLabelText(/Project slug/));
    await user.type(screen.getByLabelText(/Project slug/), "bad");
    await user.click(screen.getByRole("button", { name: "Create Project and Import" }));
    await waitFor(() => expect(push).toHaveBeenCalledWith("/projects/bad/draft"));
    expect(toast.error.mock.calls[0][0]).toMatch(/not imported: The engine cannot import this text/);
    expect(JSON.parse(sessionStorage.getItem("yta:pending-import:bad")!)).toEqual({ mode: "script", markdown: "# Một tiêu đề dài\n\n## A\nx\n" });
  });

  it("is not offered by an engine without draft-import", async () => {
    mockFetch({
      "GET /system/config": () => ({ json: config }),
      "GET /system/engine": () => ({ json: engine(["create"]) }),
    });
    renderWithQuery(<ProjectCreateForm />);
    await screen.findByLabelText(/Documentary topic/);
    await waitFor(() => expect(screen.queryByLabelText("My own text")).toBeNull());
  });
});

describe("Write the draft from notes…", () => {
  it("is offered only with usable notes, and confirms replacing a person's draft", async () => {
    const calls = mockFetch({
      "GET /system/config": () => ({ json: config }),
      "GET /system/ollama": () => ({ json: ollama }),
      "GET /projects/p1/draft/import": () => ({
        json: view({ draft_exists: true, protected: ["script.json"], source_notes: { state: "ok", characters: 40 } }),
      }),
      "POST /projects/p1/draft/regenerate-from-notes": () => ({ json: { job_id: "j7", from_stage: "outline", replaced_edits: ["script.json"] } }),
    });
    const user = userEvent.setup();
    renderWithQuery(<RegenerateFromNotesButton projectId="p1" />);
    await user.click(await screen.findByRole("button", { name: /Write the draft from notes/ }));
    const dialog = await screen.findByRole("dialog", { name: "Write the draft from your notes" });
    await user.click(within(dialog).getByLabelText(/Offline fixture/));
    await user.click(within(dialog).getByRole("button", { name: "Write the draft" }));
    const confirm = await screen.findByRole("dialog", { name: /Replace your script/ });
    expect(confirm).toHaveTextContent("Files replaced: script.json");
    await user.click(within(confirm).getByRole("button", { name: "Replace and draft" }));
    await waitFor(() => expect(push).toHaveBeenCalledWith("/projects/p1?job=j7"));
    const post = calls.find((c) => c.method === "POST" && c.path === "/projects/p1/draft/regenerate-from-notes")!;
    expect(post.body).toEqual({ expected_revision: REV, provider: "fixture", model: null, confirm_replace_edits: true });
  });

  it("is hidden without source notes", async () => {
    mockFetch({ "GET /projects/p1/draft/import": () => ({ json: view() }) });
    renderWithQuery(<RegenerateFromNotesButton projectId="p1" />);
    await waitFor(() => expect(screen.queryByRole("button", { name: /Write the draft from notes/ })).toBeNull());
  });
});
