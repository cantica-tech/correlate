// @vitest-environment jsdom
/**
 * TEST-000383-sJpO9KMY (br-LOGV-000002-sJpO9KMY, FR-000382-sJpO9KMY): a
 * record of several lines shows its first line and "... ˇ"; the mark opens it
 * ("^") and closes it, from the mouse or the keyboard, without setting the
 * cursor or fetching again; a search hit on a hidden line opens its record.
 * TEST-000384-sJpO9KMY (br-LOGV-000003-sJpO9KMY, FR-000383-sJpO9KMY): a
 * line's escape codes are drawn as styles or dropped, never shown.
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { SumpRequester } from "../../shell/bridge.js";

/** A request the panel sent. */
type SumpRequest = Parameters<SumpRequester>[0];

import { LogPanel } from "../LogPanel.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const T = Date.UTC(2026, 11, 24, 9, 0, 0);
const at = (ms: number) => new Date(T + ms).toISOString();

const TRACEBACK = [
  "ERROR    [app] Unhandled exception",
  "Traceback (most recent call last):",
  '  File "app.py", line 118, in emit',
  "ValueError: invalid literal",
].join("\n");

/** Three records, by record: one line, four lines, one line with escape codes. */
const RECORDS = [
  { ts: at(-2000), text: "INFO     [app] before", lines: 1, id: "1-0" },
  { ts: at(0), text: TRACEBACK, lines: 4, id: "2-0" },
  {
    ts: at(1000),
    text: "\x1b[1;31mERROR\x1b[0m disk \x1b]0;title\x07full\x1b[2K",
    lines: 1,
    id: "3-0",
  },
];

let host: HTMLDivElement;
let root: Root;
let asked: SumpRequest[];

/** A Sump paging records; its search finds `found`. */
function sump(found = { index: 1, line: 3 }): SumpRequester {
  return async (m) => {
    asked.push(m);
    if (m.path === "/records/logs")
      return {
        ok: true,
        value: { total: 3, records: 3, offset: 0, by: "record", rows: RECORDS },
      };
    if (m.path === "/records/logs/find") return { ok: true, value: { ...found, total: 3 } };
    return { ok: true, value: { index: null, total: 3 } };
  };
}

/** The panel, by record, with its row clicks and cursor calls counted. */
async function mount(request = sump()) {
  const calls = { rowClick: 0, cursor: 0 };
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
        onRowClick={() => calls.rowClick++}
        onCursor={() => calls.cursor++}
      />,
    );
  });
  await act(async () => {});
  return calls;
}

const rows = () => [...host.querySelectorAll<HTMLElement>(".log-row")];
const mark = () => host.querySelector<HTMLButtonElement>(".log-more");
const pages = () => asked.filter((m) => m.path === "/records/logs").length;

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  asked = [];
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe("TEST-000383-sJpO9KMY: a record of several lines, collapsed", () => {
  it("shows its first line and the mark; a one-line record has none", async () => {
    await mount();
    expect(rows()).toHaveLength(3);
    const traceback = rows()[1] as HTMLElement;
    expect(traceback.textContent).toContain("ERROR    [app] Unhandled exception");
    expect(traceback.textContent).not.toContain("Traceback");
    expect(mark()?.textContent).toBe("... ˇ");
    expect(mark()?.getAttribute("aria-expanded")).toBe("false");
    expect(mark()?.getAttribute("aria-label")).toBe("Show 3 more lines");
    expect(host.querySelectorAll(".log-more")).toHaveLength(1);
    // Its level is its first line's.
    expect(traceback.classList.contains("lvl-error")).toBe(true);
  });

  it("opens and closes from its mark, without the cursor and without fetching", async () => {
    const calls = await mount();
    const fetched = pages();
    await act(async () => mark()?.click());
    expect(rows().map((r) => r.querySelector(".ts")?.classList.contains("ts-cont"))).toEqual([
      false,
      false,
      true,
      true,
      true,
      false,
    ]);
    expect(rows()[4]?.textContent).toContain("ValueError: invalid literal");
    expect(mark()?.textContent).toBe("^");
    expect(mark()?.getAttribute("aria-expanded")).toBe("true");
    expect(mark()?.getAttribute("aria-label")).toBe("Hide lines");
    // Its further lines are of its level.
    expect(rows()[3]?.classList.contains("lvl-error")).toBe(true);
    await act(async () => mark()?.click());
    expect(rows()).toHaveLength(3);
    expect(mark()?.textContent).toBe("... ˇ");
    expect(calls.rowClick).toBe(0);
    expect(host.querySelector(".cursor-row")).toBeNull();
    expect(pages()).toBe(fetched);
  });

  it("keeps Enter and Space on the mark to the mark", async () => {
    const calls = await mount();
    for (const key of ["Enter", " "]) {
      await act(async () => {
        mark()?.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
      });
    }
    expect(calls.rowClick).toBe(0);
    // A row's own click still sets the cursor.
    await act(async () => rows()[0]?.click());
    expect(calls.rowClick).toBe(1);
  });

  it("opens the record a search hit on a hidden line falls in", async () => {
    const calls = await mount();
    await act(async () => host.querySelector<HTMLButtonElement>(".panel-menu-btn")?.click());
    const search = [...document.querySelectorAll<HTMLElement>("[role=menuitem]")].find((e) =>
      e.textContent?.includes("Search"),
    );
    await act(async () => search?.click());
    const input = host.querySelector<HTMLInputElement>(".panel-search input") as HTMLInputElement;
    await act(async () => {
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      set?.call(input, "valueerror");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    await act(async () => {});
    const find = asked.find((m) => m.path === "/records/logs/find");
    expect(find?.query).toMatchObject({ q: "valueerror", by: "record" });
    expect(rows()).toHaveLength(6);
    expect(mark()?.textContent).toBe("^");
    expect(rows()[1]?.classList.contains("cursor-row")).toBe(true);
    expect(rows()[4]?.classList.contains("search-hit")).toBe(true);
    expect(calls.cursor).toBe(1);
  });
});

describe("TEST-000384-sJpO9KMY: escape codes in a log panel", () => {
  it("draws colours and styles, drops other codes, never shows one", async () => {
    await mount();
    const line = rows()[2] as HTMLElement;
    for (const raw of ["\x1b", "\x07", "[0m", "]0;", "title"])
      expect(host.textContent).not.toContain(raw);
    expect(line.textContent).toContain("ERROR disk full");
    const red = line.querySelector(".ansi-fg-1");
    expect(red?.textContent).toBe("ERROR");
    expect(red?.classList.contains("ansi-bold")).toBe(true);
    // The tooltip is the text without its codes; the level reads it so.
    expect(line.title).toContain("ERROR disk full");
    expect(line.title).not.toContain("\x1b");
    expect(line.classList.contains("lvl-error")).toBe(true);
  });
});
