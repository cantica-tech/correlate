/**
 * TEST-000400-sJpO9KMY (br-PROJ-000010-sJpO9KMY, br-SUMP-000007-sJpO9KMY,
 * FR-000399-sJpO9KMY): a setup runs every step once, in order; a failed step
 * stops it, keeps the steps done and names why; resuming after a correction
 * runs that step and those after it only; a failed Sump step runs nothing
 * after it; a stop asked for during a step takes effect after it.
 */
import { describe, expect, it } from "vitest";
import { type Outcome, type SetupCalls, SetupRun, type SetupStep, stepsOf } from "../run.js";
import type { SetupScript } from "../script.js";

const followed = { containers: ["web"], services: [] };

function script(): SetupScript {
  return {
    project: "Shop",
    sump: {
      where: "remote",
      target: "ops@shop",
      sshPort: 22,
      sumpPort: 8765,
      keyFile: "/k",
      image: { kind: "default" },
      private: false,
    },
    selfFollowed: followed,
    streams: [
      { kind: "ssh", target: "db1", port: 22, followed },
      { kind: "ssh", target: "db2", port: 22, followed },
    ],
    events: [{ name: "Errors", stream: "self" }],
  };
}

/** Fake app calls recording what ran; `fail` names steps to fail once each, with their reason. */
function fakeCalls(fail: Record<string, string> = {}) {
  const ran: string[] = [];
  const outcome = (what: string): Outcome => {
    ran.push(what);
    const reason = fail[what];
    if (reason) {
      delete fail[what];
      return { ok: false, message: reason };
    }
    return { ok: true, value: undefined };
  };
  const calls: SetupCalls = {
    createProject: async (name) => outcome(`project ${name}`),
    sump: async (s, project, secrets) => {
      const o = outcome(
        `sump ${s.target} into ${project}${secrets.accessKey ? " with access key" : ""}`,
      );
      return o.ok
        ? { ok: true, value: { id: "sump-1", accessKey: s.private ? "made-key" : undefined } }
        : o;
    },
    followSelf: async (id) => outcome(`self on ${id}`),
    addStream: async (id, s, apiKey) =>
      outcome(
        `stream ${s.kind === "ssh" ? s.target : s.url} on ${id}${apiKey ? ` key ${apiKey}` : ""}`,
      ),
    addEvent: async (id, e) => outcome(`event ${e.name} on ${id}`),
  };
  return { calls, ran };
}

const states = (steps: SetupStep[]) => steps.map((s) => `${s.key}:${s.state}`);

