import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import * as main from "../index.js";

// What main.cjs takes from the bundle must exist: a missing export only shows
// when Electron starts (it did once, in STEP-000051-sJpO9KMY).

const MAIN_CJS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../main.cjs");

describe("main.cjs and the main-process bundle", () => {
  it("finds every name it destructures from main/dist/main.cjs", () => {
    const source = readFileSync(MAIN_CJS, "utf8");
    const block = /const \{([^}]+)\} = require\("\.\/main\/dist\/main\.cjs"\)/.exec(source)?.[1];
    expect(block).toBeDefined();
    const names = (block as string)
      .split(",")
      .map((n) => n.trim())
      .filter(Boolean);
    expect(names.length).toBeGreaterThan(5);
    const missing = names.filter((name) => !(name in main));
    expect(missing).toEqual([]);
  });

  // The other way round: a bundle name main.cjs uses without destructuring it
  // is a ReferenceError only when that code runs (BUG-000111-sJpO9KMY:
  // PROMOTE_TIMEOUT_MS, used by the promote request, was never imported).
  it("destructures every bundle name it uses", () => {
    const source = readFileSync(MAIN_CJS, "utf8");
    const block =
      /const \{([^}]+)\} = require\("\.\/main\/dist\/main\.cjs"\)/.exec(source)?.[1] ?? "";
    const imported = new Set(
      block
        .split(",")
        .map((n) => n.trim())
        .filter(Boolean),
    );
    // The code alone: no comments, no string or template text, no import list.
    const code = source
      .replace(block, "")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/\/\/[^\n]*/g, "")
      .replace(/(["'`])(?:\\.|(?!\1)[^\\])*\1/g, '""');
    const declared = new Set(
      [...code.matchAll(/\b(?:const|let|var|function|class)\s+([A-Za-z_$][\w$]*)/g)].map(
        (m) => m[1],
      ),
    );
    const used = Object.keys(main).filter(
      (name) =>
        !imported.has(name) &&
        !declared.has(name) &&
        // An identifier of its own, not a property (`x.name`) or a key (`name:`).
        new RegExp(`(?<![\\w$.])${name.replace(/\$/g, "\\$")}(?![\\w$]|\\s*:(?!:))`).test(code),
    );
    expect(used).toEqual([]);
  });
});
