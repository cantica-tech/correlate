/**
 * What the extension's three parts say to each other (REQ-000133-sJpO9KMY):
 * the pages (the app's renderer in a webview), the extension, and the backend
 * (the app's `main.cjs` in its own process, over `electron.ts`).
 */

/** The backend's windows: the editor tab's page and the Primary Side Bar's. */
export type ViewName = "main" | "sidebar";

/** A page: one of the backend's windows, or a floating dialog's window (REQ-000134-sJpO9KMY). */
export type PageView = ViewName | "dialog";

/**
 * A call between a floating dialog and its owner page, carried as is
 * (`renderer/src/floating/relay.ts`).
 */
export type RelayMessage = { k: "call" | "return"; call: number; [more: string]: unknown };

/** How big a floating dialog's window opens, in CSS pixels (REQ-000138-sJpO9KMY). */
export interface FloatSize {
  width: number;
  height: number;
}

/**
 * What a page says about the dialogs it floats (REQ-000134-sJpO9KMY,
 * `renderer/src/floating/floating.tsx`): open or change one (`float`), close
 * it (`unfloat`), bring it forward (`raise`), or call into it (`relay`).
 */
export type FromOwner =
  | { t: "float"; session: string; name: string; props: unknown; size?: FloatSize }
  | { t: "unfloat"; session: string }
  | { t: "raise"; session: string }
  | { t: "relay"; session: string; message: RelayMessage };

/** What a floating dialog's page says: it is ready, its title, or a call to its owner. */
export type FromFloating =
  | { t: "floating" }
  | { t: "title"; title: string }
  | { t: "relay"; message: RelayMessage };

/** What an owner page hears about its dialogs: closed by the user, started again, or a call. */
export type ToOwner =
  | { t: "dismissed"; session: string }
  | { t: "reset"; session: string }
  | { t: "relay"; session: string; message: RelayMessage };

/** What a floating dialog's page hears: its dialog and props, or a call from its owner. */
export type ToFloating =
  | { t: "dialog"; name: string; props: unknown }
  | { t: "relay"; message: RelayMessage };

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
  | { t: "start" }
  /** Open the guides: the Help menu's Help (REQ-000140-sJpO9KMY). */
  | { t: "help" }
  | FromOwner
  | FromFloating;

/** From the extension to a page. */
export type ToPage = Reply | Send | ToOwner | ToFloating;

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
