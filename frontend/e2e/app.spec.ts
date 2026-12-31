import { appendFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { crc32, deflateSync } from "node:zlib";

import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Locator, type Page } from "@playwright/test";

const IDEA = "Hồ Chí Minh: Nationalist or Communist?";
// Mirrors e2e/serve.mjs: "fake" replays captured engine output and supports slow jobs.
const ENGINE = process.env.E2E_ENGINE ?? "auto";

async function axe(page: Page) {
  // Let data-dependent UI render first so the scan is deterministic, and let transitions
  // finish (a button that just became enabled fades from 50% opacity): a half-faded frame has
  // colours the page never settles on.
  await page.waitForLoadState("networkidle");
  await animationsDone(page.locator("body"));
  const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
  const serious = results.violations.filter((v) => v.impact === "serious" || v.impact === "critical");
  expect(
    serious.map((v) => `${v.id}: ${v.help} -> ${v.nodes.map((n) => `${n.target.join(" ")} ${n.failureSummary ?? ""}`).join(" | ")}`),
  ).toEqual([]);
}

/** Wait until the finite animations under `el` are over, so axe never scans a half-faded frame.
 * A cancelled animation (for example a toast replaced or dismissed mid-way) rejects its
 * `finished` promise with AbortError: that also means it is over, so the wait settles rather
 * than fails. Animations started meanwhile are waited for too; infinite ones (spinners) never
 * finish and are ignored. */
async function animationsDone(el: Locator) {
  await el.evaluate(async (node) => {
    // A transition starts a frame or two after the change that causes it (a refetch that just
    // re-enabled a button): wait for those frames so it is already running when collected.
    const frame = () => new Promise((r) => requestAnimationFrame(() => r(null)));
    for (let round = 0; round < 20; round++) {
      await frame();
      await frame();
      const running = node
        .getAnimations({ subtree: true })
        .filter((a) => a.playState !== "finished" && a.playState !== "idle" && a.effect?.getComputedTiming().iterations !== Infinity);
      if (!running.length) return;
      await Promise.allSettled(running.map((a) => a.finished));
    }
  });
}

const A11Y = "visuals-a11y";

/** The accessibility scans' own project, set up through the API (independent of every other
 * test, so they never fail because another journey failed or changed): a fixture draft, G1, a
 * plan, one imported image cleared with the engine's exact statement, selected and applied.
 * Created once per run; later calls find it. */
async function visualsA11yProject(page: Page) {
  const p = `/projects/${A11Y}`;
  if ((await page.request.get(`/api/v1${p}`)).ok()) return;
  const api = await backend(page);
  await api.post("/projects", { slug: A11Y, idea: "Bến cảng Sài Gòn đầu thế kỷ 20", language: "vi", duration_seconds: 180 });
  await api.job(`${p}/draft-jobs`, { provider: "fixture" });
  const { review_token } = await api.get(`${p}/draft`);
  await api.post(`${p}/draft/approve`, { reviewer: "Nguyễn Văn A", confirm: true, review_token });
  await api.job(`${p}/visuals/plan`, { expected_revision: (await api.get(`${p}/visuals`)).revision });
  const imported = await api.form(`${p}/visuals/import`, {
    expected_revision: (await api.get(`${p}/visuals`)).revision,
    scene_id: "scene-001",
    kind: "archival",
    provenance: "Ảnh tôi tự chụp năm 2024, dùng cho dự án này.",
    creator: "Nguyễn Văn A",
    file: { name: "ben-cang.png", mimeType: "image/png", buffer: png(640, 360, [30, 90, 160]) },
  });
  const cid = imported.result.candidate_id as string;
  const view = imported.visuals;
  const c = view.candidates["scene-001"].find((x: { id: string }) => x.id === cid);
  const edited = await api.post(`${p}/visuals/edit`, {
    expected_revision: view.revision,
    operations: [
      {
        op: "clearance.set", candidate_id: cid, expected_candidate_sha256: c.sha256,
        expected_rights_fingerprint: c.rights_fingerprint, reviewer: "Nguyễn Văn A", basis: "own_work",
        justification: "Tôi tự chụp ảnh này năm 2024 cho chính dự án này.", evidence: "https://project.example/ben-cang",
        acknowledgement: view.editing.acknowledgement,
      },
      { op: "shots.set", scene_id: "scene-001", shots: [{ candidate_id: cid }] },
    ],
  });
  await api.post(`${p}/visuals/apply`, { expected_revision: edited.visuals.revision, reviewer: "Nguyễn Văn A", confirm: true });
}

/** WCAG 2.2 AA on the visuals workspace at the current viewport: every tab, and the import and
 * clearance forms (each opened and closed without saving), on the scans' own project. */
async function axeVisuals(page: Page) {
  await visualsA11yProject(page);
  await page.goto(`/projects/${A11Y}/visuals`);
  await expect(page.getByRole("heading", { level: 1, name: "Visuals" })).toBeVisible();
  await expect(page.getByRole("tab", { name: "Scenes and candidates" })).toBeVisible({ timeout: 30_000 });
  for (const tab of ["Scenes and candidates", "Validate and apply", "Applied images", "Engine report"]) {
    await page.getByRole("tab", { name: tab }).click();
    await axe(page);
  }
  await page.getByRole("tab", { name: "Scenes and candidates" }).click();
  await page.getByRole("button", { name: "Import an image for scene-001…" }).click();
  const imp = page.getByRole("dialog", { name: "Import an image" });
  await settled(imp);
  await axe(page);
  await page.keyboard.press("Escape");
  await expect(imp).toBeHidden();
  const imported = page.getByRole("list", { name: "Candidates for scene-001" }).getByRole("listitem").filter({ hasText: "Imported by you" });
  await imported.getByRole("button", { name: /clearance…|Clear rights…/ }).first().click();
  const clr = page.getByRole("dialog", { name: "Record a rights clearance" });
  await settled(clr);
  await axe(page);
  await page.keyboard.press("Escape");
  await expect(clr).toBeHidden();
}

const NA11Y = "narration-a11y";

/** A fixture-drafted, G1-approved project for narration, set up through the API: fixture
 * (test-tone) voice settings written by the engine, then (optionally) narrated once. */
async function narrationProject(page: Page, slug: string, narrate: boolean) {
  const p = `/projects/${slug}`;
  if ((await page.request.get(`/api/v1${p}`)).ok()) return;
  const api = await backend(page);
  await api.post("/projects", { slug, idea: "Hồ Chí Minh đọc Tuyên ngôn Độc lập", language: "vi", duration_seconds: 60 });
  await api.job(`${p}/draft-jobs`, { provider: "fixture" });
  const { review_token } = await api.get(`${p}/draft`);
  await api.post(`${p}/draft/approve`, { reviewer: "Nguyễn Văn A", confirm: true, review_token });
  if (!narrate) return;
  const set = await api.post(`${p}/narration/settings`, {
    expected_revision: (await api.get(`${p}/narration`)).revision,
    settings: { provider: "fixture" },
  });
  await api.job(`${p}/narration/narrate`, { expected_revision: set.narration.revision, scene_ids: [] });
}

/** WCAG 2.2 AA on the narration studio at the current viewport, and on its dry-run plan
 * dialog (opened and closed without narrating), on the scans' own project. */
