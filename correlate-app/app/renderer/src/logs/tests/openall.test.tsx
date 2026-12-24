// @vitest-environment jsdom
/**
 * TEST-000386-sJpO9KMY (br-LOGV-000002-sJpO9KMY, FR-000385-sJpO9KMY): a log
 * panel's menu has Open All Records and Close All Records. Open All shows
 * every record of several lines open, also those read or arriving later, the
 * Sump paging lines; a record's mark still closes or opens it alone; a search
 * hit on a line of a record closed by hand opens it again; Close All closes
 * them all and ends Open All; a new panel starts with every record closed.
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { SumpRequester } from "../../shell/bridge.js";
import { LogPanel } from "../LogPanel.js";
import { lineAt, lineSlotCount, lineSlotOf } from "../layout.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** A request the panel sent. */
type SumpRequest = Parameters<SumpRequester>[0];

const T = Date.UTC(2026, 11, 24, 9, 0, 0);
const at = (ms: number) => new Date(T + ms).toISOString();
const traceback = (n: number) =>
  [
    `ERROR    [app] Unhandled exception ${n}`,
    "Traceback (most recent call last):",
    "ValueError: bad",
  ].join("\n");

/** The Sump's records; a test adds one, as one arriving later. */
let records: { ts: string; text: string; id: string }[];
let host: HTMLDivElement;
let root: Root;
let asked: SumpRequest[];
/** The line the Sump's search finds, by line. */
let found = { index: 2, line: 0 };

/** A Sump paging records (`by=record`) or lines (`by=line`), as `logs.py` does. */
const sump: SumpRequester = async (m) => {
  asked.push(m);
  const by = (m.query as { by?: string } | undefined)?.by;
  if (m.path === "/records/logs") {
    if (by === "record") {
      const rows = records.map((r) => ({ ...r, lines: r.text.split("\n").length }));
      return { ok: true, value: { total: rows.length, records: rows.length, by, rows } };
    }
    const rows = records.flatMap((r) => {
      const [first, ...rest] = r.text.split("\n");
      if (rest.length === 0) return [{ ts: r.ts, text: first }];
      return [
        { ts: r.ts, text: first, id: r.id, lines: rest.length + 1 },
        ...rest.map((text) => ({ ts: r.ts, text, cont: true })),
      ];
    });
    return { ok: true, value: { total: rows.length, records: records.length, by: "line", rows } };
  }
  if (m.path === "/records/logs/find") return { ok: true, value: found };
  return { ok: true, value: { index: null } };
};

/** The panel over `view`; rendered again with another view, it reads again. */
async function show(t1 = T + 60_000) {
  await act(async () => {
    root.render(
      <LogPanel
        request={sump}
        source="self/app"
        name="app"
        view={{ t0: T - 60_000, t1 }}
        order="oldest"
        onOrder={() => {}}
        onExport={() => {}}
      />,
    );
  });
  await act(async () => {});
}

const rows = () => [...host.querySelectorAll<HTMLElement>(".log-row")];
const marks = () => [...host.querySelectorAll<HTMLButtonElement>(".log-more")];
const lastPage = () => [...asked].reverse().find((m) => m.path === "/records/logs");

/** The panel's menu entry `label`, its menu opened. */
async function entry(label: string): Promise<HTMLElement | undefined> {
  await act(async () => host.querySelector<HTMLButtonElement>(".panel-menu-btn")?.click());
  return [...document.querySelectorAll<HTMLElement>("[role=menuitem]")].find(
    (e) => e.textContent === label,
  );
}
async function pick(label: string) {
  const item = await entry(label);
  await act(async () => item?.click());
  await act(async () => {});
}

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  asked = [];
  found = { index: 2, line: 0 };
  records = [
    { ts: at(-2000), text: "INFO     [app] before", id: "1-0" },
    { ts: at(0), text: traceback(1), id: "2-0" },
    { ts: at(1000), text: "INFO     [app] after", id: "3-0" },
  ];
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  for (const m of document.querySelectorAll("#ctxmenu")) m.remove();
});

