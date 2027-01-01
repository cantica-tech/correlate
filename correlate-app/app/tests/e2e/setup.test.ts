/**
 * The setup wizard in the running app (REQ-000128-sJpO9KMY):
 *
 * - TEST-000401-sJpO9KMY (FR-000400, br-PROJ-000010): File > Setup Wizard…
 *   filled and saved as a setup script, which holds the answers and no
 *   secret; File > Run Setup Script… on it opens the wizard at its summary,
 *   and nothing is made until Set Up;
 * - TEST-000400-sJpO9KMY (FR-000399, br-PROJ-000010): Set Up makes the
 *   project, then stops at a Sump step that fails, saying why; the project
 *   made stays.
 *
 * The system's file dialogs answer on their own; each test has its own home.
 * No Sump is installed: the one host asked for cannot be reached.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Page } from "playwright-core";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { buildBundles, headless, row, start } from "./harness.js";

let home: string;
beforeAll(() => buildBundles(), 60_000);
beforeEach(() => {
  home = mkdtempSync(path.join(tmpdir(), "correlate-setup-"));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

/** Run a File menu entry by its action. */
async function fileMenu(main: Page, action: string): Promise<void> {
  await main.locator('#menubar [data-menu="file"] > .menu-label').click();
  await main.locator(`#menubar [data-action="${action}"]`).click();
}

/** The wizard's button labelled `name`. */
const button = (main: Page, name: string) =>
  main.locator("#dlg-setup-wizard").getByRole("button", { name, exact: true });

/** Fill the wizard to its summary: project `name`, a Sump on `target`, one SSH stream. */
async function fill(main: Page, name: string, target: string, sshPort = 22): Promise<void> {
  await main.locator("#setup-project").fill(name);
  await button(main, "Next").click();
  await main.locator("#setup-target").fill(target);
  await main.locator("#setup-ssh-port").fill(String(sshPort));
  await button(main, "Install Later").click();
  await main.locator("#setup-stream-target").fill("ops@db.invalid");
  await main.locator("#setup-stream-follow").fill("web");
  await button(main, "Add").click();
  await button(main, "Next").click();
  await button(main, "Next").click();
}

describe.skipIf(headless)("the setup wizard, in the app", () => {
  it("TEST-000401-sJpO9KMY: a saved setup script holds no secret and fills the wizard again, running nothing", async () => {
    const { app, main } = await start(home);
    const file = path.join(home, "Atlas.setup.yaml");
    try {
      await app.evaluate(({ dialog }, f) => {
        dialog.showSaveDialog = (async () => ({ canceled: false, filePath: f })) as never;
        dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [f] })) as never;
      }, file);
      await fileMenu(main, "setup-wizard");
      await main.locator("#dlg-setup-wizard").waitFor();
      await fill(main, "Atlas", "ops@sump.invalid");
      await expect
        .poll(() => main.locator("#setup-steps li").allTextContents())
        .toEqual([
          "Create project Atlas",
          "Install a Sump on ops@sump.invalid",
          "Add data source ops@db.invalid:22",
        ]);
      await button(main, "Save as Setup Script…").click();
      await expect
        .poll(async () => existsSync(file) || (await main.locator("#setup-error").textContent()), {
          timeout: 10_000,
        })
        .toBe(true);
      const text = readFileSync(file, "utf8");
      expect(text.split("\n")[0]).toBe("correlate-setup: 1");
      expect(text).toContain("project: Atlas");
      expect(text).toContain("target: ops@sump.invalid");
      expect(text).not.toMatch(/PRIVATE KEY|passphrase|api_?key|access_?key/i);
      await button(main, "Cancel").click();

      await fileMenu(main, "run-setup-script");
      await main.locator("#dlg-setup-wizard[open]").waitFor();
      await expect
        .poll(() => main.locator("#setup-pages [aria-current=step]").textContent())
        .toBe("Summary");
      await expect
        .poll(() => main.locator("#setup-steps li").first().textContent())
        .toBe("Create project Atlas");
      await button(main, "Cancel").click();
      // Nothing was made: no project Atlas.
      expect(await row(main, "Atlas").count()).toBe(0);
    } finally {
      await app.close();
    }
  }, 120_000);

  it("TEST-000400-sJpO9KMY: Set Up makes the project, stops at the Sump that fails, and keeps the project", async () => {
    const { app, main } = await start(home);
    try {
      await fileMenu(main, "setup-wizard");
      await main.locator("#dlg-setup-wizard").waitFor();
      // Nothing listens on port 1: the install fails at once, leaving nothing.
      await fill(main, "Borealis", "ops@127.0.0.1", 1);
      await button(main, "Set Up").click();
      // A first Sump asks for the key vault's passphrase.
      const vault = main.locator("#dlg-vault");
      const asked = await vault
        .waitFor({ timeout: 5_000 })
        .then(() => true)
        .catch(() => false);
      if (asked) {
        await main.locator("#vault-passphrase").fill("correct horse battery");
        await main.locator("#vault-confirmation").fill("correct horse battery");
        await main.locator("#vault-ok").click();
      }
      await expect
        .poll(() => main.locator("#setup-error").textContent(), { timeout: 90_000 })
        .toMatch(/^Install a Sump on ops@127\.0\.0\.1 failed: \S/);
      expect(await main.locator("#setup-pages [aria-current=step]").textContent()).toBe("Log Sump");
      await button(main, "Install Later").click();
      await button(main, "Next").click();
      await button(main, "Next").click();
      const states = await main
        .locator("#setup-steps li")
        .evaluateAll((items) => items.map((i) => (i as HTMLElement).dataset.state));
      expect(states).toEqual(["done", "failed", "waiting"]);
      expect(await button(main, "Resume").isVisible()).toBe(true);
      await button(main, "Cancel").click();
      await expect.poll(() => row(main, "Borealis").count()).toBe(1);
    } finally {
      await app.close();
    }
  }, 150_000);
});
