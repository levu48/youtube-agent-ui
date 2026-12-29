import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { BriefChangedNotice, EditBriefButton, briefChanges, validateBrief } from "@/components/brief-dialog";
import type { BriefView } from "@/lib/api";
import { mockFetch, renderWithQuery } from "@/test/utils";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() } }));
import { toast } from "sonner";

const REV = "a".repeat(64);
const LIMITS: BriefView["limits"] = { idea: [5, 2000], audience: [0, 500], tone: [1, 200], guidance: [0, 2000], duration_seconds: [60, 3600] };

function view(over: Partial<BriefView> = {}): BriefView {
  return {
    brief: { idea: "Hồ Chí Minh: Nationalist or Communist?", language: "vi", duration_seconds: 180, audience: "General audience",
      tone: "Balanced documentary", guidance: "Distinguish evidence from interpretation" },
    input_error: null, revision: REV, supported: true, reason: null, limits: LIMITS, input_changed_since_draft: null, ...over,
  };
}

const values = { idea: "A topic here", audience: "", tone: "Calm", guidance: "", minutes: "3" };

beforeEach(() => {
  vi.mocked(toast.success).mockReset();
});

describe("brief helpers", () => {
  it("validates with the engine's bounds", () => {
    expect(validateBrief(values, LIMITS)).toEqual({});
    expect(validateBrief({ ...values, idea: "abc" }, LIMITS).idea).toMatch(/At least 5/);
    expect(validateBrief({ ...values, tone: " " }, LIMITS).tone).toBe("Required.");
    expect(validateBrief({ ...values, minutes: "0.5" }, LIMITS).minutes).toMatch(/Between 1 and 60/);
    expect(validateBrief({ ...values, guidance: "x".repeat(2001) }, LIMITS).guidance).toMatch(/At most 2000/);
  });

  it("sends only what changed, clearing an emptied optional field", () => {
    const loaded = { ...values, audience: "Students", guidance: "Be careful" };
    expect(briefChanges(loaded, loaded)).toEqual({});
    expect(briefChanges({ ...loaded, idea: " New topic idea ", audience: "", minutes: "4.5" }, loaded)).toEqual({
      idea: "New topic idea", audience: null, duration_seconds: 270,
    });
  });
});

