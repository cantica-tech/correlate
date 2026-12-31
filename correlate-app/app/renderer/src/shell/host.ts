/**
 * Where the pages run (REQ-000133-sJpO9KMY): in the app's own windows, or in
 * VS Code, whose extension sets `window.correlateHost` before the bundle
 * runs. There VS Code provides the window, its menus and most shortcuts, so
 * the pages leave those out; everything else is the same.
 */

import type { RelayMessage } from "../floating/relay.js";

/** The size of a floating dialog's window, in CSS pixels (REQ-000138-sJpO9KMY). */
export interface FloatSize {
  width: number;
  height: number;
}

/**
 * What a page and the extension say about floating dialogs
 * (REQ-000134-sJpO9KMY, `floating/floating.tsx`). A page that opens a dialog
 * sends `float` (with its window's size the first time, and again as its props change), `unfloat` when it closes and
 * `raise` to bring it forward, and hears `dismissed` when its window was
 * closed and `reset` when that window's page started again. The floating
 * window's page sends `floating` when it is ready and `title`, and hears
 * `dialog`. `relay` goes both ways: with its `session` between the owner and
 * the extension, without it between the extension and the floating page.
 */
export type HostMessage =
  | { t: "float"; session: string; name: string; props: unknown; size?: FloatSize }
  | { t: "unfloat"; session: string }
  | { t: "raise"; session: string }
  | { t: "dismissed"; session: string }
  | { t: "reset"; session: string }
  | { t: "relay"; session: string; message: RelayMessage }
  | { t: "relay"; message: RelayMessage }
  | { t: "floating" }
  | { t: "title"; title: string }
  /** The Help menu's Help: the extension opens the guides (REQ-000140-sJpO9KMY). */
  | { t: "help" }
  | { t: "dialog"; name: string; props: unknown };

/** What the VS Code extension says about the page it hosts. */
export interface CorrelateHost {
  /** The Primary Side Bar's page, the editor tab's, or a floating dialog's window. */
  view: "sidebar" | "main" | "dialog";
  /** Tell the extension about floating dialogs, or that Help was asked for. */
  post?(message: HostMessage): void;
  /** Hear the extension about them; the returned function stops it. */
  onMessage?(listener: (message: HostMessage) => void): () => void;
}

/** Whether this page runs in VS Code. */
export function inVsCode(): boolean {
  return typeof window !== "undefined" && window.correlateHost !== undefined;
}

/**
 * Whether this page shows the sidebar alone: said by VS Code's extension, or
 * by the detached window's `?view=sidebar` (REQ-000021-sJpO9KMY).
 */
export function sidebarOnly(): boolean {
  if (window.correlateHost) return window.correlateHost.view === "sidebar";
  return new URLSearchParams(window.location.search).get("view") === "sidebar";
}
