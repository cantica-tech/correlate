/**
 * TEST-000417-sJpO9KMY (FR-000416-sJpO9KMY): the stand-in for Electron, run
 * as the app's process is, with a small app in place of `main.cjs`: requests
 * and their failures, a dialog asked and answered, the vault's encryption
 * with and without a key, and the end told with whether to start again.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Backend } from "../src/backend.js";
import type { FromBackend, Reply } from "../src/protocol.js";

const src = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../src");
let dir: string;
const file = () => path.join(dir, "app.cjs");

const APP = `
const { app, BrowserWindow, ipcMain, dialog, safeStorage } = require("electron");
app.whenReady().then(() => {
  ipcMain.handle("add", (event, a, b) => a + b + event.sender.id);
  ipcMain.handle("fail", () => { throw new Error("no"); });
  ipcMain.handle("ask", () => dialog.showMessageBox({}, { message: "sure?" }));
  ipcMain.handle("seal", () => {
    if (!safeStorage.isEncryptionAvailable()) return "none";
    const sealed = safeStorage.encryptString("secret");
    return [sealed.includes("secret"), safeStorage.decryptString(sealed)];
  });
  ipcMain.handle("again", () => { app.relaunch(); app.exit(0); });
  ipcMain.handle("stray", () => { Promise.reject(new Error("stray")); return "alive"; });
  new BrowserWindow().loadFile("index.html");
  new BrowserWindow().loadFile("index.html", { query: { view: "sidebar" } });
});
`;

beforeAll(async () => {
  dir = mkdtempSync(path.join(tmpdir(), "correlate-electron-"));
  await build({
    stdin: { contents: APP, resolveDir: src },
    outfile: file(),
    bundle: true,
    platform: "node",
    format: "cjs",
    alias: { electron: path.join(src, "electron.ts") },
  });
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** Run the small app; `ask` sends a page's request and gives its reply. */
async function run(key: string | null) {
  const windows: FromBackend[] = [];
  const waiting = new Map<number, (reply: Reply) => void>();
  let calls = 0;
  let ended: (how: { relaunch: boolean; asked: boolean }) => void;
  const end = new Promise<{ relaunch: boolean; asked: boolean }>((r) => {
    ended = r;
  });
  let up: () => void;
  const ready = new Promise<void>((r) => {
    up = r;
  });
  const backend = new Backend({
    file: file(),
    env: { ...process.env },
    key,
    onOutput: () => {},
    onExit: (how) => ended(how),
    onMessage: (message) => {
      if (message.t === "window") {
        windows.push(message);
        if (windows.length === 2) up();
      } else if (message.t === "call")
        backend.send({ t: "reply", call: message.call, ok: true, value: { response: 1 } });
      else if (message.t === "page" && message.message.t === "reply")
        waiting.get(message.message.call)?.(message.message);
    },
  });
  await ready;
  const ask = (channel: string, ...args: unknown[]) =>
    new Promise<Reply>((resolve) => {
      const call = ++calls;
      waiting.set(call, resolve);
      backend.send({ t: "page", id: 1, message: { t: "invoke", call, channel, args } });
    });
  return { backend, windows, ask, end };
}

describe("TEST-000417-sJpO9KMY: Electron's stand-in", () => {
  it("answers requests, asks VS Code, encrypts with its key, and goes on after a stray failure", async () => {
    const { backend, windows, ask, end } = await run(Buffer.alloc(32, 7).toString("base64"));
    expect(windows).toEqual([
      { t: "window", id: 1, view: "main" },
      { t: "window", id: 2, view: "sidebar" },
    ]);
    expect(await ask("add", 1, 2)).toMatchObject({ ok: true, value: 4 });
    const failed = await ask("fail");
    expect(failed.ok).toBe(false);
    expect(failed.error).toContain("no");
    expect((await ask("missing")).error).toContain("No handler registered");
    expect((await ask("ask")).value).toEqual({ response: 1 });
    expect((await ask("seal")).value).toEqual([false, "secret"]);
    expect((await ask("stray")).value).toBe("alive");
    expect((await ask("add", 0, 0)).ok).toBe(true);
    await backend.stop();
    expect(await end).toEqual({ relaunch: false, asked: true });
  }, 60_000);

  it("has no safe storage without a key, and says when it is to start again", async () => {
    const { ask, end } = await run(null);
    expect((await ask("seal")).value).toBe("none");
    void ask("again");
    expect(await end).toEqual({ relaunch: true, asked: true });
  }, 60_000);
});
