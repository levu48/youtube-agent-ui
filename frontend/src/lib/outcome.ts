import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useState } from "react";

import { ApiError, api } from "@/lib/api";
import { qk } from "@/lib/queries";

/** Codes refused before any engine command ran: the outcome is known (nothing was done). */
const BEFORE_ENGINE = new Set(["engine_unsupported", "state_unavailable", "session_failed"]);

/**
 * Whether a failed write's outcome is unknown: the request may have reached the engine, which
 * may have written before the answer was lost. True for a lost connection (the API client's
 * `network_error`, status 0, or any non-API error), the backend giving up on the engine
 * (`engine_timeout`), an unreadable engine answer, and any other server-side failure after the
 * engine may have run. A refusal with a definite code (4xx) is known, though the engine may still
 * have completed an earlier interrupted change first: the caller reads the state again in both
 * cases.
 */
export function isAmbiguous(e: unknown): boolean {
  if (!(e instanceof ApiError)) return true;
  // A rejected fetch: the request may have been sent and run; no answer came back (PR #29 round 2).
  if (e.code === "network_error" || e.status === 0) return true;
  if (BEFORE_ENGINE.has(e.code)) return false;
  return e.status >= 500;
}

/** The result of reading the engine's state again after a failure. */
export type Reread = "pending" | "done" | "failed" | null;

/**
 * Read the narration studio again after a failed write (UI-B-02/04), and say whether that
 * worked. A failure leaves the shown state unverified, which the caller says in words.
 */
export function useReread(projectId: string): { reread: Reread; run: () => Promise<void>; reset: () => void } {
  const qc = useQueryClient();
  const [reread, setReread] = useState<Reread>(null);
  const run = useCallback(async () => {
    setReread("pending");
    try {
      await qc.fetchQuery({ queryKey: qk.studio(projectId), queryFn: () => api.narrationStudio(projectId), staleTime: 0 });
      setReread("done");
    } catch {
      setReread("failed");
    }
  }, [qc, projectId]);
  return { reread, run, reset: useCallback(() => setReread(null), []) };
}

/** What the page knows after a failed write, in words: whether the outcome is known, and
 * whether the state shown was read again. */
export function outcomeText(e: unknown, reread: Reread, ambiguousWhat: string): string[] {
  const out: string[] = [];
  if (isAmbiguous(e)) out.push(`The outcome is not known: ${ambiguousWhat}`);
  if (reread === "pending") out.push("Reading the engine's state again…");
  else if (reread === "done") out.push("The engine's state was read again; the page now shows it as read.");
  else if (reread === "failed") {
    out.push("The engine's state could not be read again, so what the page shows (including the release status) has not been re-verified. Use Check narration.");
  }
  return out;
}
