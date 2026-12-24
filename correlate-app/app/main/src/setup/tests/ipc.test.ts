/**
 * TEST-000400-sJpO9KMY and TEST-000401-sJpO9KMY (br-PROJ-000010-sJpO9KMY,
 * FR-000399-sJpO9KMY, FR-000400-sJpO9KMY): the setup's calls. A run goes
 * through the app's own handlers (New Project, New and Join Log Sump…) and
 * the Sump's API, in order, its progress sent to the window; the window's
 * script is checked whole again first, and one still missing a value or
 * holding a secret runs nothing; a resume keeps the project made. Run Setup
 * Script… fills a script from the template it names, asks again for a key
 * file not here, and refuses a bad script naming why; Save as Setup Script…
 * writes no secret.
 */
import { describe, expect, it } from "vitest";
import type { SumpReply, SumpRequestMessage } from "../../sump/ipc.js";
import type { SumpTemplate } from "../../templates/template.js";
import {
  registerSetupIpc,
  type SetupContext,
  type SetupEvent,
  type SetupIpcMain,
  withTemplate,
} from "../ipc.js";
import type { SetupStep } from "../run.js";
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
      keyFile: "/keys/id",
      image: { kind: "default" },
      private: false,
    },
    selfFollowed: followed,
    streams: [{ kind: "logsump", url: "http://ls", dockerHost: "h1", followed }],
    events: [{ name: "Errors", stream: "self" }],
  };
}

const template: SumpTemplate = {
  id: "tpl-1",
  name: "Web hosts",
  createdAt: "2026-12-24T00:00:00Z",
  image: { kind: "default" },
  sumpPort: 8765,
  sshPort: 22,
  selfFollowed: followed,
  streams: [{ kind: "ssh", target: "db", port: 22, followed }],
  events: [{ name: "From template", stream: "self" }],
};

/** Any of the setup's answers, read loosely. */
type Answer = {
  ok: boolean;
  end?: string;
  steps: SetupStep[];
  problems: string[];
  message?: string;
  file?: string;
  script: SetupScript;
  ask: string[];
  notes: string[];
};

/** A fake app: its handlers' calls, its Sump's calls, its files. */
function harness(over: Partial<SetupContext> = {}, fail: Record<string, string> = {}) {
  const handlers = new Map<string, (e: SetupEvent, m: unknown) => unknown>();
  const ipc: SetupIpcMain = { handle: (c, l) => void handlers.set(c, l) };
  const calls: string[] = [];
  const files = new Map<string, string>([["/keys/id", "key"]]);
  const projects = ["Other"];
  const sent: SetupStep[][] = [];
  const event: SetupEvent = {
    sender: { id: 7, send: (_c, steps) => void sent.push(steps as SetupStep[]) },
  };
  const ctx: SetupContext = {
    invoke: async (channel, _e, message) => {
      calls.push(`${channel} ${JSON.stringify(message)}`);
      if (fail[channel]) return { ok: false, step: "provision", message: fail[channel] };
      if (channel === "store:create") {
        projects.push((message as { name: string }).name);
        return { ok: true, created: "p-1" };
      }
      if (channel.startsWith("sump:")) return { ok: true, id: "sump-1" };
      return { ok: true };
    },
    call: async (m: SumpRequestMessage): Promise<SumpReply> => {
      calls.push(`${m.method} ${m.path} ${JSON.stringify(m.body ?? null)}`);
      if (m.path === "/streams" && m.method === "GET")
        return { ok: true, value: { streams: [{ id: "self-1", kind: "self" }] } } as SumpReply;
      if (m.path === "/streams") return { ok: true, value: { id: "s-2" } } as SumpReply;
      return { ok: true, value: {} } as SumpReply;
    },
    projectNames: () => projects,
    templates: () => [template],
    chooseOpen: async () => "/in.yaml",
    chooseSave: async (_e, suggested) => `/out/${suggested}`,
    readFile: (f) => files.get(f) ?? "",
    writeFile: (f, t) => void files.set(f, t),
    fileExists: (f) => files.has(f),
    ...over,
  };
  registerSetupIpc(ipc, ctx);
  const call = (channel: string, message?: unknown) =>
    handlers.get(channel)?.(event, message) as Promise<Answer>;
  return { call, calls, files, sent };
}

