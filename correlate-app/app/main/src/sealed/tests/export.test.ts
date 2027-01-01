/**
 * Exporting and importing an encrypted project (TEST-000459, TEST-000460,
 * TEST-000461, TEST-000462-sJpO9KMY; ADR-000013, br-PROJ-000007,
 * br-VAULT-000001): a new key on each host, never the user's own; nothing
 * left on a host by an export that fails; the import's keys in the vault and
 * nowhere else; what is not there yet set up; keys listed and revoked.
 */
import { generateKeyPairSync } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { SumpEntry } from "../../catalog/catalog.js";
import { privateKeyFrom, publicKeyLine } from "../../identity/sshkey.js";
import { planExport } from "../../store/archive.js";
import { ProjectStore } from "../../store/store.js";
import type { SumpCall } from "../../templates/sump.js";
import { Vault } from "../../vault/vault.js";
import { readSealed } from "../content.js";
import { exportSealed, type SealedExportDeps, surveySumps } from "../export.js";
import { listExportKeys, removeExportKey } from "../hostkeys.js";
import { ImportedSumps, importSealed } from "../imported.js";
import { parseProjectKey } from "../key.js";
import { applySetup, type SumpSetup } from "../sources.js";
import { HOST_KEY, Hosts } from "./host.js";

const quiet = { info: () => {}, warn: () => {} };
const AT = new Date("2027-01-01T10:00:00Z");
let dir: string;
let hosts: Hosts;
let vault: Vault;
let own: string;
let ownLine: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "sealed-export-"));
  hosts = new Hosts(path.join(dir, "hosts"));
  vault = newVault("vault");
  own = generateKeyPairSync("ed25519").privateKey.export({
    type: "pkcs8",
    format: "pem",
  }) as string;
  vault.put("identity", own);
  ownLine = publicKeyLine(privateKeyFrom(own), "me@laptop");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function newVault(name: string): Vault {
  const v = new Vault(path.join(dir, name), undefined, {
    scrypt: { N: 2 ** 10, r: 8, p: 1 },
    logger: quiet,
  });
  v.create("a passphrase", "a passphrase");
  return v;
}
function newStore(name: string): ProjectStore {
  const s = new ProjectStore({ dir: path.join(dir, name) });
  s.open();
  return s;
}
const entry = (id: string, host: string): SumpEntry => ({
  id,
  name: `ops@${host}`,
  kind: "remote",
  sumpPort: 8765,
  sshTarget: `ops@${host}`,
  hostKey: HOST_KEY,
  addedAt: AT.toISOString(),
  lastConnectedAt: AT.toISOString(),
});

/** A Sump's answers: what it has, changed by what is added to it. */
function fakeSump(streams: Record<string, unknown>[], events: Record<string, unknown>[] = []) {
  const asked: [string, string, unknown][] = [];
  const call: SumpCall = async ({ method, path: at, body }) => {
    asked.push([method, at, body]);
    const ok = (value: unknown) => ({ ok: true as const, status: 200, value });
    if (method === "GET" && at === "/streams") return ok({ streams }) as never;
    if (method === "GET" && at === "/events") return ok({ events }) as never;
    if (method === "GET") return ok({ private: false }) as never;
    if (at === "/streams") return ok({ id: "ssh:ops@db:22~ana" }) as never;
    return ok({}) as never;
  };
  return { call, asked };
}
const STREAMS = [
  { id: "self", kind: "self", followed: { containers: ["api"], services: [] } },
  {
    id: "ssh:ops@db:22",
    kind: "ssh",
    user: "ops",
    host: "db",
    port: 22,
    followed: { containers: ["postgres"], services: [] },
  },
];
const EVENTS = [{ id: "e1", name: "slow", stream: "ssh:ops@db:22", status: "armed" }];

/** A project of two Sumps, on hosts `a` and `b`. */
function project(targets = ["a", "b"]) {
  const store = newStore("store");
  const p = store.create("Payments");
  const entries = new Map(targets.map((host, i) => [`s${i}`, entry(`s${i}`, host)]));
  for (const e of entries.values())
    store.addSump(p.id, { id: e.id, label: e.name, state: "active", streams: [], events: [] });
  const deps: SealedExportDeps = {
    hosts: { vault, connect: hosts.connect, logger: quiet },
    entry: (id) => entries.get(id),
    call: fakeSump(STREAMS, EVENTS).call,
    describe: (id) => ({
      target: entries.get(id)?.sshTarget ?? "",
      sshPort: 22,
      sumpPort: 8765,
    }),
    appVersion: "1.2.3",
  };
  return { plan: planExport(store, p.id), deps, entries };
}

