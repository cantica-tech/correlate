import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { departuresCss, TOKEN_DEPARTURES, type TokenDeparture } from "../departures.js";

// br-STYLE-000001-sJpO9KMY (REQ-000018-sJpO9KMY Requirements 1 and 2): the
// tokens are cttc's, value for value, light and dark, but for the departures
// recorded with their reasons in departures.ts.

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TOKENS = path.join(HERE, "../tokens.css");
const REFERENCE = path.join(HERE, "../cttc-tokens.reference.css");
/** cttc's own file, when cttc is checked out next to this repository. */
const CTTC = path.resolve(HERE, "../../../../../../../cttc/app/renderer/style.css");

/** Custom properties of the light `:root` block and of the dark one. */
function tokens(css: string): { light: Map<string, string>; dark: Map<string, string> } {
  const code = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const split = code.indexOf("@media (prefers-color-scheme: dark)");
  const read = (part: string) => {
    const found = new Map<string, string>();
    for (const m of part.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) {
      found.set(m[1] as string, (m[2] as string).trim().replace(/\s+/g, " "));
    }
    return found;
  };
  if (split === -1) return { light: read(code), dark: new Map() };
  const rest = code.slice(split);
  const end = rest.indexOf("\n}\n");
  return {
    light: read(code.slice(0, split)),
    dark: read(end === -1 ? rest : rest.slice(0, end + 2)),
  };
}

/** cttc's tokens with the recorded departures applied: what tokens.css must hold. */
function expected(
  cttc: ReturnType<typeof tokens>,
  departures: readonly TokenDeparture[] = TOKEN_DEPARTURES,
): ReturnType<typeof tokens> {
  const light = new Map(cttc.light);
  const dark = new Map(cttc.dark);
  for (const d of departures) (d.theme === "light" ? light : dark).set(d.token, d.ours);
  return { light, dark };
}

describe("br-STYLE-000001-sJpO9KMY: cttc's design tokens", () => {
  const ours = tokens(readFileSync(TOKENS, "utf8"));
  const cttc = tokens(readFileSync(REFERENCE, "utf8"));
  const want = expected(cttc);

  it("has every cttc token, light and dark, with the same value and nothing more, but for the recorded departures", () => {
    expect(Object.fromEntries(ours.light)).toEqual(Object.fromEntries(want.light));
    expect(Object.fromEntries(ours.dark)).toEqual(Object.fromEntries(want.dark));
  });

  it("records each departure against cttc's current value, once, with its reason", () => {
    const seen = new Set<string>();
    for (const d of TOKEN_DEPARTURES) {
      const key = `${d.theme} ${d.token}`;
      expect(seen.has(key), key).toBe(false);
      seen.add(key);
      expect(cttc[d.theme].get(d.token), key).toBe(d.cttc);
      expect(d.ours, key).not.toBe(d.cttc);
      expect(d.reason.length, key).toBeGreaterThan(20);
    }
  });

  it("gives the parity test's cttc side the same departures, each in its theme", () => {
    const css = departuresCss();
    for (const d of TOKEN_DEPARTURES) {
      const block = css.slice(css.indexOf(`@media (prefers-color-scheme: ${d.theme})`));
      expect(block).toMatch(new RegExp(`^\\s*${d.token}: ${d.ours};`, "m"));
    }
    expect(departuresCss([])).not.toContain("@media");
  });

  it("has the tokens the roadmap names", () => {
    const names = [...ours.light.keys()];
    for (const prefix of ["--surface-", "--text-", "--series-", "--radius-", "--shadow-"]) {
      expect(names.some((n) => n.startsWith(prefix))).toBe(true);
    }
    for (const name of [
      "--accent",
      "--critical",
      "--warning",
      "--hl-color",
      "--live-track-color",
    ]) {
      expect(names).toContain(name);
    }
    expect(names.filter((n) => n.startsWith("--series-"))).toHaveLength(8);
    expect(ours.dark.size).toBeGreaterThan(20);
  });

  it("uses cttc's body type", () => {
    // Biome lays the shorthand out on several lines; the value is cttc's.
    const css = readFileSync(TOKENS, "utf8").replace(/\s+/g, " ").replace(/ \/ /g, "/");
    expect(css).toContain('font: 13px/1.45 -apple-system, "Segoe UI", system-ui, sans-serif;');
    expect(css).toContain("-webkit-font-smoothing: antialiased;");
  });

  it("would catch a changed, missing, extra or unrecorded token", () => {
    const changed = tokens(
      readFileSync(TOKENS, "utf8").replace("--critical: #d03b3b", "--critical: #d03b3c"),
    );
    expect(Object.fromEntries(changed.light)).not.toEqual(Object.fromEntries(want.light));
    const extra = tokens(`:root { --extra: 1px; }\n${readFileSync(TOKENS, "utf8")}`);
    expect(Object.fromEntries(extra.light)).not.toEqual(Object.fromEntries(want.light));
    const missing = tokens(readFileSync(TOKENS, "utf8").replace("--warning: #fab219;", ""));
    expect(Object.fromEntries(missing.light)).not.toEqual(Object.fromEntries(want.light));
    // A departure not recorded: tokens.css against cttc's tokens alone.
    const unrecorded = expected(cttc, []);
    expect(Object.fromEntries(ours.light)).not.toEqual(Object.fromEntries(unrecorded.light));
  });

  it.runIf(existsSync(CTTC))("still matches cttc's own file, where cttc is checked out", () => {
    const reference = readFileSync(REFERENCE, "utf8").split("\n").slice(3).join("\n");
    expect(readFileSync(CTTC, "utf8").startsWith(reference)).toBe(true);
  });
});
