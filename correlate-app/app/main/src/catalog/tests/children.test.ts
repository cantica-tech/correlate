import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { serve, type TestServer } from "../../sump/tests/servers.js";
import { Catalog, type SumpEntry } from "../catalog.js";
import { type Child, ChildReports, childAddress, childHostState } from "../children.js";
import { Lifecycle } from "../lifecycle.js";
import { HealthProbe } from "../probe.js";

// FR-000324-sJpO9KMY, br-SUMP-000011 and br-FED-000004-sJpO9KMY as narrowed
// for sub-Sumps: a sub-Sump's state comes from its parent's GET /children,
// read by the same probe that reads the parent; the app never probes it.

const quiet = { info: () => {} };
let dir: string;
let catalog: Catalog;
const servers: TestServer[] = [];

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "children-test-"));
  catalog = Catalog.open(path.join(dir, "catalog.db"));
});
afterEach(async () => {
  catalog.close();
  await Promise.all(servers.splice(0).map((s) => s.close()));
  rmSync(dir, { recursive: true, force: true });
});

function child(id: string, host: string, state: string, error: string | null = null): Child {
  return {
    id,
    stream: `ssh:ops@${host}:22`,
    host,
    ssh_user: "ops",
    ssh_port: 22,
    sump_port: 8775,
    state,
    error,
    version: "0.9.0",
  };
}

/** A parent answering /health, and /children with `children()` (or `status`). */
async function parentSump(children: () => Child[], status = 200): Promise<TestServer> {
  const s = await serve((req, res) => {
    res.writeHead(req.url === "/children" ? status : 200, { "content-type": "application/json" });
    res.end(JSON.stringify(req.url === "/children" ? { children: children() } : { status: "ok" }));
  });
  servers.push(s);
  return s;
}

function setup() {
  const parent = catalog.recordConnect({ kind: "remote", sumpPort: 8765, sshTarget: "ops@gw" });
  const lifecycle = new Lifecycle(catalog, undefined, quiet);
  lifecycle.reachable(parent.id, "start");
  const adopted: [string, string][] = [];
  let changes = 0;
  const reports = new ChildReports({
    catalog,
    lifecycle,
    adopt: (entry: SumpEntry, parentId: string) => adopted.push([entry.childId ?? "", parentId]),
    changed: () => changes++,
    logger: quiet,
  });
  const sink = {
    isChild: (id: string) => catalog.get(id)?.kind === "child",
    report: (id: string, c: readonly Child[] | null) => reports.report(id, c),
  };
  return { parent, lifecycle, reports, sink, adopted, changes: () => changes };
}