async function axeNarration(page: Page) {
  await narrationProject(page, NA11Y, true);
  await page.goto(`/projects/${NA11Y}/narration`);
  await expect(page.getByRole("heading", { level: 1, name: "Narration" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Scenes" })).toBeVisible({ timeout: 30_000 });
  // A kept single-scene preview is part of the scan (made once; the engine keeps it).
  const player = page.getByLabel("Preview of scene-001 (not published)");
  if ((await player.count()) === 0) {
    await page.getByRole("heading", { name: "1. scene-001" }).locator("xpath=../..").getByRole("button", { name: "Preview this scene" }).click();
  }
  await expect(player).toBeVisible({ timeout: 60_000 });
  await axe(page);
  await page.getByRole("button", { name: "Narrate…" }).click();
  const dlg = page.getByRole("dialog", { name: "Narrate the approved draft" });
  await expect(dlg.getByText(/scene\(s\) to synthesise/)).toBeVisible({ timeout: 30_000 });
  await settled(dlg);
  await axe(page);
  await page.keyboard.press("Escape");
  await expect(dlg).toBeHidden();
}

/** A narrated project with a built preview, set up through the API (once per run). */
async function productionProject(page: Page, slug: string) {
  await narrationProject(page, slug, true);
  const p = `/projects/${slug}`;
  const api = await backend(page);
  const view = await api.get(`${p}/production`);
  if (view.modes.preview.video?.intact) return;
  await api.job(`${p}/production/build`, { mode: "preview", expected_revision: view.revision });
}

/** WCAG 2.2 AA on the production studio at the current viewport, with the transcript open,
 * and on its Build preview… dialog (opened and closed without building). */
async function axeProduction(page: Page) {
  await productionProject(page, NA11Y);
  await page.goto(`/projects/${NA11Y}/production`);
  await expect(page.getByRole("heading", { level: 1, name: "Production" })).toBeVisible();
  await expect(page.getByLabel("Preview video player")).toBeVisible({ timeout: 30_000 });
  await page.getByText("Transcript", { exact: true }).click();
  await expect(page.getByRole("list", { name: "Transcript" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Preview QA report" })).toBeVisible();
  await axe(page);
  await page.getByRole("button", { name: "Build preview…" }).click();
  const dlg = page.getByRole("dialog", { name: "Build the preview" });
  await expect(dlg.getByRole("region", { name: "Build plan" })).toBeVisible({ timeout: 30_000 });
  await settled(dlg);
  await axe(page);
  await page.keyboard.press("Escape");
  await expect(dlg).toBeHidden();
}

const RA11Y = "release-a11y";

/** Fake engine only: a project whose every objective release gate passes (the fake's
 * `[release]` idea), G1-approved, narrated with its default local voice, with a release
 * candidate built and waiting for the final review. Set up through the API (once per run). */
async function releaseProject(page: Page, slug: string) {
  const p = `/projects/${slug}`;
  const api = await backend(page);
  if (!(await page.request.get(`/api/v1${p}`)).ok()) {
    await api.post("/projects", { slug, idea: "Tuyên ngôn Độc lập [release]", language: "vi", duration_seconds: 60 });
    await api.job(`${p}/draft-jobs`, { provider: "fixture" });
    const { review_token } = await api.get(`${p}/draft`);
    await api.post(`${p}/draft/approve`, { reviewer: "Nguyễn Văn A", confirm: true, review_token });
  }
  const view = await api.get(`${p}/production`);
  if (view.candidate) return;
  const { job_id } = await api.post(`${p}/production/build`, { mode: "release", expected_revision: view.revision });
  await expect.poll(async () => (await api.get(`/jobs/${job_id}`)).status, { timeout: 90_000 }).toBe("succeeded");
}

/** Fake engine only: WCAG 2.2 AA on the release section with a candidate, and on the G4
 * dialog (opened, filled in, closed without recording). */
async function axeRelease(page: Page) {
  await releaseProject(page, RA11Y);
  await page.goto(`/projects/${RA11Y}/production`);
  await expect(page.getByLabel("Release candidate video player")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole("heading", { name: "Release QA report" })).toBeVisible();
  await axe(page);
  await page.getByRole("button", { name: "Review the final cut…" }).click();
  const dlg = page.getByRole("dialog", { name: "Review the final cut (G4)" });
  await settled(dlg);
  await dlg.getByRole("textbox", { name: /Your name/ }).fill("Nguyễn Thị Lan");
  await dlg.getByRole("checkbox").first().check();
  await axe(page);
  await page.keyboard.press("Escape");
  await expect(dlg).toBeHidden();
}

async function settled(dialog: Locator) {
  // Scan a dialog only after its open animation, not a half-faded frame.
  await expect(dialog).toBeVisible();
  await animationsDone(dialog);
}

async function noHorizontalOverflow(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);
}

test.describe.configure({ mode: "serial" });

test("dashboard empty state and health", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1, name: "My Projects" })).toBeVisible();
  await expect(page.getByText("No projects yet")).toBeVisible();
  await expect(page.getByRole("link", { name: "Create your first project" })).toBeVisible();
  // Engine is real and available; Ollama is deliberately unreachable in E2E.
  await expect(page.getByText(/Local · 0\.\d/).first()).toBeVisible();
  await expect(page.getByRole("button", { name: /Ollama.*show details/ })).toContainText("Unavailable");
  // Future modules are visible but not links.
  const nav = page.getByRole("navigation", { name: "Main" }).first();
  await expect(nav.getByRole("link")).toHaveCount(2);
  await expect(page.getByRole("link", { name: "Dashboard" }).first()).toHaveAttribute("aria-current", "page");
  await axe(page);
});

test("create project with keyboard only", async ({ page }) => {
  await page.goto("/projects/new");
  await expect(page.getByRole("heading", { level: 1, name: "New Project" })).toBeVisible();
  await axe(page);

  // Submit empty: errors are announced and the first invalid field is focused.
  await page.getByRole("button", { name: "Create Project" }).focus();
  await page.keyboard.press("Enter");
  const idea = page.getByLabel(/Documentary topic/);
  await expect(idea).toBeFocused();
  await expect(idea).toHaveAttribute("aria-invalid", "true");

  await page.keyboard.type(IDEA);
  await expect(page.getByLabel(/Project slug/)).toHaveValue("ho-chi-minh-nationalist-or-communist");
  await page.keyboard.press("Tab");
  await page.keyboard.press("ControlOrMeta+A");
  await page.keyboard.type("hcm-demo");
  await expect(page.getByText(/projects\/hcm-demo/)).toBeVisible();
  await page.getByLabel(/Target duration/).fill("3");
  await page.getByLabel(/Audience/).fill("Khán giả Việt Nam");
  await page.getByRole("button", { name: "Create Project" }).focus();
  await page.keyboard.press("Enter");

  await page.waitForURL(/\/projects\/hcm-demo$/);
  await expect(page.getByRole("heading", { level: 1, name: IDEA })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Generate a draft" })).toBeVisible();
});

test("duplicate slug is rejected inline and input is kept", async ({ page }) => {
  await page.goto("/projects/new");
  await page.getByLabel(/Documentary topic/).fill("Another documentary idea");
  await page.getByLabel(/Project slug/).fill("hcm-demo");
  await page.getByRole("button", { name: "Create Project" }).click();
  await expect(page.getByLabel(/Project slug/)).toHaveAccessibleDescription(/already/);
  await expect(page.getByLabel(/Documentary topic/)).toHaveValue("Another documentary idea");
});

test("workspace: Ollama unavailable is explained; fixture draft streams real logs", async ({ page }) => {
  await page.goto("/projects/hcm-demo");
  await expect(page.getByText("Status unavailable")).toHaveCount(0);
  await expect(page.locator("#generate-draft").getByText(/not reachable/)).toBeVisible();
  const generate = page.locator("#generate-draft").getByRole("button", { name: /Generate Draft/ });
  await expect(generate).toBeDisabled();
  await axe(page);

  await page.getByLabel(/Offline fixture/).check();
  await expect(generate).toBeEnabled();
  await generate.click();

  await expect(page).toHaveURL(/\?job=/);
  const log = page.getByRole("log");
  await expect(log).toContainText("draft published", { timeout: 30_000 });
  await expect(log).toContainText("succeeded (exit 0)");
  await expect(page.getByText("Job status: Succeeded").first()).toBeAttached();
  // Engine stage (authoritative) is separate from the job state.
  await expect(page.getByRole("heading", { name: "Review the draft" })).toBeVisible();
  await expect(page.getByText("Awaiting review").first()).toBeVisible();

  // Refresh preserves the job and its logs (state comes from the API, not the browser).
  await page.reload();
  await expect(page.getByRole("log")).toContainText("draft published");
  await expect(page.getByText("Recent jobs")).toBeVisible();
});

async function openTab(page: Page, name: "Outline" | "Script" | "Validation") {
  await page.getByRole("tab", { name: new RegExp(`^${name}`) }).click();
}

test("draft workspace renders Vietnamese in the editor, full script and Markdown views", async ({ page }) => {
  await page.goto("/projects/hcm-demo");
  await page.getByRole("link", { name: "Edit Draft" }).first().click();
  await page.waitForURL(/\/draft$/);
  await expect(page.getByText("Editable", { exact: true })).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Breadcrumb" })).toContainText("Projects");
  await expect(page.getByRole("navigation", { name: "Outline sections" })).toBeVisible();
  await expect(page.getByLabel(/^Title/)).toHaveAttribute("lang", "vi");
  await axe(page);

  await openTab(page, "Script");
  await expect(page.getByLabel(/^Narration/)).toHaveAttribute("lang", "vi");
  await page.getByRole("button", { name: "Full script" }).click();
  const script = page.getByRole("article");
  await expect(script).toHaveAttribute("lang", "vi");
  await expect(script.getByRole("heading", { level: 3 }).first()).toContainText(/Câu hỏi đặt ra/);

  await openTab(page, "Validation");
  await expect(page.getByRole("heading", { name: "Validation (draft-check)" })).toBeVisible();
  await expect(page.getByText(/G1 approval, as reported by the engine:/)).toContainText("Not approved");

  await openTab(page, "Script");
  await page.getByRole("button", { name: "Markdown view" }).click();
  await expect(page.locator(".prose-draft h1")).toBeVisible();
  await expect(page.locator(".prose-draft script")).toHaveCount(0);
  await axe(page);
});

/** A change made outside the UI (editor or CLI). Re-serialising whitespace keeps the draft
 * valid, but changes the bytes the engine bound into the approval. */
function touchStoryboardOutsideUi() {
  appendFileSync(join(process.env.E2E_TMP!, "projects", "hcm-demo", "storyboard.draft.json"), "\n");
}

test("G1: validate and approve; a later change makes it stale; a changed draft is not approved blindly", async ({
  page,
}) => {
  await page.goto("/projects/hcm-demo/draft");
  await openTab(page, "Validation");
  const panel = page.getByRole("region", { name: "Editorial approval (G1)" });
  await expect(panel.getByText("G1 not approved")).toBeVisible();
  await expect(page.getByText("Passing checks is not approval")).toBeVisible();

  const approve = panel.getByRole("button", { name: "Approve Editorial Draft (G1)" });
  await approve.click();
  const reviewer = panel.getByLabel(/Reviewer name/);
  await expect(reviewer).toBeFocused();
  await expect(reviewer).toHaveAttribute("aria-invalid", "true");
  await reviewer.fill("Nguyễn Văn A");
  await panel.getByLabel(/Comment/).fill("Chấp nhận bản nháp");
  await approve.click();

  const dialog = page.getByRole("dialog", { name: "Approve this editorial draft (G1)?" });
  await expect(dialog).toContainText("does not verify historical claims, rights or release readiness");
  await expect(dialog).toContainText("will be recorded with the approval");
  await axe(page);
  await dialog.getByRole("button", { name: "Approve draft" }).click();

  await expect(panel.getByText(/Approved by Nguyễn Văn A/)).toBeVisible();
  await expect(panel.getByText("Comment: Chấp nhận bản nháp")).toBeVisible();
  await expect(approve).toHaveCount(0);
  // The state comes from the engine, so it survives a reload.
  await page.reload();
  await openTab(page, "Validation");
  await expect(panel.getByText("G1 approved")).toBeVisible();
  await page.goto("/projects/hcm-demo");
  await expect(page.getByRole("heading", { name: "Review the draft" })).toHaveCount(0);

  // A reviewed file changes outside the UI: the engine reports the approval as out of date.
  touchStoryboardOutsideUi();
  await page.goto("/projects/hcm-demo/draft");
  await openTab(page, "Validation");
  await expect(panel.getByText("G1 approval out of date")).toBeVisible();
  await expect(panel.getByText("G1 approved")).toHaveCount(0);
  await expect(panel.getByText(/Previously approved by Nguyễn Văn A/)).toBeVisible();
  await expect(panel).toContainText("storyboard.draft.json changed after it was approved");
  await axe(page);

  // It changes again after this page validated it: approval is refused, not applied blindly.
  touchStoryboardOutsideUi();
  await expect(panel.getByLabel(/Reviewer name/)).toHaveValue("Nguyễn Văn A"); // remembered
  await approve.click();
  await page.getByRole("dialog").getByRole("button", { name: "Approve draft" }).click();
  const alert = panel.getByRole("alert");
  await expect(alert).toContainText("The draft changed after you last validated it");
  await expect(panel.getByText("G1 approval out of date")).toBeVisible();
  await alert.getByRole("button", { name: /Load the latest draft/ }).click();
  await expect(approve).toBeEnabled();
  await approve.click();
  await page.getByRole("dialog").getByRole("button", { name: "Approve draft" }).click();
  await expect(panel.getByText("G1 approved")).toBeVisible();
});

test("edit outline and Vietnamese script, validate, approve; a later edit makes it stale; a conflicting save is refused", async ({
  page,
}) => {
  await page.goto("/projects/hcm-demo/draft");
  const save = page.getByRole("button", { name: "Save", exact: true });
  await expect(save).toBeDisabled();

  // Outline: title and the key points of the second section.
  const title = page.getByLabel(/^Title/);
  await title.fill("Hồ Chí Minh: hành trình (bản biên tập)");
  await expect(page.getByText("Unsaved changes")).toBeVisible();
  const outlineNav = page.getByRole("navigation", { name: "Outline sections" });
  await outlineNav.getByRole("button").nth(2).click();
  await page.getByLabel(/^Key points/).fill("Điểm thứ nhất\nĐiểm thứ hai");
  await expect(outlineNav.getByText("Edited")).toHaveCount(2);

  // Script: Vietnamese narration of the second section.
  await openTab(page, "Script");
  const scriptNav = page.getByRole("navigation", { name: "Script sections" });
  await scriptNav.getByRole("button").nth(1).click();
  const narration = "Năm 1911, người thanh niên Nguyễn Tất Thành rời bến Nhà Rồng.\n\nÔng đi qua nhiều nước.";
  await page.getByLabel(/^Narration/).fill(narration);

  // Approval is not offered while edits are unsaved.
  await openTab(page, "Validation");
  const panel = page.getByRole("region", { name: "Editorial approval (G1)" });
  // (The draft is still approved from the previous test, so the panel says the approval
  // covers the saved draft only; the approve button is never enabled while edits are unsaved.)
  await expect(panel).toContainText("You have unsaved edits");
  await expect(panel.getByRole("button", { name: "Approve Editorial Draft (G1)", disabled: false })).toHaveCount(0);
  await axe(page);

  await save.click();
  await expect(page.getByText(/Saved by the engine/)).toBeVisible();
  await expect(page.getByText("Unsaved changes")).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Validation (draft-check)" })).toBeVisible();
  await expect(panel.getByText("G1 approval out of date")).toBeVisible(); // edited after the earlier approval

  // The saved text is the engine's: it survives a reload and shows in the generated views.
  await page.reload();
  await expect(page.getByLabel(/^Title/)).toHaveValue("Hồ Chí Minh: hành trình (bản biên tập)");
  await openTab(page, "Script");
  await page.getByRole("button", { name: "Full script" }).click();
  await expect(page.getByRole("article")).toContainText("người thanh niên Nguyễn Tất Thành rời bến Nhà Rồng");

  // Approve the edited version.
  await openTab(page, "Validation");
  await panel.getByLabel(/Reviewer name/).fill("Trần Thị B");
  await panel.getByRole("button", { name: "Approve Editorial Draft (G1)" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Approve draft" }).click();
  await expect(panel.getByText("G1 approved")).toBeVisible();

  // A later edit makes the approval out of date.
  await openTab(page, "Outline");
  await page.getByLabel(/^Central question/).fill("Ông là người yêu nước hay người cộng sản?");
  await save.click();
  await expect(page.getByText(/Saved by the engine/)).toBeVisible();
  await openTab(page, "Validation");
  await expect(panel.getByText("G1 approval out of date")).toBeVisible();
  await expect(panel.getByText("G1 approved")).toHaveCount(0);

  // A change made outside the UI while editing: the save is refused, nothing is overwritten.
  await openTab(page, "Outline");
  await page.getByLabel(/^Title/).fill("Tiêu đề xung đột");
  touchStoryboardOutsideUi();
  await save.click();
  const dialog = page.getByRole("dialog", { name: "The draft changed since you loaded it" });
  await expect(dialog.getByLabel("Your unsaved edits")).toHaveValue(/Tiêu đề xung đột/);
  await settled(dialog); // not a half-faded frame (a flaky contrast result in CI)
  await axe(page);
  await dialog.getByRole("button", { name: "Keep editing" }).click();
  await expect(page.getByLabel(/^Title/)).toHaveValue("Tiêu đề xung đột");
  await save.click();
  await page.getByRole("dialog").getByRole("button", { name: /Reload latest/ }).click();
  await expect(page.getByLabel(/^Title/)).toHaveValue("Hồ Chí Minh: hành trình (bản biên tập)");
  await expect(page.getByText("Unsaved changes")).toHaveCount(0);
});

test("browser Back and Forward with unsaved edits: the edits are kept for the tab and restored", async ({ page }) => {
  await page.goto("/projects/hcm-demo");
  await page.getByRole("link", { name: "Edit Draft" }).first().click();
  const title = page.getByLabel(/^Title/);
  await expect(title).toBeEditable();
  const saved = await title.inputValue();
  await title.fill("Tiêu đề chưa lưu");
  await expect(page.getByText("Unsaved changes")).toBeVisible();

  // Back (history navigation: no beforeunload, no link click) and Forward again.
  await page.goBack();
  await expect(page).toHaveURL(/\/projects\/hcm-demo$/);
  await page.goForward();
  await expect(page.getByLabel(/^Title/)).toHaveValue("Tiêu đề chưa lưu");
  await expect(page.getByText("Your unsaved edits were restored.")).toBeVisible();
  await expect(page.getByText("Unsaved changes")).toBeVisible();

  // Back, then open the draft again from the workspace: still there.
  await page.goBack();
  await page.getByRole("link", { name: "Edit Draft" }).first().click();
  await expect(page.getByLabel(/^Title/)).toHaveValue("Tiêu đề chưa lưu");
  // Opening the page again refetches the draft; scan once that is over.
  await expect(page.getByRole("button", { name: "Validate Draft" })).toBeEnabled();
  await axe(page);

  // Nothing reached the engine: discarding returns to the saved draft, which a reload confirms.
  await page.getByRole("button", { name: "Discard" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Discard edits" }).click();
  await expect(page.getByLabel(/^Title/)).toHaveValue(saved);
  await page.reload();
  await expect(page.getByLabel(/^Title/)).toHaveValue(saved);
  await expect(page.getByText("Your unsaved edits were restored.")).toHaveCount(0);
});

test("browser storage refusing the backup: a visible warning, a copy option, and Back still keeps the edits", async ({
  page,
}) => {
  await page.addInitScript(() => {
    Storage.prototype.setItem = () => {
      throw new DOMException("The quota has been exceeded.", "QuotaExceededError");
    };
  });
  await page.goto("/projects/hcm-demo");
  await page.getByRole("link", { name: "Edit Draft" }).first().click();
  const title = page.getByLabel(/^Title/);
  await expect(title).toBeEditable();
  const saved = await title.inputValue();
  await title.fill("Không lưu được bản sao");
  const warning = page.getByRole("alert").filter({ hasText: "not keeping a backup of your unsaved edits" });
  await expect(warning).toBeVisible();
  await expect(warning.getByRole("button", { name: "Copy my edits" })).toBeVisible();
  await axe(page);

  await page.goBack();
  await expect(page).toHaveURL(/\/projects\/hcm-demo$/);
  await page.goForward();
  await expect(page.getByLabel(/^Title/)).toHaveValue("Không lưu được bản sao");
  await expect(warning).toBeVisible();

  await page.getByRole("button", { name: "Discard" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Discard edits" }).click();
  await expect(page.getByLabel(/^Title/)).toHaveValue(saved);
  await expect(warning).toHaveCount(0);
});

test("research: prepare claims, a confirmed search, a queued and a fetched URL, the snapshot reader", async ({
  page,
}) => {
  // Research needs a current G1: the editing tests left it out of date, so approve again.
  await page.goto("/projects/hcm-demo/draft");
  await openTab(page, "Validation");
  const panel = page.getByRole("region", { name: "Editorial approval (G1)" });
  const approve = panel.getByRole("button", { name: "Approve Editorial Draft (G1)" });
  if (await approve.count()) {
    await panel.getByLabel(/Reviewer name/).fill("Trần Thị B");
    await approve.click();
    await page.getByRole("dialog").getByRole("button", { name: "Approve draft" }).click();
    await expect(panel.getByText("G1 approved")).toBeVisible();
  }

  await page.goto("/projects/hcm-demo");
  await page.getByRole("link", { name: "Research" }).first().click();
  await expect(page.getByRole("heading", { level: 1, name: "Research" })).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Research" })).toHaveAttribute(
    "aria-current",
    "page",
  );
  await page.getByRole("button", { name: "Prepare claims" }).click();
  const claims = page.getByRole("tabpanel");
  await expect(claims.getByText(/tool suggestion \(not a verdict\)/).first()).toBeVisible({ timeout: 30_000 });
  await axe(page);

  // A search: nothing starts before the engine's preview and an explicit confirmation.
  await page.getByRole("tab", { name: "Sources" }).click();
  await page.getByRole("button", { name: /Search test sources/ }).click();
  const search = page.getByRole("dialog", { name: "Search for sources" });
  await expect(search.getByRole("button", { name: /Start search/ })).toBeDisabled();
  await search.getByRole("button", { name: /Check what would be contacted/ }).click();
  await expect(search.getByRole("list", { name: "Hosts that may be contacted" })).toContainText("fixture.invalid");
  await settled(search);
  await axe(page);
  await search.getByRole("checkbox", { name: /I confirm that these hosts/ }).check();
  await search.getByRole("button", { name: /Start search/ }).click();
  await expect(page.getByText(/Source collection finished|Succeeded/).first()).toBeVisible({ timeout: 30_000 });

  // A queued URL contacts nothing; a fetched one is confined to its host.
  await page.getByRole("button", { name: /Add URL/ }).click();
  let add = page.getByRole("dialog", { name: "Add a URL" });
  await add.getByLabel(/Page address/).fill("https://vi.wikipedia.org/wiki/Ba_Đình");
  await add.getByRole("button", { name: "Queue URL" }).click();
  await expect(page.getByText("https://vi.wikipedia.org/wiki/Ba_Đình")).toBeVisible({ timeout: 30_000 });
  await page.getByRole("button", { name: /Add URL/ }).click();
  add = page.getByRole("dialog", { name: "Add a URL" });
  await add.getByLabel(/Page address/).fill("https://archive.fixture.invalid/tuyen-ngon-1945");
  await add.getByRole("radio", { name: /Fetch it now/ }).check();
  await expect(add.getByRole("button", { name: "Fetch page" })).toBeDisabled();
  await add.getByRole("checkbox", { name: /archive\.fixture\.invalid may be contacted/ }).check();
  await add.getByRole("button", { name: "Fetch page" }).click();
  const read = page.getByRole("button", { name: /^Read / }).first();
  await expect(read).toBeVisible({ timeout: 30_000 });
  // The fetch job's end re-enables the source actions (fading in from 50% opacity): wait for
  // that final state, so the scan below never sees a half-faded button behind the dialog.
  await expect(page.getByRole("button", { name: /^Search / })).toBeEnabled({ timeout: 30_000 });
  await expect(page.getByRole("button", { name: /Import document/ })).toBeEnabled();
  await read.click();
  const text = page.getByLabel("Snapshot text");
  await expect(text).toContainText("1945");
  await expect(page.getByRole("dialog")).toContainText("Test data: can never support real research");
  await settled(page.getByRole("dialog"));
  await axe(page);
  await page.keyboard.press("Escape");

  await page.getByRole("tab", { name: "Validation" }).click();
  await expect(page.getByRole("heading", { name: "Validation (research-check)" })).toBeVisible();
});

test("research review: import a document, link evidence, decide, outdated and confirmed again, completeness, fixture text", async ({ page }) => {
  const doc =
    "Ngày 2 tháng 9 năm 1945, tại Quảng trường Ba Đình ở Hà Nội, Chủ tịch Hồ Chí Minh đọc bản Tuyên ngôn Độc lập, khai sinh nước Việt Nam Dân chủ Cộng hòa.";
  await page.goto("/projects/hcm-demo/research");
  await page.getByRole("tab", { name: "Sources" }).click();
  await page.getByRole("button", { name: /Import document/ }).click();
  const imp = page.getByRole("dialog", { name: "Import a document" });
  await imp.getByLabel(/^Title/).fill("Tuyên ngôn Độc lập (trích)");
  await imp.getByLabel(/^Language/).fill("vi");
  await imp.getByLabel(/^Citation/).fill("Hồ Chí Minh, Toàn tập, tập 4, NXB Chính trị quốc gia, 2011, tr. 1");
  await imp.getByLabel(/^Imported by/).fill("Trần Thị B");
  await imp.getByLabel(/^Text/).fill(doc);
  await settled(imp);
  await axe(page);
  await imp.getByRole("button", { name: /^Import document/ }).click();
  await expect(imp).toBeHidden();

  // Link a passage from the reader, after the dry run located it.
  await page.getByRole("button", { name: /Read Tuyên ngôn Độc lập \(trích\)/ }).click();
  const reader = page.getByRole("dialog", { name: "Tuyên ngôn Độc lập (trích)" });
  await expect(reader).toContainText("Imported document — not retrieved by the engine");
  await reader.getByRole("button", { name: /Link a passage to a claim/ }).click();
  const link = page.getByRole("dialog", { name: "Link to claim" });
  const claimSelect = link.getByLabel(/^Claim/);
  const claimId = await claimSelect.locator("option").nth(1).getAttribute("value");
  await claimSelect.selectOption(claimId!);
  await link.getByLabel(/Passage/).fill("Quảng trường Ba Đình");
  await link.getByLabel(/^Role/).selectOption("supports");
  await link.getByLabel(/Explanation/).fill("Văn bản nêu địa điểm của sự kiện.");
  await link.getByRole("button", { name: /Find the passage/ }).click();
  await expect(link).toContainText("found once");
  await settled(link);
  await axe(page);
  await link.getByRole("button", { name: /Link evidence/ }).click();
  await expect(link).toBeHidden();
  await page.keyboard.press("Escape");

  // A decision: no status is preselected.
  await page.getByRole("tab", { name: "Claims" }).click();
  const card = page.locator(`#claim-${claimId}`);
  await card.getByRole("button", { name: /Review this claim/ }).click();
  await expect(card.getByRole("region", { name: "Supports evidence" })).toContainText("Imported document — not retrieved by the engine");
  const decision = card.getByRole("region", { name: `Decision for ${claimId}` });
  await decision.getByRole("button", { name: /Record a decision/ }).click();
  await expect(decision.getByRole("radio", { checked: true })).toHaveCount(0);
  await decision.getByRole("radio", { name: /^Insufficient/ }).check();
  await decision.getByLabel(/^Reviewer/).fill("Trần Thị B");
  await decision.getByLabel(/^Rationale/).fill("Chỉ có một nguồn được nhập, chưa đủ để xác minh câu này.");
  await settled(decision); // the save button's enabling transition
  await axe(page);
  await decision.getByRole("button", { name: "Save decision" }).click();
  // Wait for the engine to record it: the form closes and the claim shows the decision.
  await expect(decision.getByRole("button", { name: "Save decision" })).toBeHidden({ timeout: 30_000 });
  await expect(decision.getByText("Rationale:")).toBeVisible();

  // Changing the claim makes the decision outdated; Confirm again records it anew.
  await card.getByRole("button", { name: "Edit claim" }).click();
  await card.getByRole("checkbox", { name: "Named subject" }).check();
  await card.getByRole("button", { name: "Save claim" }).click();
  await expect(card.getByRole("button", { name: "Save claim" })).toBeHidden({ timeout: 30_000 });
  await expect(card.getByText("Needs a new decision").first()).toBeVisible();
  await decision.getByRole("button", { name: /Confirm again/ }).click();
  await expect(decision.getByRole("radio", { name: /^Insufficient/ })).toBeChecked();
  await decision.getByRole("button", { name: "Save decision" }).click();
  await expect(decision.getByRole("button", { name: "Save decision" })).toBeHidden({ timeout: 30_000 });
  await expect(card.getByText("Needs a new decision")).toHaveCount(0);
  await decision.getByText("Decision history").click();
  await expect(decision.getByText(/#\d+ Replaced/).first()).toBeVisible();

  // Completeness.
  await page.getByRole("tab", { name: /^Validation/ }).click();
  const comp = page.getByRole("region", { name: "Completeness" });
  await comp.getByRole("button", { name: /Attest completeness/ }).click();
  await comp.getByLabel(/^Reviewer/).fill("Trần Thị B");
  await comp.getByLabel(/^Statement/).fill("Mọi câu có nội dung sự kiện đều đã có claim tương ứng.");
  await comp.getByRole("button", { name: "Attest" }).click();
  await expect(comp).toContainText("Attested by Trần Thị B", { timeout: 30_000 });
  await settled(comp);
  const toasts = page.getByRole("region", { name: /Notifications/ });
  await animationsDone(toasts);
  await axe(page);

  // Mark claims as editorial in one edit: every claim the engine would accept as editorial.
  await page.getByRole("tab", { name: "Claims" }).click();
  await page.getByRole("button", { name: "Mark claims as editorial…" }).click();
  const bulk = page.getByRole("dialog", { name: "Mark claims as editorial" });
  await bulk.getByRole("button", { name: /^Select all \(\d+\)$/ }).click();
  await expect(bulk.getByText(/^[1-9]\d* selected$/)).toBeVisible();
  await bulk.getByLabel(/^Reviewer/).fill("Trần Thị B");
  await bulk.getByLabel(/^Rationale/).fill("Những đoạn này chỉ dẫn dắt câu chuyện, không nêu sự kiện nào cần kiểm chứng.");
  await bulk.getByRole("button", { name: "Review and record…" }).click();
  await expect(bulk.getByRole("alert")).toContainText("as editorial?");
  await settled(bulk);
  await axe(page);
  await bulk.getByRole("button", { name: /^Record \d+ as editorial$/ }).click();
  await expect(bulk).toBeHidden({ timeout: 30_000 });
  await expect(page.getByText("Status: Editorial (not a factual claim)").first()).toBeVisible();

  // The draft page lists the narration that is still fixture text.
  await page.goto("/projects/hcm-demo/draft");
  await openTab(page, "Validation");
  const fixture = page.getByRole("region", { name: "Fixture text" });
  await expect(fixture).toContainText("fixture_narration");
  await expect(fixture.getByText("Fixture text").first()).toBeVisible();
  await axe(page);
});

// The G2 journey shared with the backend's real-engine test: human-written narration whose
// every claim is supported by a public-domain document (backend/tests/fixtures/research).
const RESEARCH_FIXTURES = join(__dirname, "../../backend/tests/fixtures/research");
type Journey = {
  project: { slug: string; idea: string; language: string; duration_seconds: number };
  narration: Record<string, string>;
  reviewer: string;
  approver: string;
  attestation: string;
  documents: Record<"vi" | "en", Record<string, string>>;
  evidence: { claim_prefix: string; quote: string; explanation: string }[];
  quotation: Record<string, string> & { claim_prefixes: string[] };
  rationale: string;
  completeness: string;
};
const G2: Journey = JSON.parse(readFileSync(join(RESEARCH_FIXTURES, "g2-journey.json"), "utf-8"));

/** The API as the page calls it (same origin, CSRF token), for preparing state quickly. */
async function backend(page: Page) {
  await page.goto("/");
  const token = (await (await page.request.get("/api/v1/session")).json()).csrf_token as string;
  const origin = new URL(page.url()).origin;
  const call = async (method: "GET" | "POST", path: string, data?: unknown) => {
    const r = await page.request.fetch(`/api/v1${path}`, {
      method,
      data,
      headers: method === "POST" ? { "X-CSRF-Token": token, Origin: origin } : {},
    });
    expect(r.ok(), `${method} ${path}: ${await r.text()}`).toBe(true);
    return r.json();
  };
  const job = async (path: string, data: unknown) => {
    const { job_id } = await call("POST", path, data);
    await expect.poll(async () => (await call("GET", `/jobs/${job_id}`)).status, { timeout: 90_000 }).toBe("succeeded");
  };
  const form = async (path: string, multipart: Record<string, string | { name: string; mimeType: string; buffer: Buffer }>) => {
    const r = await page.request.fetch(`/api/v1${path}`, { method: "POST", multipart, headers: { "X-CSRF-Token": token, Origin: origin } });
    expect(r.ok(), `POST ${path}: ${await r.text()}`).toBe(true);
    return r.json();
  };
  return { get: (path: string) => call("GET", path), post: (path: string, data: unknown) => call("POST", path, data), job, form };
}

test("G2: validate, approve the validated revision, apply, approve G1 again, export", async ({ page }) => {
  test.setTimeout(240_000);
  const api = await backend(page);
  const p = `/projects/${G2.project.slug}`;
  const rev = async () => (await api.get(`${p}/research`)).revision as string;
  const g1 = async () => {
    const { review_token } = await api.get(`${p}/draft`);
    await api.post(`${p}/draft/approve`, { reviewer: G2.approver, confirm: true, review_token });
  };

  // Prepared through the API (the UI-B journeys cover these screens): a rewritten, attested
  // narration, G1, the claim inventory, both documents, evidence, decisions, completeness.
  await api.post("/projects", G2.project);
  await api.job(`${p}/draft-jobs`, { provider: "fixture" });
  const editable = await api.get(`${p}/draft/editable`);
  await api.post(`${p}/draft/edit`, {
    expected_revision: editable.editing.revision,
    script: { sections: Object.entries(G2.narration).map(([outline_section_id, narration]) => ({ outline_section_id, narration })) },
  });
  const nar = await api.get(`${p}/draft/narration`);
  await api.post(`${p}/draft/narration/attest`, {
    expected_revision: nar.revision,
    reviewer: G2.reviewer,
    statement: G2.attestation,
    segment_ids: nar.lineage.segments.map((x: { segment_id: string }) => x.segment_id),
  });
  await g1();
  await api.job(`${p}/research/plan`, { expected_revision: await rev() });
  const snap: Record<string, string> = {};
  for (const [k, d] of Object.entries(G2.documents)) {
    const meta = Object.fromEntries(Object.entries(d).filter(([f]) => f !== "file" && f !== "primary_statement"));
    const text = readFileSync(join(RESEARCH_FIXTURES, d.file), "utf-8");
    const out = await api.post(`${p}/research/documents`, { expected_revision: await rev(), imported_by: G2.reviewer, text, ...meta });
    snap[k] = out.result.snapshot_id;
  }
  const claims: { id: string; assertion: string }[] = (await api.get(`${p}/research`)).report.claims;
  const ids = (prefix: string) => claims.filter((c) => c.assertion.startsWith(prefix)).map((c) => c.id);
  const q = G2.quotation;
  const ops: Record<string, unknown>[] = G2.evidence.flatMap((e) =>
    ids(e.claim_prefix).map((claim_id) => ({
      op: "evidence.add", claim_id, snapshot_id: snap.vi, quote: e.quote, role: "supports", explanation: e.explanation, source_type: "primary",
    })),
  );
  for (const claim_id of q.claim_prefixes.flatMap(ids)) {
    ops.push(
      { op: "evidence.add", claim_id, snapshot_id: snap.en, quote: q.original, role: "supports", source_type: "primary", explanation: q.original_explanation },
      {
        op: "evidence.add", claim_id, snapshot_id: snap.vi, quote: q.translated, role: "supports", source_type: "primary", is_translation: true,
        original_language: "en", explanation: q.translated_explanation,
        translation_of: { snapshot_id: snap.en, quote: q.original_quote, language: "en", speaker: q.speaker, equivalence_note: q.equivalence_note },
      },
    );
  }
  for (const [k, d] of Object.entries(G2.documents)) {
    ops.push({ op: "documents.attest_primary", snapshot_id: snap[k], reviewer: G2.reviewer, statement: d.primary_statement });
  }
  await api.post(`${p}/research/edit`, { expected_revision: await rev(), operations: ops });
  await api.post(`${p}/research/edit`, {
    expected_revision: await rev(),
    operations: [
      ...claims.map((c) => ({ op: "reviews.set", claim_id: c.id, status: "verified", reviewer: G2.reviewer, rationale: G2.rationale })),
      { op: "completeness.set", reviewer: G2.reviewer, statement: G2.completeness },
    ],
  });

  // In the browser: validate, then approve exactly what was validated.
  await page.goto(`${p}/research`);
  await page.getByRole("tab", { name: /^Validation/ }).click();
  const g2 = page.getByRole("region", { name: /Research approval \(G2\)/ });
  await expect(g2).toContainText("G2 not approved");
  const approve = g2.getByRole("button", { name: /Approve research \(G2\)/ });
  await expect(approve).toBeDisabled();
  await g2.getByRole("button", { name: "Validate research" }).click();
  await expect(g2).toContainText("the engine reports the research is approvable", { timeout: 30_000 });
  await axe(page);
  await approve.click();
  const dialog = page.getByRole("dialog", { name: "Approve the research (G2)?" });
  await expect(dialog).toContainText("not permission to publish");
  await dialog.getByLabel(/^Reviewer/).fill(G2.approver);
  await dialog.getByLabel(/I reviewed every claim/).check();
  await settled(dialog);
  await axe(page);
  await dialog.getByRole("button", { name: "Approve research" }).click();
  await expect(dialog).toBeHidden({ timeout: 30_000 });
  await expect(g2).toContainText("Claim IDs not applied yet");
  await expect(g2).toContainText("Approved, claim IDs not applied yet");

  // Apply warns about G1 first, then leads to the G1 re-approval.
  await g2.getByRole("button", { name: /Apply claim IDs to scenes/ }).click();
  const applyDialog = page.getByRole("dialog", { name: "Apply claim IDs to the scenes?" });
  await expect(applyDialog).toContainText("(G1) then goes out of date");
  await settled(applyDialog);
  await axe(page);
  await applyDialog.getByRole("button", { name: "Apply claim IDs" }).click();
  await expect(applyDialog).toBeHidden({ timeout: 30_000 });
  await expect(g2).toContainText("Out of date after apply: approve the draft again");
  await g2.getByRole("link", { name: "Approve the draft again" }).click();
  await openTab(page, "Validation");
  const g1Panel = page.getByRole("region", { name: "Editorial approval (G1)" });
  await g1Panel.getByLabel(/Reviewer name/).fill(G2.approver);
  await g1Panel.getByRole("button", { name: "Approve Editorial Draft (G1)" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Approve draft" }).click();
  await expect(g1Panel.getByText("G1 approved")).toBeVisible({ timeout: 30_000 });

  // Export after apply: the engine's written files, as relative paths.
  await page.goto(`${p}/research`);
  await page.getByRole("tab", { name: /^Validation/ }).click();
  await expect(g2.getByText("G1 is out of date after apply")).toHaveCount(0);
  await g2.getByRole("button", { name: "Export research records" }).click();
  await expect(g2.getByText("output/sources.md")).toBeVisible({ timeout: 30_000 });
  const toasts = page.getByRole("region", { name: /Notifications/ });
  await animationsDone(toasts);
  await axe(page);
});

/** A valid solid-colour RGB PNG (the engine needs at least 480x270 for an import). */
function png(width: number, height: number, rgb: [number, number, number]): Buffer {
  const chunk = (kind: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(kind, "latin1"), data]);
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([len, body, crc]);
  };
  const row = Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: width }, () => rgb).flat())]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(Buffer.concat(Array.from({ length: height }, () => row)))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

test("research waiver (engine D-133): waive with a reason and the engine's statement, then revoke", async ({ page }) => {
  test.setTimeout(180_000);
  const api = await backend(page);
  const slug = "research-waiver";
  const p = `/projects/${slug}`;
  await api.post("/projects", { ...G2.project, slug });
  await api.job(`${p}/draft-jobs`, { provider: "fixture" });
  const { review_token } = await api.get(`${p}/draft`);
  await api.post(`${p}/draft/approve`, { reviewer: G2.approver, confirm: true, review_token });

  await page.goto(`/projects/${slug}/research`);
  const panel = page.getByRole("region", { name: "Publish without verified research" });
  await panel.getByRole("button", { name: /Waive research…/ }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("heading", { name: "Publish without verified research?" })).toBeVisible();
  await dialog.getByLabel(/Reviewer/).fill(G2.approver);
  await dialog.getByLabel(/Why this video/).fill("A personal travel diary video: the narration is my own recollection, not history.");
  const submit = dialog.getByRole("button", { name: "Waive research" });
  await expect(submit).toBeDisabled(); // the statement is not agreed yet
  await dialog.getByRole("checkbox").check();
  await settled(dialog);
  await axe(page);
  await submit.click();
  await expect(dialog).toBeHidden();
  await expect(panel.getByText("Waived: G2 passed without verified research")).toBeVisible();
  await expect(panel.getByText(/my own recollection/)).toBeVisible();
  await expect(page.getByText(/Preparing claims changes the research/)).toBeVisible();
  expect((await api.get(`${p}/research`)).gates.g2).toBe("waived");

  await panel.getByRole("button", { name: /Revoke the waiver…/ }).click();
  await dialog.getByLabel(/Reviewer/).fill(G2.reviewer);
  await dialog.getByRole("button", { name: "Revoke the waiver" }).click();
  await expect(dialog).toBeHidden();
  await expect(panel.getByText("Waiver revoked")).toBeVisible();
  await expect(panel.getByRole("button", { name: /Waive research again…/ })).toBeVisible();
  expect((await api.get(`${p}/research`)).gates.g2).not.toBe("waived");
});

test("visuals: plan, a search bound to the engine preview, the gallery, an import", async ({ page }) => {
  test.setTimeout(240_000);
  const api = await backend(page);
  const slug = "visuals-demo";
  const p = `/projects/${slug}`;
  await api.post("/projects", { slug, idea: "Bến cảng Sài Gòn đầu thế kỷ 20", language: "vi", duration_seconds: 180 });
  await api.job(`${p}/draft-jobs`, { provider: "fixture" });
  const { review_token } = await api.get(`${p}/draft`);
  await api.post(`${p}/draft/approve`, { reviewer: "Nguyễn Văn A", confirm: true, review_token });

  // The project page and the sidebar lead to the visuals workspace.
  await page.goto(p);
  await page.getByRole("link", { name: "Visuals" }).first().click();
  await page.waitForURL(/\/visuals$/);
  await expect(page.getByRole("heading", { level: 1, name: "Visuals" })).toBeVisible();
  await expect(page.getByText("G1 approved")).toBeVisible();
  await expect(page.getByText("No visual plan yet")).toBeVisible();
  await axe(page);

  await page.getByRole("button", { name: /Plan visuals/ }).click();
  await expect(page.getByText("Visual plan written").first()).toBeVisible({ timeout: 60_000 });
  const search = page.getByRole("button", { name: /^Search test images/ });
  await expect(search).toBeEnabled({ timeout: 30_000 });
  await expect(page.getByText("No images yet").first()).toBeVisible();
  await axe(page);

  // Nothing is contacted before the exact preview is confirmed.
  await search.click();
  const dialog = page.getByRole("dialog", { name: "Search for images" });
  const start = dialog.getByRole("button", { name: /Start search/ });
  await expect(start).toBeDisabled();
  await dialog.getByRole("button", { name: /Check what would be searched/ }).click();
  const hosts = dialog.getByRole("list", { name: "Hosts that may be contacted" });
  await expect(hosts.getByRole("listitem")).toHaveText(["commons.fixture.invalid", "upload.fixture.invalid"]);
  await dialog.getByRole("checkbox", { name: /I confirm this search/ }).check();
  await settled(dialog);
  await axe(page);
  await start.click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText("Image search finished").first()).toBeVisible({ timeout: 90_000 });

  // The gallery shows the engine's stored images, served by hash, with their labels.
  const scene1 = page.getByRole("list", { name: "Candidates for scene-001" });
  const first = scene1.getByRole("img").first();
  await expect(first).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => first.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth > 0)).toBe(true);
  expect(await first.getAttribute("src")).toMatch(/\/visuals\/candidates\/[^/]+\/image\?sha256=[0-9a-f]{64}$/);
  await expect(scene1.getByText("Test image: never publishable").first()).toBeVisible();
  await axe(page);
  await scene1.getByRole("button", { name: /View larger/ }).first().click();
  const large = page.getByRole("dialog").filter({ hasText: "verified against its recorded hash" });
  await settled(large);
  await axe(page);
  await page.keyboard.press("Escape");
  await expect(large).toBeHidden();

  // Import an image the reviewer owns: a manual_review candidate, never cleared automatically.
  await page.getByRole("button", { name: "Import an image for scene-001…" }).click();
  const imp = page.getByRole("dialog", { name: "Import an image" });
  await imp.getByLabel(/Image file/).setInputFiles({ name: "ben-cang.png", mimeType: "image/png", buffer: png(640, 360, [30, 90, 160]) });
  await imp.getByLabel(/Provenance/).fill("Ảnh tôi tự chụp năm 2024, dùng cho dự án này.");
  await imp.getByLabel("Creator").fill("Nguyễn Văn A");
  await settled(imp);
  await axe(page);
  await imp.getByRole("button", { name: /Import image/ }).click();
  await expect(imp).toBeHidden({ timeout: 30_000 });
  const imported = scene1.getByRole("listitem").filter({ hasText: "Imported by you" });
  await expect(imported).toBeVisible();
  await expect(imported.getByText("Needs a human rights review")).toBeVisible();
  await expect.poll(() => imported.getByRole("img").evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth > 0)).toBe(true);

  // Edit details: the engine imports its stored original again; the same candidate gets the new details.
  await imported.getByRole("button", { name: /Edit details…/ }).click();
  const det = page.getByRole("dialog", { name: "Edit image details" });
  await expect(det.getByLabel("Creator")).toHaveValue("Nguyễn Văn A");
  await expect(det.getByLabel("Title")).toHaveValue(/ben-cang/);
  await det.getByLabel(/Provenance/).fill("Ảnh tôi tự chụp năm 2024, dùng cho dự án này.");
  await det.getByLabel("Licence name").fill("CC BY 4.0");
  await det.getByLabel("Source URL").fill("https://project.example/ben-cang");
  await settled(det);
  await axe(page);
  await det.getByRole("button", { name: /Save details/ }).click();
  await expect(det).toBeHidden({ timeout: 30_000 });
  await expect(imported).toHaveCount(1);
  await expect(imported.getByText("CC BY 4.0", { exact: true })).toBeVisible();
  await expect(imported.getByText("Needs a human rights review")).toBeVisible();
  await expect.poll(() => imported.getByRole("img").evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth > 0)).toBe(true);

  // Remove: a second, unused import leaves the gallery and its files are deleted (engine D-130,
  // D-131); the first one stays.
  await page.getByRole("button", { name: "Import an image for scene-001…" }).click();
  const imp2 = page.getByRole("dialog", { name: "Import an image" });
  await imp2.getByLabel(/Image file/).setInputFiles({ name: "nham-file.png", mimeType: "image/png", buffer: png(640, 360, [160, 40, 90]) });
  await imp2.getByLabel(/Provenance/).fill("Ảnh nhập nhầm, sẽ xoá khỏi danh sách.");
  await imp2.getByRole("button", { name: /Import image/ }).click();
  await expect(imp2).toBeHidden({ timeout: 30_000 });
  const extra = scene1.getByRole("listitem").filter({ hasText: "nham-file" });
  await expect(extra).toBeVisible();
  await extra.getByRole("button", { name: /Remove…/ }).click();
  const rm = page.getByRole("dialog", { name: "Remove an imported image" });
  await expect(rm.getByText(/deletes its image files unless/)).toBeVisible();
  await settled(rm);
  await axe(page);
  await rm.getByRole("button", { name: /Remove image/ }).click();
  await expect(rm).toBeHidden({ timeout: 30_000 });
  await expect(extra).toHaveCount(0);
  await expect(imported).toHaveCount(1);

  // Bulk: the import is listed, selectable once its image is shown; nothing is recorded on Cancel.
  await page.getByRole("button", { name: "Clear image rights…" }).click();
  const bulk = page.getByRole("dialog", { name: "Clear image rights" });
  const bulkBox = bulk.getByRole("checkbox", { name: /ben-cang/ });
  await expect(bulkBox).toBeEnabled({ timeout: 30_000 }); // its image has been shown
  await bulkBox.check();
  await expect(bulk.getByText("1 selected", { exact: true })).toBeVisible();
  await bulk.getByLabel(/^Reviewer/).fill("Nguyễn Văn A");
  await bulk.getByLabel(/^Basis/).selectOption("own_work");
  await bulk.getByLabel(/^Justification/).fill("Tôi tự chụp ảnh này năm 2024 cho chính dự án này.");
  await bulk.getByRole("radio", { name: /One document or link for all/ }).check();
  await bulk.getByLabel(/^Evidence/).fill("https://project.example/ben-cang");
  await bulk.getByRole("checkbox", { name: /I make this statement/ }).check();
  await expect(bulk.getByRole("button", { name: "Review and record…" })).toBeEnabled();
  await settled(bulk);
  await axe(page);
  // D-132: waiving the evidence (its licence URL is missing) swaps in the engine's stronger
  // statement, to be confirmed again, and asks for a reason instead of evidence.
  await bulk.getByRole("radio", { name: /Waive the evidence/ }).check();
  await expect(bulk.getByRole("checkbox", { name: /I make this statement/ })).not.toBeChecked();
  await expect(bulk.getByText(/although its licence details or documentary evidence are incomplete/)).toBeVisible();
  await expect(bulk.getByLabel(/^Evidence/)).toHaveCount(0);
  await expect(bulkBox).toBeChecked();
  await bulk.getByLabel(/^Why the evidence is incomplete/).fill("Giấy phép gốc đã thất lạc, nhưng chính tôi đã chụp ảnh này.");
  await bulk.getByRole("checkbox", { name: /I make this statement/ }).check();
  await expect(bulk.getByRole("button", { name: "Review and record…" })).toBeEnabled();
  await axe(page);
  await bulk.getByRole("button", { name: "Cancel" }).click();
  await expect(bulk).toBeHidden();

  // UI-B: clear the import's rights in a dialog bound to its bytes, with the exact statement.
  await imported.getByRole("button", { name: /Clear rights…/ }).click();
  const clr = page.getByRole("dialog", { name: "Record a rights clearance" });
  await expect(clr.getByRole("img", { name: /the image being cleared/ })).toBeVisible();
  await expect(clr.getByRole("checkbox", { name: /I make this statement/ })).not.toBeChecked();
  await clr.getByLabel(/^Reviewer/).fill("Nguyễn Văn A");
  await clr.getByLabel(/^Basis/).selectOption("own_work");
  await clr.getByLabel(/^Justification/).fill("Tôi tự chụp ảnh này năm 2024 cho chính dự án này.");
  await clr.getByLabel(/^Evidence/).fill("https://project.example/ben-cang");
  await clr.getByRole("checkbox", { name: /I make this statement/ }).check();
  await settled(clr);
  await axe(page);
  await clr.getByRole("button", { name: /Record clearance/ }).click();
  await expect(clr).toBeHidden({ timeout: 30_000 });
  await expect(imported.getByText(/Set by Nguyễn Văn A/)).toBeVisible();

  // Select it for scene-001 and save the shot list.
  const card1 = page.locator("#scene-scene-001");
  await imported.getByRole("button", { name: /Use as a shot/ }).click();
  await expect(imported.getByRole("button", { name: /Shot 1 \(remove\)/ })).toHaveAttribute("aria-pressed", "true");
  await axe(page);
  await card1.getByRole("button", { name: /Save selection/ }).click();
  await expect(card1.getByText("Selected, not applied")).toBeVisible({ timeout: 30_000 });

  // Validate, then apply the validated revision; G1 goes out of date.
  await page.getByRole("tab", { name: "Validate and apply" }).click();
  await page.getByRole("button", { name: /Validate visuals/ }).click();
  const applyBtn = page.getByRole("button", { name: /Apply selection…/ });
  await expect(applyBtn).toBeEnabled({ timeout: 30_000 });
  await axe(page);
  await applyBtn.click();
  const ap = page.getByRole("dialog", { name: "Apply the selection to the draft" });
  await expect(ap.getByText(/editorial approval \(G1\) goes out of date/)).toBeVisible();
  await ap.getByLabel(/^Reviewer/).fill("Nguyễn Văn A");
  await settled(ap);
  await axe(page);
  await ap.getByRole("button", { name: /^Apply selection$/ }).click();
  await expect(ap).toBeHidden({ timeout: 60_000 });
  await expect(page.getByText(/Apply: Published/)).toBeVisible();
  await expect(page.getByRole("link", { name: "Re-approve the draft (G1)" }).first()).toHaveAttribute("href", `${p}/draft`);
  await expect(page.getByText("G1 out of date after apply: approve the draft again")).toBeVisible();
  await axe(page);
  await page.getByRole("tab", { name: "Scenes and candidates" }).click();
  await expect(card1.getByText("Applied and current")).toBeVisible();

  await page.getByRole("tab", { name: "Applied images" }).click();
  const appliedImg = page.locator("img[src*='/visuals/assets/']").first();
  await expect(appliedImg).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => appliedImg.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth > 0)).toBe(true);
  await axe(page);
  await page.getByRole("tab", { name: "Engine report" }).click();
  await expect(page.getByText(/every fact on this page comes from this one engine read/)).toBeVisible();
  await axe(page);
});

