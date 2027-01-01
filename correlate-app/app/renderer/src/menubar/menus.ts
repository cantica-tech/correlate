/**
 * What the menu bar holds (REQ-000023-sJpO9KMY Requirement 1), cttc's
 * File, Edit, View, Window and Help (`index.html:15-73`), with
 * correlate-app's File entries (projects in place of metrics files) and
 * without cttc's Redis CLI. Shortcuts are written cttc's way, "Ctrl+...",
 * and shown "⌘" on macOS, as cttc's labels were.
 */
import type { IconName } from "../icons/icons.generated.js";

/** One entry. */
export interface MenuItem {
  action: string;
  label: string;
  /** Its shortcut, cttc's way ("Ctrl+Z"). */
  acc?: string;
  /** An icon before the label, as cttc's File entries. */
  icon?: IconName;
  /** Not built yet: shown disabled, saying so. */
  later?: boolean;
  title?: string;
  /** Indented under a sub-label, as cttc's Developers entries. */
  indent?: boolean;
}

/** A separator, or a small uppercase sub-label. */
export type MenuLine = MenuItem | "separator" | { subLabel: string };

/** One menu. */
export interface Menu {
  id: string;
  label: string;
  items: readonly MenuLine[];
}

/**
 * The File menu's project (REQ-000035-sJpO9KMY; since correlate-sidebar
 * Phase 2, the selected project's, the `.correlator` commands gone),
 * recording (REQ-000037-sJpO9KMY) and export (REQ-000042-sJpO9KMY) entries,
 * run by the window, not the main process.
 */
export const PROJECT_ACTIONS: readonly string[] = [
  "new-project",
  "setup-wizard",
  "run-setup-script",
  "load-project",
  "save-project",
  "import-project",
  "export-project",
  "import-cttc",
  "sump-templates",
  "start-recording",
  "pause-recording",
  "stop-recording",
  "export-metrics",
  "ship-logs",
  // Help > Check for Updates… (FEAT-000102-sJpO9KMY), run by the window.
  "check-updates",
];

export const MENUS: readonly Menu[] = [
  {
    id: "file",
    label: "File",
    items: [
      {
        action: "new-project",
        label: "New Project",
        icon: "new",
        title: "Start a correlation project",
      },
      {
        action: "setup-wizard",
        label: "Setup Wizard…",
        title: "Set a new project up step by step: its log Sump, data sources and events",
      },
      {
        action: "run-setup-script",
        label: "Run Setup Script…",
        title:
          "Fill the Setup Wizard from a setup script (.yaml); nothing runs until you press Set Up",
      },
      {
        action: "load-project",
        label: "Load Project…",
        acc: "Ctrl+O",
        icon: "load-data",
        title: "Show a project of the project store in the sidebar",
      },
      {
        action: "save-project",
        label: "Save Project",
        acc: "Ctrl+S",
        title: "Save the selected project to the project store",
      },
      {
        action: "import-project",
        label: "Import Project…",
        title:
          "Bring an exported project in as a new one: an encrypted file, with its key, or a .zip archive",
      },
      {
        action: "export-project",
        label: "Export Project…",
        acc: "Ctrl+Shift+S",
        icon: "export",
        title:
          "Write the selected project to a file: encrypted, with access to its Log Sumps, or a .zip without keys",
      },
      {
        action: "import-cttc",
        label: "Import Metrics File…",
        icon: "load-data",
        title:
          "Copy recordings and metrics into Kept Files and open them (cttc's converted first); the originals are not changed",
      },
      {
        action: "sump-templates",
        label: "Sump Templates…",
        title: "The templates Add Log Sump… can start from: rename, change or delete them",
      },
      "separator",
      {
        action: "start-recording",
        label: "Start or Resume Recording",
        title: "Record the active data source, or resume a paused recording",
      },
      {
        action: "pause-recording",
        label: "Pause Recording",
        title: "End this segment; Start resumes with a new one",
      },
      {
        action: "stop-recording",
        label: "Stop Recording…",
        title: "Finish the recording and choose where to save it",
      },
      "separator",
      {
        action: "export-metrics",
        label: "Export Metrics…",
        icon: "export",
        title: "Export the shown file's stats/logs as text or JSON",
      },
      {
        action: "ship-logs",
        label: "Ship Logs…",
        title: "Zip this app's logs and the Sump's, to send when something went wrong",
      },
      "separator",
      { action: "restart", label: "Restart" },
      "separator",
      { action: "quit", label: "Quit", acc: "Ctrl+Q" },
    ],
  },
  {
    id: "edit",
    label: "Edit",
    items: [
      { action: "undo", label: "Undo", acc: "Ctrl+Z" },
      { action: "redo", label: "Redo", acc: "Ctrl+Shift+Z" },
      "separator",
      { action: "cut", label: "Cut", acc: "Ctrl+X" },
      { action: "copy", label: "Copy", acc: "Ctrl+C" },
      { action: "paste", label: "Paste", acc: "Ctrl+V" },
      { action: "select-all", label: "Select All", acc: "Ctrl+A" },
    ],
  },
  {
    id: "view",
    label: "View",
    items: [
      { action: "reload", label: "Reload", acc: "Ctrl+R" },
      "separator",
      { action: "zoom-in", label: "Zoom In", acc: "Ctrl+=" },
      { action: "zoom-out", label: "Zoom Out", acc: "Ctrl+-" },
      { action: "zoom-reset", label: "Actual Size", acc: "Ctrl+0" },
      "separator",
      { action: "toggle-fullscreen", label: "Toggle Full Screen", acc: "F11" },
    ],
  },
  {
    id: "window",
    label: "Window",
    items: [
      { action: "minimize", label: "Minimize", acc: "Ctrl+M" },
      { action: "close", label: "Close", acc: "Ctrl+W" },
    ],
  },
  {
    id: "help",
    label: "Help",
    items: [
      { action: "help", label: "correlate-app Help" },
      { action: "about", label: "About correlate-app" },
      { action: "check-updates", label: "Check for Updates…" },
      "separator",
      { subLabel: "Developers" },
      { action: "toggle-devtools", label: "Toggle Developer Tools", acc: "F12", indent: true },
    ],
  },
];

