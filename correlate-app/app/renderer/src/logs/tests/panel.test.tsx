// @vitest-environment jsdom
/**
 * BUG-000117-sJpO9KMY: a record written as several lines
 * (br-RECORD-000005-sJpO9KMY) comes as a row per line, the further ones
 * `cont`; the panel shows its time once, on the first line, keeps the
 * further lines' indentation, and marks them with the first line's level.
 * Its head counts records, not lines.
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { SumpRequester } from "../../shell/bridge.js";
import { clock } from "../api.js";
import { LogPanel } from "../LogPanel.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const T = Date.UTC(2026, 11, 23, 14, 6, 33, 524);
const at = (ms: number) => new Date(T + ms).toISOString();

/** The rows the Sump gives for one traceback between two plain lines. */
const ROWS = [
  { ts: at(-2000), text: "2026-12-23 14:06:31,000 INFO     [app] before" },
  { ts: at(0), text: "2026-12-23 14:06:33,522 ERROR    [app] Unhandled exception" },
  { ts: at(0), text: "Traceback (most recent call last):", cont: true },
  { ts: at(0), text: '  File "app.py", line 118, in emit', cont: true },
  { ts: at(0), text: "ValueError: invalid literal", cont: true },
  { ts: at(1000), text: "2026-12-23 14:06:34,000 INFO     [app] after" },
];

/** A Sump answering the panel's log page with `ROWS`. */
const request: SumpRequester = async (m) =>
  m.path === "/records/logs"
    ? { ok: true, value: { total: ROWS.length, records: 3, offset: 0, rows: ROWS } }
    : { ok: true, value: { index: null, total: ROWS.length } };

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

describe("BUG-000117-sJpO9KMY: a record of several lines in a log panel", () => {
  it("shows its time once, its further lines under the first, of its level", async () => {
    await act(async () => {
      root.render(
        <LogPanel
          request={request}
          source="self/app"
          name="app"
          view={{ t0: T - 60_000, t1: T + 60_000 }}
          order="oldest"
          onOrder={() => {}}
          onExport={() => {}}
        />,
      );
    });
    await act(async () => {});
    const rows = [...host.querySelectorAll<HTMLElement>(".log-row")];
    expect(rows.map((r) => r.lastChild?.textContent)).toEqual(ROWS.map((r) => r.text));
    const times = rows.map((r) => r.querySelector(".ts") as HTMLElement);
    // Every row keeps its time's room; only the first line of each record shows it.
    expect(times.map((t) => t.classList.contains("ts-cont"))).toEqual([
      false,
      false,
      true,
      true,
      true,
      false,
    ]);
    expect(times[1]?.textContent).toBe(clock(T));
    // The further lines are the error's, "ValueError" and all.
    expect(rows.map((r) => r.classList.contains("lvl-error"))).toEqual([
      false,
      true,
      true,
      true,
      true,
      false,
    ]);
  });

  it("counts a record of several lines as one entry", async () => {
    await act(async () => {
      root.render(
        <LogPanel
          request={request}
          source="self/app"
          name="app"
          view={{ t0: T - 60_000, t1: T + 60_000 }}
          order="oldest"
          onOrder={() => {}}
          onExport={() => {}}
        />,
      );
    });
    await act(async () => {});
    expect(host.querySelector(".panel-head-controls")?.textContent).toBe("3 entries");
    expect(host.querySelector(".panel-body")?.getAttribute("aria-label")).toBe("app: 3 entries");
  });
});