test("text slides (engine D-140): write with the fixture, edit, save for the whole scene", async ({ page }) => {
  test.setTimeout(180_000);
  const slug = "slides-demo";
  const p = `/projects/${slug}`;
  const api = await backend(page);
  await api.post("/projects", { slug, idea: "Bến cảng Sài Gòn đầu thế kỷ 20", language: "vi", duration_seconds: 120 });
  await api.job(`${p}/draft-jobs`, { provider: "fixture" });
  const { review_token } = await api.get(`${p}/draft`);
  await api.post(`${p}/draft/approve`, { reviewer: "Nguyễn Văn A", confirm: true, review_token });
  await api.job(`${p}/visuals/plan`, { expected_revision: (await api.get(`${p}/visuals`)).revision });

  await page.goto(`${p}/visuals`);
  const slide = page.locator("section").filter({ has: page.getByRole("heading", { level: 4, name: "Slide" }) }).first();
  await expect(slide).toBeVisible({ timeout: 30_000 });
  await slide.getByLabel(/Offline fixture/).check();
  await slide.getByRole("button", { name: /Write with the model/ }).click();
  await expect(page.getByText("Slide drafted: review or edit its text").first()).toBeVisible({ timeout: 60_000 });
  await expect(slide.getByText(/Test text from the offline fixture: never publishable/)).toBeVisible({ timeout: 30_000 });
  const preview = slide.getByRole("img", { name: /^Slide for scene-001/ });
  await expect.poll(() => preview.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth > 0)).toBe(true);

  await slide.getByRole("textbox", { name: "Heading" }).fill("Bến cảng năm 1911");
  await slide.getByRole("textbox", { name: "Bullet 1" }).fill("Tàu Amiral Latouche-Tréville");
  await slide.getByLabel("Whole scene (the only image)").check();
  await slide.getByLabel("Your name").fill("Nguyễn Văn A");
  await slide.getByRole("button", { name: /Save the slide/ }).click();
  await expect(slide.getByText("Your text (Nguyễn Văn A)")).toBeVisible({ timeout: 30_000 });
  await expect(slide.getByText("In the saved shots: whole scene (the only image)")).toBeVisible();
  await expect(slide.getByLabel("Heading")).toHaveValue("Bến cảng năm 1911");
  await axe(page);
});

