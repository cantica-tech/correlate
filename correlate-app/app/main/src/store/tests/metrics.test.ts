/**
 * br-PROJ-000006-sJpO9KMY (ADR-000003, ADR-000008): an individually imported
 * file is copied into the orphaned area, its source unchanged; a taken name
 * gets a free one, never an overwrite; an unfinished copy is removed at the
 * next start. Scenario 11 of the design, as far as Phase 1 reaches.
 */
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { freeEntry, MetricFolders, ORPHANED, PendingOps, writeDurable } from "../metrics.js";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "metrics-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("br-PROJ-000006-sJpO9KMY: the orphaned area", () => {
  it("copies an imported file in, its source unchanged, and never overwrites a namesake", () => {
    const source = path.join(dir, "run.recording");
    writeFileSync(source, "first");
    const before = statSync(source).mtimeMs;
    const folders = new MetricFolders(path.join(dir, "metrics"));
    const one = folders.importIntoOrphans(source);
    writeFileSync(source, "second");
    const two = folders.importIntoOrphans(source);
    expect(path.dirname(one)).toBe(path.join(dir, "metrics", ORPHANED));
    expect([path.basename(one), path.basename(two)]).toEqual([
      "run.recording",
      "run (2).recording",
    ]);
    expect(readFileSync(one, "utf8")).toBe("first");
    expect(readFileSync(two, "utf8")).toBe("second");
    expect(readFileSync(source, "utf8")).toBe("second");
    expect(statSync(source).mtimeMs).toBeGreaterThanOrEqual(before);
  });

  it("removes copies a crash left unfinished, and only those", () => {
    const folders = new MetricFolders(path.join(dir, "metrics"));
    const orphans = folders.orphanDir();
    writeDurable(path.join(orphans, "kept.recording"), "x");
    writeDurable(path.join(orphans, "sub", ".partial-abcd"), "half");
    expect(folders.cleanPartials()).toEqual([path.join(orphans, "sub", ".partial-abcd")]);
    expect(readdirSync(orphans).sort()).toEqual(["kept.recording", "sub"]);
  });

  it("finds free names ignoring case and keeping the extension", () => {
    writeDurable(path.join(dir, "Run.recording"), "x");
    expect(freeEntry(dir, "run.recording")).toBe("run (2).recording");
    expect(freeEntry(dir, "folder")).toBe("folder");
  });

  it("records moves durably and forgets them once done", () => {
    const ops = new PendingOps(path.join(dir, "pending-ops.json"));
    const op = { kind: "orphan-project" as const, project: "p", from: "/a", to: "/b" };
    ops.add(op);
    expect(new PendingOps(ops.file).list()).toEqual([op]);
    ops.done(op);
    expect(ops.list()).toEqual([]);
    writeFileSync(ops.file, "{ damaged");
    expect(ops.list()).toEqual([]);
    expect(readdirSync(dir).some((f) => f.startsWith("pending-ops.json.damaged-"))).toBe(true);
  });
});
