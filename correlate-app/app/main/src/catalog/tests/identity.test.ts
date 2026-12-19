/**
 * Who answers at a Sump's address (br-PROJ-000008-sJpO9KMY,
 * FR-000367-sJpO9KMY, TEST-000368-sJpO9KMY): the kept identities, the
 * check of each `/health`, and the probe handing it its answers.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parse } from "yaml";
import { serve, type TestServer } from "../../sump/tests/servers.js";
import { IdentityCheck, identityOf, SUMP_IDS_FILE, SumpIds } from "../identity.js";
import { Lifecycle } from "../lifecycle.js";
import { HealthProbe } from "../probe.js";

const A = `sump-${"a".repeat(32)}`;
const B = `sump-${"b".repeat(32)}`;
let dir: string;
let file: string;
const servers: TestServer[] = [];

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "identity-test-"));
  file = path.join(dir, SUMP_IDS_FILE);
});
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => s.close()));
  rmSync(dir, { recursive: true, force: true });
});

/** A check over the file, counting its changes and what it says. */
function checker() {
  const said: string[] = [];
  let changes = 0;
  const check = new IdentityCheck(new SumpIds(file), {
    changed: () => {
      changes += 1;
    },
    notify: (text) => said.push(text),
  });
  return { check, said, changes: () => changes };
}

/** What the file keeps. */
const kept = () => parse(readFileSync(file, "utf8")) as { version: number; sumps: object };

describe("br-PROJ-000008-sJpO9KMY: a Sump answering as another one", () => {
  it("reads an identity only from a /health answer that carries a valid one", () => {
    expect(identityOf({ status: "ok", id: A })).toBe(A);
    expect(identityOf({ status: "ok" })).toBeNull();
    expect(identityOf({ id: "sump-short" })).toBeNull();
    expect(identityOf(null)).toBeNull();
  });

  it("learns the first identity it sees and keeps it in sump-ids.yaml", () => {
    const { check, changes } = checker();
    check.seen("s1", { id: A });
    expect(kept()).toEqual({ version: 1, sumps: { s1: A } });
    expect(check.mismatch("s1")).toBeNull();
    expect(changes()).toBe(0);
  });

  it("does not check a Sump whose answer carries no identity", () => {
    const { check } = checker();
    check.seen("s1", { id: A });
    check.seen("s1", { status: "ok" });
    expect(check.mismatch("s1")).toBeNull();
    expect(kept().sumps).toEqual({ s1: A });
  });

  it("disables a Sump answering with another identity until it answers with the kept one", () => {
    const { check, changes } = checker();
    check.seen("s1", { id: A });
    check.seen("s1", { id: B });
    expect(check.mismatch("s1")).toEqual({ expected: A, got: B });
    expect(check.reason("s1")).toMatch(
      /^Answers as another Sump \(sump-bbbbbbbb…, not sump-aaaaaaaa…\)/,
    );
    expect(changes()).toBe(1);
    check.seen("s1", { id: B }); // the same mismatch again: no change to tell
    expect(changes()).toBe(1);
    check.seen("s1", { id: A });
    expect(check.mismatch("s1")).toBeNull();
    expect(check.reason("s1")).toBeNull();
    expect(changes()).toBe(2);
    expect(kept().sumps).toEqual({ s1: A }); // nothing kept was changed
  });

  it("Use This Sump keeps the identity it answered with and enables it", () => {
    const { check } = checker();
    check.seen("s1", { id: A });
    check.seen("s2", { id: A });
    check.seen("s1", { id: B });
    expect(check.accept("s1")).toEqual({ ok: true });
    expect(check.mismatch("s1")).toBeNull();
    expect(kept().sumps).toEqual({ s1: B, s2: A });
    check.seen("s1", { id: B });
    expect(check.mismatch("s1")).toBeNull();
    expect(check.accept("s1")).toMatchObject({ ok: false });
  });

  it("keeps a provisioned Sump's identity whatever was kept before", () => {
    const { check } = checker();
    check.seen("local", { id: A });
    check.seen("local", { id: B });
    check.learn("local", { id: B });
    expect(check.mismatch("local")).toBeNull();
    expect(kept().sumps).toEqual({ local: B });
  });

  it.each([
    ["damaged", "{ not: [yaml"],
    ["newer", "version: 2\nsumps: {}\n"],
    ["invalid", `version: 1\nsumps:\n  s1: nope\n`],
  ])("leaves a %s file as it is, checks nothing and says so once", (_kind, text) => {
    writeFileSync(file, text);
    const { check, said } = checker();
    check.seen("s1", { id: A });
    check.seen("s2", { id: B });
    check.learn("s3", { id: B });
    expect(check.mismatch("s1")).toBeNull();
    expect(readFileSync(file, "utf8")).toBe(text);
    expect(said).toHaveLength(1);
    expect(said[0]).toMatch(/^Sumps are not checked for who answers: /);
  });

  it("the health probe hands each /health answer to the check", async () => {
    let id = A;
    const sump = await serve((_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ status: "ok", id }));
    });
    servers.push(sump);
    const { check } = checker();
    const l = new Lifecycle(undefined, () => new Date(), { info: () => {} });
    l.reachable("s1", "start");
    const probe = new HealthProbe(l, () => sump.sump, {
      timeoutMs: 1_000,
      identity: (sid, health) => check.seen(sid, health),
    });
    await probe.probeOnce();
    expect(kept().sumps).toEqual({ s1: A });
    id = B;
    await probe.recheck("s1");
    expect(check.mismatch("s1")).toEqual({ expected: A, got: B });
    expect(l.get("s1")?.state).toBe("active"); // it answers: shown disabled, not unreachable
  });
});
