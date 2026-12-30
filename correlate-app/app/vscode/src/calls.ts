/**
 * What the app asks of the system, done by VS Code (REQ-000133-sJpO9KMY):
 * its file and message dialogs, clipboard, trash and file manager. Each
 * answers as Electron's does.
 */
import * as vscode from "vscode";
import type { Calls } from "./protocol.js";

/** Electron's file filters as VS Code's. */
function filtersOf(filters: { name: string; extensions: string[] }[] | undefined) {
  return filters && Object.fromEntries(filters.map((f) => [f.name, f.extensions]));
}

const uriOf = (file: string | undefined) => (file ? vscode.Uri.file(file) : undefined);

/** Each call, by name. */
const DO: { [Name in keyof Calls]: (options: Calls[Name]) => Promise<unknown> } = {
  async showOpenDialog({ title, buttonLabel, defaultPath, properties = [], filters }) {
    const chosen = await vscode.window.showOpenDialog({
      title,
      openLabel: buttonLabel,
      defaultUri: uriOf(defaultPath),
      canSelectFiles: properties.includes("openFile"),
      canSelectFolders: properties.includes("openDirectory"),
      canSelectMany: properties.includes("multiSelections"),
      filters: filtersOf(filters),
    });
    return { canceled: !chosen, filePaths: (chosen ?? []).map((uri) => uri.fsPath) };
  },
  async showSaveDialog({ title, defaultPath, filters }) {
    const chosen = await vscode.window.showSaveDialog({
      title,
      defaultUri: uriOf(defaultPath),
      filters: filtersOf(filters),
    });
    return { canceled: !chosen, filePath: chosen?.fsPath };
  },
  async showMessageBox({ type, message, detail, buttons = ["OK"], cancelId = 0 }) {
    const show =
      type === "warning" ? vscode.window.showWarningMessage : vscode.window.showInformationMessage;
    const items = buttons.map((title, response) => ({
      title,
      response,
      isCloseAffordance: response === cancelId,
    }));
    const chosen = await show(message, { modal: true, detail }, ...items);
    return { response: chosen?.response ?? cancelId };
  },
  async writeText(text) {
    await vscode.env.clipboard.writeText(text);
  },
  async trashItem(file) {
    const options = { recursive: true, useTrash: true };
    await vscode.workspace.fs.delete(vscode.Uri.file(file), options);
  },
  async showItemInFolder(file) {
    await vscode.commands.executeCommand("revealFileInOS", vscode.Uri.file(file));
  },
  async openPath(file) {
    return (await vscode.env.openExternal(vscode.Uri.file(file))) ? "" : `could not open ${file}`;
  },
  async toggleDevTools() {
    await vscode.commands.executeCommand("workbench.action.webview.openDeveloperTools");
  },
};

/** Do what the backend asks; rejects with VS Code's reason. */
export function doCall(name: keyof Calls, options: unknown): Promise<unknown> {
  return (DO[name] as (options: unknown) => Promise<unknown>)(options);
}