describe("TEST-000400-sJpO9KMY: a setup's run", () => {
  it("lists its steps in order, with words for each", () => {
    expect(stepsOf(script()).map((s) => s.label)).toEqual([
      "Create project Shop",
      "Install a Sump on ops@shop",
      "Set what is collected on the Sump's own host",
      "Add data source db1:22",
      "Add data source db2:22",
      "Add event Errors",
    ]);
    const join = { ...script(), selfFollowed: null, streams: [], events: [] };
    join.sump = { ...join.sump, where: "join", private: true };
    expect(stepsOf(join).map((s) => s.label)).toEqual([
      "Create project Shop",
      "Join the private Sump on ops@shop",
    ]);
  });

  it("runs every step once, in order, each shown running then done", async () => {
    const { calls, ran } = fakeCalls();
    const seen: string[][] = [];
    const run = new SetupRun(script(), { accessKey: "a" }, calls, (s) => seen.push(states(s)));
    expect(await run.run()).toBe("done");
    expect(ran).toEqual([
      "project Shop",
      "sump ops@shop into Shop with access key",
      "self on sump-1",
      "stream db1 on sump-1",
      "stream db2 on sump-1",
      "event Errors on sump-1",
    ]);
    expect(run.steps.every((s) => s.state === "done")).toBe(true);
    expect(seen[0]).toEqual([
      "project:running",
      "sump:waiting",
      "self:waiting",
      "stream:0:waiting",
      "stream:1:waiting",
      "event:0:waiting",
    ]);
  });

  it("stops at a failed step, keeps what is done, and resumes from it only", async () => {
    const { calls, ran } = fakeCalls({ "stream db2 on sump-1": "db2: connection refused" });
    const run = new SetupRun(script(), {}, calls);
    expect(await run.run()).toBe("failed");
    expect(states(run.steps)).toEqual([
      "project:done",
      "sump:done",
      "self:done",
      "stream:0:done",
      "stream:1:failed",
      "event:0:waiting",
    ]);
    expect(run.steps[4].reason).toBe("db2: connection refused");
    expect(ran).not.toContain("event Errors on sump-1");

    const corrected = script();
    corrected.streams[1] = { kind: "ssh", target: "db3", port: 22, followed };
    ran.length = 0;
    expect(await run.resume(corrected)).toBe("done");
    expect(ran).toEqual(["stream db3 on sump-1", "event Errors on sump-1"]);
    expect(run.steps[4]).toMatchObject({ label: "Add data source db3:22", state: "done" });
    expect(run.steps[4].reason).toBeUndefined();
  });

  it("runs nothing after a failed Sump step, and retries it on resume", async () => {
    const { calls, ran } = fakeCalls({
      "sump ops@shop into Shop": "The host has no Docker Compose; nothing was left on it.",
    });
    const run = new SetupRun(script(), {}, calls);
    expect(await run.run()).toBe("failed");
    expect(ran).toEqual(["project Shop", "sump ops@shop into Shop"]);
    expect(run.steps[1].reason).toMatch(/nothing was left/);
    ran.length = 0;
    expect(await run.resume(script())).toBe("done");
    expect(ran[0]).toBe("sump ops@shop into Shop");
    expect(ran).not.toContain("project Shop");
  });

  it("passes a log-sump stream its API key, from the run's secrets only", async () => {
    const { calls, ran } = fakeCalls();
    const s = script();
    s.streams = [{ kind: "logsump", url: "http://ls:9200", dockerHost: "ls", followed }];
    await new SetupRun(s, { apiKeys: { 0: "k0" } }, calls).run();
    expect(ran).toContain("stream http://ls:9200 on sump-1 key k0");
  });

  it("stops after the running step when asked, then resumes", async () => {
    let release: () => void = () => {};
    const { calls, ran } = fakeCalls();
    const slow: SetupCalls = {
      ...calls,
      sump: (...args) =>
        new Promise((resolve) => {
          release = () => void calls.sump(...args).then(resolve);
        }),
    };
    const run = new SetupRun(script(), {}, slow);
    const ended = run.run();
    await new Promise((r) => setTimeout(r, 0));
    expect(run.running).toBe(true);
    run.stop();
    release();
    expect(await ended).toBe("stopped");
    expect(ran).toEqual(["project Shop", "sump ops@shop into Shop"]);
    expect(states(run.steps).slice(0, 3)).toEqual(["project:done", "sump:done", "self:waiting"]);
    expect(await run.resume(script())).toBe("done");
    expect(ran.filter((r) => r.startsWith("sump"))).toHaveLength(1);
  });

  it("hands back a new private Sump's access key, once made", async () => {
    const { calls } = fakeCalls();
    const s = script();
    s.sump = { ...s.sump, private: true, fluentPort: 5141 };
    const run = new SetupRun(s, {}, calls);
    expect(run.accessKey).toBeUndefined();
    await run.run();
    expect(run.accessKey).toBe("made-key");
  });

  it("turns a call that throws into a failed step", async () => {
    const { calls } = fakeCalls();
    const run = new SetupRun(
      script(),
      {},
      {
        ...calls,
        followSelf: async () => {
          throw new Error("socket hang up");
        },
      },
    );
    expect(await run.run()).toBe("failed");
    expect(run.steps[2]).toMatchObject({ state: "failed", reason: "socket hang up" });
  });
});
