// @vitest-environment jsdom
/**
 * The chart block rendered on a fake bridge (REQ-000032-sJpO9KMY,
 * REQ-000078-sJpO9KMY): the host's strips on the container strips' view,
 * cursor, now line and gestures, each group drawing only its own lines; and
 * a tab's kept view coming back paused, or following now again.
 *
 * jsdom has no layout nor canvas: each element is given a width, the strips
 * a recording 2D context, and the marks and `drawChartStrip` are the real
 * ones, spied on to see which canvas drew what.
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Viewport } from "../../correlate/atoms.js";
import { drawChartStrip } from "../../correlate/chartDraw.js";
import type { CaptureRequest, ShellBridge } from "../../shell/bridge.js";
import type { Stream } from "../../streams/api.js";
import { ChartBlock, type ChartBlockProps, type ChartsShown, xAt } from "../ChartBlock.js";
import { HOST_NAME } from "../host.js";
import { drawCursorMark, drawNowMark } from "../marks.js";
import { FOLLOW_LAG_MS, type ViewState } from "../viewState.js";

vi.mock("../marks.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../marks.js")>();
  return { drawCursorMark: vi.fn(real.drawCursorMark), drawNowMark: vi.fn(real.drawNowMark) };
});
vi.mock("../../correlate/chartDraw.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../correlate/chartDraw.js")>();
  return { ...real, drawChartStrip: vi.fn(real.drawChartStrip) };
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// jsdom has no modal dialogs: opening one sets `open`.
HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
  this.setAttribute("open", "");
};
HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
  this.removeAttribute("open");
};

/** Every element's width and height in jsdom, which has no layout. */
const WIDTH = 1040;
const HEIGHT = 300;
const NOW = Date.parse("2026-12-16T10:00:00Z");
/** A paused 10 min window ending a minute before now, holding now's line out of it. */
const PAUSED: ViewState = {
  view: { t0: NOW - 11 * 60_000, t1: NOW - 60_000 },
  live: false,
  resumeAt: null,
};
const SELF: Stream = {
  id: "self",
  kind: "self",
  label: "This Sump's host",
  followed: { containers: ["web"], services: [] } as Stream["followed"],
};

/** The 2D context each canvas is given: every call a no-op, the canvas known. */
const contexts = new Map<object, HTMLCanvasElement>();
function fakeContext(canvas: HTMLCanvasElement): object {
  const ctx: Record<string | symbol, unknown> = {};
  const proxy = new Proxy(ctx, {
    get: (target, key) => {
      if (key === "canvas") return canvas;
      if (!(key in target)) target[key] = () => undefined;
      return target[key];
    },
  });
  contexts.set(proxy, canvas);
  return proxy;
}

let host: HTMLDivElement;
let root: Root;
const restore: (() => void)[] = [];
/** Requests the block made, as the Sump would see them. */
let asked: { path: string; query?: Record<string, string | number | boolean> }[];
/** Snapshots the block asked to save, as the main process would see them. */
let saved: { name: string; content: string; kind: "txt" | "json" }[];

/** Replace `obj[key]` for this test. */
function stub(obj: object, key: string, descriptor: PropertyDescriptor) {
  const before = Object.getOwnPropertyDescriptor(obj, key);
  Object.defineProperty(obj, key, { configurable: true, ...descriptor });
  restore.push(() =>
    before ? Object.defineProperty(obj, key, before) : delete (obj as Record<string, unknown>)[key],
  );
}

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  asked = [];
  saved = [];
  contexts.clear();
  vi.mocked(drawChartStrip).mockClear();
  vi.mocked(drawCursorMark).mockClear();
  vi.mocked(drawNowMark).mockClear();
  stub(HTMLElement.prototype, "clientWidth", { get: () => WIDTH });
  stub(HTMLElement.prototype, "clientHeight", { get: () => HEIGHT });
  stub(HTMLCanvasElement.prototype, "getContext", {
    value(this: HTMLCanvasElement & { fake?: object }) {
      this.fake ??= fakeContext(this);
      return this.fake;
    },
  });
  stub(globalThis, "ResizeObserver", {
    value: class {
      constructor(private callback: () => void) {}
      observe() {
        this.callback();
      }
      disconnect() {}
    },
  });
  stub(globalThis, "matchMedia", { value: () => ({ matches: false }) });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  for (const undo of restore.splice(0).reverse()) undo();
  vi.useRealTimers();
});

