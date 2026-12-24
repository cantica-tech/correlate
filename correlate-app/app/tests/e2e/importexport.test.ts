/**
 * An export that fails and an import, in the running app (REQ-000110-sJpO9KMY,
 * REQ-000112-sJpO9KMY):
 *
 * - TEST-000360-sJpO9KMY (br-EXPORT-000002): Export Metrics… on a shown file
 *   asks where, and when the write fails the History says so and nothing is
 *   left where it would have gone, whole or partial;
 * - TEST-000362-sJpO9KMY (br-ANLYS-000009): Import Metrics File… with a cttc
 *   file, a damaged one and one of the app's own says what was imported and
 *   what was skipped and why, and the copies join Retained metrics.
 * - TEST-000388-sJpO9KMY (FR-000387): Import Metrics File… on a project's
 *   menu puts the copy in that project's Metrics.
 *
 * The system's file dialogs answer on their own; each test has its own home.
 */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Page } from "playwright-core";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { archive, buildBundles, create, headless, row, start } from "./harness.js";

let home: string;
beforeAll(() => buildBundles(), 60_000);
beforeEach(() => {
  home = mkdtempSync(path.join(tmpdir(), "correlate-importexport-"));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

/** What the status bar's History holds, as text. */
const history = async (main: Page): Promise<string[]> =>
  ((await main.evaluate(() => window.correlate?.status.history())) ?? []).map(
    (entry: { text: string }) => entry.text,
  );

/** Wait until the History holds a line matching `pattern`; that line. */
async function said(main: Page, pattern: RegExp): Promise<string> {
  let lines: string[] = [];
  try {
    await expect
      .poll(
        async () => {
          lines = await history(main);
          return lines.some((l) => pattern.test(l));
        },
        { timeout: 30_000 },
      )
      .toBe(true);
  } catch (error) {
    throw new Error(`${(error as Error).message}\n${JSON.stringify(lines)}`);
  }
  return lines.find((l) => pattern.test(l)) ?? "";
}

/** Run a File menu entry by its action. */
async function fileMenu(main: Page, action: string): Promise<void> {
  await main.locator('#menubar [data-menu="file"] > .menu-label').click();
  await main.locator(`#menubar [data-action="${action}"]`).click();
}

describe.skipIf(headless)("an export that fails and an import, in the app", () => {
  it("TEST-000360-sJpO9KMY: a failed Export Metrics… is said in the History and leaves nothing behind", async () => {
    const { app, main } = await start(home);
    // Where the save dialog points: a folder already stands at the file's
    // path, so the file is written beside it whole, then cannot replace it.
    const out = path.join(home, "out");
    const target = path.join(out, "trip-metrics.txt");
    mkdirSync(target, { recursive: true });
    try {
      await app.evaluate(({ dialog }, file) => {
        dialog.showSaveDialog = (async () => ({ canceled: false, filePath: file })) as never;
      }, target);
      // A file shown in the analysis view, from a project's Metrics.
      await create(main, "Atlas");
      writeFileSync(path.join(home, ".correlate", "metrics", "Atlas", "trip.recording"), archive());
      await main.getByRole("button", { name: /^Refresh/ }).click();
      const fileRow = main.locator('[role="treeitem"][aria-label="trip.recording"]');
      await fileRow.waitFor();
      await fileRow.dblclick();
      await main.getByRole("tab", { name: /^trip\.recording/ }).waitFor();
      await fileMenu(main, "export-metrics");
      await main.locator("#dlg-export-metrics-next").click();
      await main.locator("#dlg-export-metrics-export").click();
      const line = await said(main, /^metrics export failed: /);
      expect(line.length).toBeGreaterThan("metrics export failed: ".length);
      // Nothing written there: the folder as it was, no temporary file beside it.
      expect(readdirSync(out)).toEqual(["trip-metrics.txt"]);
      expect(readdirSync(target)).toEqual([]);
      expect((await history(main)).some((l) => l.startsWith("metrics exported:"))).toBe(false);
    } finally {
      await app.close();
    }
  }, 120_000);

  it("TEST-000362-sJpO9KMY: Import Metrics File… says what it imported and skipped, and the copies join Retained metrics", async () => {
    const { app, main } = await start(home);
    const from = path.join(home, "incoming");
    mkdirSync(from, { recursive: true });
    const chosen = [
      // cttc's archive, converted on import.
      path.join(from, "old.cttc-record"),
      // Not a zip at all: skipped, with why.
      path.join(from, "broken.cttc-record"),
      // One of the app's own, copied as it is.
      path.join(from, "mine.recording"),
    ];
    writeFileSync(chosen[0], archive());
    writeFileSync(chosen[1], "not a recording");
    writeFileSync(chosen[2], archive());
    try {
      await app.evaluate(({ dialog }, files) => {
        dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: files })) as never;
      }, chosen);
      await row(main, "Retained metrics")
        .waitFor({ timeout: 10_000 })
        .catch(() => {});
      await fileMenu(main, "import-cttc");
      const line = await said(main, /cttc file/);
      expect(line).toMatch(/^Imported 1 cttc file\b/);
      expect(line).toMatch(/broken\.cttc-record skipped: \S/);
      // The copies are in Retained metrics, the originals untouched.
      const orphaned = path.join(home, ".correlate", "metrics", ".orphaned");
      await expect
        .poll(() => (existsSync(orphaned) ? readdirSync(orphaned).sort() : []), {
          timeout: 30_000,
        })
        .toEqual(expect.arrayContaining([expect.stringMatching(/^mine.*\.recording$/)]));
      const copies = readdirSync(orphaned);
      expect(
        copies.some((f) => /^old.*\.recording$/.test(f)),
        JSON.stringify(copies),
      ).toBe(true);
      expect(copies.some((f) => f.startsWith("broken"))).toBe(false);
      expect(readdirSync(from).sort()).toEqual(
        expect.arrayContaining(["broken.cttc-record", "mine.recording", "old.cttc-record"]),
      );
      // And the tree shows them there.
      await main
        .locator('[role="treeitem"][aria-label^="mine"]')
        .first()
        .waitFor({ timeout: 30_000 });
    } finally {
      await app.close();
    }
  }, 120_000);

  it("TEST-000388-sJpO9KMY: Import Metrics File… on a project's menu copies into its Metrics", async () => {
    const { app, main } = await start(home);
    const from = path.join(home, "incoming");
    mkdirSync(from, { recursive: true });
    const file = path.join(from, "run.recording");
    writeFileSync(file, archive());
    try {
      await app.evaluate(
        ({ dialog }, files) => {
          dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: files })) as never;
        },
        [file],
      );
      await create(main, "Payments");
      // The project's own line: its expanded row also holds its children's.
      await row(main, "Payments").locator(".pn-row").first().click({ button: "right" });
      await main.locator('#ctxmenu [role="menuitem"]', { hasText: "Import Metrics File…" }).click();
      await said(main, /into Payments's Metrics/);
      const metrics = path.join(home, ".correlate", "metrics", "Payments");
      await expect
        .poll(() => (existsSync(metrics) ? readdirSync(metrics) : []), { timeout: 30_000 })
        .toEqual(expect.arrayContaining([expect.stringMatching(/^run.*\.recording$/)]));
      // Not in Retained metrics; the original untouched.
      const orphaned = path.join(home, ".correlate", "metrics", ".orphaned");
      expect(existsSync(orphaned) ? readdirSync(orphaned) : []).toEqual([]);
      expect(existsSync(file)).toBe(true);
    } finally {
      await app.close();
    }
  }, 120_000);
});