describe("TEST-000324-sJpO9KMY: sub-Sumps' states from their parent's GET /children", () => {
  it("TEST-000324-sJpO9KMY: maps each listed child onto the lifecycle, the parent's reason kept", async () => {
    const { parent, lifecycle, reports, sink } = setup();
    let listed = [
      child("ch-a", "web1", "active"),
      child("ch-p", "web2", "provisioning"),
      child("ch-u", "web3", "unreachable", "web3 does not answer gateway since 14:02"),
      child("ch-d", "web4", "uninstalling"),
    ];
    const gw = await parentSump(() => listed);
    const resolved: string[] = [];
    const probe = new HealthProbe(
      lifecycle,
      (id) => {
        resolved.push(id);
        return id === parent.id ? gw.sump : undefined;
      },
      { timeoutMs: 1_000, children: sink },
    );
    await probe.probeOnce();
    const id = (c: string) => catalog.childOf(parent.id, c)?.id as string;
    expect(reports.shown(id("ch-a"))).toMatchObject({ state: "active" });
    expect(lifecycle.get(id("ch-a"))?.state).toBe("active");
    expect(reports.shown(id("ch-p"))).toMatchObject({ state: "provisioning" });
    expect(lifecycle.get(id("ch-p"))?.state).toBe("provisioning");
    expect(reports.shown(id("ch-u"))).toEqual(
      expect.objectContaining({
        state: "unreachable",
        reason: "web3 does not answer gateway since 14:02",
      }),
    );
    expect(lifecycle.get(id("ch-u"))?.state).toBe("unreachable");
    expect(reports.shown(id("ch-d"))).toMatchObject({ state: "uninstalling" });
    // Provisioning done: the next report moves it to active.
    listed = [child("ch-p", "web2", "active")];
    await probe.probeOnce();
    expect(lifecycle.get(id("ch-p"))?.state).toBe("active");
    // Never probed, never resolved: only the parent is.
    expect(new Set(resolved)).toEqual(new Set([parent.id]));
  });

  it("TEST-000324-sJpO9KMY: shows a child unknown, its state unchanged, while its parent does not answer", async () => {
    const { parent, lifecycle, reports, sink, changes } = setup();
    const gw = await parentSump(() => [child("ch-a", "web1", "active")]);
    let up = true;
    const probe = new HealthProbe(lifecycle, () => (up ? gw.sump : undefined), {
      timeoutMs: 1_000,
      children: sink,
    });
    await probe.probeOnce();
    const a = catalog.childOf(parent.id, "ch-a") as SumpEntry;
    expect(reports.shown(a.id)?.state).toBe("active");
    const before = changes();
    up = false;
    await probe.probeOnce();
    expect(reports.shown(a.id)).toMatchObject({ state: "unknown" });
    expect(reports.shown(a.id)?.reason).toContain("does not answer");
    expect(lifecycle.get(a.id)?.state).toBe("active");
    expect(changes()).toBeGreaterThan(before);
    // A route the parent refuses is not an answer either.
    up = true;
    const refusing = await parentSump(() => [], 500);
    await new HealthProbe(lifecycle, () => refusing.sump, {
      timeoutMs: 1_000,
      children: sink,
    }).probeOnce();
    expect(reports.shown(a.id)?.state).toBe("unknown");
  });

  it("TEST-000324-sJpO9KMY: before its parent first answers, a child is unknown", () => {
    const { parent, reports } = setup();
    const c = catalog.recordChild({
      parentId: parent.id,
      childId: "ch-a",
      host: "web1",
      sumpPort: 8775,
    });
    expect(reports.shown(c.id)).toMatchObject({ state: "unknown" });
    expect(reports.shown(parent.id)).toBeUndefined();
  });

  it("TEST-000324-sJpO9KMY: records a listed child the catalog does not know, under its parent, and adopts it", async () => {
    const { parent, lifecycle, sink, adopted } = setup();
    const gw = await parentSump(() => [child("ch-new", "web9", "active")]);
    await new HealthProbe(lifecycle, () => gw.sump, {
      timeoutMs: 1_000,
      children: sink,
    }).probeOnce();
    const entry = catalog.childOf(parent.id, "ch-new");
    expect(entry).toMatchObject({
      kind: "child",
      name: "web9 (sub-Sump)",
      parentId: parent.id,
      host: "web9",
      sumpPort: 8775,
    });
    expect(adopted).toEqual([["ch-new", parent.id]]);
  });

  it("TEST-000324-sJpO9KMY: never retires a child its parent no longer lists", async () => {
    const { parent, lifecycle, reports, sink } = setup();
    let listed = [child("ch-a", "web1", "active")];
    const gw = await parentSump(() => listed);
    const probe = new HealthProbe(lifecycle, () => gw.sump, { timeoutMs: 1_000, children: sink });
    await probe.probeOnce();
    const a = catalog.childOf(parent.id, "ch-a") as SumpEntry;
    listed = [];
    await probe.probeOnce();
    expect(catalog.get(a.id)?.retiredAt).toBeUndefined();
    expect(lifecycle.get(a.id)?.state).toBe("active");
    expect(reports.shown(a.id)).toMatchObject({ state: "unknown" });
  });

  it("TEST-000324-sJpO9KMY: a Sump without the route has no children", async () => {
    const { parent, lifecycle, sink } = setup();
    const old = await parentSump(() => [], 404);
    await new HealthProbe(lifecycle, () => old.sump, {
      timeoutMs: 1_000,
      children: sink,
    }).probeOnce();
    expect(catalog.childrenOf(parent.id)).toEqual([]);
    expect(lifecycle.get(parent.id)?.state).toBe("active");
  });

  it("TEST-000324-sJpO9KMY: tells from the parent whether a child marked uninstalling is still there", () => {
    expect(childHostState({ ok: true, value: child("ch-a", "web1", "active") })).toBe("there");
    expect(childHostState({ ok: false, error: { kind: "http", status: 404 } })).toBe("gone");
    expect(childHostState({ ok: false, error: { kind: "network" } })).toBe("unknown");
  });
});