/** A bridge whose Sump has `stream`, the container at 10 % and the host at 70 %. */
function bridgeOf(stream: Stream): ShellBridge {
  return {
    sump: {
      request: async (message: {
        path: string;
        query?: Record<string, string | number | boolean>;
      }) => {
        asked.push({ path: message.path, query: message.query });
        if (message.path === "/streams") return { ok: true, value: { streams: [stream] } };
        if (message.path === "/records/range") return { ok: true, value: { from: null, to: null } };
        if (message.path === "/records/buckets") {
          const v = String(message.query?.source).endsWith(`/${HOST_NAME}`) ? 70 : 10;
          return { ok: true, value: { values: [v, v, v, v] } };
        }
        return { ok: false, error: { kind: "network", message: "not here" } };
      },
    },
    stream: { active: async () => stream.id, setActive: async () => ({ ok: true }) },
    exports: {
      saveSnapshot: async (snapshot: { name: string; content: string; kind: "txt" | "json" }) => {
        saved.push(snapshot);
        return { ok: true, file: `/chosen/${snapshot.name}` };
      },
    },
    status: { add: async () => undefined },
  } as unknown as ShellBridge;
}

/** Render the block; `shown()` is what it last gave its panels. */
async function renderBlock(
  props: { initialView?: ViewState | null; stream?: Stream; extra?: Partial<ChartBlockProps> } = {},
) {
  let last: ChartsShown | null = null;
  await act(async () =>
    root.render(
      <ChartBlock
        bridge={bridgeOf(props.stream ?? SELF)}
        initialView={props.initialView ?? null}
        panels={(s) => {
          last = s;
          return null;
        }}
        {...props.extra}
      />,
    ),
  );
  // The reads' answers, then the render they make.
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
  return { shown: () => last as ChartsShown | null };
}

/** The canvases of `#charts` or `#host-charts`. */
const canvasesOf = (id: string) => [
  ...host.querySelectorAll<HTMLCanvasElement>(`#${id} canvas.strip`),
];
/** The calls of `spy` drawn on the canvases of `id`. */
function callsOn<A extends unknown[]>(spy: { mock: { calls: A[] } }, id: string): A[] {
  const mine = new Set(canvasesOf(id));
  return spy.mock.calls.filter((c) => mine.has(contexts.get(c[0] as object) as HTMLCanvasElement));
}
/** The view the canvases of `id` were last drawn on. */
function lastView(id: string): Viewport | undefined {
  const calls = callsOn(vi.mocked(drawChartStrip), id);
  return calls[calls.length - 1]?.[1].view;
}
/** The last x each canvas of `id` drew `spy`'s mark at. */
function lastXs(spy: { mock: { calls: unknown[][] } }, id: string): number[] {
  const byCanvas = new Map<HTMLCanvasElement, number>();
  for (const c of spy.mock.calls) {
    const canvas = contexts.get(c[0] as object);
    if (canvas && canvasesOf(id).includes(canvas)) byCanvas.set(canvas, c[1] as number);
  }
  return canvasesOf(id).map((c) => byCanvas.get(c) as number);
}
/** A mouse event at `x` px on `el`. */
const mouse = (el: Element, type: string, x: number) =>
  act(async () => {
    el.dispatchEvent(new MouseEvent(type, { bubbles: true, clientX: x }));
  });

