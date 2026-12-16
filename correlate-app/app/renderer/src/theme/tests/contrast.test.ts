import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// RM-000094-sJpO9KMY: the light theme's --muted and --accent are text colors,
// so they reach WCAG 2.1 AA's 4.5:1 (1.4.3) on every surface, and white text
// reaches it on --accent (primary buttons, active menu items).

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TOKENS = path.join(HERE, "../tokens.css");

/** The light `:root` block's custom properties (before the dark theme's). */
function lightTokens(css: string): Map<string, string> {
  const code = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const light = code.slice(0, code.indexOf("@media (prefers-color-scheme: dark)"));
  return new Map(
    [...light.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)].map((m) => [
      m[1] as string,
      (m[2] as string).trim(),
    ]),
  );
}

/** WCAG 2.1 relative luminance of a `#rrggbb` color. */
function luminance(hex: string): number {
  const match = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!match) throw new Error(`not a #rrggbb color: ${hex}`);
  const n = Number.parseInt(match[1] as string, 16);
  const [r, g, b] = [n >> 16, (n >> 8) & 255, n & 255].map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG 2.1 contrast ratio of two colors. */
function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

describe("TEST-000316-sJpO9KMY: the light theme's text tokens reach 4.5:1", () => {
  const light = lightTokens(readFileSync(TOKENS, "utf8"));
  const value = (name: string) => {
    const v = light.get(name);
    if (!v) throw new Error(`no ${name} in tokens.css`);
    return v;
  };
  const surfaces = ["--surface-1", "--surface-2", "--surface-3"];

  it.each(["--muted", "--accent"])("%s on --surface-1, -2 and -3", (token) => {
    for (const surface of surfaces) {
      expect(
        contrast(value(token), value(surface)),
        `${token} on ${surface}`,
      ).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("white on --accent", () => {
    expect(contrast("#ffffff", value("--accent"))).toBeGreaterThanOrEqual(4.5);
  });

  it("measures as WCAG does: cttc's own values fall short", () => {
    expect(contrast("#000000", "#ffffff")).toBeCloseTo(21, 5);
    expect(contrast("#898781", "#e7e6e0")).toBeLessThan(4.5);
    expect(contrast("#2a78d6", "#e7e6e0")).toBeLessThan(4.5);
  });
});
