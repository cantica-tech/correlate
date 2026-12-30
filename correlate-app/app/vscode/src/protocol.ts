/**
 * What the extension's three parts say to each other (REQ-000133-sJpO9KMY):
 * the pages (the app's renderer in a webview), the extension, and the backend
 * (the app's `main.cjs` in its own process, over `electron.ts`).
 */

/** The backend's windows: the editor tab's page and the Primary Side Bar's. */
export type ViewName = "main" | "sidebar";

/** The theme choice, as the app's `nativeTheme.themeSource`. */
export type ThemeMode = "system" | "light" | "dark";

/** An `ipcRenderer.invoke` of a page. */
export interface Invoke {
  t: "invoke";
  call: number;
  channel: string;
  args: unknown[];
}

/** The outcome of an `Invoke`, or of a `Call`. */
export interface Reply {
  t: "reply";
  call: number;
  ok: boolean;
  value?: unknown;
  /** Why it failed, when not `ok`. */
  error?: string;
}

/** An event the backend sends a page (`webContents.send`). */
export interface Send {
  t: "send";
  channel: string;
  value: unknown;
}

/** From a page to the extension. */
export type FromPage =
  | Invoke
  /** The page hears `channel` from now on: what was kept for it can go. */
  | { t: "listening"; channel: string }
  /** An uncaught error, for the app's own log. */
  | { t: "problem"; message: string; source: string; line: number }
  /** Start, or start again: a message page's button. */
  | { t: "start" };

/** From the extension to a page. */
export type ToPage = Reply | Send | { t: "theme"; mode: ThemeMode };

/** What the backend asks VS Code to do for it, and awaits. */
export interface Calls {
  showOpenDialog: {
    title?: string;
    buttonLabel?: string;
    defaultPath?: string;
    properties?: string[];
    filters?: { name: string; extensions: string[] }[];
  };
  showSaveDialog: {
    title?: string;
    defaultPath?: string;
    filters?: { name: string; extensions: string[] }[];
  };
  showMessageBox: {
    type?: string;
    message: string;
    detail?: string;
    buttons?: string[];
    cancelId?: number;
  };
  /** Copy to the clipboard. */
  writeText: string;
  /** Move a file or folder to the system trash. */
  trashItem: string;
  /** Show a file in the system's file manager. */
  showItemInFolder: string;
  /** Open a file with its own program. */
  openPath: string;
  toggleDevTools: null;
}

/** From the backend to the extension. */
export type FromBackend =
  /** A window's page is wanted; its handlers are registered. */
  | { t: "window"; id: number; view: ViewName }
  /** Bring a window forward. */
  | { t: "show"; id: number }
  /** A window's page is loaded again. */
  | { t: "reload"; id: number }
  | { t: "page"; id: number; message: Reply | Send }
  | { t: "call"; call: number; name: keyof Calls; options: unknown }
  | { t: "theme"; mode: ThemeMode }
  /** The app is stopping; with `relaunch`, it is to be started again. */
  | { t: "exit"; relaunch: boolean };

/** From the extension to the backend. */
export type ToBackend =
  /** First of all: the key the vault encrypts with, when VS Code can keep one safely. */
  | { t: "start"; key: string | null }
  | { t: "page"; id: number; message: Invoke }
  | { t: "problem"; id: number; message: string; source: string; line: number }
  | Reply
  | { t: "quit" };
