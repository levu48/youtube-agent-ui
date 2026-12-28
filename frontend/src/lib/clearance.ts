import type { VisualCandidate } from "@/lib/api";

/** The engine's explanation rule (visuals/rights.py `explanation_problem`), used for a
 * justification and an evidence waiver: at least 40 characters and about six words. */
export function justificationOk(s: string): boolean {
  const t = s.split(/\s+/).filter(Boolean).join(" ");
  return t.length >= 40 && t.split(" ").filter((w) => /\p{L}/u.test(w)).length >= 6;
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

/** Why the engine would refuse an evidence waiver for this image, in its terms, or null
 * (engine D-132). `evidence`: what the reviewer also cites, if anything. The UI never offers a
 * waiver where nothing is missing: it would only record a weaker basis. */
export function waiverRefusal(c: VisualCandidate, evidence = ""): string | null {
  if (aiGenerated(c)) return "an AI-generated image cannot waive the evidence: cite the generator's terms you reviewed";
  if (!missingEvidence(c).length)
    return evidence.trim()
      ? "nothing to waive: its licence details are complete and evidence is given"
      : "nothing to waive: its licence details are complete, so cite the evidence instead";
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
