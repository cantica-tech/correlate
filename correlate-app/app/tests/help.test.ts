/**
 * TEST-000436-sJpO9KMY (FR-000431-sJpO9KMY): the guides as help pages: what
 * they say as HTML, their links leading to a page and heading that exist, and
 * none of their text taken as markup.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { GUIDES, helpPage, slug, titleOf } from "../build/build-help.js";

const docs = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../docs");
const text = Object.fromEntries(
  GUIDES.map((name) => [name, readFileSync(path.join(docs, name), "utf8")]),
) as Record<string, string>;
const titles = Object.fromEntries(Object.entries(text).map(([n, md]) => [n, titleOf(md)]));
const pages = Object.fromEntries(
  Object.entries(text).map(([n, md]) => [n.replace(/\.md$/, ".html"), helpPage(n, md, titles)]),
);

describe("TEST-000436-sJpO9KMY: the help pages", () => {
  it("each list every guide, this one as the current one", () => {
    for (const [name, page] of Object.entries(pages)) {
      for (const other of Object.keys(pages)) expect(page).toContain(`<a href="${other}"`);
      expect(page).toContain(`<a href="${name}" aria-current="page">`);
    }
  });

  it("link only to pages and headings that are there", () => {
    let links = 0;
    for (const [name, page] of Object.entries(pages))
      for (const [, href = ""] of page.matchAll(/<a href="([^"]*)"/g)) {
        if (/^https?:/.test(href)) continue;
        const [file, hash] = href.split("#");
        const target = pages[file || name];
        expect(target, `${name}: ${href}`).toBeDefined();
        if (hash) expect(target, `${name}: ${href}`).toContain(`id="${hash}"`);
        links++;
      }
    expect(links).toBeGreaterThan(GUIDES.length * GUIDES.length);
  });

  it("refuse a link to a guide help does not have", () => {
    expect(() => helpPage("a.md", "# A\n\n[B](b.md)", { "a.md": "A" })).toThrow(
      "a.md links to b.md, which help does not have",
    );
  });

  it("show markup in a guide as text", () => {
    const page = helpPage("a.md", "# A <b>\n\n<script>x</script>", { "a.md": "A <b>" });
    expect(page).not.toContain("<script>");
    expect(page).toContain("&#60;script&#62;");
  });

  it("address headings as GitHub and VS Code do", () => {
    expect(slug("Updates and Sump upgrades")).toBe("updates-and-sump-upgrades");
    expect(slug("What's new, in 0.1.3?")).toBe("whats-new-in-013");
  });
});
