/**
 * A file's answers to the views (REQ-000033-sJpO9KMY Requirement 2,
 * br-ANLYS-000001-sJpO9KMY): the same routes and shapes the views ask a
 * Sump for, answered from a file read by `archive.ts`, so the charts, lanes
 * and log panels show it unchanged and nothing of it reaches a Sump.
 *
 * The file is one stream, `file`, following its containers; its host's
 * records are `file/__host__`, as the Sump names a stream's host. cttc's
 * stats rows already hold the memory percentage and the network rate, so the
 * strips' fields map onto them: CPU % onto cpu %, memory used over its limit
 * onto mem %, the network counters' rate onto bytes/s.
 */

import { stripEscapes } from "../escapes.js";
import type { FileData, LogRow, StatsRow } from "./archive.js";

/** The file's stream id. */
export const FILE_STREAM = "file";
/** The host's name within a stream, as the Sump's. */
export const HOST_NAME = "__host__";

/** A request, as the views make it of the Sump bridge. */
export interface FileRequest {
  method?: string;
  path?: string;
  query?: Record<string, string | number | boolean>;
}

/** The bridge's answer shape. */
export type FileAnswer =
  | { ok: true; value: unknown }
  | { ok: false; error: { kind: "http"; message: string; status: number; detail: unknown } };

const refuse = (status: number, message: string): FileAnswer => ({
  ok: false,
  error: { kind: "http", message, status, detail: message },
});

/**
 * Answer `request` from `file`; never throws. `delays`: seconds each
 * container's data is shifted by (a track's delay, REQ-000035-sJpO9KMY): its
 * stats and logs answered as if recorded that much later.
 */
export function answer(
  file: FileData,
  request: FileRequest,
  delays: Record<string, number> = {},
): FileAnswer {
  if (request.method !== "GET") return refuse(405, "a file is only read");
  const raw = request.query ?? {};
  // A delayed track: its window asked that much earlier, its rows told that much later.
  const delayMs =
    typeof raw.source === "string"
      ? (delays[raw.source.slice(FILE_STREAM.length + 1)] ?? 0) * 1000
      : 0;
  const shiftTime = (v: unknown) =>
    typeof v === "string" && Number.isFinite(Date.parse(v))
      ? new Date(Date.parse(v) - delayMs).toISOString()
      : v;
  const q: Record<string, unknown> = delayMs
    ? { ...raw, from: shiftTime(raw.from), to: shiftTime(raw.to), t: shiftTime(raw.t) }
    : raw;
  try {
    switch (request.path) {
      case "/streams":
        return { ok: true, value: { streams: [streamOf(file)] } };
      case "/records/range":
        return { ok: true, value: rangeOf(file, String(q.sources ?? "")) };
      case "/records/buckets":
        return { ok: true, value: { values: buckets(file, q) } };
      case "/records/logs": {
        const page = logPage(file, q);
        if (!delayMs) return { ok: true, value: page };
        const rows = page.rows.map((r) => ({
          ...r,
          ts: new Date(Date.parse(r.ts) + delayMs).toISOString(),
        }));
        return { ok: true, value: { ...page, rows } };
      }
      case "/records/logs/find":
        return { ok: true, value: findRow(file, q) };
      case "/records/logs/at":
        return { ok: true, value: nearestRow(file, q) };
      case "/records/density":
        return { ok: true, value: density(file, q) };
      default:
        return refuse(404, `a file does not answer ${request.path}`);
    }
  } catch (error) {
    return refuse(422, (error as Error).message);
  }
}

/** The file as the views' one stream. */
function streamOf(file: FileData) {
  return {
    id: FILE_STREAM,
    kind: "file",
    label: file.label,
    host: file.hostName,
    paused: false,
    following: file.containers.length,
    followed: { containers: file.containers, services: [] },
  };
}

