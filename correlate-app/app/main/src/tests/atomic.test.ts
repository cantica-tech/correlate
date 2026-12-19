/**
 * `writeAtomic` (TEST-000360-sJpO9KMY, br-EXPORT-000002-sJpO9KMY): a file is
 * written whole or not at all, and a failure leaves no temporary file behind.
 */
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { writeAtomic } from "../atomic.js";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "atomic-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("TEST-000360-sJpO9KMY: writeAtomic", () => {
  it("replaces a file whole, leaving only it", () => {
    const file = path.join(dir, "out.txt");
    writeFileSync(file, "old");
    writeAtomic(file, "new");
    expect(readFileSync(file, "utf8")).toBe("new");
    expect(readdirSync(dir)).toEqual(["out.txt"]);
  });

  it("makes the file's folder", () => {
    const file = path.join(dir, "a", "b", "out.txt");
    writeAtomic(file, Buffer.from("x"));
    expect(readFileSync(file, "utf8")).toBe("x");
  });

  it("throws when the rename fails, and leaves no temporary file, the target as it was", () => {
    // A folder where the file would go: the temporary file is written whole,
    // then the rename over a folder fails.
    const target = path.join(dir, "report.txt");
    mkdirSync(target);
    writeFileSync(path.join(target, "kept"), "inside");
    expect(() => writeAtomic(target, "data")).toThrow();
    expect(readdirSync(dir)).toEqual(["report.txt"]);
    expect(readdirSync(target)).toEqual(["kept"]);
  });
});
