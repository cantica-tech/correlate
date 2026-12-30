/**
 * What the app's `main.cjs` gets for `require("electron")` in VS Code
 * (REQ-000133-sJpO9KMY, FR-000416-sJpO9KMY): the same names, with the
 * behaviour the app uses and no more. Windows are the extension's webviews;
 * dialogs, the clipboard, the trash and the file manager are VS Code's, asked
 * over the process's IPC channel. The build puts this module in Electron's
 * place (`build/build-vscode.js`); `main.cjs` itself is not changed.
 */
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { EventEmitter } from "node:events";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import type {
  Calls,
  FromBackend,
  Invoke,
  Reply,
  Send,
  ThemeMode,
  ToBackend,
  ViewName,
} from "./protocol.js";

// `main.cjs` reads its command line for files to open: here it has none, and
// this says so (as `electron .` does, its two first arguments are left out).
(process as { defaultApp?: boolean }).defaultApp = true;
// The programs the app runs (docker) are not to be told they are Node.
delete process.env.ELECTRON_RUN_AS_NODE;

/** Send to the extension; dropped once it is gone. */
function tell(message: FromBackend): void {
  if (process.connected) process.send?.(message);
}

let calls = 0;
/** The calls VS Code has not answered yet. */
const asked = new Map<number, { resolve(value: never): void; reject(error: Error): void }>();

/** Ask VS Code to do something, and wait for its answer. */
function ask<T>(name: keyof Calls, options: unknown): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const call = ++calls;
    asked.set(call, { resolve: resolve as (value: never) => void, reject });
    tell({ t: "call", call, name, options });
  });
}

/** The key keys are encrypted with, once the extension has given it. */
let vaultKey: Buffer | undefined;
let ready: () => void;
const whenReady = new Promise<void>((resolve) => {
  ready = resolve;
});

/** Where the extension put the app, and its version. */
const appPath = process.env.CORRELATE_VSCODE_APP || __dirname;
const paths = new Map<string, string>([["home", homedir()]]);
let relaunching = false;

/** The app: its folders, its version and its end. */
class App extends EventEmitter {
  readonly name = "correlate";
  /** False: no update check, as VS Code updates its extensions. */
  readonly isPackaged = false;
  whenReady = () => whenReady;
  getAppPath = () => appPath;
  getVersion = () => process.env.CORRELATE_VSCODE_VERSION || "0.0.0";
  setPath(name: string, value: string): void {
    paths.set(name, value);
  }
  /** A folder; Downloads and Documents only where they are in the home folder. Throws otherwise, as Electron does. */
  getPath(name: string): string {
    const set = paths.get(name);
    if (set) return set;
    const known = { downloads: "Downloads", documents: "Documents" }[name];
    const dir = known && path.join(homedir(), known);
    if (dir && existsSync(dir)) return dir;
    throw new Error(`Failed to get '${name}' path`);
  }
  /** The extension already lets one VS Code window in at a time. */
  requestSingleInstanceLock = () => true;
  relaunch(): void {
    relaunching = true;
  }
  quit(): void {
    this.emit("before-quit");
    this.exit(0);
  }
  /** Everything put away (`will-quit`), the extension told, then the end. */
  exit(code = 0): void {
    this.emit("will-quit");
    const end = () => process.exit(code);
    if (!process.connected) end();
    else process.send?.({ t: "exit", relaunch: relaunching } satisfies FromBackend, () => end());
  }
}
export const app = new App();

/** What a page is to the app: a window's `webContents`. */
class WebContents extends EventEmitter {
  constructor(readonly id: number) {
    super();
  }
  send(channel: string, value: unknown): void {
    this.page({ t: "send", channel, value });
  }
  /** Send a message to the page. */
  page(message: Send | Reply): void {
    tell({ t: "page", id: this.id, message });
  }
  isDestroyed = () => false;
  reload(): void {
    tell({ t: "reload", id: this.id });
  }
  toggleDevTools(): void {
    void ask("toggleDevTools", null);
  }
}

const windows = new Map<number, BrowserWindow>();

/**
 * One of the app's windows. The extension shows it when it is first needed,
 * and keeps it when its tab is closed: to the app, it stays open.
 */
export class BrowserWindow extends EventEmitter {
  static getAllWindows = () => [...windows.values()];
  static fromWebContents = (contents: { id: number }) => windows.get(contents.id) ?? null;
  readonly webContents = new WebContents(windows.size + 1);
  constructor(_options?: unknown) {
    super();
    windows.set(this.webContents.id, this);
  }
  /** The page: the app's own, already in the extension; only its view is told. */
  loadFile(_file: string, options?: { query?: { view?: string } }): void {
    const view: ViewName = options?.query?.view === "sidebar" ? "sidebar" : "main";
    tell({ t: "window", id: this.webContents.id, view });
  }
  show(): void {
    tell({ t: "show", id: this.webContents.id });
  }
  focus(): void {
    this.show();
  }
  /** Only asked at the end of a run, whose windows VS Code closes itself. */
  close(): void {}
  restore(): void {}
  isMinimized = () => false;
  isDestroyed = () => false;
}