describe("TEST-000400-sJpO9KMY: a setup run through the app's calls", () => {
  it("runs every step through the app's handlers and the Sump, in order", async () => {
    const h = harness();
    const answer = await h.call("setup:run", {
      script: script(),
      secrets: { apiKeys: { 0: "k0" } },
    });
    expect(answer).toMatchObject({ ok: true, end: "done" });
    expect(h.calls).toEqual([
      'store:create {"name":"Shop"}',
      'store:select {"id":"p-1"}',
      'sump:provisionRemote {"sshTarget":"ops@shop","sshPort":22,"sumpPort":8765,"keyFile":"/keys/id","switchTo":true,"image":{"kind":"default"}}',
      "GET /streams null",
      'PUT /streams/self-1/followed {"containers":["web"],"services":[]}',
      'POST /streams {"kind":"logsump","url":"http://ls","api_key":"k0","docker_host":"h1"}',
      'PUT /streams/s-2/followed {"containers":["web"],"services":[]}',
      'POST /events {"name":"Errors","stream":"self"}',
    ]);
    expect(h.sent.at(-1)?.every((s) => s.state === "done")).toBe(true);
  });

  it("stops at a failed Sump install, then resumes it keeping the project made", async () => {
    const fail = { "sump:provisionRemote": "The host has no Docker Compose." };
    const h = harness({}, fail);
    const first = await h.call("setup:run", { script: script(), secrets: { apiKeys: { 0: "k" } } });
    expect(first.end).toBe("failed");
    expect(first.steps[1]).toMatchObject({
      state: "failed",
      reason: "Could not provision: The host has no Docker Compose.",
    });
    delete (fail as Record<string, string>)["sump:provisionRemote"];
    h.calls.length = 0;
    // The project Shop is the run's own now: not taken for its resume.
    const again = await h.call("setup:resume", {
      script: script(),
      secrets: { apiKeys: { 0: "k" } },
    });
    expect(again.end).toBe("done");
    expect(h.calls.some((c) => c.startsWith("store:create"))).toBe(false);
    expect(h.calls[0]).toMatch(/^sump:provisionRemote/);
    const renamed = { ...script(), project: "Elsewhere" };
    expect(await h.call("setup:resume", { script: renamed })).toEqual({
      ok: false,
      problems: ["project: the project Shop is made already"],
    });
  });

  it("joins a private Sump with the access key given for the run only", async () => {
    const h = harness();
    const s = script();
    s.sump = { ...s.sump, where: "join", private: true, fluentPort: 5141 };
    s.streams = [];
    await h.call("setup:run", { script: s, secrets: { accessKey: "ak-1" } });
    expect(h.calls.find((c) => c.startsWith("sump:join"))).toContain('"accessKey":"ak-1"');
  });

  it("refuses a script still missing a value, or holding a secret, running nothing", async () => {
    const h = harness();
    const missing = script();
    missing.sump.target = undefined;
    expect(await h.call("setup:run", { script: missing })).toEqual({
      ok: false,
      problems: ["sump.target: still to be given"],
    });
    const leaky = { ...script(), sump: { ...script().sump, keyPem: "x" } };
    const refused = await h.call("setup:run", { script: leaky });
    expect(refused.ok).toBe(false);
    expect(refused.problems[0]).toMatch(/never holds a secret \(sump\.keyPem\)/);
    const taken = { ...script(), project: "other" };
    expect((await h.call("setup:run", { script: taken })).problems).toEqual([
      "project: A project named Other already exists.",
    ]);
    expect(h.calls).toEqual([]);
  });
});

describe("TEST-000401-sJpO9KMY: Run Setup Script… and Save as Setup Script…", () => {
  it("saves a script with no secret, and opens it again to the same answers", async () => {
    const h = harness();
    const saved = await h.call("setup:save", { script: script() });
    expect(saved).toEqual({ ok: true, file: "/out/Shop.setup.yaml" });
    const text = h.files.get("/out/Shop.setup.yaml") ?? "";
    expect(text).not.toMatch(/api_?key|k0/i);
    h.files.set("/in.yaml", text);
    const opened = await h.call("setup:open");
    expect(opened).toEqual({ ok: true, file: "/in.yaml", script: script(), ask: [], notes: [] });
  });

  it("refuses to save a script holding a secret", async () => {
    const h = harness();
    const leaky = { ...script(), streams: [{ ...script().streams[0], apiKey: "k0" }] };
    const saved = await h.call("setup:save", { script: leaky });
    expect(saved.ok).toBe(false);
    expect(saved.message).toMatch(/never holds a secret \(streams\[0\]\.apiKey\)/);
    expect(h.files.has("/out/Shop.setup.yaml")).toBe(false);
  });

  it("fills a script from the template it names, and asks again for a key file not here", async () => {
    const h = harness();
    h.files.set(
      "/in.yaml",
      "correlate-setup: 1\nproject: New\nsump:\n  where: remote\n  target: h\n  keyFile: /gone\n  template: web HOSTS\n",
    );
    const opened = await h.call("setup:open");
    expect(opened.ok).toBe(true);
    expect(opened.script.streams).toEqual(template.streams);
    expect(opened.script.events).toEqual(template.events);
    expect(opened.script.sump.keyFile).toBeUndefined();
    expect(opened.ask).toEqual(["sump.keyFile"]);
    expect(opened.notes).toEqual(["There is no key file /gone here: choose it again."]);
  });

  it("finds and sends a key file written from the home folder", async () => {
    const h = harness({ expandPath: (f) => f.replace(/^~/, "/home/u") });
    h.files.set("/home/u/.ssh/id", "key");
    h.files.set(
      "/in.yaml",
      "correlate-setup: 1\nproject: New\nsump:\n  where: remote\n  target: h\n  keyFile: ~/.ssh/id\n",
    );
    const opened = await h.call("setup:open");
    expect(opened.ask).toEqual([]);
    expect(opened.script.sump.keyFile).toBe("~/.ssh/id");
    await h.call("setup:run", { script: opened.script });
    expect(h.calls.find((c) => c.startsWith("sump:provisionRemote"))).toContain(
      '"keyFile":"/home/u/.ssh/id"',
    );
  });

  it("refuses a bad script naming why, and a cancelled choice opens nothing", async () => {
    const h = harness();
    h.files.set(
      "/in.yaml",
      "correlate-setup: 1\nproject: x\nsump:\n  where: remote\n  password: p\n",
    );
    const opened = await h.call("setup:open");
    expect(opened.ok).toBe(false);
    expect(opened.problems[0]).toMatch(/^sump\.password: a setup script never holds a secret/);
    const none = harness({ chooseOpen: async () => null });
    expect(await none.call("setup:open")).toEqual({ ok: false, cancelled: true, problems: [] });
  });

  it("refuses a template it does not have", () => {
    const s = { ...script(), sump: { ...script().sump, template: "Nope" } };
    expect(withTemplate(s, [template])).toEqual({
      ok: false,
      message: "sump.template: there is no template named Nope",
    });
  });
});
