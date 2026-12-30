// @vitest-environment jsdom
/**
 * The app's side of events (REQ-000046-sJpO9KMY Requirement 3): the Sump's
 * `/events` API called with versions, its refusals in words (a stale edit
 * flagged to reload), cttc's summaries, the form's checks, and its trigger
 * (REQ-000047-sJpO9KMY).
 */
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it } from "vitest";
import type { SumpRequester } from "../../shell/bridge.js";
import {
  actionText,
  conditionsText,
  createEvent,
  deleteEvent,
  type EventSpec,
  listEvents,
  localZone,
  type SumpEvent,
  triggerText,
  updateEvent,
} from "../api.js";
import { conditionsOf, EventFormDialog } from "../EventFormDialog.js";
import { artifactText } from "../EventListDialog.js";

const event = {
  id: "evt-1",
  version: 3,
  name: "busy",
  stream: "self",
  containers: [],
  host: false,
  conditions: [
    { type: "metric", metric: "cpu", op: ">", threshold: 80 },
    { type: "log", pattern: "ERROR|FATAL" },
  ],
  match: "any",
  action: { kind: "snapshot", minutes: 5, keep_days: 0 },
} as unknown as SumpEvent;

/** A Sump answering `reply`, and the calls it got. */
function sump(reply: Awaited<ReturnType<SumpRequester>>) {
  const calls: unknown[] = [];
  const request: SumpRequester = async (m) => {
    calls.push(m);
    return reply;
  };
  return { request, calls };
}

describe("REQ-000046-sJpO9KMY: the events API from the app", () => {
  it("sends edits and deletes with the version they are based on", async () => {
    const s = sump({ ok: true, value: {} });
    await updateEvent(s.request, event, { enabled: false });
    await deleteEvent(s.request, event);
    expect(s.calls).toEqual([
      { method: "PUT", path: "/events/evt-1", body: { enabled: false, version: 3 } },
      { method: "DELETE", path: "/events/evt-1", query: { version: 3 } },
    ]);
  });

  it("says the Sump's reason, and flags a stale edit to reload", async () => {
    const invalid = sump({
      ok: false,
      error: {
        kind: "http",
        message: "HTTP 422",
        status: 422,
        detail: { detail: "invalid regex '(': x" },
      },
    });
    expect(await createEvent(invalid.request, event)).toEqual({
      ok: false,
      message: "invalid regex '(': x",
    });
    const stale = sump({
      ok: false,
      error: { kind: "http", message: "HTTP 409", status: 409, detail: { detail: "version 4" } },
    });
    expect(await updateEvent(stale.request, event, {})).toMatchObject({ ok: false, stale: true });
  });

  it("lists the events the Sump answers", async () => {
    const s = sump({ ok: true, value: { events: [event] } });
    expect(await listEvents(s.request)).toEqual({ ok: true, value: [event] });
  });

  it("summarizes as cttc's rows", () => {
    expect(conditionsText(event)).toBe("cpu > 80 OR log ~ /ERROR|FATAL/");
    expect(conditionsText({ ...event, match: "all" })).toBe("cpu > 80 AND log ~ /ERROR|FATAL/");
    expect(actionText({ kind: "recording", minutes: 10, keep_days: 0 })).toBe("record 10m");
    expect(actionText({ kind: "around", minutes: 5, keep_days: 0 })).toBe("record ±5m");
    expect(actionText(event.action)).toBe("snapshot (last 5m)");
  });

  it("says what makes an event fire: its conditions, or its schedule (REQ-000047)", () => {
    expect(triggerText(event)).toBe("cpu > 80 OR log ~ /ERROR|FATAL/");
    expect(
      triggerText({ ...event, schedule: { kind: "cron", cron: "0 2 * * *", tz: "Europe/Paris" } }),
    ).toBe("cron 0 2 * * * (Europe/Paris)");
    expect(
      triggerText({ ...event, schedule: { kind: "once", at: Date.UTC(2026, 11, 1), tz: "UTC" } }),
    ).toMatch(/^once at .+ \(UTC\)$/);
  });

  it("says an artifact's state, and why a failed one failed", () => {
    const base = {
      id: "a",
      event: "e",
      kind: "snapshot",
      from: 0,
      to: 0,
      created_at: 0,
      expires_at: 0,
    } as const;
    expect(
      artifactText({ ...base, status: "complete", safe: true, size: 1_200_000, reason: null }),
    ).toMatch(/^snapshot · complete · \d\d:\d\d:\d\d\.000 · 1\.2 MB · kept$/);
    expect(
      artifactText({ ...base, status: "failed", safe: false, size: null, reason: "data gone" }),
    ).toMatch(/^snapshot · failed \(data gone\) · /);
  });
});

