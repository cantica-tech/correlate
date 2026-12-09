/**
 * Project and metric-folder names (br-PROJ-000001-sJpO9KMY, ADR-000001): a
 * name is stored NFC-normalized and is unique among its siblings ignoring
 * case, on every platform alike, so a store moved between Windows, macOS and
 * Linux keeps working. It must also be a safe folder name everywhere, since a
 * project's name is its folder under `metrics/`. Creation, import and rename
 * all check through here, and a refused name says why.
 */

/** The longest name, in characters. */
export const NAME_MAX = 100;
/** Characters a name never holds: Windows refuses them in file names, `/` and `\` everywhere. */
const FORBIDDEN = /[/\\:*?"<>|]/;
/** Control characters (C0, DEL, C1). */
// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what it finds.
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;
/** Windows device names, refused with or without an extension. */
const DEVICE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;
/** The name the roadmap reserves, in any case. */
export const RESERVED = "default";

/** A name's comparison key: NFC, then case-folded (upper then lower folds `ß` as `SS`). */
export function nameKey(name: string): string {
  return name.normalize("NFC").toUpperCase().toLowerCase().normalize("NFC");
}

/** The outcome of checking a name. */
export type NameCheck = { ok: true; name: string } | { ok: false; reason: string };

/**
 * Check `raw` as a new name beside `siblings` (the names it must differ
 * from, ignoring case); `what` names it in the reason ("project", "folder").
 */
export function checkName(raw: string, siblings: Iterable<string>, what = "project"): NameCheck {
  if (typeof raw !== "string") return { ok: false, reason: `A ${what} name is text.` };
  const name = raw.normalize("NFC");
  if (name.length === 0) return { ok: false, reason: `A ${what} needs a name.` };
  if ([...name].length > NAME_MAX)
    return { ok: false, reason: `A ${what} name has at most ${NAME_MAX} characters.` };
  if (CONTROL.test(name)) return { ok: false, reason: `A ${what} name has no control characters.` };
  if (FORBIDDEN.test(name))
    return { ok: false, reason: `A ${what} name has none of / \\ : * ? " < > |.` };
  if (/^[\s.]|[\s.]$/u.test(name))
    return { ok: false, reason: `A ${what} name does not start or end with a space or a dot.` };
  if (DEVICE.test(name)) return { ok: false, reason: `${name} is a name Windows reserves.` };
  if (nameKey(name) === RESERVED) return { ok: false, reason: `${name} is reserved.` };
  const key = nameKey(name);
  for (const sibling of siblings) {
    if (nameKey(sibling) === key)
      return { ok: false, reason: `A ${what} named ${sibling} already exists.` };
  }
  return { ok: true, name };
}

/**
 * A name close to `wanted` that `checkName` accepts beside `siblings`: made
 * safe (forbidden and control characters become `_`, spaces and dots
 * trimmed, shortened), then `" (2)"`, `" (3)"`... until free. For names the
 * app chooses (migration, a deleted project's orphan folder), never for one
 * the user types, which is refused instead.
 */
export function freeName(wanted: string, siblings: Iterable<string>, fallback = "Project"): string {
  const taken = [...siblings];
  let base = wanted
    .normalize("NFC")
    .replace(new RegExp(CONTROL.source, "gu"), "_")
    .replace(new RegExp(FORBIDDEN.source, "g"), "_")
    .replace(/^[\s.]+|[\s.]+$/gu, "");
  if (base.length === 0 || DEVICE.test(base) || nameKey(base) === RESERVED)
    base = base ? `${base} project` : fallback;
  base =
    [...base]
      .slice(0, NAME_MAX - 8)
      .join("")
      .replace(/[\s.]+$/u, "") || fallback;
  for (let n = 1; ; n++) {
    const candidate = n === 1 ? base : `${base} (${n})`;
    if (checkName(candidate, taken).ok) return candidate;
  }
}
