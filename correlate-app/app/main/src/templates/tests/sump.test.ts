/**
 * A template and a Sump (TEST-000363-sJpO9KMY, TEST-000364-sJpO9KMY;
 * FEAT-000096-sJpO9KMY): Save as Template… copies a Sump's ports, streams
 * and events, never a host, user, key or secret; a template is set up on a
 * new Sump part by part, each refused part listed and the rest applied.
 */
import { describe, expect, it } from "vitest";
import type { SumpReply, SumpRequestMessage } from "../../sump/ipc.js";
import { appliedNotices, applyTemplate, captureTemplate, refusal, type SumpCall } from "../sump.js";
import type { SumpTemplate } from "../template.js";
import { sample } from "./fixture.js";

/** A Sump answering from `routes` (`"GET /streams"` → value, or a status to refuse with). */
function fakeSump(routes: Record<string, unknown | { status: number; detail: string }>) {
  const calls: SumpRequestMessage[] = [];
  const call: SumpCall = async (message) => {
    calls.push(message);
    const answer = routes[`${message.method} ${message.path}`];
    if (answer === undefined) {
      return {
        ok: false,
        error: { kind: "http", message: "404", status: 404, detail: { detail: "no route" } },
      } satisfies SumpReply;
    }
    if (typeof answer === "object" && answer !== null && "status" in answer) {
      const a = answer as { status: number; detail: string };
      return {
        ok: false,
        error: {
          kind: "http",
          message: `${a.status}`,
          status: a.status,
          detail: { detail: a.detail },
        },
      };
    }
    return { ok: true, value: answer };
  };
  return { call, calls };
}

const LISTED = {
  streams: [
    {
      id: "self",
      kind: "self",
      label: "this host",
      followed: { containers: ["api"], services: [] },
      private: false,
    },
    {
      id: "ssh:ops@db1:2222",
      kind: "ssh",
      label: "db1",
      user: "ops",
      host: "db1",
      port: 2222,
      private: true,
      created_by: "olivier",
      followed: { containers: ["pg"], services: [] },
    },
    {
      id: "logsump:edge@logs:8080",
      kind: "logsump",
      label: "edge",
      host: "edge",
      server: "http://logs:8080",
      private: false,
      followed: { containers: [], services: ["web"] },
    },
    {
      id: "ssh:far",
      kind: "ssh",
      host: "far",
      port: 22,
      secondary: { id: "ch-1" },
      followed: { containers: ["x"], services: [] },
    },
  ],
};

const EVENTS = {
  events: [
    {
      id: "ev-1",
      owner: "olivier",
      version: 3,
      status: "armed",
      trigger_count: 2,
      trigger_detail: null,
      triggered_at: null,
      next_due: null,
      name: "cpu high",
      stream: "self",
      containers: ["api"],
      host: false,
      conditions: [{ type: "metric", metric: "cpu", op: ">", threshold: 90 }],
      match: "any",
      action: { kind: "snapshot", minutes: 5, keep_days: 7 },
      enabled: true,
    },
  ],
};

describe("TEST-000363-sJpO9KMY: Save as Template… copies a Sump", () => {
  it("keeps the ports, streams, what they follow and the events' definitions", async () => {
    const { call, calls } = fakeSump({ "GET /streams": LISTED, "GET /events": EVENTS });
    const r = await captureTemplate(call, { id: "s1", sumpPort: 8800, sshPort: 2022 }, "web");
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value).toEqual({
      name: "web",
      image: { kind: "default" },
      sumpPort: 8800,
      sshPort: 2022,
      selfFollowed: { containers: ["api"], services: [] },
      streams: [
        {
          kind: "ssh",
          target: "ops@db1",
          port: 2222,
          private: true,
          followed: { containers: ["pg"], services: [] },
        },
        {
          kind: "logsump",
          url: "http://logs:8080",
          dockerHost: "edge",
          private: false,
          followed: { containers: [], services: ["web"] },
        },
      ],
      events: [
        {
          name: "cpu high",
          stream: "self",
          containers: ["api"],
          host: false,
          conditions: [{ type: "metric", metric: "cpu", op: ">", threshold: 90 }],
          match: "any",
          action: { kind: "snapshot", minutes: 5, keep_days: 7 },
          enabled: true,
        },
      ],
    });
    expect(calls.map((c) => [c.sump, c.method, c.path])).toEqual([
      ["s1", "GET", "/streams"],
      ["s1", "GET", "/events"],
    ]);
  });

  it("holds no host of the Sump, user of its own, key or secret", async () => {
    const { call } = fakeSump({ "GET /streams": LISTED, "GET /events": EVENTS });
    const r = await captureTemplate(call, { id: "s1", sumpPort: 8765 }, "web");
    const text = JSON.stringify(r);
    for (const word of ["api_key", "apiKey", "created_by", "owner", "sshTarget", "token"]) {
      expect(text).not.toContain(word);
    }
    expect(r.ok && r.value.sshPort).toBe(22);
  });

  it("says why when the Sump refuses", async () => {
    const { call } = fakeSump({ "GET /streams": { status: 403, detail: "not yours" } });
    expect(await captureTemplate(call, { id: "s1", sumpPort: 8765 }, "web")).toEqual({
      ok: false,
      message: "Its data streams: not yours",
    });
  });
});