describe("TEST-000150-sJpO9KMY: the host's strips are kept apart, on the containers' timeline", () => {
  it("draw only the host, the container strips and legend never the host", async () => {
    await renderBlock({ initialView: PAUSED });
    expect(canvasesOf("charts")).toHaveLength(3);
    expect(canvasesOf("host-charts")).toHaveLength(3);
    expect([...host.querySelectorAll("#legend .legend-item")].map((e) => e.textContent)).toEqual([
      "web",
    ]);
    expect(canvasesOf("charts").map((c) => c.getAttribute("aria-label"))).toEqual([
      "CPU %: web",
      "MEM %: web",
      "NET: web",
    ]);
    expect(canvasesOf("host-charts")[0]?.getAttribute("aria-label")).toBe(
      "CPU %: Host telemetry — localhost",
    );
    // Each group's lines are its own data: the containers' 10, the host's 70 (NET in kB/s).
    const valuesOn = (id: string) => {
      const calls = callsOn(vi.mocked(drawChartStrip), id);
      const last = calls.slice(-3);
      expect(last).toHaveLength(3);
      return new Set(
        last.flatMap(([, o]) => (o.series ?? []).flatMap((s) => s.points.map((p) => p.v))),
      );
    };
    expect(valuesOn("charts")).toEqual(new Set([10, 0.01]));
    expect(valuesOn("host-charts")).toEqual(new Set([70, 0.07]));
    const sources = asked
      .filter((a) => a.path === "/records/buckets")
      .map((a) => String(a.query?.source));
    expect(new Set(sources)).toEqual(new Set(["self/web", `self/${HOST_NAME}`]));
  });

  it("share the view and the now line", async () => {
    // A live view, so now's line is in it.
    await renderBlock();
    const views = (id: string) =>
      callsOn(vi.mocked(drawChartStrip), id)
        .slice(-3)
        .map(([, o]) => o.view);
    expect(views("host-charts")).toEqual(views("charts"));
    const view = views("charts")[0] as Viewport;
    const nowX = xAt(NOW, view, WIDTH);
    expect(lastXs(vi.mocked(drawNowMark), "charts")).toEqual([nowX, nowX, nowX]);
    expect(lastXs(vi.mocked(drawNowMark), "host-charts")).toEqual([nowX, nowX, nowX]);
  });

  it("set the window's cursor with a click, drawn on both groups at the same x", async () => {
    const { shown } = await renderBlock({ initialView: PAUSED });
    const strip = canvasesOf("host-charts")[1] as HTMLCanvasElement;
    await mouse(strip, "mousedown", 540);
    await mouse(strip, "mouseup", 540);
    // x 540 is the middle of the 1000 px plot right of the 40 px margin.
    const middle = (PAUSED.view.t0 + PAUSED.view.t1) / 2;
    expect(shown()?.cursorT).toBe(middle);
    const x = xAt(middle, PAUSED.view, WIDTH);
    expect(lastXs(vi.mocked(drawCursorMark), "charts")).toEqual([x, x, x]);
    expect(lastXs(vi.mocked(drawCursorMark), "host-charts")).toEqual([x, x, x]);
  });

  it("zoom both groups to a drag on the host", async () => {
    const { shown } = await renderBlock({ initialView: PAUSED });
    const strip = canvasesOf("host-charts")[0] as HTMLCanvasElement;
    await mouse(strip, "mousedown", 240);
    await mouse(strip, "mouseup", 440);
    const span = PAUSED.view.t1 - PAUSED.view.t0;
    const zoomed = { t0: PAUSED.view.t0 + span * 0.2, t1: PAUSED.view.t0 + span * 0.4 };
    expect(shown()?.shownView).toEqual(zoomed);
    expect(lastView("charts")).toEqual(zoomed);
    expect(lastView("host-charts")).toEqual(zoomed);
  });

  it("recentre both groups on a double-click on the host, pausing a live view", async () => {
    const { shown } = await renderBlock();
    const before = shown()?.shownView as Viewport;
    const strip = canvasesOf("host-charts")[2] as HTMLCanvasElement;
    await mouse(strip, "dblclick", 290);
    const t = before.t0 + (before.t1 - before.t0) * 0.25;
    const span = before.t1 - before.t0;
    const centred = { t0: t - span / 2, t1: t + span / 2 };
    expect(shown()?.shownView).toEqual(centred);
    // Paused: a second's tick does not move it.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    expect(shown()?.shownView).toEqual(centred);
    expect(lastView("charts")).toEqual(centred);
    expect(lastView("host-charts")).toEqual(centred);
  });
});

describe("TEST-000292-sJpO9KMY: coming back to a tab", () => {
  it("a paused tab is still paused at the same window, and read over it", async () => {
    const kept: ViewState[] = [];
    let last: ChartsShown | null = null;
    await act(async () =>
      root.render(
        <ChartBlock
          bridge={bridgeOf(SELF)}
          initialView={PAUSED}
          onViewState={(s) => kept.push(s)}
          panels={(s) => {
            last = s;
            return null;
          }}
        />,
      ),
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(6_000);
    });
    expect((last as ChartsShown | null)?.shownView).toEqual(PAUSED.view);
    expect(kept).toEqual([]);
    const windows = asked
      .filter((a) => a.path === "/records/buckets")
      .map((a) => [a.query?.from, a.query?.to]);
    expect(windows.length).toBeGreaterThan(0);
    for (const w of windows)
      expect(w).toEqual([
        new Date(PAUSED.view.t0).toISOString(),
        new Date(PAUSED.view.t1).toISOString(),
      ]);
  });

  it("a following tab follows again from now, the gap read from the Sump", async () => {
    // Kept an hour ago, while following.
    const old: ViewState = {
      view: { t0: NOW - 3_600_000 - 600_000, t1: NOW - 3_600_000 },
      live: true,
      resumeAt: null,
    };
    const { shown } = await renderBlock({ initialView: old });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });
    const now = Date.now();
    const centre = now - FOLLOW_LAG_MS;
    expect(shown()?.shownView).toEqual({ t0: centre - 300_000, t1: centre + 300_000 });
    // The read after the tab came back covers up to now's window.
    const reads = asked.filter((a) => a.path === "/records/buckets");
    const last = reads[reads.length - 1];
    expect(Date.parse(String(last?.query?.to))).toBeGreaterThan(NOW - FOLLOW_LAG_MS);
  });
});

