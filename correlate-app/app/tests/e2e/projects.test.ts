/**
 * The project panels in the real app (correlate-sidebar Phase 2, decision 13;
 * REQ-000064 to REQ-000066-sJpO9KMY): create, rename, save and delete a
 * project with the keyboard, its panel back after a restart, in the docked
 * sidebar and in the detached one.
 *
 * It builds the bundles (about a second), then runs the app from this folder
 * with a throwaway data folder and home, so the user's own projects, catalog
 * and settings are never read or written. Skipped on Linux without a display.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type {} from "../../renderer/src/shell/bridge.js";
import {
  archive,
  buildBundles,
  create,
  headless,
  row,
  start as startOn,
  storeText as storeOf,
} from "./harness.js";

let home: string;
const start = () => startOn(home);
const storeText = () => storeOf(home);

describe.skipIf(headless)("correlate-sidebar Phase 2: the project panels in the app", () => {
  beforeAll(() => {
    home = mkdtempSync(path.join(tmpdir(), "correlate-e2e-"));
    buildBundles();
  }, 60_000);
  afterAll(() => rmSync(home, { recursive: true, force: true }));

  it("creates, renames, saves and deletes in the docked sidebar; the panel is back after a restart", async () => {
    let { app, main } = await start();
    try {
      await create(main, "Payments");
      await row(main, "Payments").focus();
      await main.keyboard.press("F2");
      await main.getByRole("textbox", { name: "New name for Payments" }).fill("Billing");
      await main.keyboard.press("Enter");
      await row(main, "Billing").waitFor();
      expect(storeText()).toMatch(/name: Billing/);
      // A capture dropped on the window is copied into Orphaned metrics,
      // its original untouched (correlate-sidebar Phase 4, REQ-000073-sJpO9KMY).
      const capture = path.join(home, "run.recording");
      writeFileSync(capture, archive());
      const answer = await main.evaluate(
        (file) => window.correlate?.store?.addPaths([file]),
        capture,
      );
      expect(answer?.row).toBe("o:run.recording");
      const copy = path.join(home, ".correlate", "metrics", ".orphaned", "run.recording");
      expect(readFileSync(copy).equals(readFileSync(capture))).toBe(true);
      // A rename is saved at once; Save on a saved project changes nothing.
      await row(main, "Billing").focus();
      await main.keyboard.press(process.platform === "darwin" ? "Meta+S" : "Control+S");
      await row(main, "Billing").waitFor();
    } finally {
      await app.close();
    }

    ({ app, main } = await start());
    try {
      await row(main, "Billing").waitFor();
      await row(main, "Billing").focus();
      await main.keyboard.press("Delete");
      await main.getByRole("button", { name: "Delete Billing" }).click();
      await row(main, "Billing").waitFor({ state: "detached" });
      expect(storeText()).not.toMatch(/Billing/);
    } finally {
      await app.close();
    }
  }, 120_000);

  it("opens, switches and closes project and file tabs; they come back after a restart (REQ-000077, REQ-000080-sJpO9KMY)", async () => {
    const tab = (page: Page, name: RegExp) => page.getByRole("tab", { name });
    let { app, main } = await start();
    try {
      // A new project opens its tab; with no Sump yet, the view says so.
      await create(main, "Alpha");
      await tab(main, /^Alpha$/).waitFor();
      expect(await tab(main, /^Alpha$/).getAttribute("aria-selected")).toBe("true");
      await main.getByText("Alpha has no Log Sump yet").waitFor();
      // A file of its Metrics opens its own tab, in the analysis view.
      const file = path.join(home, ".correlate", "metrics", "Alpha", "alpha-run.recording");
      writeFileSync(file, archive());
      await main.getByRole("button", { name: /^Refresh/ }).click();
      await main
        .locator(
          'section[aria-label="Project Alpha"] [role="treeitem"][aria-label="alpha-run.recording"] > .pn-row',
        )
        .dblclick();
      await tab(main, /^alpha-run\.recording/).waitFor();
      expect(await tab(main, /^alpha-run\.recording/).getAttribute("aria-selected")).toBe("true");
      // Opening it again focuses its tab: no second one.
      const count = await main.getByRole("tab").count();
      await main
        .locator(
          'section[aria-label="Project Alpha"] [role="treeitem"][aria-label="alpha-run.recording"] > .pn-row',
        )
        .dblclick();
      expect(await main.getByRole("tab").count()).toBe(count);
      // Ctrl+Shift+Tab goes back to the project's tab, just before it.
      await main.keyboard.press("Control+Shift+Tab");
      await main.waitForFunction(() =>
        document
          .querySelector('[role="tab"][aria-selected="true"]')
          ?.textContent?.includes("Alpha"),
      );
      expect(storeText()).toMatch(/alpha-run\.recording/);
    } finally {
      await app.close();
    }

    ({ app, main } = await start());
    try {
      // Both tabs back, in order, the project's active.
      await tab(main, /^alpha-run\.recording/).waitFor();
      const names = await main.getByRole("tab").allTextContents();
      const at = (text: string) => names.findIndex((n) => n.includes(text));
      expect(at("Alpha")).toBeGreaterThanOrEqual(0);
      expect(at("alpha-run.recording")).toBeGreaterThan(at("Alpha"));
      expect(await tab(main, /^Alpha$/).getAttribute("aria-selected")).toBe("true");
      // × closes a tab; Ctrl+W the active one; with none left, the empty view.
      await main.locator('.tab-close[title="Close alpha-run.recording"]').click();
      await tab(main, /^alpha-run\.recording/).waitFor({ state: "detached" });
      await tab(main, /^Alpha$/).click();
      const closeKey = process.platform === "darwin" ? "Meta+W" : "Control+W";
      await main.keyboard.press(closeKey);
      await tab(main, /^Alpha$/).waitFor({ state: "detached" });
      // The earlier test's orphaned file still has its tab: closed too.
      while ((await main.getByRole("tab").count()) > 0) {
        const before = await main.getByRole("tab").count();
        await main.keyboard.press(closeKey);
        await main.waitForFunction(
          (n) => document.querySelectorAll('[role="tab"]').length < n,
          before,
        );
      }
      await main.getByText("Open a project or a metric file").waitFor();
      expect(storeText()).not.toMatch(/alpha-run\.recording/);
      // The panel stays: closing tabs never closes a panel.
      await row(main, "Alpha").waitFor();
    } finally {
      await app.close();
    }
  }, 120_000);

  it("creates and names a project in the detached sidebar, the main window hearing of it", async () => {
    const { app, main } = await start();
    try {
      const detached = app.waitForEvent("window");
      await main.locator('#action-bar [data-dock-to="detached"]').click();
      const sidebar = await detached;
      await sidebar.waitForSelector("#action-bar .pn-toolbar");
      await create(sidebar, "Ops");
      expect(storeText()).toMatch(/Ops/);
      await sidebar.getByRole("button", { name: "Bring Back" }).click();
      await row(main, "Ops").waitFor();
    } finally {
      await app.close();
    }
  }, 120_000);
});