const TEMPLATE: SumpTemplate = { ...sample(), id: "tpl-1", createdAt: "2026-12-19T10:00:00Z" };

describe("TEST-000364-sJpO9KMY: a template set up on a new Sump", () => {
  it("adds the streams, sets what they follow, and creates the events", async () => {
    const { call, calls } = fakeSump({
      "GET /streams": { streams: [{ id: "self", kind: "self" }] },
      "PUT /streams/self/followed": { containers: ["api"], services: [] },
      "POST /streams": { id: "ssh:ops@db1:2222" },
      "PUT /streams/ssh%3Aops%40db1%3A2222/followed": { containers: ["pg"], services: [] },
      "POST /events": { id: "ev-9" },
    });
    const done = await applyTemplate(call, "s2", TEMPLATE);
    expect(done.applied).toEqual([
      "what the Sump's own stream follows",
      "data stream ops@db1:2222",
      "what data stream ops@db1:2222 follows",
      "event cpu high",
    ]);
    expect(done.failed).toEqual([
      "data stream log-sump edge at http://logs:8080: it needs its API key; add it with New Data Stream…",
    ]);
    expect(calls.every((c) => c.sump === "s2")).toBe(true);
    expect(calls.find((c) => c.method === "POST" && c.path === "/streams")?.body).toEqual({
      target: "ops@db1",
      port: 2222,
      private: true,
    });
    expect(calls.find((c) => c.path === "/events")?.body).toEqual(TEMPLATE.events[0]);
  });

  it("lists each refused part with the Sump's reason and applies the rest", async () => {
    const { call } = fakeSump({
      "GET /streams": { streams: [{ id: "self", kind: "self" }] },
      "PUT /streams/self/followed": { containers: ["api"], services: [] },
      "POST /streams": { status: 422, detail: "db1 did not answer over SSH" },
      "POST /events": { id: "ev-9" },
    });
    const done = await applyTemplate(call, "s2", TEMPLATE);
    expect(done.failed).toContain("data stream ops@db1:2222: db1 did not answer over SSH");
    expect(done.applied).toContain("event cpu high");
    expect(appliedNotices("web", "db2", done)).toEqual([
      "Template web set up on db2, except 2 parts",
      "Not set up on db2 from web: data stream ops@db1:2222: db1 did not answer over SSH",
      "Not set up on db2 from web: data stream log-sump edge at http://logs:8080: it needs its API key; add it with New Data Stream…",
    ]);
  });

  it("says so when the new Sump has no stream of its own", async () => {
    const { call } = fakeSump({ "GET /streams": { streams: [] } });
    const done = await applyTemplate(call, "s2", { ...TEMPLATE, streams: [], events: [] });
    expect(done).toEqual({
      applied: [],
      failed: ["what the Sump's own stream follows: it has no stream of its own"],
    });
    expect(appliedNotices("web", "db2", { applied: ["x"], failed: [] })).toEqual([
      "Template web set up on db2",
    ]);
  });

  it("words a refusal from the Sump's detail, else its message", () => {
    expect(
      refusal({
        ok: false,
        error: { kind: "http", message: "422", status: 422, detail: { detail: "bad" } },
      }),
    ).toBe("bad");
    expect(refusal({ ok: false, error: { kind: "network", message: "no answer" } })).toBe(
      "no answer",
    );
  });
});
