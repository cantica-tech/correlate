/**
 * The window a floating dialog opens in (REQ-000134-sJpO9KMY): one of the
 * dialog's size where VS Code can make it (REQ-000138-sJpO9KMY), else a
 * compact one of VS Code's own size, kept on top. Free of `vscode` so that
 * the choice between the two is tested without VS Code.
 */
import type { FloatSize } from "./protocol.js";

/** What making a dialog's window takes from VS Code. */
export interface Workbench {
  /** Run one of VS Code's commands; rejects if it fails or there is none of that name. */
  run(command: string, ...args: unknown[]): PromiseLike<unknown>;
  /** How many editor groups VS Code has: a new window adds one. */
  groups(): number;
  /** Close the empty documents a window was opened with. */
  closePlaceholders(): Promise<void>;
  /** Note a line in the extension's output. */
  log(line: string): void;
}

/** What makes a floating dialog's window look and act as a window of its own. */
export const COMPACT_ON_TOP = [
  "workbench.action.enableCompactAuxiliaryWindow",
  "workbench.action.enableWindowAlwaysOnTop",
] as const;
/** The command that opens an editor in a new window of a given size. */
export const OPEN_WITH = "_workbench.openWith";
/** The command that opens an empty window of VS Code's own size. */
export const NEW_EMPTY_WINDOW = "workbench.action.newEmptyEditorWindow";
/** The scheme of the empty document that opens a sized window. */
export const PLACEHOLDER = "correlate-dialog";
/** VS Code's own number for "a new window" in place of an editor column. */
const NEW_WINDOW = -3;

/**
 * An empty window of `size`, compact and on top from the start, over the
 * middle of VS Code's: false if this VS Code cannot. Only an editor opened in
 * a new window says that window's size, so an empty placeholder is; the
 * command is the one VS Code's own `vscode.openWith` runs, called by its own
 * name as that one drops the size. `placeholder` is that document's URI.
 */
export async function openSized(
  wb: Workbench,
  size: FloatSize,
  placeholder: unknown,
): Promise<boolean> {
  const before = wb.groups();
  try {
    await wb.run(OPEN_WITH, placeholder, "default", [
      NEW_WINDOW,
      { auxiliary: { bounds: size, compact: true, alwaysOnTop: true } },
    ]);
  } catch (error) {
    wb.log(`correlate could not size a dialog's window: ${error}`);
  }
  if (wb.groups() > before) return true;
  // Opened, if at all, in a window that was there: not the dialog's.
  await wb.closePlaceholders();
  return false;
}

/**
 * An empty window of VS Code's own size, made compact and on top: both act on
 * the focused window, the one just made. A VS Code without them shows the
 * dialog all the same.
 */
export async function openPlain(wb: Workbench): Promise<void> {
  await wb.run(NEW_EMPTY_WINDOW);
  for (const command of COMPACT_ON_TOP) await wb.run(command).then(undefined, () => {});
}

/**
 * The window for a dialog, before its editor opens in it: of `size` if
 * VS Code can, else a plain one. True if it is of `size`; then `settle`
 * follows once the dialog's editor is in it.
 */
export async function openWindow(
  wb: Workbench,
  size: FloatSize | undefined,
  placeholder: unknown,
): Promise<boolean> {
  const sized = size !== undefined && (await openSized(wb, size, placeholder));
  if (!sized) await openPlain(wb);
  return sized;
}

/**
 * A sized window has its dialog: the placeholder that held it open goes, and
 * it is made compact again, which VS Code leaves as a second editor opens.
 */
export async function settle(wb: Workbench): Promise<void> {
  await wb.closePlaceholders();
  await wb.run(COMPACT_ON_TOP[0]).then(undefined, () => {});
}
