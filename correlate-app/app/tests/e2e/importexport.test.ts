/**
 * An export that fails and an import, in the running app (REQ-000110-sJpO9KMY,
 * REQ-000112-sJpO9KMY):
 *
 * - TEST-000360-sJpO9KMY (br-EXPORT-000002): Export Metrics… on a shown file
 *   asks where, and when the write fails the History says so and nothing is
 *   left where it would have gone, whole or partial;
 * - TEST-000362-sJpO9KMY (br-ANLYS-000009): Import Metrics File… with a cttc
 *   file, a damaged one and one of the app's own says what was imported and
 *   what was skipped and why, and the copies join Kept Files.
 * - TEST-000388-sJpO9KMY (FR-000387): Import Metrics File… on a project's
 *   menu puts the copy in that project's Metrics.
 *
 * - TEST-000458, TEST-000460-sJpO9KMY (FR-000454, FR-000456): Export
 *   Project… writes an encrypted file and shows its key once; Import
 *   Project… refuses another key and opens it with its own.
 *
 * The system's file dialogs answer on their own; each test has its own home.
 */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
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

  it("TEST-000362-sJpO9KMY: Import Metrics File… says what it imported and skipped, and the copies join Kept Files", async () => {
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
      await row(main, "Kept Files")
        .waitFor({ timeout: 10_000 })
        .catch(() => {});
      await fileMenu(main, "import-cttc");
      const line = await said(main, /cttc file/);
      expect(line).toMatch(/^Imported 1 cttc file\b/);
      expect(line).toMatch(/broken\.cttc-record skipped: \S/);
      // The copies are in Kept Files, the originals untouched.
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
      // Not in Kept Files; the original untouched.
      const orphaned = path.join(home, ".correlate", "metrics", ".orphaned");
      expect(existsSync(orphaned) ? readdirSync(orphaned) : []).toEqual([]);
      expect(existsSync(file)).toBe(true);
    } finally {
      await app.close();
    }
  }, 120_000);

  it("TEST-000458, TEST-000460-sJpO9KMY: Export Project… writes an encrypted file whose key, shown once, opens it again", async () => {
    const { app, main } = await start(home);
    const file = path.join(home, "out", "Payments.correlate-project");
    mkdirSync(path.dirname(file), { recursive: true });
    const PASS = "a passphrase of the test";
    /** The vault's passphrase, where the system keeps none for the app. */
    const passphrase = async (ready: () => Promise<boolean>) => {
      const vault = main.locator("#dlg-vault");
      await expect
        .poll(async () => (await vault.isVisible()) || (await ready()), { timeout: 30_000 })
        .toBe(true);
      if (!(await vault.isVisible())) return;
      await main.locator("#vault-passphrase").fill(PASS);
      await main.locator("#vault-confirmation").fill(PASS);
      await main.locator("#vault-ok").click();
    };
    try {
      await app.evaluate(({ dialog }, file) => {
        dialog.showSaveDialog = (async () => ({ canceled: false, filePath: file })) as never;
        dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [file] })) as never;
      }, file);
      await create(main, "Payments");
      const metrics = path.join(home, ".correlate", "metrics");
      writeFileSync(path.join(metrics, "Payments", "trip.recording"), archive());
      await main.getByRole("button", { name: /^Refresh/ }).click();
      await main.locator('[role="treeitem"][aria-label="trip.recording"]').waitFor();

      await main.getByRole("button", { name: /^Export the selected project/ }).click();
      await main.locator("#ep-metrics").check();
      await main.locator("#ep-export").click();
      const shown = main.locator("#ep-key");
      await passphrase(() => shown.isVisible());
      await shown.waitFor({ timeout: 30_000 });
      const key = await shown.inputValue();
      // Escape does not take the key away: only Done does.
      for (let i = 0; i < 3; i += 1) await main.keyboard.press("Escape");
      await main.waitForTimeout(300);
      expect(await shown.isVisible()).toBe(true);
      expect(key).toMatch(/^CPK1(-[0-9A-Z]{4}){9}$/);
      await main.locator("#ep-done").click();
      await said(main, /^Exported Payments, encrypted,/);
      expect((await history(main)).join("\n")).not.toContain(key.slice(5, 14));
      // Nothing of the project can be read in the file.
      const bytes = readFileSync(file);
      expect(bytes.subarray(0, 18).toString()).toBe("correlate-project\n");
      expect(bytes.includes("Payments")).toBe(false);

      await main.getByRole("button", { name: /^Import a project/ }).click();
      await main.locator("#ik-key").fill(`${key.slice(0, -1)}${key.endsWith("0") ? "1" : "0"}`);
      await main.locator("#ik-open").click();
      await expect.poll(() => main.locator("#ik-error").textContent()).not.toBe("");
      await main.locator("#ik-key").fill(key.toLowerCase());
      await main.locator("#ik-open").click();
      // The name is taken: another is suggested in place.
      const name = main.getByRole("textbox", { name: "Imported project name" });
      await name.waitFor({ timeout: 30_000 });
      expect(await name.inputValue()).toBe("Payments (2)");
      // The key's dialog, closing, neither takes the focus nor says it was cancelled.
      await main.waitForTimeout(300);
      expect(await name.evaluate((el) => el === document.activeElement)).toBe(true);
      expect(await history(main)).not.toContain("Nothing was imported.");
      await name.press("Enter");
      await row(main, "Payments (2)").waitFor({ timeout: 30_000 });
      expect(readFileSync(path.join(metrics, "Payments (2)", "trip.recording"))).toEqual(
        readFileSync(path.join(metrics, "Payments", "trip.recording")),
      );
    } finally {
      await app.close();
    }
  }, 120_000);
});
