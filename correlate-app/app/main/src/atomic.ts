/**
 * Writing a file whole or not at all: a temporary file beside it, renamed
 * over it, so a reader never sees it half written (recordings' markers,
 * captures, recordings).
 */
import { randomBytes } from "node:crypto";
import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";

/** Write `text` to `file` atomically: a temporary file beside it, renamed over it. */
export function writeAtomic(file: string, text: string | Buffer): void {
  mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${randomBytes(4).toString("hex")}.tmp`;
  writeFileSync(temp, text, { mode: 0o644 });
  renameSync(temp, file);
}
