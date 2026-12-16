/**
 * The recorded departures of the design tokens from cttc's
 * (br-STYLE-000001-sJpO9KMY): `tokens.css` is cttc's tokens value for value
 * (`cttc-tokens.reference.css`) except for the entries here, each with its
 * reason. The token test holds `tokens.css` to the reference with these
 * applied, and fails on an entry whose `cttc` value is no longer cttc's; the
 * visual parity test draws cttc's side with them too (`departuresCss`), so it
 * compares cttc's shapes, not the colours recorded here as different.
 */

/** One token whose value is not cttc's, and why. */
export interface TokenDeparture {
  /** The theme block it is in: the light `:root` or the dark one. */
  theme: "light" | "dark";
  /** The custom property, e.g. `--muted`. */
  token: string;
  /** cttc's value, as in the reference. */
  cttc: string;
  /** The app's value, as in `tokens.css`. */
  ours: string;
  /** Why it departs from cttc. */
  reason: string;
}

/** Why the light theme's text tokens are darker than cttc's. */
const CONTRAST =
  "accessibility: WCAG 2.1 AA contrast (1.4.3, 4.5:1 for text) on --surface-1, -2 and -3 (RM-000094-sJpO9KMY)";

/** Every token departure from cttc. */
export const TOKEN_DEPARTURES: readonly TokenDeparture[] = [
  {
    theme: "light",
    token: "--muted",
    cttc: "#898781",
    ours: "#64635e",
    reason: `${CONTRAST}: cttc's reaches only 2.9 to 3.5:1; ours 4.81 to 5.86:1, and 4.55:1 on a log row's live-tracking tint`,
  },
  {
    theme: "light",
    token: "--accent",
    cttc: "#2a78d6",
    ours: "#1f66bd",
    reason: `${CONTRAST}: cttc's reaches only 3.5 to 4.3:1, and white on it 4.4:1; ours 4.55 to 5.54:1, white on it 5.69:1`,
  },
];

/**
 * The departures as a stylesheet to load after cttc's own, so cttc's page in
 * the parity test draws with the app's values (each theme in its own block).
 */
export function departuresCss(departures: readonly TokenDeparture[] = TOKEN_DEPARTURES): string {
  const block = (theme: "light" | "dark") => {
    const lines = departures
      .filter((d) => d.theme === theme)
      .map((d) => `    ${d.token}: ${d.ours}; /* cttc: ${d.cttc}; ${d.reason} */`);
    if (lines.length === 0) return "";
    return `@media (prefers-color-scheme: ${theme}) {\n  :root {\n${lines.join("\n")}\n  }\n}\n`;
  };
  return `/* Generated from renderer/src/theme/departures.ts: the tokens recorded as departing from cttc's. */\n${block("light")}${block("dark")}`;
}