describe("Edit brief…", () => {
  it("loads the brief, saves only the changes with the loaded revision, and says to regenerate", async () => {
    const calls = mockFetch({
      "GET /projects/p1/brief": () => ({ json: view() }),
      "POST /projects/p1/brief": () => ({
        json: { result: { dry_run: false, changed: ["idea", "tone"], revision: "b".repeat(64), approval_stale: true,
          draft_needs_regeneration: true }, brief: view({ revision: "b".repeat(64), input_changed_since_draft: true }) },
      }),
    });
    renderWithQuery(<EditBriefButton projectId="p1" />);
    await userEvent.click(screen.getByRole("button", { name: /Edit brief/ }));
    const dialog = await screen.findByRole("dialog", { name: "Edit the brief" });
    const topic = await within(dialog).findByLabelText("Documentary topic / idea");
    expect(topic).toHaveValue("Hồ Chí Minh: Nationalist or Communist?");
    expect(within(dialog).getByText(/fixed for/)).toBeInTheDocument();
    const save = within(dialog).getByRole("button", { name: "Save brief" });
    expect(save).toBeDisabled(); // nothing changed yet
    await userEvent.clear(topic);
    await userEvent.type(topic, "Hồ Chí Minh and the 1945 declaration");
    const tone = within(dialog).getByLabelText("Tone");
    await userEvent.clear(tone);
    await userEvent.type(tone, "Personal");
    await userEvent.click(save);
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    const post = calls.find((c) => c.method === "POST");
    expect(post?.body).toEqual({ expected_revision: REV, idea: "Hồ Chí Minh and the 1945 declaration", tone: "Personal" });
    const msg = vi.mocked(toast.success).mock.calls[0][0] as string;
    expect(msg).toMatch(/Brief saved \(topic, tone\)/);
    expect(msg).toMatch(/generate the draft again/);
    expect(msg).toMatch(/approval is out of date/);
  });

  it("shows field errors and sends nothing when invalid", async () => {
    const calls = mockFetch({ "GET /projects/p1/brief": () => ({ json: view() }) });
    renderWithQuery(<EditBriefButton projectId="p1" />);
    await userEvent.click(screen.getByRole("button", { name: /Edit brief/ }));
    const dialog = await screen.findByRole("dialog");
    const topic = await within(dialog).findByLabelText("Documentary topic / idea");
    await userEvent.clear(topic);
    await userEvent.type(topic, "abc");
    await userEvent.click(within(dialog).getByRole("button", { name: "Save brief" }));
    expect(await within(dialog).findByText(/At least 5 characters/)).toBeInTheDocument();
    expect(topic).toHaveAttribute("aria-invalid", "true");
    expect(calls.some((c) => c.method === "POST")).toBe(false);
  });

  it("shows the engine's refusal and keeps the dialog open", async () => {
    mockFetch({
      "GET /projects/p1/brief": () => ({ json: view() }),
      "POST /projects/p1/brief": () => ({
        status: 409, json: { error: { code: "revision_conflict", message: "The project changed since you opened the brief.", details: {} } },
      }),
    });
    renderWithQuery(<EditBriefButton projectId="p1" />);
    await userEvent.click(screen.getByRole("button", { name: /Edit brief/ }));
    const dialog = await screen.findByRole("dialog");
    await userEvent.type(await within(dialog).findByLabelText("Audience"), " and students");
    await userEvent.click(within(dialog).getByRole("button", { name: "Save brief" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("The project changed since you opened the brief.");
  });

  it("is read-only with the reason when it cannot be edited", async () => {
    mockFetch({ "GET /projects/p1/brief": () => ({ json: view({ supported: false, reason: "This project is archived and read-only." }) }) });
    renderWithQuery(<EditBriefButton projectId="p1" />);
    await userEvent.click(screen.getByRole("button", { name: /Edit brief/ }));
    const dialog = await screen.findByRole("dialog");
    expect(await within(dialog).findByText(/archived and read-only/)).toBeInTheDocument();
    expect(within(dialog).getByLabelText("Documentary topic / idea")).toBeDisabled();
    expect(within(dialog).getByRole("button", { name: "Save brief" })).toBeDisabled();
  });
});

describe("BriefChangedNotice", () => {
  it("appears only while the draft is older than the brief", async () => {
    mockFetch({ "GET /projects/p1/brief": () => ({ json: view({ input_changed_since_draft: true }) }) });
    renderWithQuery(<BriefChangedNotice projectId="p1" />);
    expect(await screen.findByText(/The brief changed after this draft was written/)).toBeInTheDocument();
  });

  it("stays hidden otherwise", async () => {
    const calls = mockFetch({ "GET /projects/p1/brief": () => ({ json: view({ input_changed_since_draft: false }) }) });
    renderWithQuery(<BriefChangedNotice projectId="p1" />);
    await waitFor(() => expect(calls.length).toBeGreaterThan(0));
    expect(screen.queryByText(/The brief changed/)).not.toBeInTheDocument();
  });
});

describe("Edit brief… with an odd stored value", () => {
  it("does not block a save over a field the person leaves alone", async () => {
    const calls = mockFetch({
      "GET /projects/p1/brief": () => ({ json: view({ brief: { ...view().brief, tone: null } }) }),
      "POST /projects/p1/brief": () => ({
        json: { result: { dry_run: false, changed: ["idea"], revision: REV, approval_stale: false, draft_needs_regeneration: false }, brief: view() },
      }),
    });
    renderWithQuery(<EditBriefButton projectId="p1" />);
    await userEvent.click(screen.getByRole("button", { name: /Edit brief/ }));
    const dialog = await screen.findByRole("dialog");
    await userEvent.type(await within(dialog).findByLabelText("Documentary topic / idea"), " today");
    await userEvent.click(within(dialog).getByRole("button", { name: "Save brief" }));
    await waitFor(() => expect(calls.some((c) => c.method === "POST")).toBe(true));
    expect(calls.find((c) => c.method === "POST")?.body).toEqual({ expected_revision: REV, idea: "Hồ Chí Minh: Nationalist or Communist? today" });
  });
});

describe("Edit brief… conflicts and display", () => {
  it("keeps the person's values and the message on a conflict; reloading is their choice", async () => {
    let rev = REV;
    const calls = mockFetch({
      "GET /projects/p1/brief": () => ({ json: view({ revision: rev }) }),
      "POST /projects/p1/brief": () => {
        rev = "c".repeat(64); // the brief changed elsewhere
        return { status: 409, json: { error: { code: "revision_conflict", message: "The project changed since you opened the brief.", details: {} } } };
      },
    });
    const { client } = renderWithQuery(<EditBriefButton projectId="p1" />);
    await userEvent.click(screen.getByRole("button", { name: /Edit brief/ }));
    const dialog = await screen.findByRole("dialog");
    const audience = await within(dialog).findByLabelText("Audience");
    await userEvent.type(audience, " and students");
    await userEvent.click(within(dialog).getByRole("button", { name: "Save brief" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("The project changed");
    await client.refetchQueries(); // a background refetch must not wipe the form either
    expect(within(dialog).getByLabelText("Audience")).toHaveValue("General audience and students");
    expect(within(dialog).getByRole("button", { name: "Save brief" })).toBeDisabled();
    await userEvent.click(within(dialog).getByRole("button", { name: /Reload the brief/ }));
    await waitFor(() => expect(within(dialog).getByLabelText("Audience")).toHaveValue("General audience"));
    expect(within(dialog).queryByRole("alert")).not.toBeInTheDocument();
    expect(calls.filter((c) => c.method === "POST")).toHaveLength(1);
  });

  it("shows an odd duration rounded, and keeps the exact seconds unless edited", async () => {
    const calls = mockFetch({
      "GET /projects/p1/brief": () => ({ json: view({ brief: { ...view().brief, duration_seconds: 200 } }) }),
      "POST /projects/p1/brief": () => ({
        json: { result: { dry_run: false, changed: ["tone"], revision: REV, approval_stale: false, draft_needs_regeneration: false }, brief: view() },
      }),
    });
    renderWithQuery(<EditBriefButton projectId="p1" />);
    await userEvent.click(screen.getByRole("button", { name: /Edit brief/ }));
    const dialog = await screen.findByRole("dialog");
    expect(await within(dialog).findByLabelText("Target duration (minutes)")).toHaveValue(3.3);
    await userEvent.type(within(dialog).getByLabelText("Tone"), "!");
    await userEvent.click(within(dialog).getByRole("button", { name: "Save brief" }));
    await waitFor(() => expect(calls.some((c) => c.method === "POST")).toBe(true));
    expect(calls.find((c) => c.method === "POST")?.body).toEqual({ expected_revision: REV, tone: "Balanced documentary!" });
  });
});
