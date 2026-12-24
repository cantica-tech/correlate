/**
 * FEAT-000102-sJpO9KMY: a Sump being upgraded, from its `/health` notice or
 * this app's own upgrade; the calls waiting on it go on once it is over.
 */
import { describe, expect, it } from "vitest";
import { noticeOf, noticeText, SumpUpgrades } from "../upgrading.js";

const NOTICE = { to: "0.1.10", by: "alice", since: "2026-12-24T22:00:00+00:00" };

describe("FEAT-000102-sJpO9KMY: Sumps being upgraded", () => {
  it("reads a /health notice, and nothing from an answer without one", () => {
    expect(noticeOf({ status: "ok", upgrading: NOTICE })).toEqual(NOTICE);
    expect(noticeOf({ status: "ok" })).toBeNull();
    expect(noticeOf({ upgrading: { to: "", by: "x" } })).toBeNull();
    expect(noticeOf(null)).toBeNull();
    expect(noticeText(NOTICE)).toBe("being upgraded to 0.1.10 by alice");
  });

  it("holds calls while the Sump is upgraded and lets them go once it answers without a notice", async () => {
    const told: [string, unknown][] = [];
    const upgrades = new SumpUpgrades({ changed: (id, n) => told.push([id, n]) });
    await upgrades.wait("s1"); // Not upgraded: at once.
    upgrades.seen("s1", { upgrading: NOTICE });
    expect(upgrades.get("s1")).toEqual(NOTICE);
    expect(upgrades.all()).toEqual({ s1: NOTICE });
    let went = false;
    const waiting = upgrades.wait("s1").then(() => {
      went = true;
    });
    await Promise.resolve();
    expect(went).toBe(false);
    // Silence (the container recreated) keeps it; an answer without one ends it.
    upgrades.seen("s1", { upgrading: NOTICE });
    upgrades.seen("s1", { status: "ok", version: "0.1.10" });
    await waiting;
    expect(went).toBe(true);
    expect(upgrades.get("s1")).toBeNull();
    expect(told).toEqual([
      ["s1", NOTICE],
      ["s1", null],
    ]);
  });

  it("forgets a notice after its limit", async () => {
    let now = 0;
    const upgrades = new SumpUpgrades({ now: () => now, limitMs: 1_000 });
    upgrades.set("s1", NOTICE);
    const waiting = upgrades.wait("s1");
    now = 1_001;
    expect(upgrades.get("s1")).toBeNull();
    await waiting;
  });
});
