import type { VisualCandidate, VisualsView } from "@/lib/api";

/** The engine's explanation rule (visuals/rights.py `explanation_problem`), used for a
 * justification and an evidence waiver: at least 40 characters and six words of two or more
 * letters. The engine also refuses placeholder text, in its own words. */
export function justificationOk(s: string): boolean {
  const t = s.split(/\s+/).filter(Boolean).join(" ");
  return t.length >= 40 && (t.match(/\p{L}{2,}/gu) ?? []).length >= 6;
}

/** What the engine still needs before a human attestation counts as verified rights
 * (visuals/rights.py `evidence_complete`); empty for a generated image, which needs none. */
export function missingEvidence(c: VisualCandidate): string[] {
  if (c.source_type === "generated") return [];
  const r = c.rights ?? { status: "" };
  return [
    !r.license_name && "licence name",
    !r.license_url && "licence URL",
    !r.creator && "creator",
    !c.source_page_url && "source URL",
    !r.credit_line && "credit line",
  ].filter((x): x is string => Boolean(x));
}

/** An AI-generated image (made by the provider, or imported as generated) never waives
 * evidence: the generator's terms always exist (engine D-132). */
export function aiGenerated(c: VisualCandidate): boolean {
  return c.source_type === "generated" || c.synthetic;
}

/** Why a waiver is not possible for this image, or null (engine D-132). The engine refuses an
 * AI-generated image and a CC BY credit still missing; the page itself also offers no waiver
 * where nothing is missing (the engine would accept one without evidence, but it would only
 * record a weaker basis than an ordinary clearance). */
export function waiverRefusal(c: VisualCandidate): string | null {
  if (aiGenerated(c)) return "an AI-generated image cannot waive the evidence: cite the generator's terms you reviewed";
  if (!missingEvidence(c).length)
    return "its licence details are complete, so this page offers no waiver: cite the evidence instead";
  const lic = (c.rights?.license_name ?? "").toUpperCase();
  if (lic.replace(/-/g, " ").split(/\s+/).includes("BY") || lic.startsWith("CC BY")) {
    const credit = [!c.rights?.credit_line && "an attribution", !c.rights?.creator && "a creator"].filter(Boolean);
    if (credit.length) {
      const fix =
        c.source_type === "import"
          ? "import the same file again with them (Edit details…, where offered)"
          : "import the file yourself with them";
      return `its licence (${c.rights?.license_name}) requires ${credit.join(" and ")} for its credit, which a waiver cannot replace: ${fix}`;
    }
  }
  return null;
}

/** What the engine's report says of a recorded clearance that waives the evidence: `accepted`
 * when it warns that the rights are attested without complete evidence (only for an image used
 * as a shot), `refused` when it reports the clearance as an error, `unreported` otherwise. The
 * page never decides it from the recorded clearance alone. */
export function waiverStatus(view: VisualsView, id: string): "accepted" | "refused" | "unreported" {
  const lines = (xs: unknown[] | undefined) => (xs ?? []).filter((x): x is string => typeof x === "string");
  if (lines(view.report?.errors).some((e) => e.startsWith(`visual-selection.json: rights clearance for ${id}: `))) return "refused";
  if (lines(view.report?.warnings).some((w) => w.startsWith(`${id}: rights attested by `) && w.includes("without complete evidence")))
    return "accepted";
  return "unreported";
}

/** Why a one-click bypass (engine D-134) is not possible for this image, or null. The engine
 * refuses it where it refuses a waiver (an AI-generated image; a CC BY credit still missing),
 * but, unlike a waiver, also for an image whose details are complete. */
export function bypassRefusal(c: VisualCandidate): string | null {
  if (aiGenerated(c)) return "an AI-generated image cannot be bypassed: clear it with “Clear image rights…”, citing the generator's terms you reviewed";
  const lic = (c.rights?.license_name ?? "").toUpperCase();
  if (lic.replace(/-/g, " ").split(/\s+/).includes("BY") || lic.startsWith("CC BY")) {
    const credit = [!c.rights?.credit_line && "an attribution", !c.rights?.creator && "a creator"].filter(Boolean);
    if (credit.length) {
      const fix =
        c.source_type === "import"
          ? "import the same file again with them (Edit details…, where offered)"
          : "import the file yourself with them";
      return `its licence (${c.rights?.license_name}) requires ${credit.join(" and ")} for its credit, which a bypass cannot replace: ${fix}`;
    }
  }
  return null;
}

/** Whether the engine's report refuses the clearance recorded for this image (its error for
 * that clearance): the image then still needs one, whatever the record says. */
export function clearanceRefused(view: VisualsView, id: string): boolean {
  return (view.report?.errors ?? []).some((e) => typeof e === "string" && e.startsWith(`visual-selection.json: rights clearance for ${id}: `));
}

/** Whether the engine's report says a recorded bypass is accepted (its "rights NOT reviewed"
 * warning, only for an image used as a shot), refused (an error), or neither yet. */
export function bypassStatus(view: VisualsView, id: string): "accepted" | "refused" | "unreported" {
  const lines = (xs: unknown[] | undefined) => (xs ?? []).filter((x): x is string => typeof x === "string");
  if (lines(view.report?.errors).some((e) => e.startsWith(`visual-selection.json: rights clearance for ${id}: `))) return "refused";
  if (lines(view.report?.warnings).some((w) => w.startsWith(`${id}: rights NOT reviewed: bypassed with one click`))) return "accepted";
  return "unreported";
}
