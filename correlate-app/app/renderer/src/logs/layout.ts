/**
 * A log panel's rows when records are collapsed (br-LOGV-000002-sJpO9KMY,
 * REQ-000124-sJpO9KMY FR-000382-sJpO9KMY). The Sump pages records
 * (`by=record`); every record is one slot, its first line, and an open record
 * takes one more slot per further line. A panel's fixed-height slots map to
 * a record and a line of it, and back, from the open records alone: opening
 * or closing one fetches nothing.
 */

/** An open record: its index among the records, and how many further lines it shows. */
export interface Opened {
  index: number;
  extra: number;
}

/** Open records sorted by index, without duplicates (the first kept). */
export function sortOpened(opened: Iterable<Opened>): Opened[] {
  const seen = new Set<number>();
  const out: Opened[] = [];
  for (const o of opened) {
    if (o.extra <= 0 || seen.has(o.index)) continue;
    seen.add(o.index);
    out.push(o);
  }
  return out.sort((a, b) => a.index - b.index);
}

/** How many slots `records` records take, `opened` (sorted) open. */
export function slotCount(records: number, opened: readonly Opened[]): number {
  let n = records;
  for (const o of opened) if (o.index < records) n += o.extra;
  return n;
}

/** The slot of line `line` of record `index`, `opened` (sorted) open. */
export function slotOf(index: number, opened: readonly Opened[], line = 0): number {
  let shift = 0;
  for (const o of opened) {
    if (o.index >= index) break;
    shift += o.extra;
  }
  return index + shift + line;
}

/** The record and its line in slot `slot`, `opened` (sorted) open. */
export function recordAt(slot: number, opened: readonly Opened[]): { index: number; line: number } {
  let shift = 0;
  for (const o of opened) {
    const start = o.index + shift;
    if (slot < start) break;
    if (slot <= start + o.extra) return { index: o.index, line: slot - start };
    shift += o.extra;
  }
  return { index: slot - shift, line: 0 };
}

/**
 * Under Open All Records (FR-000385-sJpO9KMY) the Sump pages lines
 * (`by=line`): every line is a slot, except the further lines of a record
 * closed by hand, which `hidden` lists as its first line's row and how many
 * lines follow it (sorted, as `sortOpened` sorts).
 */
export function lineSlotCount(lines: number, hidden: readonly Opened[]): number {
  let n = lines;
  for (const h of hidden) if (h.index < lines) n -= Math.min(h.extra, lines - h.index - 1);
  return n;
}

/** The slot of line row `index`, `hidden` closed: a hidden line is in its record's first line's slot. */
export function lineSlotOf(index: number, hidden: readonly Opened[]): number {
  let shift = 0;
  for (const h of hidden) {
    if (h.index >= index) break;
    if (index <= h.index + h.extra) return h.index - shift;
    shift += h.extra;
  }
  return index - shift;
}

/** The line row in slot `slot`, `hidden` closed. */
export function lineAt(slot: number, hidden: readonly Opened[]): number {
  let shift = 0;
  for (const h of hidden) {
    if (slot <= h.index - shift) break;
    shift += h.extra;
  }
  return slot + shift;
}
