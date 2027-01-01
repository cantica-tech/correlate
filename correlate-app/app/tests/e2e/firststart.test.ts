/**
 * The first start's Docker question in the running app (TEST-000385-sJpO9KMY,
 * FR-000384-sJpO9KMY): answered "Never Use Docker Here" with no Sump known,
 * a project is named first (there is none yet), then Add Log Sump… opens,
 * and Cancel leaves the app without a Sump; a name cancelled opens nothing;
 * closed
 * without an answer, nothing opens. Each test has its own home whose settings
 * hold no Docker choice, so the question is asked. "Use Docker When
 * Installed" is left out: it would let the app run `docker` on this computer.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { buildBundles, headless, row, start } from "./harness.js";

let home: string;
let settings: string;
beforeAll(() => buildBundles(), 60_000);
beforeEach(() => {
  home = mkdtempSync(path.join(tmpdir(), "correlate-firststart-"));
  settings = path.join(home, ".correlate", "settings.json");
  mkdirSync(path.dirname(settings), { recursive: true });
  // No Docker choice: the harness keeps a settings file already there.
  writeFileSync(settings, `${JSON.stringify({ themeMode: "system" })}\n`);
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

describe.skipIf(headless)("the first start's Docker question", () => {
  it("TEST-000385-sJpO9KMY: Never Use Docker Here opens Add Log Sump…, which can be cancelled", async () => {
    const { app, main } = await start(home);
    try {
      await main.locator("#dlg-docker-question[open]").waitFor();
      await main.locator("#dq-never").click();
      // No project yet: one is named first, so that the Sump has one to join.
      await main.getByRole("textbox", { name: "New project name" }).fill("First");
      await main.keyboard.press("Enter");
      await row(main, "First").waitFor();
      await main.locator("#dlg-gateway-setup[open]").waitFor({ timeout: 15_000 });
      expect(await main.locator("#dlg-gateway-setup h2").textContent()).toBe("Add Log Sump");
      // Where safe storage cannot be used, the key vault first asks for a new
      // passphrase, as from the menu item; this home is thrown away.
      const vault = main.locator("#dlg-vault[open]");
      if (
        await vault.waitFor({ timeout: 3_000 }).then(
          () => true,
          () => false,
        )
      ) {
        await main.locator("#vault-passphrase").fill("first-start-passphrase");
        await main.locator("#vault-confirmation").fill("first-start-passphrase");
        await main.locator("#vault-ok").click();
        await vault.waitFor({ state: "detached" });
      }
      await main.locator("#gw-btn-cancel").click();
      await main.locator("#dlg-gateway-setup[open]").waitFor({ state: "detached" });
      expect(JSON.parse(readFileSync(settings, "utf8")).docker).toEqual({ refused: true });
    } finally {
      await app.close();
    }
  }, 120_000);

  it("TEST-000385-sJpO9KMY: the project's name cancelled opens no Add Log Sump…", async () => {
    const { app, main } = await start(home);
    try {
      await main.locator("#dlg-docker-question[open]").waitFor();
      await main.locator("#dq-never").click();
      await main.getByRole("textbox", { name: "New project name" }).waitFor();
      await main.keyboard.press("Escape");
      await main.getByRole("textbox", { name: "New project name" }).waitFor({ state: "detached" });
      await main.waitForTimeout(500);
      expect(await main.locator("#dlg-gateway-setup[open]").count()).toBe(0);
      expect(JSON.parse(readFileSync(settings, "utf8")).docker).toEqual({ refused: true });
    } finally {
      await app.close();
    }
  }, 120_000);

  it("TEST-000385-sJpO9KMY: the question closed without an answer opens nothing", async () => {
    const { app, main } = await start(home);
    try {
      await main.locator("#dlg-docker-question[open]").waitFor();
      await main.keyboard.press("Escape");
      await main.locator("#dlg-docker-question[open]").waitFor({ state: "detached" });
      await main.waitForTimeout(500);
      expect(await main.locator("#dlg-gateway-setup[open]").count()).toBe(0);
      expect(JSON.parse(readFileSync(settings, "utf8")).docker).toBeUndefined();
    } finally {
      await app.close();
    }
  }, 120_000);
});
