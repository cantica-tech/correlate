/**
 * The detached sidebar's own window, as narrow as it opens (260px): every
 * dialog it can show fits it, buttons included, and Save Project's shortcut
 * works there though the window has no menu bar.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { ElectronApplication, Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildBundles, create, cutOff, headless, row, start } from "./harness.js";

/** A name with nowhere to break, longer than the window is wide. */
const LONG = "checkout-latency-investigation-2026-12-30-production";

describe.skipIf(headless)("the detached sidebar's window", () => {
  let home: string;
  let app: ElectronApplication;
  let sidebar: Page;

  beforeAll(async () => {
    home = mkdtempSync(path.join(tmpdir(), "correlate-detached-"));
    buildBundles();
    const started = await start(home);
    app = started.app;
    const opened = app.waitForEvent("window");
    await started.main.locator('#action-bar [data-dock-to="detached"]').click();
    sidebar = await opened;
    await sidebar.waitForSelector("#action-bar .pn-toolbar");
  }, 120_000);
  afterAll(async () => {
    await app?.close();
    rmSync(home, { recursive: true, force: true });
  });

  it("BUG-000123: shows the whole of a delete's confirmation, whose buttons can be clicked", async () => {
    await create(sidebar, LONG);
    await row(sidebar, LONG).focus();
    await sidebar.keyboard.press("Delete");
    const dialog = sidebar.locator("#dlg-confirm-delete[open]");
    await dialog.waitFor();
    expect(await sidebar.evaluate(() => innerWidth)).toBeLessThan(300);
    expect(await cutOff(sidebar)).toEqual([]);
    await dialog.getByRole("button", { name: /^Delete/ }).click();
    await row(sidebar, LONG).waitFor({ state: "detached" });
  }, 60_000);

  // 260px as it opens; Windows takes its borders from that, and draws wider text.
  it.each([260, 200])(
    "BUG-000123: fits every other dialog it has, at %ipx",
    async (width) => {
      await app.evaluate(({ BrowserWindow }, to) => {
        const windows = BrowserWindow.getAllWindows();
        const [narrow] = windows.sort((a, b) => a.getContentSize()[0] - b.getContentSize()[0]);
        narrow.setContentSize(to, 680);
      }, width);
      await expect.poll(() => sidebar.evaluate(() => innerWidth), { timeout: 5_000 }).toBe(width);
      const ids = await sidebar.locator("dialog").evaluateAll((all) => all.map((d) => d.id));
      expect(ids.length).toBeGreaterThan(5);
      const found: Record<string, string[]> = {};
      for (const id of ids) {
        const dialog = sidebar.locator(`dialog[id="${id}"]`);
        await dialog.evaluate((d) => (d as HTMLDialogElement).showModal());
        const cut = await cutOff(sidebar);
        if (cut.length > 0) found[id] = cut;
        await dialog.evaluate((d) => (d as HTMLDialogElement).close());
      }
      expect(found).toEqual({});
    },
    60_000,
  );

  it("BUG-000124: saves the selected project with ⌘S or Ctrl+S", async () => {
    await create(sidebar, "Atlas");
    await row(sidebar, "Atlas").focus();
    // A change to save: its new name.
    await sidebar.keyboard.press("F2");
    await sidebar.getByRole("textbox", { name: "New name for Atlas" }).fill("Globe");
    await sidebar.keyboard.press("Enter");
    await row(sidebar, "Globe").waitFor();
    // The row can have its new name before the editor closes, which keeps every
    // key pressed until then.
    await sidebar.getByRole("textbox", { name: /^New name for/ }).waitFor({ state: "detached" });
    // What the page made of the key, for when the save is not said.
    await sidebar.evaluate(() => {
      window.addEventListener("keydown", (e) => {
        if (e.key.toLowerCase() === "s")
          document.body.dataset.pressed = `ctrl ${e.ctrlKey}, meta ${e.metaKey}, taken ${e.defaultPrevented}`;
      });
    });
    await sidebar.keyboard.press("ControlOrMeta+s");
    const pressed = await sidebar.evaluate(() => document.body.dataset.pressed);
    // Windows can take its time to write the store.
    await expect
      .poll(() => sidebar.evaluate(() => window.correlate?.status.history()), {
        timeout: 15_000,
        message: `the key as the page had it: ${pressed}`,
      })
      .toContainEqual(expect.objectContaining({ text: "Saved Globe." }));
  }, 60_000);
});
