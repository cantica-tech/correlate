/**
 * Where the pages run (REQ-000133-sJpO9KMY): in the app's own windows, or in
 * VS Code, whose extension sets `window.correlateHost` before the bundle
 * runs. There VS Code provides the window, its menus and most shortcuts, so
 * the pages leave those out; everything else is the same.
 */

/** What the VS Code extension says about the page it hosts. */
export interface CorrelateHost {
  /** The Primary Side Bar's page, or the editor tab's. */
  view: "sidebar" | "main";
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