describe("TEST-000386-sJpO9KMY: Open All Records and Close All Records", () => {
  it("starts with every record closed; the two items follow the sort items", async () => {
    await show();
    expect(lastPage()?.query).toMatchObject({ by: "record" });
    expect(rows()).toHaveLength(3);
    expect(marks().map((m) => m.textContent)).toEqual(["... ˇ"]);
    await act(async () => host.querySelector<HTMLButtonElement>(".panel-menu-btn")?.click());
    const labels = [...document.querySelectorAll<HTMLElement>("[role=menuitem]")].map(
      (e) => e.textContent,
    );
    expect(labels).toEqual([
      "Search",
      "Sort up",
      "Sort down",
      "Open All Records",
      "Close All Records",
      "Export",
    ]);
  });

  it("opens every record, also those arriving later, and shows as active", async () => {
    await show();
    await pick("Open All Records");
    expect(lastPage()?.query).toMatchObject({ by: "line" });
    expect(rows().map((r) => r.textContent?.includes("Traceback"))).toContain(true);
    expect(rows()).toHaveLength(5);
    expect(marks().map((m) => [m.textContent, m.getAttribute("aria-expanded")])).toEqual([
      ["^", "true"],
    ]);
    expect((await entry("Open All Records"))?.dataset.active).toBe("true");
    // A record arriving later is open too.
    records.push({ ts: at(2000), text: traceback(2), id: "4-0" });
    await show(T + 61_000);
    expect(rows()).toHaveLength(8);
    expect(marks().map((m) => m.textContent)).toEqual(["^", "^"]);
  });

  it("closes and opens one record by its mark under Open All, without fetching", async () => {
    await show();
    await pick("Open All Records");
    const fetched = asked.length;
    await act(async () => marks()[0]?.click());
    expect(rows()).toHaveLength(3);
    expect(marks()[0]?.textContent).toBe("... ˇ");
    expect(rows()[2]?.textContent).toContain("after");
    await act(async () => marks()[0]?.click());
    expect(rows()).toHaveLength(5);
    expect(asked.length).toBe(fetched);
  });

  it("opens again a record closed by hand when a search hit falls on its hidden line", async () => {
    await show();
    await pick("Open All Records");
    await act(async () => marks()[0]?.click());
    expect(rows()).toHaveLength(3);
    await pick("Search");
    const input = host.querySelector<HTMLInputElement>(".panel-search input") as HTMLInputElement;
    await act(async () => {
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      set?.call(input, "traceback");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    await act(async () => {});
    const find = asked.find((m) => m.path === "/records/logs/find");
    expect(find?.query).toMatchObject({ q: "traceback", by: "line" });
    expect(rows()).toHaveLength(5);
    expect(marks()[0]?.textContent).toBe("^");
    expect(rows()[2]?.classList.contains("cursor-row")).toBe(true);
  });

  it("Close All Records closes every record and ends Open All", async () => {
    await show();
    await pick("Open All Records");
    await pick("Close All Records");
    expect(lastPage()?.query).toMatchObject({ by: "record" });
    expect(rows()).toHaveLength(3);
    expect(marks().map((m) => m.textContent)).toEqual(["... ˇ"]);
    expect((await entry("Open All Records"))?.dataset.active).toBeUndefined();
    // And a record arriving later stays closed.
    records.push({ ts: at(2000), text: traceback(2), id: "4-0" });
    await show(T + 61_000);
    expect(marks().map((m) => m.textContent)).toEqual(["... ˇ", "... ˇ"]);
  });
});

describe("TEST-000386-sJpO9KMY: line slots with records closed by hand", () => {
  // Rows 3-5 follow record row 2 and row 8 follows record row 7, both closed.
  const hidden = [
    { index: 2, extra: 3 },
    { index: 7, extra: 1 },
  ];

  it("counts a slot per shown line", () => {
    expect(lineSlotCount(10, [])).toBe(10);
    expect(lineSlotCount(10, hidden)).toBe(6);
    // A closed record whose further lines run past the page hides only those read.
    expect(lineSlotCount(4, [{ index: 2, extra: 3 }])).toBe(3);
  });

  it("puts a hidden line in its record's slot, and maps slots back to rows", () => {
    expect([0, 1, 2, 4, 6, 7, 8, 9].map((i) => lineSlotOf(i, hidden))).toEqual([
      0, 1, 2, 2, 3, 4, 4, 5,
    ]);
    expect([0, 1, 2, 3, 4, 5].map((s) => lineAt(s, hidden))).toEqual([0, 1, 2, 6, 7, 9]);
  });
});
