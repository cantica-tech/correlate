/**
 * An automated accessibility scan of the redesigned sidebar and tabs
 * (correlate-sidebar Phase 6, REQ-000083-sJpO9KMY; design section 7): axe-core
 * scans the main window with a project's tab and a file's tab, each project
 * dialog, and the detached sidebar, in light and dark. Serious and critical
 * violations fail; the others are printed for review.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import AxeBuilder from "@axe-core/playwright";
import type { Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { archive, bringBack, buildBundles, create, headless, row, start } from "./harness.js";

let home: string;
beforeAll(() => {
  home = mkdtempSync(path.join(tmpdir(), "correlate-a11y-"));
  buildBundles();
}, 60_000);
afterAll(() => rmSync(home, { recursive: true, force: true }));

/**
 * Findings kept on purpose, each with its reason. Anything else serious
 * fails. The light theme's faint text and the charts' unreachable scrolling
 * area, once listed here, were fixed by `RM-000094-sJpO9KMY` (the darker
 * `--muted` and `--accent` recorded in renderer/src/theme/departures.ts; a
 * focusable, named `#charts`).
 */
const KNOWN: { rule: string; target: RegExp }[] = [
  // A tree row's name is its own label, its children's text aside (the
  // WAI-ARIA tree pattern); this experimental rule reads all of it.
  { rule: "label-content-name-mismatch", target: /^div\[(data-id|aria-label)=/ },
];

/** Scan `page` (or the part `include` names); serious and critical violations are returned. */
async function scan(page: Page, what: string, include?: string): Promise<string[]> {
  // Legacy mode scans within the page: Electron cannot open the extra page
  // the default mode uses for frames, and these windows have none.
  let builder = new AxeBuilder({ page: page as never })
    .setLegacyMode(true)
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]);
  if (include) builder = builder.include(include);
  const { violations } = await builder.analyze();
  const found: string[] = [];
  for (const v of violations) {
    const nodes = v.nodes
      .map((n) => n.target.join(" "))
      .filter((target) => !KNOWN.some((k) => k.rule === v.id && k.target.test(target)));
    if (nodes.length === 0) continue;
    if (v.impact === "serious" || v.impact === "critical")
      found.push(`${what}: ${v.impact} ${v.id}: ${v.help}: ${nodes.join("; ")}`);
    else console.info(`${what}: ${v.impact} ${v.id}: ${v.help} (${nodes.length})`);
  }
  return found;
}

describe.skipIf(headless)("REQ-000083-sJpO9KMY: no serious accessibility violation", () => {
  it("in the main window, its dialogs and the detached sidebar, light and dark", async () => {
    const { app, main } = await start(home);
    const found: string[] = [];
    try {
      await create(main, "Atlas");
      writeFileSync(path.join(home, ".correlate", "metrics", "Atlas", "trip.recording"), archive());
      await main.getByRole("button", { name: /^Refresh/ }).click();
      const file = main.locator('[role="treeitem"][aria-label="trip.recording"] > .pn-row');
      await file.dblclick();
      await main.getByRole("tab", { name: /^trip\.recording/ }).waitFor();
      for (const theme of ["light", "dark"] as const) {
        await main.evaluate((t) => window.correlate?.theme.set(t), theme);
        // The sidebar, the tab strip and the file's view.
        found.push(...(await scan(main, `main window, a file's tab, ${theme}`)));
        await main.getByRole("tab", { name: /^Atlas/ }).click();
        found.push(...(await scan(main, `main window, a project's tab, ${theme}`)));
        await file.click();
        // The project's menu, and the delete confirmation.
        await row(main, "Atlas").click({ button: "right" });
        await main.locator('#ctxmenu [role="menuitem"]').first().waitFor();
        found.push(...(await scan(main, `the project menu, ${theme}`, "#ctxmenu")));
        await main.keyboard.press("Escape");
        await row(main, "Atlas").focus();
        await main.keyboard.press("Delete");
        await main.locator("#dlg-confirm-delete[open]").waitFor();
        found.push(
          ...(await scan(main, `the delete confirmation, ${theme}`, "#dlg-confirm-delete")),
        );
        await main.keyboard.press("Escape");
        // Export Project… (REQ-000149-sJpO9KMY).
        await main.getByRole("button", { name: /^Export the selected project/ }).click();
        await main.locator("#dlg-export-project[open]").waitFor();
        found.push(...(await scan(main, `Export Project…, ${theme}`, "#dlg-export-project")));
        await main.keyboard.press("Escape");
        // New Project's naming.
        await main.getByRole("button", { name: "Create a new project" }).click();
        await main.getByRole("textbox", { name: "New project name" }).waitFor();
        found.push(...(await scan(main, `new project naming, ${theme}`, "#action-bar")));
        await main.keyboard.press("Escape");
      }
      // The detached sidebar.
      const detached = app.waitForEvent("window");
      await main.locator('#action-bar [data-dock-to="detached"]').click();
      const sidebar = await detached;
      await sidebar.waitForSelector("#action-bar .pn-toolbar");
      found.push(...(await scan(sidebar, "the detached sidebar")));
      await bringBack(sidebar);
    } finally {
      await app.close();
    }
    expect(found).toEqual([]);
  }, 180_000);
});
