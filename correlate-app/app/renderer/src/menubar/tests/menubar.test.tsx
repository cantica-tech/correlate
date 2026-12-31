/**
 * The menu bar (REQ-000023-sJpO9KMY Requirements 1 and 3): its menus, the
 * shortcut text on each system, the shortcuts the window answers, its
 * markup, and `menubar.css` held to cttc's rules.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { MENU_ACTIONS } from "../../../../main/src/menu.js";
import { bare, cssBlocks, cttcRules } from "../../testing/cttcCss.js";
import { MenuBar } from "../MenuBar.js";
import {
  accText,
  hasShortcut,
  MENUS,
  type MenuItem,
  PROJECT_ACTIONS,
  SHORTCUTS,
  shortcutFor,
  vsCodeMenus,
} from "../menus.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const items = MENUS.flatMap((m) =>
  m.items.filter((i): i is MenuItem => typeof i === "object" && "action" in i),
);

describe("REQ-000023-sJpO9KMY: the menus", () => {
  it("are cttc's five, with correlate-app's File entries", () => {
    expect(MENUS.map((m) => m.label)).toEqual(["File", "Edit", "View", "Window", "Help"]);
    expect(items.map((i) => i.label)).toEqual([
      "New Project",
      "Setup Wizard…",
      "Run Setup Script…",
      "Load Project…",
      "Save Project",
      "Import Project…",
      "Export Project…",
      "Import Metrics File…",
      "Sump Templates…",
      "Start or Resume Recording",
      "Pause Recording",
      "Stop Recording…",
      "Export Metrics…",
      "Ship Logs…",
      "Restart",
      "Quit",
      "Undo",
      "Redo",
      "Cut",
      "Copy",
      "Paste",
      "Select All",
      "Reload",
      "Zoom In",
      "Zoom Out",
      "Actual Size",
      "Toggle Full Screen",
      "Minimize",
      "Close",
      "correlate-app Help",
      "About correlate-app",
      "Check for Updates…",
      "Toggle Developer Tools",
    ]);
  });

  it("ask the main process only for actions it knows; the others are not built yet", () => {
    for (const item of items) {
      // The project's run in the window (REQ-000035-sJpO9KMY).
      if (item.later || PROJECT_ACTIONS.includes(item.action))
        expect(MENU_ACTIONS).not.toContain(item.action);
      else expect(MENU_ACTIONS).toContain(item.action);
    }
    for (const action of Object.values(SHORTCUTS))
      expect([...MENU_ACTIONS, ...PROJECT_ACTIONS]).toContain(action);
  });
});

describe("REQ-000023-sJpO9KMY: shortcuts", () => {
  it.each([
    ["Ctrl+Z", "Ctrl+Z", "⌘Z"],
    ["Ctrl+Shift+Z", "Ctrl+Shift+Z", "⇧⌘Z"],
    ["F11", "F11", "F11"],
  ])("show %s as %s elsewhere and %s on macOS", (acc, other, mac) => {
    expect(accText(acc, false)).toBe(other);
    expect(accText(acc, true)).toBe(mac);
  });

  const press = (key: string, mods: { meta?: boolean; ctrl?: boolean; shift?: boolean } = {}) => ({
    key,
    metaKey: mods.meta ?? false,
    ctrlKey: mods.ctrl ?? false,
    shiftKey: mods.shift ?? false,
  });

  it("answer ⌘ on macOS and Ctrl elsewhere", () => {
    expect(shortcutFor(press("r", { meta: true }), true)).toBe("reload");
    expect(shortcutFor(press("r", { ctrl: true }), true)).toBeUndefined();
    expect(shortcutFor(press("R", { ctrl: true }), false)).toBe("reload");
    expect(shortcutFor(press("=", { ctrl: true }), false)).toBe("zoom-in");
    expect(shortcutFor(press("F12"), false)).toBe("toggle-devtools");
    expect(shortcutFor(press("F11"), true)).toBe("toggle-fullscreen");
  });

  it("saves and loads the selected project with ⌘S and ⌘O, Ctrl elsewhere (decision 11)", () => {
    expect(shortcutFor(press("s", { meta: true }), true)).toBe("save-project");
    expect(shortcutFor(press("s", { ctrl: true }), false)).toBe("save-project");
    expect(shortcutFor(press("o", { ctrl: true }), false)).toBe("load-project");
  });

  it("exports the selected project with ⇧⌘S, Ctrl+Shift+S elsewhere (REQ-000074-sJpO9KMY)", () => {
    expect(shortcutFor(press("S", { meta: true, shift: true }), true)).toBe("export-project");
    expect(shortcutFor(press("S", { ctrl: true, shift: true }), false)).toBe("export-project");
    expect(shortcutFor(press("r", { ctrl: true, shift: true }), false)).toBeUndefined();
  });

  it("leave the edit shortcuts and plain keys to the field", () => {
    for (const key of ["c", "v", "x", "a", "z"]) {
      expect(shortcutFor(press(key, { ctrl: true }), false)).toBeUndefined();
      expect(shortcutFor(press(key, { meta: true }), true)).toBeUndefined();
    }
    expect(shortcutFor(press("r"), false)).toBeUndefined();
    expect(shortcutFor(press("Meta", { meta: true }), true)).toBeUndefined();
  });
});

describe("REQ-000023-sJpO9KMY: the bar's markup", () => {
  const out = renderToStaticMarkup(<MenuBar onAction={() => {}} mac={false} />);

  it("is cttc's: menus with labels and lists", () => {
    expect(out).toMatch(
      /^<nav id="menubar" aria-label="Application menu"><div class="menu" data-menu="file"><button class="menu-label" type="button" aria-haspopup="menu" aria-expanded="false">File<\/button><div class="menu-list" role="menu" aria-label="File">/,
    );
  });

  it("has entries with their shortcut, separators, sub-labels and indented entries", () => {
    expect(out).toContain(
      '<button type="button" role="menuitem" data-action="undo">Undo<span class="acc">Ctrl+Z</span></button>',
    );
    expect(out).toContain('<div class="menu-sep"></div>');
    expect(out).toContain('<div class="menu-sub-label">Developers</div>');
    expect(out).toContain('class="menu-indent">Toggle Developer Tools<span class="acc">F12</span>');
  });

  it("shows File's project entries with their icon, working (REQ-000035-sJpO9KMY)", () => {
    expect(out).toContain(
      'data-action="load-project" title="Show a project of the project store in the sidebar"><span class="menu-item-label"><span class="icon ctxmenu-icon" aria-hidden="true">',
    );
    // The .correlator commands are gone (correlate-sidebar Phase 2, decision 6).
    for (const gone of ["open-project", "save-project-as", "add-files"])
      expect(out).not.toContain(`data-action="${gone}"`);
  });

  it("shows ⌘ on macOS", () => {
    expect(renderToStaticMarkup(<MenuBar onAction={() => {}} mac />)).toContain(
      'data-action="redo">Redo<span class="acc">⇧⌘Z</span>',
    );
  });
});

describe("br-STYLE-000001-sJpO9KMY: menubar.css is cttc's", () => {
  const ours = readFileSync(path.join(here, "../menubar.css"), "utf8");
  const blocks = cssBlocks(ours);

  it("is one cttc block, rule for rule", () => {
    expect(blocks).toHaveLength(1);
    expect(bare(ours.slice(ours.indexOf("*/") + 2))).toBe(bare(blocks[0]?.body ?? ""));
    expect(bare(blocks[0]?.body ?? "")).toBe(cttcRules(93, 177));
  });
});

describe("TEST-000420-sJpO9KMY: the menus in VS Code (FR-000419-sJpO9KMY)", () => {
  it("are File and Help, without what VS Code provides itself, and no stray separator", () => {
    const menus = vsCodeMenus();
    expect(menus.map((m) => m.label)).toEqual(["File", "Help"]);
    const lines = menus.flatMap((m) => m.items);
    const actions = lines.flatMap((l) => (typeof l === "object" && "action" in l ? l.action : []));
    for (const gone of ["quit", "restart", "check-updates"]) expect(actions).not.toContain(gone);
    expect(actions).toContain("ship-logs");
    for (const { items: shown } of menus) {
      expect(shown[shown.length - 1]).not.toBe("separator");
      expect(shown.some((l, i) => l === "separator" && shown[i + 1] === "separator")).toBe(false);
    }
  });

  it("keep only the shortcut VS Code does nothing with", () => {
    const actions = [...new Set(Object.values(SHORTCUTS))];
    expect(actions.filter((a) => hasShortcut(a, true))).toEqual(["save-project"]);
    expect(actions.every((a) => hasShortcut(a, false))).toBe(true);
  });
});
