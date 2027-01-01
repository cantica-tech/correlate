/**
 * The design's acceptance scenarios that need the whole app (correlate-sidebar
 * Phase 6, REQ-000081-sJpO9KMY; design section 13): a store write that fails
 * (scenario 7), a second launch (scenario 14), and the keyboard-only flow
 * (scenario 16). Each test names its scenario.
 */
import { spawn } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  appArgs,
  appEnv,
  archive,
  buildBundles,
  create,
  ELECTRON,
  headless,
  row,
  start,
  storeFile,
} from "./harness.js";

let home: string;
beforeAll(() => buildBundles(), 60_000);
beforeEach(() => {
  home = mkdtempSync(path.join(tmpdir(), "correlate-flows-"));
});
afterEach(() => {
  // Writable again, so the folder can go.
  const dir = path.join(home, ".correlate");
  if (existsSync(dir)) chmodSync(dir, 0o755);
  if (existsSync(storeFile(home))) chmodSync(storeFile(home), 0o644);
  rmSync(home, { recursive: true, force: true });
});

describe.skipIf(headless)("correlate-sidebar Phase 6: the acceptance scenarios in the app", () => {
  it("scenario 7: a store write that fails is said, and store.yaml stays byte for byte as it was", async () => {
    const { app, main } = await start(home);
    try {
      await create(main, "Ledger");
      const before = readFileSync(storeFile(home));
      // Neither the file nor (on macOS and Linux) its folder can be written:
      // the store's atomic write cannot replace it.
      chmodSync(storeFile(home), 0o444);
      if (process.platform !== "win32") chmodSync(path.join(home, ".correlate"), 0o555);
      await row(main, "Ledger").focus();
      await main.keyboard.press("F2");
      await main.getByRole("textbox", { name: "New name for Ledger" }).fill("Books");
      await main.keyboard.press("Enter");
      // The editor stays open with the reason; nothing was renamed.
      await main.locator(".pn-error").waitFor();
      expect(readFileSync(storeFile(home)).equals(before)).toBe(true);
      await main.keyboard.press("Escape");
      await row(main, "Ledger").waitFor();
    } finally {
      // Writable again before quitting, as a person fixing their disk would.
      if (process.platform !== "win32") chmodSync(path.join(home, ".correlate"), 0o755);
      chmodSync(storeFile(home), 0o644);
      await app.close();
    }
  }, 120_000);

  it("scenario 14: a second launch starts no second app; the first one opens what it was given", async () => {
    const { app, main } = await start(home);
    try {
      await create(main, "Inbox");
      const file = path.join(home, "handed.recording");
      writeFileSync(file, archive());
      // The second launch hands its file to the first and exits.
      const second = spawn(ELECTRON, appArgs([file]), { env: appEnv(home), stdio: "ignore" });
      const code = await new Promise<number | null>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("the second launch did not exit")), 30_000);
        second.on("exit", (c) => {
          clearTimeout(timer);
          resolve(c);
        });
      });
      expect(code).toBe(0);
      // The first app shows it, in its own tab, copied into Kept Files.
      await main.getByRole("tab", { name: /^handed\.recording/ }).waitFor();
      expect(app.windows().length).toBe(1);
    } finally {
      await app.close();
    }
  }, 120_000);

  it("scenario 16: without a pointer, create, rename, open, export and delete a project; open a file; each menu", async () => {
    const { app, main } = await start(home);
    const zipped = path.join(home, "out", "Atlas.zip");
    mkdirSync(path.dirname(zipped), { recursive: true });
    try {
      // The save dialog answers on its own: it is the system's, not the app's.
      await app.evaluate(({ dialog }, file) => {
        dialog.showSaveDialog = (async () => ({ canceled: false, filePath: file })) as never;
      }, zipped);
      // Create: the toolbar's first button, Enter, a name, Enter.
      await main.getByRole("button", { name: "Create a new project" }).focus();
      await main.keyboard.press("Enter");
      await main.keyboard.type("Atlas");
      await main.keyboard.press("Enter");
      await row(main, "Atlas").waitFor();
      // Rename with F2.
      await row(main, "Atlas").focus();
      await main.keyboard.press("F2");
      await main.keyboard.press("ControlOrMeta+A");
      await main.keyboard.type("Globe");
      await main.keyboard.press("Enter");
      await row(main, "Globe").waitFor();
      // Open: Enter opens its tab.
      await row(main, "Globe").focus();
      await main.keyboard.press("Enter");
      await main.getByRole("tab", { name: /^Globe$/ }).waitFor();
      // Its menu: Shift+F10 opens it, Escape closes it and gives focus back.
      await row(main, "Globe").focus();
      await main.keyboard.press("Shift+F10");
      await main.locator('#ctxmenu [role="menuitem"]').first().waitFor();
      await main.keyboard.press("Escape");
      await main.locator("#ctxmenu").waitFor({ state: "detached" });
      // Open a file: its row, then Enter.
      const file = path.join(home, ".correlate", "metrics", "Globe", "trip.recording");
      writeFileSync(file, archive());
      await main.getByRole("button", { name: /^Refresh/ }).focus();
      await main.keyboard.press("Enter");
      const fileRow = main.locator('[role="treeitem"][aria-label="trip.recording"]');
      await fileRow.waitFor();
      await fileRow.focus();
      await main.keyboard.press("Enter");
      await main.getByRole("tab", { name: /^trip\.recording/ }).waitFor();
      // The file's menu too.
      await fileRow.focus();
      await main.keyboard.press("Shift+F10");
      await main.locator('#ctxmenu [role="menuitem"]').first().waitFor();
      await main.keyboard.press("Escape");
      // Export: Ctrl+Shift+S on the active tab's project.
      await main.getByRole("tab", { name: /^Globe$/ }).focus();
      await main.keyboard.press("Enter");
      await main.keyboard.press("ControlOrMeta+Shift+S");
      // The archive without keys: the second choice, by the arrow key.
      const asked = main.locator("#dlg-export-project");
      await asked.getByRole("radio", { name: /^Encrypted file/ }).focus();
      await main.keyboard.press("ArrowDown");
      expect(await asked.getByRole("radio", { name: /\(\.zip\)/ }).isChecked()).toBe(true);
      await asked.getByRole("button", { name: "Export…" }).focus();
      await main.keyboard.press("Enter");
      try {
        await expect.poll(() => existsSync(zipped), { timeout: 30_000 }).toBe(true);
      } catch (error) {
        // What the status bar said, to tell why.
        const said = await main.evaluate(() => window.correlate?.status.history());
        throw new Error(`${(error as Error).message}\n${JSON.stringify(said)}`);
      }
      // The dialog, closed, leaves the focus where the user puts it next.
      await row(main, "Globe").focus();
      await main.waitForTimeout(300);
      expect(await row(main, "Globe").evaluate((el) => el === document.activeElement)).toBe(true);
      // Delete: the Delete key, then Tab past Cancel to the delete button, Enter.
      await row(main, "Globe").focus();
      await main.keyboard.press("Delete");
      await main.getByRole("button", { name: "Delete Globe" }).waitFor();
      await main.keyboard.press("Tab");
      await main.keyboard.press("Enter");
      await row(main, "Globe").waitFor({ state: "detached" });
    } finally {
      await app.close();
    }
  }, 120_000);
});