/** A source's name within the file, or throws. */
function nameOf(source: unknown): string {
  const text = String(source ?? "");
  if (!text.startsWith(`${FILE_STREAM}/`)) throw new Error(`no source ${text} in this file`);
  return text.slice(FILE_STREAM.length + 1);
}

/** `from`, `to` (ISO), checked. */
function rangeQuery(q: Record<string, unknown>): { t0: number; t1: number } {
  const t0 = Date.parse(String(q.from));
  const t1 = Date.parse(String(q.to));
  if (!Number.isFinite(t0) || !Number.isFinite(t1)) throw new Error("from and to are times");
  if (t1 <= t0) throw new Error("to must be after from");
  return { t0, t1 };
}

/** A whole number in `[lo, hi]`, or throws. */
function whole(value: unknown, lo: number, hi: number, what: string): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n < lo || n > hi) throw new Error(`${what} must be ${lo} to ${hi}`);
  return n;
}

/** The earliest and latest record of the sources asked: the file's own range. */
function rangeOf(file: FileData, sources: string): { from: string | null; to: string | null } {
  const names = sources.split(",").filter(Boolean);
  if (names.length === 0) throw new Error("sources are 1 or more");
  for (const n of names) nameOf(n);
  return { from: new Date(file.from).toISOString(), to: new Date(file.to).toISOString() };
}

/** The column of a stats row the strip's fields map onto. */
function columnOf(fields: string, over: unknown): number {
  if (fields.includes("cpu_percent")) return 1;
  if (fields.includes("mem_used_bytes")) return over ? 2 : 3;
  if (fields.includes("net_")) return 4;
  throw new Error(`a file has no field ${fields}`);
}

/** Each bucket's maximum of the strip's column over the view, or null when empty. */
function buckets(file: FileData, q: Record<string, unknown>): (number | null)[] {
  const name = nameOf(q.source);
  const { t0, t1 } = rangeQuery(q);
  const n = whole(q.buckets, 1, 2000, "buckets");
  const column = columnOf(String(q.field ?? ""), q.over);
  const rows: StatsRow[] = name === HOST_NAME ? file.host : (file.stats.get(name) ?? []);
  const values: (number | null)[] = new Array(n).fill(null);
  const span = t1 - t0;
  for (const row of rows) {
    const t = row[0];
    const v = row[column];
    if (t < t0 || t > t1 || v === null || v === undefined) continue;
    const b = Math.min(n - 1, Math.floor(((t - t0) / span) * n));
    const current = values[b];
    if (current === null || current === undefined || v > current) values[b] = v;
  }
  return values;
}

/** A log row with its place in the file's log of its container: its `id`, the same in every read. */
type FileRow = LogRow & { id: number };

/** A container's log rows over the view, in order: ties keep the file's order. */
function rows(file: FileData, q: Record<string, unknown>): FileRow[] {
  const name = nameOf(q.source);
  const { t0, t1 } = rangeQuery(q);
  const order = q.order ?? "newest";
  if (order !== "newest" && order !== "oldest") throw new Error("order is newest or oldest");
  const inRange: FileRow[] = [];
  (file.logs.get(name) ?? []).forEach((r, id) => {
    if (r.ts >= t0 && r.ts <= t1) inRange.push({ ...r, id });
  });
  return order === "newest" ? inRange.reverse() : inRange;
}

/**
 * How a panel counts its rows: a line each, as before, or a record each
 * (`by=record`, REQ-000124-sJpO9KMY), as the Sump answers.
 */
function byOf(q: Record<string, unknown>): "line" | "record" {
  const by = q.by ?? "line";
  if (by !== "line" && by !== "record") throw new Error("by is line or record");
  return by;
}

/** A row's lines without their escape codes, for a search (br-LOGV-000003-sJpO9KMY). */
const searchLines = (r: LogRow) => stripEscapes(r.text).toLowerCase().split("\n");

/** A panel's row: a log row, or a further line of one (`cont`). */
type LineRow = LogRow & { cont?: true };

