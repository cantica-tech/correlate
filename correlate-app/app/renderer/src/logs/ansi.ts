/**
 * ANSI escape codes in a log line (br-LOGV-000003-sJpO9KMY,
 * REQ-000124-sJpO9KMY FR-000383-sJpO9KMY): never shown raw. SGR colours and
 * styles are rendered, every other code (cursor moves, erase, OSC titles,
 * character sets) is dropped. Colours are the theme's: the eight standard
 * colours (and their bright forms) each map onto a theme colour, readable in
 * light and dark; a 256-colour or true colour is drawn as the nearest of the
 * eight. Everything is a class (`ansi-fg-N`, `ansi-bg-N`, `ansi-bold` ...):
 * the page's CSP forbids style attributes, and no code reaches the page as
 * markup.
 *
 * The codes are those of the Sump's `strip_escapes`
 * (`server/src/correlate_sump/logs.py`) and `main/src/escapes.ts`.
 */

/**
 * An escape code: CSI (colours, cursor moves, erase), OSC (titles, links,
 * ended by BEL or ST), one with intermediate bytes (character sets), or a
 * two-character one; and a lone escape.
 */
const ESCAPE =
  // biome-ignore lint/suspicious/noControlCharactersInRegex: escape codes are what it finds.
  /\x1b\[[0-?]*[ -/]*[@-~]|\x9b[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)?|\x1b[ -/]+[0-~]|\x1b[@-Z\\-_]|\x1b/g;

/** An SGR code: a CSI with only numbers, `;` or `:`, ending in `m`. */
// biome-ignore lint/suspicious/noControlCharactersInRegex: escape codes are what it reads.
const SGR = /^(?:\x1b\[|\x9b)([0-9;:]*)m$/;

/** `text` without its escape codes: what is searched, copied and exported. */
export function stripEscapes(text: string): string {
  return text.replace(ESCAPE, "");
}

/** Whether `text` holds any escape code. */
export function hasEscapes(text: string): boolean {
  return text.includes("\x1b") || text.includes("\x9b");
}

/** A piece of a line in one style: its text and its classes (none for plain text). */
export interface AnsiSpan {
  text: string;
  classes: string[];
}

/** The style the codes so far set. */
interface Style {
  fg: number | null;
  bg: number | null;
  bold: boolean;
  dim: boolean;
  italic: boolean;
  underline: boolean;
  inverse: boolean;
  strike: boolean;
}

const PLAIN: Style = {
  fg: null,
  bg: null,
  bold: false,
  dim: false,
  italic: false,
  underline: false,
  inverse: false,
  strike: false,
};

/** The eight standard colours as xterm draws them, to find the nearest. */
const BASIC_RGB: readonly (readonly [number, number, number])[] = [
  [0, 0, 0],
  [205, 0, 0],
  [0, 205, 0],
  [205, 205, 0],
  [0, 0, 238],
  [205, 0, 205],
  [0, 205, 205],
  [229, 229, 229],
];

/** The standard colour (0 to 7) nearest an RGB colour. */
export function nearestBasic(r: number, g: number, b: number): number {
  let best = 0;
  let gap = Number.POSITIVE_INFINITY;
  BASIC_RGB.forEach(([br, bg, bb], i) => {
    const d = (r - br) ** 2 + (g - bg) ** 2 + (b - bb) ** 2;
    if (d < gap) {
      best = i;
      gap = d;
    }
  });
  return best;
}

/** The standard colour (0 to 7) a 256-colour index is drawn as. */
export function basicOf256(n: number): number {
  if (n < 8) return n;
  if (n < 16) return n - 8;
  if (n < 232) {
    const level = [0, 95, 135, 175, 215, 255];
    const c = n - 16;
    return nearestBasic(
      level[Math.floor(c / 36)] ?? 0,
      level[Math.floor(c / 6) % 6] ?? 0,
      level[c % 6] ?? 0,
    );
  }
  const v = 8 + 10 * (n - 232);
  return nearestBasic(v, v, v);
}

/**
 * The colour an extended code (`38;5;n` or `38;2;r;g;b`) gives, starting at
 * `params[i]` (the 5 or 2), and how many numbers it took; null when malformed.
 */
function extended(params: number[], i: number): { colour: number; used: number } | null {
  const kind = params[i];
  if (kind === 5) {
    const n = params[i + 1];
    if (n === undefined || n < 0 || n > 255) return null;
    return { colour: basicOf256(n), used: 2 };
  }
  if (kind === 2) {
    const [r, g, b] = [params[i + 1], params[i + 2], params[i + 3]];
    if (r === undefined || g === undefined || b === undefined) return null;
    return { colour: nearestBasic(r, g, b), used: 4 };
  }
  return null;
}

/** `style` after an SGR code's numbers. */
function apply(style: Style, params: number[]): Style {
  const next = { ...style };
  if (params.length === 0) return { ...PLAIN };
  for (let i = 0; i < params.length; i++) {
    const p = params[i] ?? 0;
    if (p === 0) Object.assign(next, PLAIN);
    else if (p === 1) next.bold = true;
    else if (p === 2) next.dim = true;
    else if (p === 3) next.italic = true;
    else if (p === 4) next.underline = true;
    else if (p === 7) next.inverse = true;
    else if (p === 9) next.strike = true;
    else if (p === 21 || p === 22) {
      next.bold = false;
      next.dim = false;
    } else if (p === 23) next.italic = false;
    else if (p === 24) next.underline = false;
    else if (p === 27) next.inverse = false;
    else if (p === 29) next.strike = false;
    else if (p >= 30 && p <= 37) next.fg = p - 30;
    else if (p === 39) next.fg = null;
    else if (p >= 40 && p <= 47) next.bg = p - 40;
    else if (p === 49) next.bg = null;
    else if (p >= 90 && p <= 97) next.fg = p - 90;
    else if (p >= 100 && p <= 107) next.bg = p - 100;
    else if (p === 38 || p === 48) {
      const got = extended(params, i + 1);
      if (!got) break;
      if (p === 38) next.fg = got.colour;
      else next.bg = got.colour;
      i += got.used;
    }
  }
  return next;
}

/** A style's classes. */
function classesOf(style: Style): string[] {
  const out: string[] = [];
  if (style.fg !== null) out.push(`ansi-fg-${style.fg}`);
  if (style.bg !== null) out.push(`ansi-bg-${style.bg}`);
  if (style.bold) out.push("ansi-bold");
  if (style.dim) out.push("ansi-dim");
  if (style.italic) out.push("ansi-italic");
  if (style.underline) out.push("ansi-underline");
  if (style.inverse) out.push("ansi-inverse");
  if (style.strike) out.push("ansi-strike");
  return out;
}

/**
 * `text` as styled spans: SGR codes start and end styles (a reset ends
 * them), every other code is dropped, and no span is empty. Plain text is one
 * span without classes.
 */
export function ansiSpans(text: string): AnsiSpan[] {
  const spans: AnsiSpan[] = [];
  let style: Style = PLAIN;
  let at = 0;
  const push = (piece: string) => {
    if (!piece) return;
    const classes = classesOf(style);
    const last = spans[spans.length - 1];
    if (last && last.classes.join(" ") === classes.join(" ")) last.text += piece;
    else spans.push({ text: piece, classes });
  };
  for (const m of text.matchAll(ESCAPE)) {
    push(text.slice(at, m.index));
    at = (m.index ?? 0) + m[0].length;
    const sgr = SGR.exec(m[0]);
    if (sgr) {
      const raw = sgr[1] ?? "";
      const params = raw === "" ? [] : raw.split(/[;:]/).map((n) => (n === "" ? 0 : Number(n)));
      style = apply(style, params);
    }
  }
  push(text.slice(at));
  return spans;
}