describe("TEST-000317-sJpO9KMY: the charts' scrolling area is reachable by keyboard", () => {
  it("is a focusable region with a name, the host's strips too", async () => {
    await renderBlock({ initialView: PAUSED });
    for (const [id, name] of [
      ["charts", "Charts"],
      ["host-charts", "Host charts"],
    ] as const) {
      const area = host.querySelector<HTMLElement>(`#${id}`);
      expect(area, id).not.toBeNull();
      // A <section> with a name is a region.
      expect(area?.tagName, id).toBe("SECTION");
      expect(area?.getAttribute("aria-label"), id).toBe(name);
      expect(area?.tabIndex, id).toBe(0);
      area?.focus();
      expect(document.activeElement, id).toBe(area);
    }
  });
});

describe("TEST-000353-sJpO9KMY: the time menu, capture mode and the snapshot dialog", () => {
  /** A mouse event at `x` px on `el`, with Shift held when `shift`. */
  const press = (el: Element, type: string, x: number, shift = false) =>
    act(async () => {
      el.dispatchEvent(new MouseEvent(type, { bubbles: true, clientX: x, shiftKey: shift }));
    });
  /** Let the block's reads and renders settle. */
  const settle = () =>
    act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
  /** The time menu's entries' labels, or [] when it is closed. */
  const menuItems = () =>
    [...document.querySelectorAll<HTMLButtonElement>("#ctxmenu [role=menuitem]")].map((b) =>
      (b.textContent ?? "").trim(),
    );
  const item = (label: string) =>
    [...document.querySelectorAll<HTMLButtonElement>("#ctxmenu [role=menuitem]")].find((b) =>
      b.textContent?.includes(label),
    ) as HTMLButtonElement;
  const click = (el: Element | null) =>
    act(async () => {
      (el as HTMLElement).click();
    });

  it("a right-click on a strip takes a snapshot at its time, shown as a table or JSON and saved as either", async () => {
    await renderBlock({ initialView: PAUSED });
    const strip = canvasesOf("charts")[0] as HTMLCanvasElement;
    await press(strip, "contextmenu", 540);
    expect(menuItems()).toEqual(["✂ Capture metrics", "📸 Take snapshot at this time"]);
    await click(item("Take snapshot"));
    await settle();
    expect(menuItems()).toEqual([]);
    const dialog = document.querySelector<HTMLDialogElement>("#dlg-snapshot");
    expect(dialog?.hasAttribute("open")).toBe(true);
    // At the right-clicked time: the middle of the paused view.
    const middle = (PAUSED.view.t0 + PAUSED.view.t1) / 2;
    expect(document.querySelector("#snapshot-meta")?.textContent).toContain(
      new Date(middle).toISOString().replace("T", " ").replace("Z", " UTC"),
    );
    // The table first: the host, then the container, their values the Sump's.
    const json = document.querySelector<HTMLElement>("#snapshot-json");
    const table = document.querySelector<HTMLElement>("#snapshot-props");
    expect(table?.hidden).toBe(false);
    expect(json?.hidden).toBe(true);
    expect(table?.textContent).toContain("localhost");
    expect(table?.textContent).toContain("web");
    // JSON: the snapshot itself, saved as JSON.
    await click(document.querySelector("#snap-view-json"));
    expect(table?.hidden).toBe(true);
    expect(json?.hidden).toBe(false);
    const shown = JSON.parse(json?.textContent ?? "null");
    expect(shown.t).toBe(middle);
    expect(
      shown.slices[0].services.map((s: { name: string; host: boolean; cpu: number }) => [
        s.name,
        s.host,
        s.cpu,
      ]),
    ).toEqual([
      ["localhost", true, 70],
      ["web", false, 10],
    ]);
    expect(document.querySelector<HTMLButtonElement>("#dlg-snapshot-save-txt")?.hidden).toBe(true);
    await click(document.querySelector("#dlg-snapshot-save"));
    await settle();
    expect(saved).toHaveLength(1);
    expect(saved[0]?.kind).toBe("json");
    expect(saved[0]?.name).toMatch(/^snapshot-.*\.json$/);
    expect(JSON.parse(saved[0]?.content ?? "null")).toEqual(shown);
    // Raw again: Save as TXT saves the table's text.
    await click(document.querySelector("#snap-view-raw"));
    expect(table?.hidden).toBe(false);
    await click(document.querySelector("#dlg-snapshot-save-txt"));
    await settle();
    expect(saved[1]?.kind).toBe("txt");
    expect(saved[1]?.content).toContain("* localhost");
  });

  it("capture mode, armed from the menu, ends on Esc capturing nothing, and an armed drag or a Shift drag captures the shown containers and the host", async () => {
    const captured: CaptureRequest[] = [];
    const modes: boolean[] = [];
    const { shown } = await renderBlock({
      initialView: PAUSED,
      extra: {
        onCapture: (r: CaptureRequest) => {
          captured.push(r);
        },
        onCaptureMode: (armed: boolean) => {
          modes.push(armed);
        },
      },
    });
    const fresh = canvasesOf("charts")[1] as HTMLCanvasElement;
    const arm = async () => {
      await press(fresh, "contextmenu", 300);
      await click(item("Capture metrics"));
    };
    await arm();
    expect(modes[modes.length - 1]).toBe(true);
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(modes[modes.length - 1]).toBe(false);
    // Disarmed: a drag zooms, capturing nothing.
    await press(fresh, "mousedown", 240);
    await press(fresh, "mouseup", 440);
    expect(captured).toEqual([]);
    // Armed: a drag captures its range of the view shown, then disarms.
    const view = shown()?.shownView as Viewport;
    const span = view.t1 - view.t0;
    await arm();
    expect(modes[modes.length - 1]).toBe(true);
    await press(fresh, "mousedown", 240);
    await press(fresh, "mouseup", 440);
    expect(modes[modes.length - 1]).toBe(false);
    expect(captured).toEqual([
      {
        view: "live",
        stream: "self",
        containers: ["web"],
        host: true,
        from: view.t0 + span * 0.2,
        to: view.t0 + span * 0.4,
      },
    ]);
    // Capturing never zooms: the view is unchanged.
    expect(shown()?.shownView).toEqual(view);
    // A Shift drag captures without the menu.
    await press(fresh, "mousedown", 440, true);
    await press(fresh, "mouseup", 640, true);
    expect(captured).toHaveLength(2);
    expect(captured[1]).toMatchObject({ containers: ["web"], host: true });
  });
});

