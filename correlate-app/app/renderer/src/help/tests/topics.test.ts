/**
 * TEST-000445-sJpO9KMY (FR-000440-sJpO9KMY): every dialog has a summary and a
 * section of a guide, and the guides built in are those of `docs/`.
 */
import { globSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
// @ts-expect-error: a plain JavaScript build script, without type declarations.
import { generatedGuides } from "../../../../build/build-help.js";
import { GUIDE_PAGES } from "../guides.generated.js";
import { searchGuides } from "../search.js";
import { TOPICS } from "../topics.js";

const src = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

describe("TEST-000445-sJpO9KMY: every dialog's help", () => {
  const dialogs = globSync("**/*.tsx", { cwd: src })
    .filter((file) => !file.includes("tests"))
    .flatMap((file) =>
      [...readFileSync(path.join(src, file), "utf8").matchAll(/<Dialog\s([^>]*?\bid="([^"]+)")?/g)]
        .filter(() => file !== path.join("components", "Dialog.tsx"))
        .map((m) => ({ file, id: m[2] })),
    );

  it("is there for each dialog of the app, and for nothing else", () => {
    expect(dialogs.length).toBeGreaterThan(25);
    expect(dialogs.filter((d) => d.id === undefined)).toEqual([]);
    expect([...new Set(dialogs.map((d) => d.id))].sort()).toEqual(
      Object.keys(TOPICS)
        .filter((topic) => !topic.includes(":"))
        .sort(),
    );
  });

  it.each(Object.entries(TOPICS))("%s: a short summary, and a heading its guide has", (_id, t) => {
    expect(t.summary).toMatch(/^([A-Z]|correlate ).{20,240}\.$/);
    const guide = GUIDE_PAGES.find((g) => g.file === t.guide);
    expect(guide?.sections.map((s) => s.id)).toContain(t.section);
  });

  it("opens the guides as they are in docs/ (npm run help)", () => {
    expect(readFileSync(path.join(src, "help/guides.generated.ts"), "utf8")).toBe(
      generatedGuides(),
    );
  });
});

describe("TEST-000446-sJpO9KMY: searching the guides", () => {
  it("finds the sections with every word, a title's first, with the words around the match", () => {
    const found = searchGuides(GUIDE_PAGES, "sub-sump host");
    expect(found[0]).toMatchObject({
      place: { guide: "streams.md", section: "add-a-sub-sump-to-a-host" },
      title: "Add a sub-Sump to a host",
    });
    expect(found.every((f) => f.excerpt.length > 10)).toBe(true);
    expect(searchGuides(GUIDE_PAGES, "sub-sump zzz")).toEqual([]);
    expect(searchGuides(GUIDE_PAGES, "  ")).toEqual([]);
  });
});
