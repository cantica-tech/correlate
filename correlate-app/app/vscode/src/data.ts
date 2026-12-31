/**
 * The extension's own data (REQ-000133-sJpO9KMY, FR-000417-sJpO9KMY):
 * `~/.correlate-vscode`, apart from the desktop app's `~/.correlate`, whose
 * keys only that app can decrypt. The projects are the exception
 * (REQ-000137-sJpO9KMY): the project store is the desktop app's, in
 * `~/.correlate`, shared one app at a time (its lock opens it read-only in
 * the second), each app keeping what it has open in a session file of its
 * own. The app is pointed at all of it with the variables it already reads.
 * It logs in to Sumps under a user name of its own, so a Sump the desktop app
 * uses too has two users, and is not removed as if it had one.
 */
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { userName } from "../../main/src/identity/identity.js";
import { acquireLock, type StoreLock } from "../../main/src/store/lock.js";
import { ensurePrivateDir, writeSecretFile } from "../../main/src/vault/secure.js";

type Env = Record<string, string | undefined>;

/** What the extension's user name on a Sump ends with. */
const SUFFIX = "-vscode";
/** The longest user name a Sump accepts. */
const MAX_NAME = 64;

/** The data folder; `CORRELATE_VSCODE_DATA` names another (tests). */
export function dataFolder(env: Env = process.env): string {
  return env.CORRELATE_VSCODE_DATA || path.join(homedir(), ".correlate-vscode");
}

/** The project store's folder, the desktop app's; `CORRELATE_VSCODE_STORE` names another (tests). */
export function storeFolder(env: Env = process.env): string {
  return env.CORRELATE_VSCODE_STORE || path.join(homedir(), ".correlate");
}

/** The user name the extension logs in to Sumps as: the app's, then `-vscode`. */
export function vsCodeUser(env: Env = process.env): string {
  return `${userName(env).slice(0, MAX_NAME - SUFFIX.length)}${SUFFIX}`;
}

/** The app's environment: `env`, with every place it keeps something moved to `dir`. */
export function appEnv(dir: string, version: string, appPath: string, env: Env = process.env): Env {
  const { CORRELATE_RELEASES_URL: _updates, ...rest } = env;
  return {
    ...rest,
    ELECTRON_RUN_AS_NODE: "1",
    CORRELATE_SETTINGS: path.join(dir, "settings.json"),
    CORRELATE_CATALOG: path.join(dir, "catalog.db"),
    CORRELATE_USER_DATA: path.join(dir, "user-data"),
    CORRELATE_STORE_DIR: storeFolder(env),
    CORRELATE_USER: vsCodeUser(env),
    CORRELATE_VSCODE_VERSION: version,
    CORRELATE_VSCODE_APP: appPath,
  };
}

/** What the extension needs to know before the app starts. */
export interface Prepared {
  /** Whether the editor tab has something to ask at once: a first start, or an interrupted recording. */
  asks: boolean;
}

/**
 * Make the folder ready before each start: the sidebar always in its own
 * window (VS Code's side bar), and the own log in the folder's `logs` until
 * the user chooses, as an extension's folder is replaced at each update. Every
 * other setting is left as it is; an unreadable file too, for the app to say.
 */
export function prepare(dir: string): Prepared {
  ensurePrivateDir(dir);
  const file = path.join(dir, "settings.json");
  const interrupted = existsSync(path.join(dir, "recording-marker.json"));
  let settings: Record<string, unknown> = {};
  if (existsSync(file)) {
    try {
      const read: unknown = JSON.parse(readFileSync(file, "utf8"));
      if (typeof read !== "object" || read === null || Array.isArray(read)) throw new Error();
      settings = read as Record<string, unknown>;
    } catch {
      return { asks: interrupted };
    }
  }
  const logs = path.join(dir, "logs");
  if (settings.ownLog === undefined) ensurePrivateDir(logs);
  const next = {
    ownLog: { enabled: true, dir: logs },
    ...settings,
    sidebar: { ...(settings.sidebar as object | undefined), dock: "detached" },
  };
  writeSecretFile(file, `${JSON.stringify(next, null, 2)}\n`);
  return {
    asks: interrupted || settings.docker === undefined,
  };
}

/** The outcome of `takeWindow`. */
export type Taken = { ok: true; release(): void } | { ok: false; where: string };

/**
 * Let one VS Code window at a time have correlate (FR-000418-sJpO9KMY): its
 * process holds `window.lock`, and `window.json` says which window that is. A
 * lock left by a process that is gone is taken over.
 */
export function takeWindow(
  dir: string,
  name: string,
  acquire: (file: string) => StoreLock = acquireLock,
): Taken {
  ensurePrivateDir(dir);
  const file = path.join(dir, "window.json");
  const lock = acquire(path.join(dir, "window.lock"));
  if (lock.held) {
    writeSecretFile(file, `${JSON.stringify({ name })}\n`);
    return { ok: true, release: lock.release };
  }
  let where = "";
  try {
    const read = JSON.parse(readFileSync(file, "utf8")) as { name?: unknown };
    if (typeof read.name === "string") where = read.name;
  } catch {
    // Being written, or gone: said without its name.
  }
  return { ok: false, where };
}
