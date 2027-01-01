/**
 * Help and the version in the running app (REQ-000140-sJpO9KMY):
 *
 * - TEST-000436-sJpO9KMY (FR-000431): Help > correlate-app Help opens the
 *   guides in one window of their own, whose links lead from one to the next;
 *   asked again it is that window, and it closes with the main one;
 * - TEST-000437-sJpO9KMY (FR-000432): the version is at the foot of
 *   Preferences' left column, and opens About.
 *
 * And a dialog's question mark (REQ-000145-sJpO9KMY): TEST-000447 (FR-000441,
 * FR-000442).
 */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Page } from "playwright-core";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { APP, buildBundles, create, headless, row, start } from "./harness.js";

let home: string;
beforeAll(() => buildBundles(), 60_000);
beforeEach(() => {
  home = mkdtempSync(path.join(tmpdir(), "correlate-help-"));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

/** Choose Help > correlate-app Help. */
async function help(main: Page): Promise<void> {
  await main.locator('#menubar [data-menu="help"] > .menu-label').click();
  await main.locator('#menubar [data-action="help"]').click();
}

describe.skipIf(headless)("REQ-000140-sJpO9KMY: help and the version, in the app", () => {
  it("TEST-000436-sJpO9KMY: Help opens the guides in one window, which closes with the main one", async () => {
    const { app, main } = await start(home);
    try {
      const opened = app.waitForEvent("window");
      await help(main);
      const guides = await opened;
      await guides.waitForLoadState("domcontentloaded");
      expect(await guides.title()).toBe("Getting started - correlate-app Help");
      if (process.env.CORRELATE_HELP_SHOT)
        await guides.screenshot({ path: process.env.CORRELATE_HELP_SHOT });
      await guides.locator('main a[href="projects.html"]').click();
      await guides.waitForURL(/help\/projects\.html$/);
      expect(await guides.locator("h1").textContent()).toBe("Projects, Sumps and metrics");
      await help(main);
      await main.waitForTimeout(500);
      expect(app.windows()).toHaveLength(2);
      const closed = guides.waitForEvent("close");
      await main.close();
      await closed;
    } finally {
      await app.close().catch(() => {});
    }
  }, 60_000);

  it("TEST-000437-sJpO9KMY: Preferences say the version, which opens About", async () => {
    const { version } = JSON.parse(readFileSync(path.join(APP, "package.json"), "utf8"));
    const { app, main } = await start(home);
    try {
      await app.evaluate(({ dialog }) => {
        dialog.showMessageBox = (async (...args: unknown[]) => {
          (globalThis as { asked?: unknown }).asked = args[args.length - 1];
          return { response: 0, checkboxChecked: false };
        }) as never;
      });
      await main.getByRole("button", { name: "Preferences" }).click();
      const line = main.locator("#preferences-version");
      await line.waitFor();
      expect(await line.textContent()).toBe(`Version ${version}`);
      if (process.env.CORRELATE_PREFS_SHOT)
        await main.screenshot({ path: process.env.CORRELATE_PREFS_SHOT });
      await line.click();
      await expect
        .poll(() =>
          app.evaluate(() => (globalThis as { asked?: { detail: string } }).asked?.detail),
        )
        // Its own version is the build stamp's, which a checkout may keep from an earlier build.
        .toMatch(/^Version \d/);
    } finally {
      await app.close();
    }
  }, 60_000);
});

describe.skipIf(headless)("REQ-000145-sJpO9KMY: a dialog's question mark, in the app", () => {
  /** Save a screenshot of `page` when a folder for them is given. */
  const shot = async (page: Page, name: string) => {
    if (process.env.CORRELATE_HELP_SHOTS)
      await page.screenshot({ path: path.join(process.env.CORRELATE_HELP_SHOTS, `${name}.png`) });
  };

  it("TEST-000447-sJpO9KMY: explains the form, opens its guide where the data shows, and comes back", async () => {
    const { app, main } = await start(home);
    try {
      await create(main, "Payments");
      await row(main, "Payments").click({ button: "right" });
      await main.getByRole("menuitem", { name: "New Log Sump…" }).click();
      // A first Sump asks for the key vault's passphrase where there is no keychain.
      const vault = main.locator("#dlg-vault[open]");
      const dialog = main.locator("dialog[open]:not(#dlg-vault)");
      await dialog.waitFor();
      if (await vault.count()) {
        await main.locator("#vault-passphrase").fill("correct horse battery");
        await main.locator("#vault-confirmation").fill("correct horse battery");
        await main.locator("#vault-ok").click();
        await vault.waitFor({ state: "detached" });
      }
      const mark = dialog.locator(".dlg-help");
      await mark.hover();
      const tip = main.getByRole("tooltip");
      await tip.waitFor();
      // Whole within the window, and over the dialog.
      const inside = await tip.evaluate((el) => {
        const r = el.getBoundingClientRect();
        return r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight;
      });
      expect(inside).toBe(true);
      await shot(main, "tip");
      const field = dialog.locator("input[type=text]:visible, input:not([type]):visible").first();
      await field.fill("half done");
      await mark.click();
      await main.locator("#main-content #help-view #add-a-log-sump").waitFor();
      expect(await dialog.count()).toBe(0);
      // It covers the data and nothing else.
      const box = (s: string) => main.locator(s).boundingBox();
      expect(await box("#help-view")).toEqual(await box("#main-content"));
      await shot(main, "help");
      await main.locator("#help-search").fill("sub-sump");
      await main.locator(".help-found button").first().waitFor();
      await shot(main, "search");
      await main.locator("#help-close").click();
      await dialog.waitFor();
      expect(await field.inputValue()).toBe("half done");
      await main.keyboard.press("Escape");
      await main.getByRole("button", { name: "Preferences" }).click();
      await main.locator("#dlg-preferences[open]").waitFor();
      await shot(main, "preferences");
    } finally {
      await app.close();
    }
  }, 60_000);

  it("TEST-000447-sJpO9KMY: from the detached sidebar, opens in the main window", async () => {
    const { app, main } = await start(home);
    try {
      const opened = app.waitForEvent("window");
      await main.locator('#action-bar [data-dock-to="detached"]').click();
      const sidebar = await opened;
      await sidebar.waitForSelector("#action-bar .pn-toolbar");
      await create(sidebar, "Payments");
      await row(sidebar, "Payments").focus();
      await sidebar.keyboard.press("Delete");
      const dialog = sidebar.locator("#dlg-confirm-delete[open]");
      await dialog.locator(".dlg-help").click();
      await main.locator("#help-view #projects").waitFor();
      expect(await dialog.count()).toBe(1);
      await shot(main, "detached-main");
      await shot(sidebar, "detached-side");
      await main.locator("#help-close").click();
      await main.locator("#help-view").waitFor({ state: "detached" });
    } finally {
      await app.close();
    }
  }, 60_000);
});