describe.skipIf(process.platform === "win32")("TEST-000459-sJpO9KMY: an export's keys", () => {
  it("adds a new key on each host, which logs in, and puts only those in the file", async () => {
    hosts.add("a", ownLine); // no newline at its end
    hosts.add("b", `${ownLine}\n`);
    const { plan, deps } = project();
    const surveyed = await surveySumps(deps, plan.project.sumps);
    expect(hosts.keys("a")).toBe(ownLine);
    const target = path.join(dir, "out.correlate-project");
    const done = await exportSealed(deps, plan, surveyed, target, AT);
    const content = await readSealed(target, parseProjectKey(done.key));
    const keys = content.sumps.map((s) => s.sshKey as string);
    expect(new Set([...keys, own]).size).toBe(3);
    for (const [i, host] of ["a", "b"].entries()) {
      const lines = hosts.keys(host).trimEnd().split("\n");
      expect(lines[0]).toBe(ownLine);
      expect(lines[1]).toMatch(/ correlate-export-[0-9a-f]{12} 2027-01-01 Payments$/);
      expect(lines[1]).toContain(publicKeyLine(privateKeyFrom(keys[i] as string)).split(" ")[1]);
    }
    expect(content.sumps[0]).toMatchObject({
      hostKey: HOST_KEY,
      sources: { streams: [{ id: "ssh:ops@db:22", target: "ops@db" }] },
      events: [{ name: "slow", stream: "ssh:ops@db:22" }],
    });
    expect(content.sumps[0]?.events?.[0]).not.toHaveProperty("status");
  });

  it("names a host that does not answer, and goes on without its key", async () => {
    hosts.add("a", `${ownLine}\n`);
    hosts.down.add("b");
    const { plan, deps } = project();
    const surveyed = await surveySumps(deps, plan.project.sumps);
    expect(surveyed.map((s) => s.unreached)).toEqual([undefined, "connect ECONNREFUSED"]);
    const target = path.join(dir, "out");
    const done = await exportSealed(deps, plan, surveyed, target, AT);
    const { sumps } = await readSealed(target, parseProjectKey(done.key));
    expect(sumps.map((s) => s.sshKey !== undefined)).toEqual([true, false]);
    expect(done.notes).toContain("ops@b: without an SSH key.");
  });

  it("leaves no key and no file when a host refuses the new key or the file is not written", async () => {
    hosts.add("a", `${ownLine}\n`);
    hosts.add("b", `${ownLine}\n`);
    hosts.deaf.add("b");
    const { plan, deps } = project();
    const surveyed = await surveySumps(deps, plan.project.sumps);
    const target = path.join(dir, "out");
    await expect(exportSealed(deps, plan, surveyed, target, AT)).rejects.toThrow(
      /^No key could be added on ops@b: .* Nothing was exported\.$/,
    );
    hosts.deaf.clear();
    const nowhere = path.join(dir, "no", "such", "folder", "out");
    await expect(exportSealed(deps, plan, surveyed, nowhere, AT)).rejects.toThrow(/ENOENT/);
    for (const host of ["a", "b"]) {
      expect(hosts.keys(host)).toBe(`${ownLine}\n`);
      expect(readdirSync(path.join(dir, "hosts", host, ".ssh"))).toEqual(["authorized_keys"]);
    }
    expect(existsSync(target)).toBe(false);
  });
});

describe.skipIf(process.platform === "win32")("TEST-000462-sJpO9KMY: revoking", () => {
  it("lists each export's key and takes only that one off the host", async () => {
    const mine = "ssh-ed25519 AAAA someone correlate-export-notanid";
    hosts.add("a", `${ownLine}\n${mine}\n`);
    const { plan, deps, entries } = project(["a", "a"]);
    const e = entries.get("s0") as SumpEntry;
    const surveyed = await surveySumps(deps, plan.project.sumps);
    const first = await exportSealed(deps, plan, surveyed, path.join(dir, "1"), AT);
    await exportSealed(deps, plan, surveyed, path.join(dir, "2"), new Date("2027-02-01T00:00:00Z"));
    // Two Sumps on one host share its key.
    const { sumps } = await readSealed(path.join(dir, "1"), parseProjectKey(first.key));
    expect(sumps[0]?.sshKey).toBe(sumps[1]?.sshKey);
    const listed = await listExportKeys(deps.hosts, e);
    expect(listed.map((k) => [k.made, k.project, k.own])).toEqual([
      ["2027-02-01", "Payments", false],
      ["2027-01-01", "Payments", false],
    ]);
    await removeExportKey(deps.hosts, e, listed[1]?.id as string);
    expect(await listExportKeys(deps.hosts, e)).toEqual([listed[0]]);
    await removeExportKey(deps.hosts, e, listed[0]?.id as string);
    expect(hosts.keys("a")).toBe(`${ownLine}\n${mine}\n`);
    await expect(removeExportKey(deps.hosts, e, "' ; rm -rf ~")).rejects.toThrow(
      "not an exported key",
    );
    // The one this app itself uses is told apart.
    vault.put("ssh:s0", sumps[0]?.sshKey as string);
    hosts.add(
      "a",
      `${publicKeyLine(privateKeyFrom(sumps[0]?.sshKey as string), "correlate-export-0123456789ab 2027-01-01 P")}\n`,
    );
    expect((await listExportKeys(deps.hosts, { ...e, sshKeyId: "ssh:s0" }))[0]?.own).toBe(true);
  });
});

