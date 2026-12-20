import { describe, expect, it } from "vitest";

import { ApiError } from "@/lib/api";
import { isAmbiguous, outcomeText } from "@/lib/outcome";

describe("isAmbiguous", () => {
  it.each([
    ["a lost connection (the client's network_error, status 0)", new ApiError(0, "network_error", "Cannot reach")],
    ["any status-0 API error", new ApiError(0, "other", "x")],
    ["a non-API error", new TypeError("Failed to fetch")],
    ["an engine timeout", new ApiError(504, "engine_timeout", "x")],
    ["an unreadable answer", new ApiError(502, "http_error", "x")],
  ])("%s is an unknown outcome", (_n, e) => expect(isAmbiguous(e)).toBe(true));

  it.each([
    ["a definite refusal", new ApiError(409, "unknown_clearance", "x")],
    ["a validation error", new ApiError(422, "clearance_invalid", "x")],
    ["a failure before any engine command", new ApiError(503, "state_unavailable", "x")],
    ["an unsupported engine", new ApiError(503, "engine_unsupported", "x")],
    ["no session", new ApiError(503, "session_failed", "x")],
  ])("%s is known", (_n, e) => expect(isAmbiguous(e)).toBe(false));

  it("a lost connection says the outcome is not known", () => {
    expect(outcomeText(new ApiError(0, "network_error", "x"), null, "it may have run.")).toEqual([
      "The outcome is not known: it may have run.",
    ]);
  });
});
