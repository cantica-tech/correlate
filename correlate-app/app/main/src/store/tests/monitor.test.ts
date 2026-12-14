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
import { Workspace } from "../workspace.js";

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
