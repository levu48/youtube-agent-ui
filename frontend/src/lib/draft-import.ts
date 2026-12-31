/** Importing an author's text (engine D-141): the "Write" composer builds the same Markdown
 * template the engine reads from a file. The engine alone parses and validates it. */

export interface ComposerSection {
  key: string;
  heading: string;
  purpose: string;
  /** One item per line. */
  keyPoints: string;
  /** One item per line. */
  claims: string;
  narration: string;
}

export interface ComposerValues {
  title: string;
  thesis: string;
  sections: ComposerSection[];
}

let counter = 0;
export function emptySection(): ComposerSection {
  counter += 1;
  return { key: `s${Date.now().toString(36)}-${counter}`, heading: "", purpose: "", keyPoints: "", claims: "", narration: "" };
}

export function emptyComposer(): ComposerValues {
  return { title: "", thesis: "", sections: [emptySection(), emptySection()] };
}

const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();
const items = (s: string) =>
  s
    .split("\n")
    .map((x) => oneLine(x.replace(/^\s*[-*]\s+/, "")))
    .filter(Boolean);

/** Narration paragraphs: blank-line separated, each paragraph's lines kept as written. */
function paragraphs(s: string): string {
  return s
    .replace(/\r\n?/g, "\n")
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean)
    .join("\n\n");
}

/** The Markdown the engine imports (its template's labels, in English). */
export function composeMarkdown(v: ComposerValues): string {
  const out: string[] = [`# ${oneLine(v.title)}`, ""];
  if (oneLine(v.thesis)) out.push(`Thesis: ${oneLine(v.thesis)}`, "");
  for (const s of v.sections) {
    out.push(`## ${oneLine(s.heading)}`, "");
    if (oneLine(s.purpose)) out.push(`Purpose: ${oneLine(s.purpose)}`, "");
    const kp = items(s.keyPoints);
    if (kp.length) out.push("Key points:", ...kp.map((x) => `- ${x}`), "");
    const cl = items(s.claims);
    if (cl.length) out.push("Claims:", ...cl.map((x) => `- ${x}`), "");
    const n = paragraphs(s.narration);
    if (n) out.push(n, "");
  }
  return out.join("\n").replace(/\n{3,}/g, "\n\n").trimEnd() + "\n";
}

/** Sections reordered: `index` moved by `delta` (-1 up, +1 down). */
export function moveSection(list: ComposerSection[], index: number, delta: number): ComposerSection[] {
  const to = index + delta;
  if (to < 0 || to >= list.length) return list;
  const next = [...list];
  const [item] = next.splice(index, 1);
  next.splice(to, 0, item);
  return next;
}

const THESIS = /^\s*(thesis|luận điểm|câu hỏi)\s*:\s*(.+)$/i;

/** A starting topic for a new project: the thesis line, else the title (the person edits it). */
export function ideaFromMarkdown(md: string): string {
  let title = "";
  for (const line of md.split(/\r?\n/)) {
    const t = THESIS.exec(line);
    if (t) return oneLine(t[2]);
    if (!title && /^#\s+/.test(line)) title = oneLine(line.replace(/^#\s+/, ""));
    if (/^##\s+/.test(line)) break;
  }
  return title;
}

export function byteLength(s: string): number {
  return new TextEncoder().encode(s).length;
}

/** Save text as a file in the browser (the template download). */
export function downloadText(filename: string, text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: "text/markdown;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Text the new-project form hands to the project's Draft page when its import failed. */
const PENDING_KEY = (projectId: string) => `yta:pending-import:${projectId}`;
export function storePendingImport(projectId: string, value: { mode: "script" | "notes"; markdown: string }) {
  try {
    sessionStorage.setItem(PENDING_KEY(projectId), JSON.stringify(value));
  } catch {
    /* storage blocked: the person pastes the text again */
  }
}
export function takePendingImport(projectId: string): { mode: "script" | "notes"; markdown: string } | null {
  try {
    const raw = sessionStorage.getItem(PENDING_KEY(projectId));
    if (!raw) return null;
    sessionStorage.removeItem(PENDING_KEY(projectId));
    const v = JSON.parse(raw);
    return v && typeof v.markdown === "string" && (v.mode === "script" || v.mode === "notes") ? v : null;
  } catch {
    return null;
  }
}