describe("TEST-000444-sJpO9KMY: Show Logs brings a container's panel into view (FR-000439)", () => {
  it("shows it again when hidden, then scrolls to it once; waits while another data source is shown", async () => {
    const two: Stream = {
      ...SELF,
      followed: { containers: ["web", "db"], services: [] } as Stream["followed"],
    };
    const scrolled: (string | null)[] = [];
    stub(HTMLElement.prototype, "scrollIntoView", {
      value(this: HTMLElement) {
        scrolled.push(this.getAttribute("aria-label"));
      },
    });
    const onRevealed = vi.fn();
    const panels = (s: ChartsShown) => (
      <section id="panels">
        {s.containers.map((n) => (
          <section key={n} className="panel" aria-label={`Logs of ${n}`} />
        ))}
      </section>
    );
    const set = vi.fn(async () => undefined);
    const bridge = {
      ...bridgeOf(two),
      series: { get: async () => ({ order: ["web", "db"], hidden: ["db"] }), set },
    } as unknown as ShellBridge;
    const render = async (reveal: ChartBlockProps["reveal"]) => {
      const { shown } = await renderBlock({ extra: { bridge, panels, reveal, onRevealed } });
      return shown;
    };
    await render({ stream: "elsewhere", container: "db" });
    expect(scrolled).toEqual([]);
    expect(onRevealed).not.toHaveBeenCalled();
    await render({ stream: "self", container: "db" });
    expect(set).toHaveBeenCalledWith({ stream: "self", order: ["web", "db"], hidden: [] });
    expect(scrolled).toEqual(["Logs of db"]);
    expect(onRevealed).toHaveBeenCalledTimes(1);
  });
});
