/**
 * Regression corpus of cttc's bugs: diagnostics and own logs (DIAG).
 *
 * One test per cttc bug whose behavior the app owns (br-BUILD-000006-sJpO9KMY).
 * Each is a to-do placeholder until its roadmap item builds the code; then a
 * strict expected failure (`it.fails`) until the code exists; then a passing
 * test. See README.md in this folder for the whole corpus.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { readZip } from "../../../main/src/analysis/zip.js";
import { shipLogs } from "../../../main/src/ownlog/ship.js";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("br-DIAG-000002-sJpO9KMY", () => {
  // BUG-000033-uKKrzikI, Medium: built with roadmap Item 51 (RM-000052-sJpO9KMY).
  it("cttc BUG-000033: Ship Logs throws when the saved log folder is missing", async () => {
    // cttc listed the saved log folder unguarded, so a folder deleted or
    // moved failed the whole Ship Logs. The folder is read from the real
    // disk here, and is gone: the Sump's log is still shipped, alone.
    const dir = mkdtempSync(path.join(tmpdir(), "bug33-"));
    dirs.push(dir);
    const zipFile = path.join(dir, "logs.zip");
    const result = await shipLogs({
      dir: () => path.join(dir, "moved-away"),
      current: () => null,
      sumpLog: async () => ({ name: "lab.log", text: "the Sump's own log\n" }),
      askSave: async () => zipFile,
      confirmErase: async () => true,
      write: (file, bytes) => writeFileSync(file, bytes),
    });
    expect(result).toEqual({ ok: true, file: zipFile, local: 0, erased: 0 });
    const entries = readZip(readFileSync(zipFile));
    expect([...entries.keys()]).toEqual(["lab.log"]);
    expect(entries.get("lab.log")?.toString("utf8")).toBe("the Sump's own log\n");
  });
});
