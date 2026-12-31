#!/usr/bin/env node
/**
 * Builds the guides into the app's help (REQ-000140-sJpO9KMY): each guide of
 * `../docs` listed in `GUIDES`, one source for both apps. Desktop: a page
 * each in `renderer/dist/help/`, with the app's design tokens, shown in a
 * window of its own with no network. Given a folder as its argument (the
 * VS Code extension's), the guides are copied there as they are, for
 * VS Code's own Markdown preview.
 */
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { Marked } from "marked";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const DOCS = path.join(ROOT, "../docs");

/** The guides, in the order help lists them; the first is where it opens. */
export const GUIDES = /** @type {const} */ ([
  "help.md",
  "projects.md",
  "streams.md",
  "charts.md",
  "logs.md",
  "events.md",
  "preferences.md",
  "store-recovery.md",
]);

/** Text made safe in an element or a quoted attribute. @param {string} text */
const escapeHtml = (text) => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** A heading's address in its page, as GitHub and VS Code make it. @param {string} text */
export function slug(text) {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, "")
    .trim()
    .replace(/\s/g, "-");
}

/** A guide's title: its first heading. @param {string} markdown */
export function titleOf(markdown) {
  const title = /^# (.+)$/m.exec(markdown)?.[1];
  if (!title) throw new Error("a guide has no title (a line starting with '# ')");
  return title;
}

/**
 * A guide's page: its Markdown as HTML, links to the other guides kept
 * between their pages, and the list of guides beside it. A link to a guide
 * help does not have throws, so that none leads nowhere.
 * @param {string} name the guide's file, one of `titles`
 * @param {string} markdown
 * @param {Record<string, string>} titles every guide's title, by file
 */
export function helpPage(name, markdown, titles) {
  /** @param {string} file */
  const page = (file) => file.replace(/\.md$/, ".html");
  const marked = new Marked({
    renderer: {
      heading({ tokens, depth }) {
        const text = this.parser.parseInline(tokens);
        const id = slug(this.parser.parseInline(tokens, this.parser.textRenderer));
        return `<h${depth} id="${escapeHtml(id)}">${text}</h${depth}>\n`;
      },
      // The guides are ours, but nothing in them is markup of their own.
      html: ({ text }) => escapeHtml(text),
    },
    walkTokens(token) {
      if (token.type !== "link" || /^(https?:|#)/.test(token.href)) return;
      const [file = "", hash] = token.href.split("#");
      if (!(file in titles)) throw new Error(`${name} links to ${file}, which help does not have`);
      token.href = page(file) + (hash ? `#${hash}` : "");
    },
  });
  const body = marked.parse(markdown, { async: false });
  const nav = Object.entries(titles)
    .map(
      ([file, title]) =>
        `<li><a href="${page(file)}"${file === name ? ' aria-current="page"' : ""}>${escapeHtml(title)}</a></li>`,
    )
    .join("\n        ");
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'self'" />
    <title>${escapeHtml(titles[name] ?? "")} - correlate-app Help</title>
    <link rel="stylesheet" href="help.css" />
  </head>
  <body>
    <nav aria-label="Guides">
      <ul>
        ${nav}
      </ul>
    </nav>
    <main>
${body}    </main>
  </body>
</html>
`;
}

/** Build the pages into `out`. @param {string} out */
export async function buildPages(out) {
  const guides = GUIDES.map((name) => ({
    name,
    markdown: readFileSync(path.join(DOCS, name), "utf8"),
  }));
  const titles = Object.fromEntries(guides.map((g) => [g.name, titleOf(g.markdown)]));
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  for (const { name, markdown } of guides)
    writeFileSync(path.join(out, name.replace(/\.md$/, ".html")), helpPage(name, markdown, titles));
  await build({
    entryPoints: [path.join(ROOT, "renderer/src/help/help.css")],
    outfile: path.join(out, "help.css"),
    bundle: true,
    logLevel: "warning",
  });
}

/** Copy the guides themselves into `out`. @param {string} out */
export function copyGuides(out) {
  mkdirSync(out, { recursive: true });
  for (const name of GUIDES) copyFileSync(path.join(DOCS, name), path.join(out, name));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const folder = process.argv[2];
  if (folder) copyGuides(path.resolve(folder));
  else await buildPages(path.join(ROOT, "renderer/dist/help"));
}