export const webContents = {
  fromId: (id: number) => windows.get(id)?.webContents,
};

/** The app's handlers, by channel. */
const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
export const ipcMain = {
  handle(channel: string, listener: (event: unknown, ...args: unknown[]) => unknown): void {
    handlers.set(channel, listener);
  },
};

/** Answer a page's request, as `ipcRenderer.invoke` would be. */
async function answer(id: number, message: Invoke): Promise<void> {
  const contents = webContents.fromId(id);
  if (!contents) return;
  const { call, channel, args } = message;
  try {
    const handler = handlers.get(channel);
    if (!handler) throw new Error(`No handler registered for '${channel}'`);
    const value = await handler({ sender: contents }, ...args);
    contents.page({ t: "reply", call, ok: true, value });
  } catch (error) {
    const why = `Error invoking remote method '${channel}': ${String(error)}`;
    contents.page({ t: "reply", call, ok: false, error: why });
  }
}

/** A dialog's options: its owner window, given first or not, is VS Code's. */
const optionsOf = (args: unknown[]) => args[args.length - 1];
export const dialog = {
  showOpenDialog: (...args: unknown[]) =>
    ask<{ canceled: boolean; filePaths: string[] }>("showOpenDialog", optionsOf(args)),
  showSaveDialog: (...args: unknown[]) =>
    ask<{ canceled: boolean; filePath?: string }>("showSaveDialog", optionsOf(args)),
  showMessageBox: (...args: unknown[]) =>
    ask<{ response: number }>("showMessageBox", optionsOf(args)),
};

export const clipboard = {
  writeText: (text: string) => void ask("writeText", text),
};

export const shell = {
  trashItem: (file: string) => ask<void>("trashItem", file),
  showItemInFolder: (file: string) => void ask("showItemInFolder", file),
  openPath: (file: string) => ask<string>("openPath", file),
};

/** VS Code has its own menus; the app's native ones are left out. */
export const Menu = {
  setApplicationMenu(): void {},
  buildFromTemplate: () => ({ popup(): void {} }),
};

export const nativeTheme = {
  /** The theme choice, applied by each page (`page.ts`). */
  set themeSource(mode: ThemeMode) {
    tell({ t: "theme", mode });
  },
};

/** Nonce and tag lengths of AES-256-GCM, in bytes. */
const IV = 12;
const TAG = 16;

/**
 * The vault's safe storage (br-VAULT-000001-sJpO9KMY): AES-256-GCM under a
 * random key the extension keeps in VS Code's secret storage, which the
 * system's keychain encrypts. Without that key (Linux, where VS Code may only
 * obfuscate it) it is not available, and the vault asks for a passphrase.
 */
export const safeStorage = {
  isEncryptionAvailable: () => vaultKey !== undefined,
  encryptString(text: string): Buffer {
    if (!vaultKey) throw new Error("safe storage is not available");
    const iv = randomBytes(IV);
    const cipher = createCipheriv("aes-256-gcm", vaultKey, iv);
    const data = Buffer.concat([cipher.update(text, "utf8"), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), data]);
  },
  /** Throws when the key, or any byte, is wrong. */
  decryptString(sealed: Buffer): string {
    if (!vaultKey) throw new Error("safe storage is not available");
    const decipher = createDecipheriv("aes-256-gcm", vaultKey, sealed.subarray(0, IV));
    decipher.setAuthTag(sealed.subarray(IV, IV + TAG));
    return Buffer.concat([decipher.update(sealed.subarray(IV + TAG)), decipher.final()]).toString(
      "utf8",
    );
  },
};

process.on("message", (message: ToBackend) => {
  switch (message.t) {
    case "start":
      if (message.key) vaultKey = Buffer.from(message.key, "base64");
      ready();
      break;
    case "page":
      void answer(message.id, message.message);
      break;
    case "reply": {
      const waiting = asked.get(message.call);
      asked.delete(message.call);
      if (message.ok) waiting?.resolve(message.value as never);
      else waiting?.reject(new Error(message.error));
      break;
    }
    case "problem":
      webContents.fromId(message.id)?.emit("console-message", {
        level: "error",
        message: message.message,
        sourceId: message.source,
        lineNumber: message.line,
      });
      break;
    case "quit":
      app.quit();
      break;
  }
});
// The extension is gone (its window closed or crashed): put everything away.
process.on("disconnect", () => app.quit());
// As in Electron, neither ends the app; both reach its own log.
process.on("unhandledRejection", (error) => console.error("unhandled rejection:", error));
process.on("uncaughtException", (error) => console.error("uncaught exception:", error));
