/**
 * Running the real app in the end-to-end tests (correlate-sidebar Phases 2
 * to 6): the bundles built once, then the app started from this folder with
 * a throwaway home and data folder, so the user's own projects, catalog and
 * settings are never read or written. Skipped on Linux without a display.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { ElectronApplication, Frame, Page } from "playwright-core";
import { zip } from "../../main/src/analysis/tests/zipWriter.js";
import { launch } from "./launch.js";

/** The app's folder. */
export const APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
/** The Electron binary the app runs on. */
export const ELECTRON = createRequire(import.meta.url)("electron") as unknown as string;
/** Linux without a display cannot run Electron: the tests skip. */
export const headless = process.platform === "linux" && !process.env.DISPLAY;

/** Build the main process and renderer bundles the app loads (about a second). */
export function buildBundles(): void {
  execFileSync(process.execPath, ["build/build-main.js"], { cwd: APP, stdio: "ignore" });
  execFileSync(process.execPath, ["build/build-renderer.js"], { cwd: APP, stdio: "ignore" });
}

/**
 * The environment that points the app at `home` for everything it keeps.
 * Its settings start with the Docker choice made ("use Docker when
 * installed"), as an install past its first start has it, so the first
 * start's question (FR-000378-sJpO9KMY) does not stand over every test; a
 * settings file already there is kept as it is.
 */
export function appEnv(home: string): Record<string, string> {
  const settings = path.join(home, ".correlate", "settings.json");
  if (!existsSync(settings)) {
    mkdirSync(path.dirname(settings), { recursive: true });
    writeFileSync(
      settings,
      `${JSON.stringify({ themeMode: "system", docker: { refused: false } })}\n`,
    );
  }
  const env = {
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    CORRELATE_SETTINGS: settings,
  } as Record<string, string>;
  if (process.platform === "win32") {
    env.APPDATA = path.join(home, "AppData", "Roaming");
    env.LOCALAPPDATA = path.join(home, "AppData", "Local");
    // Chromium will not start on Windows when these are missing.
    mkdirSync(env.APPDATA, { recursive: true });
    mkdirSync(env.LOCALAPPDATA, { recursive: true });
  }
  // The app's own folder (the key vault, the single-instance lock) in `home`:
  // on macOS it is otherwise the developer's, whatever HOME says, and on Linux
  // it follows CI's XDG_CONFIG_HOME; two apps started at once would also share
  // one lock, and the second quit (BUG-000101-sJpO9KMY).
  env.CORRELATE_USER_DATA = path.join(home, "user-data");
  // On macOS, asking the keychain with HOME moved blocks the app for good:
  // its vault is a passphrase vault there, as on Linux CI (BUG-000108-sJpO9KMY).
  if (process.platform === "darwin") env.CORRELATE_SAFE_STORAGE = "off";
  delete env.ELECTRON_RUN_AS_NODE;
  return env;
}

/** The arguments that start the app, then `extra` (files to open). */
export function appArgs(extra: string[] = []): string[] {
  return [...(process.platform === "linux" ? ["--no-sandbox"] : []), APP, ...extra];
}

/** Start the app on `home`; each start keeps the previous one's store. */
export async function start(home: string): Promise<{ app: ElectronApplication; main: Page }> {
  const app = await launch({
    executablePath: ELECTRON,
    args: appArgs(),
    env: appEnv(home),
  });
  try {
    const main = await app.firstWindow();
    await main.waitForSelector("#action-bar .pn-toolbar");
    return { app, main };
  } catch (error) {
    // The caller never gets the app, so it is closed here.
    await app.close();
    throw error;
  }
}

/** A project's row, by its name as the tree says it (`Payments, unsaved` while dirty). */
export const row = (page: Page, label: string) =>
  page.locator(`[role="treeitem"][aria-level="1"][aria-label="${label}"]`);

/** Create a project from the toolbar, typing its name. */
export async function create(page: Page, name: string): Promise<void> {
  await page.getByRole("button", { name: "Create a new project" }).click();
  await page.getByRole("textbox", { name: "New project name" }).fill(name);
  await page.keyboard.press("Enter");
  await row(page, name).waitFor();
}

/** A capture of one container's log. */
export const archive = () =>
  zip({
    "manifest.json": JSON.stringify({
      version: 3,
      segments: [
        {
          from: 1_000_000,
          to: 2_000_000,
          sources: [{ type: "log", name: "web", file: "l.jsonl" }],
        },
      ],
    }),
    "l.jsonl": JSON.stringify({ ts: 1_500_000, text: "hello" }),
  });

/** The store file under `home`. */
export const storeFile = (home: string) => path.join(home, ".correlate", "store.yaml");
/** The store's text under `home`. */
export const storeText = (home: string) => readFileSync(storeFile(home), "utf8");

/**
 * Bring the detached sidebar back: the click closes the window it is in,
 * which on Linux happens before the click returns; that is not a failure.
 */
export async function bringBack(sidebar: Page): Promise<void> {
  await sidebar
    .getByRole("button", { name: "Bring Back" })
    .click()
    .catch((error: Error) => {
      if (!sidebar.isClosed() && !/closed/i.test(error.message)) throw error;
    });
}

/**
 * What of the open dialog is cut off by its window's sides, by name; and the
 * dialog itself, if it scrolls sideways.
 */
export const cutOff = (page: Page | Frame): Promise<string[]> =>
  page.locator("dialog[open]").evaluate((dialog) => {
    const parts = [
      dialog,
      ...dialog.querySelectorAll("button, input, select, textarea, h2, p, li"),
    ];
    const out = parts
      .filter((part) => {
        const box = part.getBoundingClientRect();
        return box.width > 0 && (box.left < 0 || box.right > document.documentElement.clientWidth);
      })
      .map((part) => `${part.tagName.toLowerCase()} ${part.id || part.textContent?.trim()}`);
    if (dialog.scrollWidth > dialog.clientWidth) out.push("scrolls sideways");
    return out;
  });
