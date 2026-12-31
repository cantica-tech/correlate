/**
 * TEST-000431-sJpO9KMY (FR-000427-sJpO9KMY): a dialog's window is of the
 * dialog's size where VS Code can make one; where it cannot, the dialog still
 * opens, in a compact window kept on top as before, and no placeholder stays.
 */
import { describe, expect, it, vi } from "vitest";
import {
  COMPACT_ON_TOP,
  NEW_EMPTY_WINDOW,
  OPEN_WITH,
  openWindow,
  settle,
  type Workbench,
} from "../src/window.js";

const SIZE = { width: 760, height: 640 };
const PLACEHOLDER = { scheme: "correlate-dialog", path: "/correlate" };

/**
 * A VS Code that runs commands by `behave`: a command it has adds a window
 * when it opens one; one it lacks rejects, as VS Code does.
 */
function workbench(behave: Record<string, "window" | "same-window" | "ok" | "missing">) {
  let groups = 1;
  const ran: string[] = [];
  const wb: Workbench & { ran: string[] } = {
    ran,
    run: vi.fn(async (command: string) => {
      ran.push(command);
      const how = behave[command] ?? "missing";
      if (how === "missing") throw new Error(`command '${command}' not found`);
      if (how === "window") groups += 1;
    }),
    groups: () => groups,
    closePlaceholders: vi.fn(async () => {}),
    log: vi.fn(),
  };
  return wb;
}

const ALL_PLAIN = {
  [NEW_EMPTY_WINDOW]: "window",
  [COMPACT_ON_TOP[0]]: "ok",
  [COMPACT_ON_TOP[1]]: "ok",
} as const;

describe("a dialog's window", () => {
  it("is of the dialog's size, compact and on top, where VS Code can", async () => {
    const wb = workbench({ [OPEN_WITH]: "window", ...ALL_PLAIN });
    expect(await openWindow(wb, SIZE, PLACEHOLDER)).toBe(true);
    expect(wb.run).toHaveBeenCalledWith(OPEN_WITH, PLACEHOLDER, "default", [
      -3,
      { auxiliary: { bounds: SIZE, compact: true, alwaysOnTop: true } },
    ]);
    expect(wb.ran).toEqual([OPEN_WITH]);
    await settle(wb);
    expect(wb.closePlaceholders).toHaveBeenCalledOnce();
    expect(wb.ran).toEqual([OPEN_WITH, COMPACT_ON_TOP[0]]);
  });

  it("falls back to a compact window on top where VS Code has no command to size it", async () => {
    const wb = workbench({ ...ALL_PLAIN });
    expect(await openWindow(wb, SIZE, PLACEHOLDER)).toBe(false);
    expect(wb.ran).toEqual([OPEN_WITH, NEW_EMPTY_WINDOW, ...COMPACT_ON_TOP]);
    expect(wb.log).toHaveBeenCalledWith(expect.stringContaining("could not size"));
    expect(wb.groups()).toBe(2);
  });

  it("falls back where VS Code opens the placeholder in a window it had, and closes it", async () => {
    const wb = workbench({ [OPEN_WITH]: "same-window", ...ALL_PLAIN });
    expect(await openWindow(wb, SIZE, PLACEHOLDER)).toBe(false);
    expect(wb.closePlaceholders).toHaveBeenCalledOnce();
    expect(wb.ran).toEqual([OPEN_WITH, NEW_EMPTY_WINDOW, ...COMPACT_ON_TOP]);
    expect(wb.groups()).toBe(2);
  });

  it("still opens where VS Code can make it neither compact nor on top", async () => {
    const wb = workbench({ [NEW_EMPTY_WINDOW]: "window" });
    expect(await openWindow(wb, SIZE, PLACEHOLDER)).toBe(false);
    expect(wb.ran).toEqual([OPEN_WITH, NEW_EMPTY_WINDOW, ...COMPACT_ON_TOP]);
    expect(wb.groups()).toBe(2);
  });

  it("is a plain one, without trying a size, for a dialog that has none", async () => {
    const wb = workbench({ [OPEN_WITH]: "window", ...ALL_PLAIN });
    expect(await openWindow(wb, undefined, PLACEHOLDER)).toBe(false);
    expect(wb.ran).toEqual([NEW_EMPTY_WINDOW, ...COMPACT_ON_TOP]);
  });

  it("fails, for its dialog to be dismissed, where VS Code cannot open a window at all", async () => {
    const wb = workbench({});
    await expect(openWindow(wb, SIZE, PLACEHOLDER)).rejects.toThrow(NEW_EMPTY_WINDOW);
  });
});
