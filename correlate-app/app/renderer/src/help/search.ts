/** Searching the guides (REQ-000145-sJpO9KMY). */
import type { HelpPlace } from "./helpContext.js";

/** A guide, by its sections; the first is what comes before its first section. */
export interface Guide {
  file: string;
  title: string;
  sections: GuideSection[];
}

/** A heading of a guide and what follows it, to the next heading. */
export interface GuideSection {
  /** The heading's address. */
  id: string;
  title: string;
  /** As HTML, its heading included (`build/build-help.js`, from our guides only). */
  html: string;
  /** As plain text, its heading left out. */
  text: string;
}

/** A section found, with the words around the first match. */
export interface Found {
  place: Required<HelpPlace>;
  guide: string;
  title: string;
  excerpt: string;
}

/** The letters kept on each side of a match in its excerpt. */
const AROUND = 60;

/** The sections holding every word of `query`, those with one in their title first. */
export function searchGuides(guides: readonly Guide[], query: string): Found[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  const found: (Found & { inTitle: number })[] = [];
  for (const guide of guides)
    for (const section of guide.sections) {
      const title = section.title.toLowerCase();
      const text = section.text.toLowerCase();
      if (!words.every((w) => title.includes(w) || text.includes(w))) continue;
      const at = Math.max(0, Math.min(...words.map((w) => text.indexOf(w)).filter((i) => i >= 0)));
      const from = Number.isFinite(at) ? Math.max(0, at - AROUND) : 0;
      const to = Number.isFinite(at) ? at + AROUND : AROUND;
      found.push({
        place: { guide: guide.file, section: section.id },
        guide: guide.title,
        title: section.title,
        excerpt: `${from > 0 ? "…" : ""}${section.text.slice(from, to).trim()}${to < section.text.length ? "…" : ""}`,
        inTitle: words.filter((w) => title.includes(w)).length,
      });
    }
  return found.sort((a, b) => b.inTitle - a.inTitle).map(({ inTitle: _n, ...f }) => f);
}