describe.skipIf(process.platform === "win32")("TEST-000460-sJpO9KMY: importing", () => {
  it("brings the project in, its keys in the vault only, and forgets them once its Sumps leave", async () => {
    hosts.add("a", `${ownLine}\n`);
    const { plan, deps } = project(["a"]);
    const target = path.join(dir, "out");
    const surveyed = await surveySumps(deps, plan.project.sumps);
    const { key } = await exportSealed(deps, plan, surveyed, target, AT);
    const store = newStore("other");
    const theirs = newVault("their-vault");
    const imported = new ImportedSumps(path.join(dir, "other"), theirs);
    theirs.lock();
    await expect(importSealed(store, imported, target, key)).rejects.toThrow(/vault is locked/);
    expect(store.list()).toEqual([]);
    theirs.unlock("a passphrase");
    store.create("Payments");
    expect(await importSealed(store, imported, target, key)).toMatchObject({
      ok: false,
      suggested: "Payments (2)",
    });
    const answer = await importSealed(store, imported, target, key, "Payments (2)");
    if (!answer.ok) throw new Error("not imported");
    const sump = answer.project.sumps[0];
    expect(sump).toMatchObject({ state: "needs-reconnect", remote: { target: "ops@a" } });
    const id = sump?.id as string;
    const sshKey = imported.key(id) as string;
    expect(hosts.keys("a")).toContain(publicKeyLine(privateKeyFrom(sshKey)).split(" ")[1]);
    expect(imported.get(id)).toMatchObject({ hostKey: HOST_KEY, setup: { events: [{}] } });
    expect(imported.view(id)).toEqual({ key: true, private: false, servers: [] });
    // No file under either folder holds a private key in clear.
    for (const folder of ["other", "their-vault"])
      for (const f of readdirSync(path.join(dir, folder), { recursive: true, withFileTypes: true }))
        if (f.isFile())
          expect(readFileSync(path.join(f.parentPath, f.name), "latin1")).not.toContain(
            "PRIVATE KEY",
          );
    imported.sweep(store);
    expect(imported.key(id)).toBeDefined();
    store.commitSumps(answer.project.id, () => []);
    imported.sweep(store);
    expect(imported.key(id)).toBeUndefined();
    expect(imported.get(id)).toEqual({});
  });
});

describe("TEST-000461-sJpO9KMY: what an imported Sump collects", () => {
  const setup: SumpSetup = {
    sources: {
      self: { id: "self", followed: { containers: ["api"], services: [] } },
      streams: [
        {
          id: "ssh:ops@db:22",
          kind: "ssh",
          target: "ops@db",
          port: 22,
          followed: { containers: ["postgres"], services: [] },
        },
        {
          id: "logsump:x",
          kind: "logsump",
          url: "https://logs",
          dockerHost: "web",
          followed: { containers: [], services: [] },
        },
      ],
    },
    events: [{ name: "slow", stream: "ssh:ops@db:22" }],
  };

  it("is set up for a new user, the events on their own sources; a server's key is needed", async () => {
    const sump = fakeSump([{ id: "self", kind: "self" }]);
    const done = await applySetup(sump.call, "s", setup);
    const changes = sump.asked.filter(([method]) => method !== "GET");
    expect(changes).toEqual([
      ["PUT", "/streams/self/followed", { containers: ["api"], services: [] }],
      ["POST", "/streams", { target: "ops@db", port: 22 }],
      [
        "PUT",
        "/streams/ssh%3Aops%40db%3A22~ana/followed",
        { containers: ["postgres"], services: [] },
      ],
      ["POST", "/events", { name: "slow", stream: "ssh:ops@db:22~ana" }],
    ]);
    expect(done.failed).toEqual([
      "data source log-sump web at https://logs: it needs its API key; add it with Add Data Source…",
    ]);
    const given = fakeSump([]);
    await applySetup(given.call, "s", setup, { "https://logs": "k" });
    expect(given.asked).toContainEqual([
      "POST",
      "/streams",
      { kind: "logsump", url: "https://logs", api_key: "k", docker_host: "web" },
    ]);
  });

  it("changes nothing the user has there already", async () => {
    const sump = fakeSump(
      [...STREAMS, { id: "logsump:x", kind: "logsump", server: "https://logs", host: "web" }],
      EVENTS,
    );
    expect(await applySetup(sump.call, "s", setup)).toEqual({ applied: [], failed: [] });
    expect(sump.asked.filter(([method]) => method !== "GET")).toEqual([]);
  });
});