test("import your own text (engine D-141): a new project from a script, live logs, the draft; a link refused at its line", async ({
  page,
}) => {
  test.setTimeout(180_000);
  await page.goto("/projects/new");
  await page.getByLabel("My own text").check();
  await page.getByLabel("Title").fill("Bến cảng Sài Gòn");
  await page.getByLabel(/Thesis or question/).fill("Bến cảng đã thay đổi thành phố như thế nào?");
  await expect(page.getByLabel(/Documentary topic/)).toHaveValue("Bến cảng đã thay đổi thành phố như thế nào?");
  const headings = page.getByLabel("Heading");
  const narrations = page.getByLabel("Narration");
  await headings.nth(0).fill("Mở đầu");
  await narrations.nth(0).fill("Năm 1911, bến cảng Sài Gòn đã rất nhộn nhịp.\n\nTàu thuyền từ khắp nơi cập bến mỗi ngày.");
  await headings.nth(1).fill("Kết luận");
  await narrations.nth(1).fill("Bến cảng đã định hình thành phố trong nhiều thập kỷ.");
  await page.getByLabel(/Offline fixture/).check();
  await page.getByLabel(/Project slug/).fill("import-demo");
  await axe(page);
  await page.getByRole("button", { name: "Create Project and Import" }).click();

  await page.waitForURL(/\/projects\/import-demo\?job=/);
  const log = page.getByRole("log");
  await expect(log).toContainText("draft published", { timeout: 60_000 });
  await expect(log).toContainText("succeeded (exit 0)");

  await page.goto("/projects/import-demo/draft");
  await openTab(page, "Script");
  await expect(page.getByText(/Năm 1911, bến cảng Sài Gòn đã rất nhộn nhịp\./).first()).toBeVisible();

  await page.getByRole("button", { name: "Import text…" }).click();
  const dialog = page.getByRole("dialog", { name: "Import your own text" });
  await dialog.getByRole("tab", { name: "Upload .md" }).click();
  await dialog.getByLabel("Markdown file").setInputFiles({
    name: "co-lien-ket.md",
    mimeType: "text/markdown",
    buffer: Buffer.from("# Tiêu đề\n\n## Mở đầu\nXem [nguồn](https://example.com) ở đây.\n\n## Kết luận\nHết.\n"),
  });
  await dialog.getByRole("button", { name: "Preview" }).click();
  const alert = dialog.getByRole("alert");
  await expect(alert).toContainText("Line 4:", { timeout: 30_000 });
  await axe(page);

  // Notes over the imported script: confirmed, the model writes the draft from them
  // (draft --from-stage outline --replace-edits; owner decision 2026-12-31).
  await dialog.getByLabel(/Notes for the model/).check();
  await dialog.getByRole("tab", { name: "Write" }).click();
  await dialog.getByLabel("Your notes").fill("Ghi chú: bến cảng Sài Gòn năm 1911, nguồn: lưu trữ thành phố.");
  await dialog.getByLabel(/Offline fixture/).check();
  await dialog.getByRole("button", { name: "Import notes" }).click();
  const confirm = page.getByRole("dialog", { name: "Replace your script with a draft from your notes?" });
  await expect(confirm).toContainText("Files replaced:");
  await expect(confirm).toContainText("script.json");
  await axe(page);
  await confirm.getByRole("button", { name: "Replace and draft" }).click();
  await page.waitForURL(/\/projects\/import-demo\?job=/);
  await expect(page.getByRole("log")).toContainText("succeeded (exit 0)", { timeout: 60_000 });
  await page.goto("/projects/import-demo/draft");
  await expect(page.getByRole("button", { name: /Write the draft from notes/ })).toBeVisible();
});

