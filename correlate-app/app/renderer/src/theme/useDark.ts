/**
 * Whether the page is dark now, for what CSS cannot color: the canvases,
 * drawn again when it changes (the system's theme, the Mode chosen in
 * Preferences, or VS Code's theme in its extension).
 */
import { useSyncExternalStore } from "react";

const QUERY = "(prefers-color-scheme: dark)";
/** The query's list, where there is one (not in a test's page without layout). */
const media = () => (typeof matchMedia === "function" ? matchMedia(QUERY) : undefined);

/** Hear the theme change; the returned function stops it. */
function subscribe(listener: () => void): () => void {
  const list = media();
  list?.addEventListener?.("change", listener);
  return () => list?.removeEventListener?.("change", listener);
}
const now = () => media()?.matches ?? false;

/** Whether the page is dark, re-rendering the component when it changes. */
export function useDark(): boolean {
  return useSyncExternalStore(subscribe, now, now);
}
