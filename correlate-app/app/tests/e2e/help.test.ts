/**
 * Help and the version in the running app (REQ-000140-sJpO9KMY):
 *
 * - TEST-000436-sJpO9KMY (FR-000431): Help > correlate-app Help opens the
 *   guides in one window of their own, whose links lead from one to the next;
 *   asked again it is that window, and it closes with the main one;
 * - TEST-000437-sJpO9KMY (FR-000432): the version is at the foot of
 *   Preferences' left column, and opens About.
 */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Page } from "playwright-core";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { APP, buildBundles, headless, start } from "./harness.js";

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