describe("Phase 2 of hierarchical Sumps: replication as the parent reports it (design 5.4, 5.5, 6)", () => {
  it("TEST-000330-sJpO9KMY: maps version-mismatch onto active (the child answers), shown as needing upgrading", async () => {
    const { parent, lifecycle, reports, sink } = setup();
    let listed: Child[] = [
      { ...child("ch-m", "web1", "version-mismatch"), version: "0.8.0", version_ok: false },
      { ...child("ch-o", "web2", "active"), version_ok: false },
      { ...child("ch-p", "web3", "provisioning") },
    ];
    const gw = await parentSump(() => listed);
    const probe = new HealthProbe(lifecycle, () => gw.sump, { timeoutMs: 1_000, children: sink });
    await probe.probeOnce();
    const id = (c: string) => catalog.childOf(parent.id, c)?.id as string;
    expect(lifecycle.get(id("ch-m"))?.state).toBe("active");
    expect(reports.shown(id("ch-m"))).toMatchObject({
      state: "active",
      needsUpgrade: true,
      version: "0.8.0",
    });
    expect(reports.shown(id("ch-m"))?.reason).toMatch(/^needs upgrading: it runs 0\.8\.0, not /);
    // version_ok false on an active child: needs upgrading too.
    expect(reports.shown(id("ch-o"))).toMatchObject({ state: "active", needsUpgrade: true });
    // From provisioning, a mismatch is a move to active, as the lifecycle allows.
    listed = [{ ...child("ch-p", "web3", "version-mismatch") }];
    await probe.probeOnce();
    expect(lifecycle.get(id("ch-p"))?.state).toBe("active");
    // From unreachable: reachable again, as the child answers the parent.
    lifecycle.unreachable(id("ch-m"), "test");
    listed = [{ ...child("ch-m", "web1", "version-mismatch") }];
    await probe.probeOnce();
    expect(lifecycle.get(id("ch-m"))?.state).toBe("active");
    // Updated: no longer needing it.
    listed = [{ ...child("ch-m", "web1", "active"), version_ok: true }];
    await probe.probeOnce();
    expect(reports.shown(id("ch-m"))?.needsUpgrade).toBeUndefined();
  });

  it("carries the clock offset, last contact, latest record copied, gaps and refused records", () => {
    const { parent, reports } = setup();
    reports.report(parent.id, [
      {
        ...child("ch-a", "web1", "unreachable", "web1 does not answer"),
        clock_offset_ms: -3_200,
        last_contact_at: 1_000,
        replicated_until: { "nginx:log": 900, "api:log": 950, "host:metric": 700 },
        gaps: [
          { source: "api", kind: "log", from: 100, to: 200 },
          // Malformed: left out.
          { source: "x", kind: "log", from: "soon" } as unknown as NonNullable<Child["gaps"]>[0],
        ],
        version_ok: true,
        dropped: 3,
      },
    ]);
    const id = catalog.childOf(parent.id, "ch-a")?.id as string;
    expect(reports.shown(id)).toMatchObject({
      state: "unreachable",
      replication: {
        clockOffsetMs: -3_200,
        lastContactAt: 1_000,
        replicatedUntil: 950,
        gaps: [{ source: "api", kind: "log", from: 100, to: 200 }],
        dropped: 3,
      },
    });
    expect(reports.shown(id)?.needsUpgrade).toBeUndefined();
    // Silent parent: unknown, the last report's replication kept.
    reports.report(parent.id, null);
    expect(reports.shown(id)).toMatchObject({
      state: "unknown",
      replication: { replicatedUntil: 950 },
    });
  });

  it("reads an older parent's report, without the new fields, as before: replication unknown", () => {
    const { parent, reports } = setup();
    reports.report(parent.id, [
      child("ch-a", "web1", "active"),
      // Present but malformed: unknown, never a crash.
      {
        ...child("ch-b", "web2", "active"),
        clock_offset_ms: "fast",
        replicated_until: [1, 2],
        gaps: "none",
        dropped: -4,
      } as unknown as Child,
    ]);
    const a = catalog.childOf(parent.id, "ch-a")?.id as string;
    const b = catalog.childOf(parent.id, "ch-b")?.id as string;
    expect(reports.shown(a)).toEqual({
      state: "active",
      reason: expect.any(String),
      stream: "ssh:ops@web1:22",
      version: "0.9.0",
      host: "web1",
    });
    expect(reports.shown(b)?.replication).toEqual({
      clockOffsetMs: null,
      lastContactAt: null,
      replicatedUntil: null,
      gaps: [],
      dropped: 0,
    });
  });
});

