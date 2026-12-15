/**
 * The tabs' decisions, apart from the window that draws them
 * (correlate-sidebar Phase 5, REQ-000077 and REQ-000079-sJpO9KMY).
 */
import type { TabView } from "./bridge.js";

/** The tab `step` away from the active one, wrapping (Ctrl+Tab, Ctrl+Shift+Tab). */
export function stepTab(
  tabs: readonly TabView[],
  active: string | null,
  step: 1 | -1,
): TabView | null {
  if (tabs.length === 0) return null;
  const at = tabs.findIndex((t) => t.key === active);
  return tabs[(at + step + tabs.length) % tabs.length] ?? null;
}

/**
 * Why the active tab cannot act on the recording, or null when it can
 * (REQ-000079-sJpO9KMY): one recording for the app; a view of a Sump is
 * needed; while it runs in one project, the others' tabs cannot touch it.
 */
export function recordingBlock(
  tab: TabView | null,
  running: { project: string; projectName: string; sump: string } | null,
): string | null {
  if (tab?.kind !== "project") return "Recording needs a live view of a Sump";
  if (running && running.project !== tab.project)
    return `A recording runs on ${running.sump} in ${running.projectName}; stop it there first`;
  return null;
}