test("unknown project and missing draft states", async ({ page }) => {
  await page.goto("/projects/does-not-exist");
  await expect(page.getByText("Project not found")).toBeVisible();
  await page.goto("/projects/new");
  await page.getByLabel(/Documentary topic/).fill("An empty project for states");
  await page.getByLabel(/Project slug/).fill("empty-one");
  await page.getByRole("button", { name: "Create Project" }).click();
  await page.waitForURL(/empty-one$/);
  await page.goto("/projects/empty-one/draft");
  await expect(page.getByText("No draft yet")).toBeVisible();
  await expect(page.getByRole("link", { name: "Back to Project" }).first()).toBeVisible();
});

test("edit the brief (engine D-136): saved by the engine, the draft flagged until it is generated again", async ({ page }) => {
  await page.goto("/projects/new");
  await page.getByLabel(/Documentary topic/).fill("A brief to edit after drafting");
  await page.getByLabel(/Project slug/).fill("brief-edit");
  await page.getByRole("button", { name: "Create Project" }).click();
  await page.waitForURL(/brief-edit$/);
  const api = await backend(page);
  await api.job("/projects/brief-edit/draft-jobs", { provider: "fixture", from_stage: "outline" });

  await page.goto("/projects/brief-edit");
  await page.getByRole("button", { name: "Edit brief…" }).click();
  const dialog = page.getByRole("dialog", { name: "Edit the brief" });
  const topic = dialog.getByLabel("Documentary topic / idea");
  await expect(topic).toHaveValue("A brief to edit after drafting");
  await topic.fill("A sharper brief, written after the first draft");
  await dialog.getByLabel("Editorial guidance").fill("Name every source on screen.");
  await axe(page);
  await dialog.getByRole("button", { name: "Save brief" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText(/Brief saved \(topic, guidance\)/)).toBeVisible();
  const brief = await api.get("/projects/brief-edit/brief");
  expect(brief.brief.idea).toBe("A sharper brief, written after the first draft");
  expect(brief.brief.guidance).toBe("Name every source on screen.");

  // Whether the draft predates the brief is the engine's to say (null: it does not report it).
  const notice = page.getByText(/The brief changed after this draft was written/);
  if (brief.input_changed_since_draft === null) return;
  await expect(notice).toBeVisible();
  await api.job("/projects/brief-edit/draft-jobs", { provider: "fixture", from_stage: "outline" });
  await page.reload();
  await expect(page.getByRole("heading", { name: "Production stages" })).toBeVisible();
  await expect(notice).toBeHidden();
});

test("archive is read-only until unarchived; delete moves the folder to the Trash (engine D-135)", async ({ page }) => {
  await page.goto("/projects/new");
  await page.getByLabel(/Documentary topic/).fill("A project to archive and delete");
  await page.getByLabel(/Project slug/).fill("archive-me");
  await page.getByRole("button", { name: "Create Project" }).click();
  await page.waitForURL(/archive-me$/);

  await page.getByRole("button", { name: "Archive" }).click();
  const confirm = page.getByRole("dialog", { name: "Archive archive-me?" });
  await expect(confirm).toContainText("read-only");
  await confirm.getByRole("button", { name: "Archive" }).click();
  const banner = page.getByRole("status").filter({ hasText: "This project is archived." });
  await expect(banner).toBeVisible();
  await expect(page.getByRole("heading", { name: "Unarchive to continue" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Archived: read-only" })).toBeDisabled();
  // The banner is on every page of the project, and the backend refuses any action.
  await page.goto("/projects/archive-me/draft");
  await expect(banner).toBeVisible();
  const api = await backend(page);
  const token = (await api.get("/session")).csrf_token as string;
  const refused = await page.request.post("/api/v1/projects/archive-me/draft-jobs", {
    data: { provider: "fixture", from_stage: "outline" },
    headers: { "X-CSRF-Token": token, Origin: new URL(page.url()).origin },
  });
  expect(refused.status()).toBe(409);
  expect((await refused.json()).error.code).toBe("project_archived");

  // Hidden from the active list, shown under Archived.
  await page.goto("/projects");
  await expect(page.getByRole("link", { name: "A project to archive and delete" })).toBeHidden();
  await page.getByRole("button", { name: /^Archived \(\d+\)$/ }).click();
  await page.getByRole("link", { name: "A project to archive and delete" }).click();
  await page.waitForURL(/archive-me$/);
  await banner.getByRole("button", { name: "Unarchive" }).click();
  await expect(banner).toBeHidden();
  await expect(page.getByRole("button", { name: "Archive" })).toBeVisible();

  const caps = (await api.get("/system/engine")).capabilities as string[];
  await page.goto("/projects/archive-me");
  const del = page.getByRole("button", { name: "Delete…" });
  if (!caps.includes("project-delete")) {
    // An engine before D-135 cannot delete: the studio never deletes files itself.
    await expect(del).toBeDisabled();
    return;
  }
  await del.click();
  const dialog = page.getByRole("dialog", { name: "Delete archive-me?" });
  await expect(dialog).toContainText("to the Trash");
  const go = dialog.getByRole("button", { name: "Delete project" });
  await expect(go).toBeDisabled();
  await dialog.getByLabel(/to confirm/).fill("archive-me");
  await axe(page);
  await go.click();
  await page.waitForURL(/\/projects$/);
  await expect(page.getByText(/Deleted archive-me\. Its folder is in the Trash/)).toBeVisible();
  await page.goto("/projects/archive-me");
  await expect(page.getByText("Project not found")).toBeVisible();
});

test("cancel a running job: confirmation, then outcome confirmed by the backend", async ({ page }) => {
  test.skip(ENGINE !== "fake", "needs the fake engine's slow mode (real fixture drafts finish in ~0.2 s)");
  await page.goto("/projects/new");
  await page.getByLabel(/Documentary topic/).fill("Slow job for cancel test [slow]");
  await page.getByLabel(/Project slug/).fill("slow-cancel");
  await page.getByRole("button", { name: "Create Project" }).click();
  await page.waitForURL(/slow-cancel$/);
  await page.getByLabel(/Offline fixture/).check();
  await page.locator("#generate-draft").getByRole("button", { name: /Generate Draft/ }).click();
  const log = page.getByRole("log");
  await expect(log).toContainText("working", { timeout: 15_000 });
  await expect(page.getByText("Job status: Running").first()).toBeAttached();

  const cancel = page.getByRole("button", { name: "Cancel job" });
  await cancel.click();
  const dialog = page.getByRole("dialog", { name: "Stop this draft generation?" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Keep running" }).click();
  await expect(dialog).toBeHidden();
  await expect(cancel).toBeFocused(); // focus restored to the opener

  await cancel.click();
  await page.getByRole("dialog").getByRole("button", { name: "Stop generation" }).click();
  await expect(page.getByText("Job status: Cancelled").first()).toBeAttached({ timeout: 20_000 });
  await expect(log).toContainText("cancelled (exit 130)");
  await expect(page.getByRole("button", { name: /Cancel job|Cancelling/ })).toHaveCount(0);
  // Refresh: the outcome comes from the backend, not browser state.
  await page.reload();
  await expect(page.getByText("Job status: Cancelled").first()).toBeAttached();
});

for (const [name, width, height] of [
  ["desktop", 1440, 900],
  ["tablet", 768, 1024],
  ["mobile", 375, 812],
] as const) {
  test(`responsive layout at ${name} (${width}px)`, async ({ page }) => {
    test.setTimeout(240_000); // the first of these builds the a11y project's preview (real engine: minutes on CI)
    await page.setViewportSize({ width, height });
    await visualsA11yProject(page); // its own project: no dependency on other tests
    await productionProject(page, NA11Y);
    for (const path of ["/", "/projects/new", `/projects/${A11Y}`, `/projects/${A11Y}/draft`, `/projects/${A11Y}/visuals`, `/projects/${NA11Y}/narration`, `/projects/${NA11Y}/production`]) {
      await page.goto(path);
      await expect(page.locator("h1").first()).toBeVisible();
      await page.waitForLoadState("networkidle");
      await noHorizontalOverflow(page);
    }
    // The visuals gallery and forms at this width (desktop is covered by the journey itself).
    if (width < 1440) {
      await axeVisuals(page);
      await noHorizontalOverflow(page);
      await axeNarration(page);
      await noHorizontalOverflow(page);
      await axeProduction(page);
      await noHorizontalOverflow(page);
      if (ENGINE === "fake") {
        await axeRelease(page);
        await noHorizontalOverflow(page);
      }
    }
    if (width < 1024) {
      await page.getByRole("button", { name: "Open navigation" }).click();
      await expect(page.getByRole("dialog").getByRole("link", { name: "Projects" })).toBeVisible();
      await page.keyboard.press("Escape");
    }
  });
}

test("200% zoom and reduced motion keep core flows usable", async ({ page }) => {
  test.setTimeout(240_000);
  await page.emulateMedia({ reducedMotion: "reduce" });
  // 200% zoom of a 1280px window is equivalent to a 640px CSS viewport.
  await page.setViewportSize({ width: 640, height: 450 });
  await visualsA11yProject(page);
  await productionProject(page, NA11Y);
  for (const path of ["/", "/projects/new", `/projects/${A11Y}`, `/projects/${A11Y}/draft`, `/projects/${A11Y}/visuals`, `/projects/${NA11Y}/narration`, `/projects/${NA11Y}/production`]) {
    await page.goto(path);
    await expect(page.locator("h1").first()).toBeVisible();
    await page.waitForLoadState("networkidle");
    await noHorizontalOverflow(page);
  }
  await axeVisuals(page); // 200% zoom with reduced motion
  await noHorizontalOverflow(page);
  await axeNarration(page);
  await noHorizontalOverflow(page);
  await axeProduction(page);
  await noHorizontalOverflow(page);
  if (ENGINE === "fake") {
    await axeRelease(page);
    await noHorizontalOverflow(page);
  }
  const duration = await page.evaluate(() => {
    const el = document.querySelector(".animate-spin, [class*='animate']");
    return el ? getComputedStyle(el).animationDuration : "0s";
  });
  expect(["0s", "1e-05s", "0.00001s"]).toContain(duration);
});

test("narration UI-B: record and revoke a voice clearance bound to the model; preview a scene, saved and unsaved settings", async ({ page }) => {
  test.setTimeout(240_000);
  const slug = "narration-n2";
  await narrationProject(page, slug, false);
  await page.goto(`/projects/${slug}/narration`);
  await expect(page.getByRole("heading", { level: 1, name: "Narration" })).toBeVisible();
  const rights = page.getByRole("heading", { name: "Voice rights" }).locator("xpath=..");
  await expect(rights.getByText("Release: not cleared")).toBeVisible({ timeout: 30_000 });

  // The clearance dialog: bound to the weights shown, the engine's statement, axe-clean.
  await rights.getByRole("button", { name: "Record voice clearance…" }).click();
  const dlg = page.getByRole("dialog", { name: "Record a voice clearance" });
  await settled(dlg);
  await axe(page);
  await expect(dlg.getByText(/Model weights SHA-256: [0-9a-f]{64}/)).toBeVisible();
  await dlg.getByLabel(/^Reviewer/).fill("Nguyễn Thị B");
  await dlg.getByLabel(/Licence and lineage evidence/).fill("https://huggingface.co/rhasspy/piper-voices/blob/main/vi/MODEL_CARD");
  await dlg
    .getByLabel(/Rights analysis/)
    .fill(
      "The VAIS-1000 corpus is licensed CC BY 4.0 and the base model's research licence was reviewed with counsel, who confirmed publication with attribution.",
    );
  const record = dlg.getByRole("button", { name: /Record clearance/ });
  await expect(record).toBeDisabled();
  await dlg.getByLabel("I make this statement, as written above.").check();
  await record.click();
  await expect(dlg).toBeHidden({ timeout: 30_000 });
  await expect(rights.getByText("Release: allowed")).toBeVisible();
  await expect(rights.getByText(/Recorded with the voice-clearance command/)).toBeVisible();

  // Revocation, with a reason kept in the history.
  await rights.getByRole("button", { name: "Revoke clearance…" }).click();
  const rv = page.getByRole("dialog", { name: "Revoke the voice clearance" });
  await settled(rv);
  await axe(page);
  await rv.getByLabel(/^Reviewer/).fill("Nguyễn Thị B");
  await rv.getByLabel(/^Reason/).fill("The base model's licence terms changed, so the review must be done again.");
  await rv.getByRole("button", { name: /Revoke clearance/ }).click();
  await expect(rv).toBeHidden({ timeout: 30_000 });
  await expect(rights.getByText("Release: not cleared")).toBeVisible();
  await rights.getByText(/^History \(2\)/).click();
  await expect(rights.getByText("2. Clearance revoked")).toBeVisible();

  // Preview: the fixture voice (test tones), one scene, nothing published.
  await page.getByLabel("Voice engine").selectOption("fixture");
  await page.getByRole("button", { name: "Save settings" }).click();
  await expect(page.getByText("Narration settings saved")).toBeVisible();
  const first = page.getByRole("heading", { name: "1. scene-001" }).locator("xpath=..").locator("xpath=..");
  await first.getByRole("button", { name: "Preview this scene" }).click();
  const player = first.getByLabel("Preview of scene-001 (not published)");
  await expect(player).toBeVisible({ timeout: 60_000 });
  const src = await player.getAttribute("src");
  expect(src).toMatch(/\/narration\/preview\/[0-9a-f]{64}$/);
  expect(await player.evaluate((a: HTMLAudioElement) => a.autoplay)).toBe(false);
  const wav = await page.request.get(src!);
  expect(wav.status()).toBe(200);
  expect((await wav.body()).subarray(0, 4).toString("latin1")).toBe("RIFF");
  await expect(first.getByText("Not narrated")).toBeVisible(); // nothing was published
  await expect(page.getByText("Not narrated yet").first()).toBeVisible();

  // Unsaved settings, heard on scene 2 as preview-only overrides; the form keeps the draft.
  await page.getByLabel("Pause at a comma (ms)").fill("300");
  await page.getByLabel("Scene", { exact: true }).selectOption("scene-002");
  await page.getByRole("button", { name: "Preview with these settings" }).click();
  const second = page.getByRole("heading", { name: "2. scene-002" }).locator("xpath=..").locator("xpath=..");
  await expect(second.getByText(/Unsaved settings: comma pause 300/)).toBeVisible({ timeout: 60_000 });
  await expect(page.getByLabel("Pause at a comma (ms)")).toHaveValue("300");
  await axe(page);
});

test("narration: settings, the engine's dry-run plan, narrate with live logs, listen by hash", async ({ page }) => {
  test.setTimeout(240_000);
  const slug = "narration-journey";
  await narrationProject(page, slug, false);
  await page.goto(`/projects/${slug}/narration`);
  await expect(page.getByRole("heading", { level: 1, name: "Narration" })).toBeVisible();
  const scenes = page.getByRole("heading", { name: "Scenes" }).locator("xpath=..");
  // The default local voice: "Cannot be judged" where no Piper voice is installed (CI), else
  // "Not narrated"; never narrated either way.
  await expect(scenes.getByText(/Not narrated|Cannot be judged/).first()).toBeVisible({ timeout: 30_000 });

  // Settings through the engine: the fixture voice (test tones) and a sentence pause.
  await page.getByLabel("Voice engine").selectOption("fixture");
  await page.getByLabel("Pause after a sentence (ms)").fill("500");
  await page.getByRole("button", { name: "Save settings" }).click();
  await expect(page.getByText("Narration settings saved")).toBeVisible();
  await expect(page.getByLabel("Pause after a sentence (ms)")).toHaveValue("500");
  await expect(scenes.getByText("Not narrated").first()).toBeVisible();

  // The engine's dry run, then narration as a job with its progress lines.
  await page.getByRole("button", { name: "Narrate…" }).click();
  const dlg = page.getByRole("dialog", { name: "Narrate the approved draft" });
  await expect(dlg.getByText(/scene\(s\) to synthesise/)).toBeVisible({ timeout: 30_000 });
  await expect(dlg.getByRole("region", { name: "Narration plan" })).toContainText("Synthesise");
  await dlg.getByRole("button", { name: "Narrate" }).click();
  await expect(page.getByRole("log")).toContainText("scene 1/", { timeout: 90_000 });
  await expect(page.getByText("Job status: Succeeded").first()).toBeAttached({ timeout: 120_000 });
  await expect(page.getByText(/Narration published: \d+ scene\(s\) generated/).first()).toBeVisible();

  // Every scene current, the publication current, and the audio served by its hash.
  await page.getByRole("button", { name: "Check narration" }).click();
  await expect(scenes.getByText("Not narrated")).toHaveCount(0, { timeout: 30_000 });
  await expect(scenes.getByText("Current").first()).toBeVisible();
  const pub = page.getByRole("heading", { name: "Published narration" }).locator("xpath=..");
  await expect(pub.getByText("Published narration is up to date")).toBeVisible();
  await expect(pub.getByText("Usable as the approved draft's narration")).toBeVisible();
  const audio = page.getByLabel("Published narration of scene-001");
  const src = await audio.getAttribute("src");
  expect(src).toMatch(/\/narration\/scenes\/scene-001\/audio\?sha256=[0-9a-f]{64}$/);
  expect(await audio.evaluate((a: HTMLAudioElement) => a.autoplay)).toBe(false);
  const wav = await page.request.get(src!);
  expect(wav.status()).toBe(200);
  const bytes = await wav.body();
  expect(bytes.subarray(0, 4).toString("latin1")).toBe("RIFF");
  expect(bytes.subarray(8, 12).toString("latin1")).toBe("WAVE");
  const outdated = await page.request.get(src!.replace(/sha256=[0-9a-f]{64}/, `sha256=${"0".repeat(64)}`));
  expect(outdated.status()).toBe(409);
  expect((await outdated.json()).error.code).toBe("audio_changed");

  // UI27-01: the finished job no longer blocks anything. In the same mounted page, change a
  // setting and narrate again; the scenes it affects are synthesised again.
  await expect(page.getByRole("button", { name: "Narrate…" })).toBeEnabled();
  await page.getByLabel("Pause after a sentence (ms)").fill("600");
  await page.getByRole("button", { name: "Save settings" }).click();
  await expect(page.getByLabel("Pause after a sentence (ms)")).toHaveValue("600");
  await expect(scenes.getByText("Out of date").first()).toBeVisible({ timeout: 30_000 });
  await page.getByRole("button", { name: "Narrate…" }).click();
  const again = page.getByRole("dialog", { name: "Narrate the approved draft" });
  await expect(again.getByRole("region", { name: "Narration plan" })).toContainText("Synthesise", { timeout: 30_000 });
  await again.getByRole("button", { name: "Narrate" }).click();
  await expect(page.getByRole("log")).toContainText("scene 1/", { timeout: 90_000 });
  await expect(page.getByText(/Narration published: [1-9]\d* scene\(s\) generated/).first()).toBeVisible({ timeout: 120_000 });
  await expect(page.getByRole("button", { name: "Narrate…" })).toBeEnabled({ timeout: 30_000 });
  await expect(page.getByLabel("Speed (×)")).toBeEnabled();
  await axe(page);
});

test("production: Build preview… with the engine's dry run, live logs, the preview by hash with captions, QA and metrics", async ({ page }) => {
  test.setTimeout(300_000);
  const slug = "production-journey";
  await narrationProject(page, slug, true);
  await page.goto(`/projects/${slug}`);
  await page.getByRole("link", { name: "Production" }).first().click();
  await expect(page.getByRole("heading", { level: 1, name: "Production" })).toBeVisible();
  await expect(page.getByText("No preview has been built yet.")).toBeVisible({ timeout: 30_000 });
  const gates = page.getByRole("heading", { name: "Gates" }).locator("xpath=..");
  await expect(gates.getByRole("link", { name: "G1 editorial" })).toBeVisible();

  // The engine's dry run, then the build as a job with its progress lines.
  await page.getByRole("button", { name: "Build preview…" }).click();
  const dlg = page.getByRole("dialog", { name: "Build the preview" });
  const plan = dlg.getByRole("region", { name: "Build plan" });
  await expect(plan).toContainText("Narration", { timeout: 30_000 });
  await expect(plan).toContainText(/Run|Reuse/);
  await dlg.getByRole("button", { name: "Build preview" }).click();
  await expect(page.getByRole("log")).toContainText("stage render (preview)", { timeout: 120_000 });
  await expect(page.getByText("Job status: Succeeded").first()).toBeAttached({ timeout: 240_000 });
  await expect(page.getByText(/Preview (built|already current)/).first()).toBeVisible();
  await expect(page.getByText(/\d+%/)).toHaveCount(0);

  // Every stage completed, the video and captions served by their hashes.
  await page.getByRole("button", { name: "Check production" }).click();
  const stages = page.getByRole("region", { name: "Preview stages table" });
  await expect(stages.getByRole("rowheader", { name: "Composite video" })).toBeVisible({ timeout: 30_000 });
  await expect(stages.getByText("Completed")).toHaveCount(5);
  const video = page.getByLabel("Preview video player");
  const src = await video.getAttribute("src");
  expect(src).toMatch(/\/production\/video\/preview\?sha256=[0-9a-f]{64}$/);
  expect(await video.evaluate((v: HTMLVideoElement) => v.autoplay)).toBe(false);
  const mp4 = await page.request.get(src!, { headers: { Range: "bytes=0-11" } });
  expect(mp4.status()).toBe(206);
  expect((await mp4.body()).subarray(4, 8).toString("latin1")).toBe("ftyp");
  const outdated = await page.request.get(src!.replace(/sha256=[0-9a-f]{64}/, `sha256=${"0".repeat(64)}`));
  expect(outdated.status()).toBe(409);
  expect((await outdated.json()).error.code).toBe("video_changed");
  const track = video.locator("track");
  const vtt = await page.request.get((await track.getAttribute("src"))!);
  expect(vtt.status()).toBe(200);
  expect((await vtt.text()).replace(/^\uFEFF/, "").startsWith("WEBVTT")).toBe(true);
  await page.getByText("Transcript", { exact: true }).click();
  await expect(page.getByRole("list", { name: "Transcript" }).getByRole("listitem").first()).toBeVisible();

  // The engine's QA report and the run's metrics: no network, no cost.
  await expect(page.getByRole("heading", { name: "Preview QA report" })).toBeVisible();
  await expect(page.getByText("Technical checks", { exact: true })).toBeVisible({ timeout: 30_000 });
  const metrics = page.getByRole("heading", { name: "Run metrics" }).locator("xpath=..");
  await expect(metrics.getByText(/0 network request\(s\), 0 paid call\(s\)/)).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole("button", { name: "Build preview…" })).toBeEnabled();
  await axe(page);
});

test("release (fake engine): the engine's blockers, the candidate by hash, G4 reject then approve bound to it, publish, release ready", async ({ page }) => {
  test.skip(ENGINE !== "fake", "the full release path needs real providers and approvals (docs/m6-verification.md, decision 9)");
  test.setTimeout(240_000);
  const slug = "release-journey";
  const p = `/projects/${slug}`;
  const api = await backend(page);
  await api.post("/projects", { slug, idea: "Tuyên ngôn Độc lập [release]", language: "vi", duration_seconds: 60 });
  await api.job(`${p}/draft-jobs`, { provider: "fixture" });
  const { review_token } = await api.get(`${p}/draft`);
  await api.post(`${p}/draft/approve`, { reviewer: "Nguyễn Văn A", confirm: true, review_token });

  await page.goto(`${p}/production`);
  await expect(page.getByText("No release candidate has been built yet.")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole("button", { name: "Review the final cut…" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Publish final package…" })).toBeDisabled();

  // The release candidate: the engine's dry run, then the build stops for G4 as the engine does.
  await page.getByRole("button", { name: "Build release candidate…" }).click();
  const dlg = page.getByRole("dialog", { name: "Build the release candidate" });
  await expect(dlg.getByRole("region", { name: "Build plan" })).toContainText("reconcile", { timeout: 30_000 });
  await dlg.getByRole("button", { name: "Build release candidate", exact: true }).click();
  await expect(page.getByRole("log")).toContainText("stage package (release)", { timeout: 60_000 });
  await expect(page.getByText("Release candidate built: it needs the final review (G4)").first()).toBeVisible({ timeout: 60_000 });
  await page.getByRole("button", { name: "Check production" }).click();
  const player = page.getByLabel("Release candidate video player");
  await expect(player).toBeVisible({ timeout: 30_000 });
  const src = (await player.getAttribute("src"))!;
  expect(src).toMatch(/\/production\/video\/release\?sha256=[0-9a-f]{64}$/);
  const mp4 = await page.request.get(src, { headers: { Range: "bytes=0-11" } });
  expect(mp4.status()).toBe(206);
  const vtt = await page.request.get((await player.locator("track").getAttribute("src"))!);
  expect((await vtt.text()).startsWith("WEBVTT")).toBe(true);
  await expect(page.getByText("Needs the final review").first()).toBeVisible();

  // G4: reject, then approve with every checklist item; each bound to the candidate watched.
  await page.getByRole("button", { name: "Review the final cut…" }).click();
  let g4 = page.getByRole("dialog", { name: "Review the final cut (G4)" });
  await settled(g4);
  await g4.getByRole("textbox", { name: /Your name/ }).fill("Nguyễn Thị Lan");
  await g4.getByRole("textbox", { name: /Comment/ }).fill("Tên riêng đọc sai ở cảnh 2.");
  await g4.getByRole("button", { name: "Reject" }).click();
  await expect(g4).toBeHidden();
  await expect(page.getByText(/Recorded: rejected by Nguyễn Thị Lan \(fr-00001\)/)).toBeVisible();
  await page.getByRole("button", { name: "Review the final cut…" }).click();
  g4 = page.getByRole("dialog", { name: "Review the final cut (G4)" });
  await settled(g4);
  await g4.getByRole("textbox", { name: /Your name/ }).fill("Nguyễn Thị Lan");
  const approve = g4.getByRole("button", { name: "Approve" });
  await expect(approve).toBeDisabled();
  for (const box of await g4.getByRole("checkbox").all()) await box.check();
  await approve.click();
  await expect(g4).toBeHidden();
  await expect(page.getByText(/Recorded: approved by Nguyễn Thị Lan \(fr-00002\)\. Nothing has been published/)).toBeVisible();
  const history = page.getByRole("list", { name: "Final-review decisions, newest first" });
  await expect(history.getByRole("listitem")).toHaveCount(2);
  const pkg = page.getByRole("heading", { name: "Package (output/)" }).locator("xpath=..");
  await expect(pkg.getByText("No package has been built.")).toBeVisible();

  // Publishing is its own job; then the engine reports the package release ready.
  await page.getByRole("button", { name: "Publish final package…" }).click();
  const pub = page.getByRole("dialog", { name: "Publish the final package" });
  await expect(pub.getByRole("region", { name: "Build plan" })).toBeVisible({ timeout: 30_000 });
  await pub.getByRole("button", { name: "Publish final package", exact: true }).click();
  await expect(page.getByText("Final package published: output/video.mp4 and its files").first()).toBeVisible({ timeout: 60_000 });
  await page.getByRole("button", { name: "Check production" }).click();
  await expect(pkg.getByText(/A release package/)).toBeVisible({ timeout: 30_000 });
  await expect(pkg.getByText("output/video.mp4")).toBeVisible();
  const qa = page.getByRole("heading", { name: "Release QA report" }).locator("xpath=..");
  await expect(qa.getByText("Release ready", { exact: true })).toBeVisible({ timeout: 30_000 });
  // The approved candidate is published: nothing new to publish.
  await expect(page.getByRole("button", { name: "Publish final package…" })).toBeDisabled();
  await expect(page.getByText(/published and release ready in output\//)).toBeVisible();
  await axe(page);
});