/** Entries VS Code provides itself, or that do not apply there (REQ-000133-sJpO9KMY). */
const NOT_IN_VS_CODE: readonly string[] = ["restart", "quit", "check-updates"];

/**
 * The menus shown in VS Code: File and Help, without the entries it provides
 * itself; Edit, View and Window are its own (REQ-000133-sJpO9KMY).
 */
export function vsCodeMenus(menus: readonly Menu[] = MENUS): Menu[] {
  return menus
    .filter((menu) => menu.id === "file" || menu.id === "help")
    .map((menu) => ({
      ...menu,
      items: menu.items
        .filter(
          (line) =>
            !(typeof line === "object" && "action" in line) ||
            !NOT_IN_VS_CODE.includes(line.action),
        )
        // No separator left at the end, or beside another.
        .filter(
          (line, i, all) =>
            line !== "separator" || (i < all.length - 1 && all[i + 1] !== "separator"),
        ),
    }));
}

/**
 * The shortcuts kept in VS Code (REQ-000133-sJpO9KMY): a page there hears a
 * key press and so does VS Code, so only one VS Code does nothing with is
 * kept: Save.
 */
const VS_CODE_SHORTCUTS: ReadonlySet<string> = new Set(["save-project"]);

/** Whether `action`'s shortcut works where the page runs. */
export function hasShortcut(action: string, vsCode: boolean): boolean {
  return !vsCode || VS_CODE_SHORTCUTS.has(action);
}

/** A shortcut as shown: cttc's text, "⌘" and "⇧⌘" on macOS (`app.js:4315-4320`). */
export function accText(acc: string, mac: boolean): string {
  return mac ? acc.replace(/Ctrl\+Shift\+/, "⇧⌘").replace(/Ctrl\+/, "⌘") : acc;
}

/**
 * The shortcuts the window answers itself, cttc's `ACCELERATORS`
 * (`app.js:4563-4575`): those with no default of their own. Edit shortcuts
 * are the field's (and, on macOS, the native Edit menu's).
 */
export const SHORTCUTS: Readonly<Record<string, string>> = {
  // The selected project's (correlate-sidebar Phase 2, decision 11).
  "mod+s": "save-project",
  // Export Project… (REQ-000074-sJpO9KMY; design section 9).
  "mod+shift+s": "export-project",
  "mod+o": "load-project",
  "mod+r": "reload",
  f12: "toggle-devtools",
  "mod+=": "zoom-in",
  "mod+-": "zoom-out",
  "mod+0": "zoom-reset",
  f11: "toggle-fullscreen",
  "mod+m": "minimize",
  "mod+w": "close",
  "mod+q": "quit",
};

/** The action a key press asks for, if any: ⌘ is the modifier on macOS, Ctrl elsewhere. */
export function shortcutFor(
  event: { key: string; metaKey: boolean; ctrlKey: boolean; shiftKey?: boolean },
  mac: boolean,
): string | undefined {
  const key = event.key.toLowerCase();
  if (["control", "meta", "shift", "alt"].includes(key)) return undefined;
  const mod = mac ? event.metaKey : event.ctrlKey;
  if (mod && event.shiftKey) return SHORTCUTS[`mod+shift+${key}`];
  return SHORTCUTS[mod ? `mod+${key}` : key];
}
