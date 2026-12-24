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
