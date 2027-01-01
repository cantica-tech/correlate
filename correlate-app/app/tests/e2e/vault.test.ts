/**
 * The key vault's passphrase in the app (BUG-000104-sJpO9KMY,
 * br-VAULT-000004-sJpO9KMY). Where safe storage cannot be used (turned off
 * on macOS, Linux with no keyring), New Log
 * Sump… first asks for a new passphrase, given twice, then shows the app's
 * own key; on the next start the main window asks for it, a wrong one said in
 * the dialog. Where safe storage is used (Windows), nothing is asked.
 *
 * On macOS the harness turns safe storage off (`CORRELATE_SAFE_STORAGE`),
 * as asking the keychain with `HOME` moved blocks the app for good, so the
 * passphrase path runs there too (BUG-000108-sJpO9KMY).
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Page } from "playwright-core";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { VaultState } from "../../renderer/src/shell/bridge.js";
import { buildBundles, create, headless, start } from "./harness.js";

let home: string;
beforeAll(() => buildBundles(), 60_000);
beforeEach(() => {
  home = mkdtempSync(path.join(tmpdir(), "correlate-vault-"));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

const PASS = "correct horse battery";

/** The vault as the window sees it, `{ create: true }` asking about safe storage. */
const vaultState = (main: Page) =>
  main.evaluate(() =>
    (
      window as unknown as {
        correlate: { vault: { state(r: { create: boolean }): Promise<VaultState> } };
      }
    ).correlate.vault.state({ create: true }),
  );

/** Add Log Sump… from the Log Sumps group of `project`. */
async function newLogSump(main: Page, project: string): Promise<void> {
  const panel = main.locator(`section[aria-label^="Project ${project}"]`).first();
  await panel.locator('[role="treeitem"][aria-label^="Log Sumps"] > .pn-row').first().click({
    button: "right",
  });
  await main.locator('#ctxmenu [role="menuitem"]', { hasText: "Add Log Sump…" }).click();
  await main.locator("#dlg-gateway-setup").waitFor({ state: "visible" });
}

/** The app's own key, from the command Add Log Sump… shows once a host is given. */
async function ownKey(main: Page): Promise<string> {
  await main.locator("#gw-target").fill("ops@sump.invalid");
  await main.locator("#gw-btn-connect").click();
  await main.waitForFunction(() =>
    /'ssh-[^']+'/.test(document.querySelector("#gw-command")?.textContent ?? ""),
  );
  const command = (await main.locator("#gw-command").textContent()) ?? "";
  return /'(ssh-[^']+)'/.exec(command)?.[1] ?? "";
}

describe.skipIf(headless)("BUG-000104-sJpO9KMY: the key vault's passphrase in the app", () => {
  it("asks for a new passphrase before the first Sump, and to unlock it on the next start", async () => {
    let { app, main } = await start(home);
    try {
      await create(main, "Vaulted");
      const needs = (await vaultState(main)).needsPassphrase;
      await newLogSump(main, "Vaulted");
      if (!needs) {
        // Safe storage is used: the vault opens without a word.
        expect(await ownKey(main)).toMatch(/^ssh-/);
        expect(await main.locator("#dlg-vault").isVisible()).toBe(false);
        return;
      }
      const dialog = main.locator("#dlg-vault");
      await dialog.waitFor({ state: "visible" });
      await main.locator("#vault-passphrase").fill("short");
      await main.locator("#vault-confirmation").fill("short");
      await main.locator("#vault-ok").click();
      await expect
        .poll(() => main.locator("#vault-error").textContent())
        .toMatch(/at least 8 characters/);
      await main.locator("#vault-passphrase").fill(PASS);
      await main.locator("#vault-confirmation").fill(PASS);
      await main.locator("#vault-ok").click();
      await dialog.waitFor({ state: "hidden" });
      expect(await ownKey(main)).toMatch(/^ssh-/);
      expect((await vaultState(main)).state).toBe("unlocked");
      await app.close();

      ({ app, main } = await start(home));
      const again = main.locator("#dlg-vault");
      await again.waitFor({ state: "visible" });
      expect(await main.locator("#vault-confirmation").count()).toBe(0);
      await main.locator("#vault-passphrase").fill("not the passphrase");
      await main.locator("#vault-ok").click();
      await expect.poll(() => main.locator("#vault-error").textContent()).not.toBe("");
      expect((await vaultState(main)).state).toBe("locked");
      await main.locator("#vault-passphrase").fill(PASS);
      await main.locator("#vault-ok").click();
      await again.waitFor({ state: "hidden" });
      expect((await vaultState(main)).state).toBe("unlocked");
    } finally {
      await app.close();
    }
  }, 120_000);
});
