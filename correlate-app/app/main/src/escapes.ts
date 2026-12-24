/**
 * Escape codes in log text (br-LOGV-000003-sJpO9KMY, REQ-000124-sJpO9KMY):
 * never shown raw. A search reads the text without them, and Export .log
 * writes it without them; the records themselves keep them. The same codes
 * as the Sump's `strip_escapes` (`server/src/correlate_sump/logs.py`) and the
 * panels' `renderer/src/logs/ansi.ts`.
 */

/**
 * An escape code: CSI (colours, cursor moves, erase), OSC (titles, links,
 * ended by BEL or ST), one with intermediate bytes (character sets), or a
 * two-character one; and a lone escape.
 */
const ESCAPE =
  // biome-ignore lint/suspicious/noControlCharactersInRegex: escape codes are what it finds.
  /\x1b\[[0-?]*[ -/]*[@-~]|\x9b[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)?|\x1b[ -/]+[0-~]|\x1b[@-Z\\-_]|\x1b/g;

/** `text` without its escape codes. */
export function stripEscapes(text: string): string {
  return text.replace(ESCAPE, "");
}
