/** Turns extracted pages into retrieval chunks that keep their page number and section. */
export type Page = { page: number; text: string };
export type Chunk = { id: string; page: number; section: string; text: string };

const RUNNING_HEADER = /^.*Dietary Guidelines for Americans, 2020-2025.*$/m;

/** The running header reads "Title | Section | Page N" (odd pages reverse the order). */
export function sectionOf(pageText: string): string | null {
  const line = pageText.match(RUNNING_HEADER)?.[0];
  if (!line || !line.includes("|")) return null;
  const part = line
    .split("|")
    .map((s) => s.trim())
    .find((s) => s && !/^Page [ivx\d]+\b/i.test(s) && !s.includes("Dietary Guidelines for Americans"));
  return part?.replace("Intr oduction", "Introduction") ?? null; // the PDF splits this word on some pages
}

export function cleanPage(text: string): string {
  return text
    .replace(RUNNING_HEADER, "")
    .replace(/-\n(?=[a-z])/g, "") // re-join words hyphenated across lines
    .replace(/\s*\n\s*/g, " ")
    .replace(/\s{2,}/g, " ")
    .trim();
}

/** Sentence-aligned chunks of about `target` characters, each starting with the previous chunk's last sentence. */
export function chunkPages(pages: Page[], target = 900): Chunk[] {
  const chunks: Chunk[] = [];
  let section = "Front matter";
  for (const p of pages) {
    section = sectionOf(p.text) ?? section;
    const text = cleanPage(p.text);
    if (text.length < 200) continue; // divider and cover pages
    const sentences = text.match(/[^.!?]+[.!?]+["”)]?\s*|[^.!?]+$/g) ?? [text];
    let current: string[] = [];
    let size = 0;
    let n = 0;
    const flush = () => {
      const body = current.join("").trim();
      if (body.length >= 80) chunks.push({ id: `p${p.page}-${n++}`, page: p.page, section, text: body });
    };
    for (const s of sentences) {
      if (size + s.length > target && size > 0) {
        flush();
        const overlap = current[current.length - 1] ?? "";
        current = overlap.length < target / 2 ? [overlap] : [];
        size = current.join("").length;
      }
      current.push(s);
      size += s.length;
    }
    flush();
  }
  return chunks;
}