/**
 * `all` as the Sump's panels get them (br-RECORD-000005-sJpO9KMY): a row per
 * line of each row's text, in reading order whatever the rows' order, the
 * further lines `cont` with their row's time.
 */
function lines(all: FileRow[]): LineRow[] {
  const out: LineRow[] = [];
  for (const r of all) {
    const [first = "", ...rest] = r.text.split("\n");
    out.push({ ts: r.ts, text: first });
    for (const text of rest) out.push({ ts: r.ts, text, cont: true });
  }
  return out;
}

/** A row as the Sump gives it. */
const shown = (r: LineRow) => ({
  ts: new Date(r.ts).toISOString(),
  text: r.text,
  ...(r.cont ? { cont: true } : {}),
});

/** A record as a panel's row by record: all its text, how many `lines`, its `id`. */
const shownWhole = (r: FileRow) => ({
  ts: new Date(r.ts).toISOString(),
  text: r.text,
  lines: r.text.split("\n").length,
  id: String(r.id),
});

function logPage(file: FileData, q: Record<string, unknown>) {
  const records = rows(file, q);
  const by = byOf(q);
  const offset = whole(q.offset ?? 0, 0, Number.MAX_SAFE_INTEGER, "offset");
  const limit = whole(q.limit ?? 200, 1, 1000, "limit");
  if (by === "record") {
    return {
      total: records.length,
      records: records.length,
      offset,
      by,
      rows: records.slice(offset, offset + limit).map(shownWhole),
    };
  }
  const all = lines(records);
  return {
    total: all.length,
    records: records.length,
    offset,
    by,
    rows: all.slice(offset, offset + limit).map(shown),
  };
}

function findRow(file: FileData, q: Record<string, unknown>) {
  const by = byOf(q);
  const all: LogRow[] = by === "record" ? rows(file, q) : lines(rows(file, q));
  const needle = String(q.q ?? "").toLowerCase();
  if (!needle || needle.length > 200) throw new Error("q is 1 to 200 characters");
  const from = Number(q.from_index ?? -1);
  const next = (q.direction ?? "next") === "next";
  if (!next && q.direction !== "previous") throw new Error("direction is next or previous");
  /** Row `i`'s match: its index, and in records the line that matched. */
  const match = (i: number) => {
    const row = all[i];
    const line = row ? searchLines(row).findIndex((l) => l.includes(needle)) : -1;
    if (line < 0) return null;
    return by === "record"
      ? { index: i, total: all.length, line }
      : { index: i, total: all.length };
  };
  if (next) {
    for (let i = Math.max(-1, from) + 1; i < all.length; i++) {
      const found = match(i);
      if (found) return found;
    }
  } else {
    for (let i = Math.min(from, all.length) - 1; i >= 0; i--) {
      const found = match(i);
      if (found) return found;
    }
  }
  return { index: null, total: all.length };
}

function nearestRow(file: FileData, q: Record<string, unknown>) {
  // A row's lines share its time: the earlier index is its first line.
  const all: LogRow[] = byOf(q) === "record" ? rows(file, q) : lines(rows(file, q));
  const t = Date.parse(String(q.t));
  if (!Number.isFinite(t)) throw new Error("t is a time");
  let best: number | null = null;
  let gap = 0;
  all.forEach((r, i) => {
    const g = Math.abs(r.ts - t);
    if (best === null || g < gap) {
      best = i;
      gap = g;
    }
  });
  return { index: best, total: all.length };
}

function density(file: FileData, q: Record<string, unknown>) {
  const all = rows(file, { ...q, order: "oldest" });
  const { t0, t1 } = rangeQuery(q);
  const n = whole(q.buckets ?? 500, 1, 2000, "buckets");
  const counts = new Array<number>(n).fill(0);
  for (const r of all) {
    const b = Math.min(n - 1, Math.floor(((r.ts - t0) / (t1 - t0)) * n));
    counts[b] = (counts[b] ?? 0) + 1;
  }
  return { buckets: n, counts, total: all.length };
}
