/**
 * The discrepancy monitor (REQ-000072-sJpO9KMY, br-PROJ-000008-sJpO9KMY):
 * each Sump of the loaded panels asked once per pass, those that cannot be
 * asked skipped (nothing disabled), a failure said, two passes sharing a
 * request, and the windows told after each pass.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type ListsAnswer, Monitor } from "../monitor.js";
import { ProjectStore } from "../store.js";
import { type SumpShownState, Workspace } from "../workspace.js";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "monitor-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function setup(answers: Record<string, ListsAnswer>, canAsk = (_: string) => true) {
  const store = new ProjectStore({ dir });
  store.open();
  const ws = new Workspace(store);
  const p = ws.create("Payments");
  for (const id of ["s1", "s2"])
    store.addSump(p.id, { id, label: `u@${id}`, state: "active", streams: [], events: [] });
  store.save(p.id);
  const asked: string[] = [];
  let changed = 0;
  const monitor = new Monitor(ws, {
    ask: async (id) => {
      asked.push(id);
      return answers[id] ?? { ok: false, problem: "no answer" };
    },
    canAsk,
    changed: () => void changed++,
  });
  return { ws, monitor, asked, changed: () => changed };
}
const sumps = (ws: Workspace) => ws.view().panels[0]?.sumps ?? [];

describe("REQ-000072-sJpO9KMY: the monitor's passes", () => {
  it("asks every Sump of the loaded panels, applies the lists and says what failed", async () => {
    const { ws, monitor, asked, changed } = setup({
      s1: { ok: true, value: { streams: [{ id: "a", name: "api" }], events: [] } },
      s2: { ok: false, problem: "Could not log in: key refused" },
    });
    await monitor.pass();
    expect(asked.sort()).toEqual(["s1", "s2"]);
    expect(sumps(ws).map((s) => [s.streams.length, s.problem])).toEqual([
      [1, null],
      [0, "Could not log in: key refused"],
    ]);
    expect(changed()).toBe(1);
  });

  it("skips a Sump that cannot be asked, disabling nothing of it", async () => {
    const { ws, monitor, asked } = setup(
      { s1: { ok: true, value: { streams: [{ id: "a", name: "api" }], events: [] } } },
      (id) => id === "s1",
    );
    await monitor.pass();
    await monitor.pass(["s2"]);
    expect(asked).toEqual(["s1"]);
    expect(sumps(ws)[1]?.streams).toEqual([]);
  });

  it("shares one request between passes that overlap", async () => {
    const { monitor, asked } = setup({
      s1: { ok: true, value: { streams: [], events: [] } },
      s2: { ok: true, value: { streams: [], events: [] } },
    });
    await Promise.all([monitor.pass(["s1"]), monitor.pass(["s1"])]);
    expect(asked).toEqual(["s1"]);
  });
});

describe("TEST-000324-sJpO9KMY: sub-Sumps in the panels, monitored through their parent", () => {
  function withChild(shown?: SumpShownState) {
    const store = new ProjectStore({ dir });
    store.open();
    const ws = new Workspace(store, { sumpState: (id) => (id === "web1" ? shown : undefined) });
    const p = ws.create("Payments");
    store.addSump(p.id, { id: "gw", label: "u@gw", state: "active", streams: [], events: [] });
    store.save(p.id);
    return { store, ws, p };
  }

  it("TEST-000324-sJpO9KMY: adopts a reported sub-Sump under its parent, kept at once, never selected", () => {
    const { store, ws, p } = withChild({ state: "unreachable", reason: "web1 does not answer gw" });
    expect(ws.adoptChild("gw", "ch-1", "web1", "web1 (sub-Sump)")).toBe(true);
    expect(store.isDirty(p.id)).toBe(false);
    expect(ws.adoptChild("gw", "ch-1", "web1", "web1 (sub-Sump)")).toBe(false);
    // A parent in no project: nothing.
    expect(ws.adoptChild("loose", "ch-2", "web2", "web2 (sub-Sump)")).toBe(false);
    expect(store.get(p.id)?.selectedSump).toBe("gw");
    const child = sumps(ws).find((s) => s.id === "web1");
    expect(child).toMatchObject({
      parent: "gw",
      selected: false,
      live: "unreachable",
      problem: "web1 does not answer gw",
      reason: "web1 does not answer gw",
      streams: [],
    });
    expect(() => ws.select(p.id, "web1")).toThrow(/is a sub-Sump/);
    ws.sumpChosen("web1");
    expect(store.get(p.id)?.selectedSump).toBe("gw");
  });

  it("TEST-000324-sJpO9KMY: shows a sub-Sump unknown while nothing is reported, and never asks it", async () => {
    const { ws } = withChild(undefined);
    ws.adoptChild("gw", "ch-1", "web1", "web1 (sub-Sump)");
    expect(sumps(ws).find((s) => s.id === "web1")?.live).toBe("unknown");
    const asked: string[] = [];
    const monitor = new Monitor(ws, {
      ask: async (id) => {
        asked.push(id);
        return {
          ok: true,
          value: {
            streams: [{ id: "ssh:ops@web1:22", name: "ops@web1" }],
            events: [],
            via: { "ssh:ops@web1:22": "web1" },
          },
        };
      },
      canAsk: () => true,
      changed: () => {},
    });
    await monitor.pass();
    expect(asked).toEqual(["gw"]);
    // The parent's stream says who collects it.
    expect(sumps(ws).find((s) => s.id === "gw")?.streams).toEqual([
      { id: "ssh:ops@web1:22", name: "ops@web1", via: "via web1 (sub-Sump)" },
    ]);
  });

  it("the parent's stream says since when it has no data while its sub-Sump is unreachable (design 6)", async () => {
    const shown = {
      state: "unreachable",
      reason: "web1 does not answer gw",
      stream: "ssh:ops@web1:22",
      replication: {
        clockOffsetMs: null,
        lastContactAt: null,
        replicatedUntil: 1_234,
        gaps: [],
        dropped: 0,
      },
    };
    const { ws } = withChild(shown);
    ws.adoptChild("gw", "ch-1", "web1", "web1 (sub-Sump)");
    const monitor = new Monitor(ws, {
      ask: async () => ({
        ok: true,
        value: {
          streams: [
            { id: "ssh:ops@web1:22", name: "ops@web1" },
            { id: "self", name: "self" },
          ],
          events: [],
          via: { "ssh:ops@web1:22": "web1" },
        },
      }),
      canAsk: () => true,
      changed: () => {},
    });
    await monitor.pass();
    expect(sumps(ws).find((s) => s.id === "gw")?.streams).toEqual([
      {
        id: "ssh:ops@web1:22",
        name: "ops@web1",
        via: "via web1 (sub-Sump)",
        viaSilent: { dataUntil: 1_234 },
      },
      { id: "self", name: "u@gw Sources" },
    ]);
    expect(sumps(ws).find((s) => s.id === "web1")).toMatchObject({
      live: "unreachable",
      replication: { replicatedUntil: 1_234 },
    });
    // Reachable again: only who collects it.
    shown.state = "active";
    expect(sumps(ws).find((s) => s.id === "gw")?.streams[0]).toEqual({
      id: "ssh:ops@web1:22",
      name: "ops@web1",
      via: "via web1 (sub-Sump)",
    });
  });
});