describe("TEST-000338-sJpO9KMY: a sub-Sump's update as its parent reports it", () => {
  it("TEST-000338-sJpO9KMY: shows it busy while upgrading, then no longer needing upgrading once the parent answers it", () => {
    const { parent, reports, changes } = setup();
    reports.report(parent.id, [
      { ...child("ch-u", "web1", "version-mismatch"), version: "0.8.0", version_ok: false },
    ]);
    const id = catalog.childOf(parent.id, "ch-u")?.id as string;
    expect(reports.shown(id)).toMatchObject({ state: "active", needsUpgrade: true });
    reports.report(parent.id, [{ ...child("ch-u", "web1", "upgrading"), version: "0.8.0" }]);
    expect(reports.shown(id)).toMatchObject({ state: "uninstalling", busy: "being upgraded" });
    const before = changes();
    // POST /children/{id}/upgrade answers the child, recreated: applied at once.
    reports.reportChild(parent.id, { ...child("ch-u", "web1", "active"), version_ok: true });
    expect(reports.shown(id)).toMatchObject({ state: "active", version: "0.9.0", host: "web1" });
    expect(reports.shown(id)?.needsUpgrade).toBeUndefined();
    expect(reports.shown(id)?.busy).toBeUndefined();
    expect(changes()).toBe(before + 1);
  });

  it("TEST-000339-sJpO9KMY: shows a detaching child busy, as the parent says", () => {
    const { parent, reports } = setup();
    reports.report(parent.id, [child("ch-d", "web2", "detaching")]);
    const id = catalog.childOf(parent.id, "ch-d")?.id as string;
    expect(reports.shown(id)).toMatchObject({
      state: "uninstalling",
      busy: "being detached",
      host: "web2",
    });
  });
});

describe("TEST-000341-sJpO9KMY: where an orphaned sub-Sump is reached for Reconnect…", () => {
  it("TEST-000341-sJpO9KMY: is its host and port, with the SSH user and port of the stream it collected", () => {
    const parent = catalog.recordConnect({ kind: "remote", sumpPort: 8765, sshTarget: "ops@gw" });
    const entry = catalog.recordChild({
      parentId: parent.id,
      childId: "ch-1",
      host: "web1",
      sumpPort: 8776,
    });
    expect(childAddress(entry, "ssh:deploy@web1:2222")).toEqual({
      target: "deploy@web1",
      sshPort: 2222,
      sumpPort: 8776,
    });
    // Its stream not known on this run: the host alone, port 22; the dialog asks.
    expect(childAddress(entry)).toEqual({ target: "web1", sshPort: 22, sumpPort: 8776 });
    expect(childAddress(parent, "ssh:ops@gw:22")).toBeUndefined();
  });
});