describe("REQ-000046-sJpO9KMY: the form's checks, as cttc's", () => {
  const row = {
    key: 1,
    type: "metric" as const,
    metric: "cpu" as const,
    op: ">",
    threshold: "80",
    pattern: "",
  };

  it("turns rows into conditions", () => {
    expect(conditionsOf([row, { ...row, key: 2, type: "log", pattern: "ERR" }])).toEqual([
      { type: "metric", metric: "cpu", op: ">", threshold: 80 },
      { type: "log", pattern: "ERR" },
    ]);
  });

  it("refuses none, a blank or wrong threshold, and a regex that does not compile", () => {
    expect(conditionsOf([])).toBe("add at least one condition");
    expect(conditionsOf([{ ...row, threshold: "" }])).toBe("threshold must be a valid number");
    expect(conditionsOf([{ ...row, threshold: "high" }])).toBe("threshold must be a valid number");
    expect(conditionsOf([{ ...row, type: "log", pattern: "(" }])).toBe("invalid regex: (");
  });
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
// jsdom has no modal dialogs: open and close stand in for them.
HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
  this.setAttribute("open", "");
};
HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
  this.removeAttribute("open");
};

/** Type `value` into an input or pick it in a select, as the user would. */
function enter(el: HTMLInputElement | HTMLSelectElement, value: string) {
  const proto = el instanceof HTMLSelectElement ? HTMLSelectElement : HTMLInputElement;
  Object.getOwnPropertyDescriptor(proto.prototype, "value")?.set?.call(el, value);
  el.dispatchEvent(
    new Event(el instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }),
  );
}

describe("REQ-000047-sJpO9KMY: the form's trigger", () => {
  /** The form open to create an event on stream `self`; the Sump's calls kept. */
  async function form() {
    const calls: { method: string; path: string; body?: unknown }[] = [];
    const request: SumpRequester = async (m) => {
      calls.push(m);
      if (m.path === "/streams")
        return { ok: true, value: { streams: [{ id: "self", label: "self" }] } };
      return { ok: true, value: { ...event, ...(m.body as object) } };
    };
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    await act(async () =>
      root.render(
        createElement(EventFormDialog, {
          open: true,
          editing: null,
          request,
          activeStream: "self",
          say: () => {},
          onSaved: () => {},
          onStale: () => {},
          onClose: () => {},
        }),
      ),
    );
    const $ = <T extends Element>(sel: string) => host.querySelector(sel) as T;
    const posted = () => calls.find((c) => c.method === "POST")?.body as EventSpec | undefined;
    const create = async () => act(async () => $<HTMLButtonElement>("#dlg-event-create").click());
    await act(async () => enter($("#event-name"), "nightly"));
    return { $, posted, create, done: () => act(() => root.unmount()) };
  }

  it("TEST-000202-sJpO9KMY: once at a time sends the time with the app's zone, shown, the conditions hidden", async () => {
    const f = await form();
    const conditions = f.$<HTMLElement>("#event-conditions");
    expect(conditions.hidden).toBe(false);
    expect(f.$<HTMLElement>("#event-once-row").hidden).toBe(true);
    await act(async () => enter(f.$("#event-trigger"), "once"));
    expect(conditions.hidden).toBe(true);
    expect(f.$<HTMLElement>("#event-add-condition").closest("div")?.hidden).toBe(true);
    const row = f.$<HTMLElement>("#event-once-row");
    expect(row.hidden).toBe(false);
    expect(row.textContent).toContain(localZone());
    await act(async () => enter(f.$("#event-once-at"), "2026-12-20T09:30"));
    await f.create();
    expect(f.posted()).toMatchObject({
      name: "nightly",
      stream: "self",
      conditions: [],
      schedule: { kind: "once", at: new Date("2026-12-20T09:30").getTime(), tz: localZone() },
    });
    await f.done();
  });

  it("TEST-000202-sJpO9KMY: on a cron schedule sends it with the app's zone, shown, the conditions hidden", async () => {
    const f = await form();
    await act(async () => enter(f.$("#event-trigger"), "cron"));
    expect(f.$<HTMLElement>("#event-conditions").hidden).toBe(true);
    expect(f.$<HTMLElement>("#event-once-row").hidden).toBe(true);
    const row = f.$<HTMLElement>("#event-cron-row");
    expect(row.hidden).toBe(false);
    expect(row.textContent).toContain(localZone());
    await act(async () => enter(f.$("#event-cron"), " 15 3 * * 1 "));
    await f.create();
    expect(f.posted()).toMatchObject({
      conditions: [],
      schedule: { kind: "cron", cron: "15 3 * * 1", tz: localZone() },
    });
    await f.done();
  });

  it("TEST-000411-sJpO9KMY: Record around it sends an around action with its minutes, its row alone shown", async () => {
    const f = await form();
    const row = (id: string) => f.$<HTMLElement>(`#${id}`).hidden;
    expect(row("event-action-around-row")).toBe(true);
    await act(async () => enter(f.$("#event-action-kind"), "around"));
    expect(row("event-action-around-row")).toBe(false);
    expect(row("event-action-minutes-row")).toBe(true);
    expect(row("event-action-duration-row")).toBe(true);
    expect(f.$<HTMLInputElement>("#event-action-around").value).toBe("5");
    await act(async () => enter(f.$("#event-action-around"), "2"));
    await f.create();
    expect(f.posted()).toMatchObject({ action: { kind: "around", minutes: 2, keep_days: 0 } });
    await f.done();
  });

  it("TEST-000202-sJpO9KMY: on conditions sends them, no schedule but the zone", async () => {
    const f = await form();
    await f.create();
    expect(f.posted()).toMatchObject({
      conditions: [{ type: "metric", metric: "cpu", op: ">", threshold: 80 }],
      schedule: { kind: "none", tz: localZone() },
    });
    await f.done();
  });
});
