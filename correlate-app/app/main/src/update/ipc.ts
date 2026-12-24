/**
 * The update channels (FEAT-000102-sJpO9KMY): `update:state`, `update:check`,
 * `update:download` (after the user confirmed) and `update:open`, each
 * answering the update state; each change is sent to every window as
 * `update:changed`.
 */
import type { UpdateState, Updates } from "./updates.js";

export const UPDATE_STATE_CHANNEL = "update:state";
export const UPDATE_CHECK_CHANNEL = "update:check";
export const UPDATE_DOWNLOAD_CHANNEL = "update:download";
export const UPDATE_OPEN_CHANNEL = "update:open";
export const UPDATE_CHANGED_EVENT = "update:changed";

/** The part of Electron's `ipcMain` used here. */
export interface UpdateIpcMain {
  handle(channel: string, listener: (...args: unknown[]) => unknown): void;
}

/** Answer the update channels from `updates`. */
export function registerUpdateIpc(ipcMain: UpdateIpcMain, updates: Updates): void {
  ipcMain.handle(UPDATE_STATE_CHANNEL, (): UpdateState => updates.state());
  ipcMain.handle(UPDATE_CHECK_CHANNEL, () => updates.check());
  ipcMain.handle(UPDATE_DOWNLOAD_CHANNEL, () => updates.download());
  ipcMain.handle(UPDATE_OPEN_CHANNEL, () => updates.open());
}
