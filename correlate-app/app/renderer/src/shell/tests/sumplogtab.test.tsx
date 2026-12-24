// @vitest-environment jsdom
/**
 * "Show Sump Log"'s tab (TEST-000382-sJpO9KMY, FR-000381-sJpO9KMY): the
 * lines kept since the app started, then each new one, errors marked; what
 * the follow's state is, in words.
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ShellBridge, SumpLogChange } from "../bridge.js";
import { SumpLogTab, sumpLogStateText } from "../SumpLogTab.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe("TEST-000382-sJpO9KMY: the Sump Log tab", () => {
  it("shows the kept lines, then new ones of its Sump only, errors marked", async () => {
    let tell: (change: SumpLogChange) => void = () => {};
    const bridge = {
      sumpLog: {
        get: async () => ({
          state: "following" as const,
          detail: null,
          lines: [{ at: "2026-12-24T01:00:00Z", level: "INFO" as const, text: "INFO:kept" }],
        }),
        onChanged: (listener: (change: SumpLogChange) => void) => {
          tell = listener;
          return () => {};
        },
      },
    } as unknown as ShellBridge;
    await act(async () => root.render(<SumpLogTab bridge={bridge} sump="s1" label="deploy@box" />));
    expect(host.querySelector("#sump-log-state")?.textContent).toBe("Following deploy@box's log.");
    await act(async () => {
      tell({ id: "s1", line: { at: "2026-12-24T01:00:01Z", level: "ERROR", text: "Traceback" } });
      tell({ id: "s2", line: { at: "2026-12-24T01:00:02Z", level: "INFO", text: "INFO:other" } });
      tell({ id: "s1", state: "unreachable", detail: "the connection dropped" });
    });
    const rows = [...host.querySelectorAll(".sump-log-line")];
    expect(rows.map((r) => r.lastChild?.textContent)).toEqual(["INFO:kept", "Traceback"]);
    expect(rows.map((r) => r.classList.contains("lvl-error"))).toEqual([false, true]);
    expect(host.querySelector('[role="log"]')?.getAttribute("aria-live")).toBe("off");
    expect(host.querySelector("#sump-log-state")?.textContent).toBe(
      "deploy@box's log is not followed now (the connection dropped); trying again.",
    );
  });

  it("says each state in words", () => {
    expect(sumpLogStateText("x", "starting", null)).toBe("Reaching x…");
    expect(sumpLogStateText("x", "not-installed", null)).toBe(
      "x was not installed by you on its host: its log is not followed.",
    );
    expect(sumpLogStateText("x", "stopped", null)).toBe("x's log is not followed.");
  });
});
