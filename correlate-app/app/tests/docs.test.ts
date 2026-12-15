/**
 * The recovery guide stays true (correlate-sidebar Phase 6, REQ-000084-sJpO9KMY):
 * every message it quotes under "Messages and what to do" is said by the code,
 * word for word, so a reworded message fails here until the guide follows.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const here = path.dirname(fileURLToPath(import.meta.url));
const guide = path.resolve(here, "../../docs/store-recovery.md");

/** The main process's source, tests left out. */
function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) return name === "tests" ? [] : sources(full);
    return name.endsWith(".ts") ? [readFileSync(full, "utf8")] : [];
  });
}

describe("REQ-000084-sJpO9KMY: the recovery guide's messages", () => {
  it("are each said by the code", () => {
    const text = readFileSync(guide, "utf8");
    const section = text.slice(
      text.indexOf("## Messages and what to do"),
      text.indexOf("## Rollback"),
    );
    const quoted = [...section.matchAll(/^- `([^`]+)`$/gm)].map((m) => m[1] as string);
    expect(quoted.length).toBeGreaterThanOrEqual(10);
    const code = sources(path.resolve(here, "../main/src")).join("\n");
    expect(quoted.filter((q) => !code.includes(q))).toEqual([]);
  });
});
