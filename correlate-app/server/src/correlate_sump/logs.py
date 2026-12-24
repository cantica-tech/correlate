"""A source's log rows for the log panels and lanes (REQ-000029-sJpO9KMY
Requirement 1): by index over a time range, newest or oldest first, with
their total, so a virtual list knows its height and fetches only the pages in
view (cttc's panels paged by number); the next or previous row matching a
search; the row nearest a time, for the cursor (REQ-000030-sJpO9KMY); and
the rows' count per time bucket, for the event-density lanes.

A record written as several lines (br-RECORD-000005-sJpO9KMY) is a row per
line for the panels: its first line with its fields, then each further line
with its time and `cont: true`, so a panel's fixed rows, pages, search and
cursor count lines, and the panel leaves a `cont` row's time out. The lanes
count records.

Asked `by="record"` (REQ-000124-sJpO9KMY, br-LOGV-000002-sJpO9KMY), the
pages, the search and the nearest row count records instead: a row is a whole
record, its text all its lines, with `lines` (how many) and `id` (its stream
entry, the same in every read), so a panel shows a record as its first line
and opens it in place without fetching again; a match also says which `line`
of its record matched. A Sump without this mode answers lines, and the panel
shows them as before.

A search reads the text without its escape codes (br-LOGV-000003-sJpO9KMY):
a colour code in the middle of a word does not hide the word.
"""

from __future__ import annotations

import json
import re
from datetime import datetime
from typing import Any

from correlate_sump.ingest import stream_key
from correlate_sump.records import QueryError, RedisLike

#: At most this many rows in one page.
MAX_PAGE = 1000
#: At most this many density buckets.
MAX_BUCKETS = 2000
#: A search is at most this long.
MAX_QUERY = 200
#: How a panel counts its rows: a line each (the default) or a record each.
BY = ("line", "record")

#: An escape code: CSI (colours, cursor moves, erase), OSC (titles, links,
#: ended by BEL or ST), one with intermediate bytes (character sets), or a
#: two-character one; and a lone escape.
_ESCAPE = re.compile(
    r"\x1b\[[0-?]*[ -/]*[@-~]|\x9b[0-?]*[ -/]*[@-~]"
    r"|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)?|\x1b[ -/]+[0-~]|\x1b[@-Z\\-_]|\x1b"
)


def strip_escapes(text: str) -> str:
    """`text` without its escape codes (br-LOGV-000003-sJpO9KMY)."""
    return _ESCAPE.sub("", text)


def _check_range(start: datetime, end: datetime) -> None:
    if start.tzinfo is None or end.tzinfo is None:
        raise QueryError("from and to need a timezone")
    if end <= start:
        raise QueryError("to must be after from")


def _check_order(order: str) -> None:
    if order not in ("newest", "oldest"):
        raise QueryError("order is newest or oldest")


def _check_by(by: str) -> None:
    if by not in BY:
        raise QueryError("by is line or record")


async def _rows(
    redis_client: RedisLike, source: str, start: datetime, end: datetime, order: str
) -> list[dict[str, Any]]:
    """Every log row of `source` in `[start, end]`, in `order`; ties by arrival."""
    entries = await redis_client.xrange(stream_key(source, "log"), min="-", max="+") or []
    rows: list[tuple[datetime, int, dict[str, Any]]] = []
    for n, (entry, raw) in enumerate(entries):
        if not raw:
            continue
        data = raw.get(b"json", raw.get("json"))
        record = json.loads(data.decode() if isinstance(data, bytes) else data)
        ts = datetime.fromisoformat(record["ts"])
        if start <= ts <= end:
            record["id"] = entry.decode() if isinstance(entry, bytes) else str(entry)
            rows.append((ts, n, record))
    rows.sort(key=lambda r: (r[0], r[1]), reverse=order == "newest")
    return [r[2] for r in rows]


def _lines(records: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """`records` as a panel's rows: one per line of each record's text, in
    reading order whatever the records' order; the further lines `cont`.
    A record of several lines keeps, on its first line, its `id` and
    `lines`, how many it has: a panel showing every record open
    (FR-000385-sJpO9KMY) closes one by its mark."""
    rows: list[dict[str, Any]] = []
    for whole in records:
        record = {k: v for k, v in whole.items() if k != "id"}
        text = record.get("text")
        if not isinstance(text, str) or "\n" not in text:
            rows.append(record)
            continue
        first, *rest = text.split("\n")
        mark = {"id": whole["id"]} if "id" in whole else {}
        rows.append({**record, **mark, "text": first, "lines": len(rest) + 1})
        rows.extend({"ts": record["ts"], "text": line, "cont": True} for line in rest)
    return rows


def _whole(records: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """`records` as a panel's rows by record: each with `lines`, how many
    lines its text has, and its `id`."""
    rows: list[dict[str, Any]] = []
    for record in records:
        text = record.get("text")
        lines = text.count("\n") + 1 if isinstance(text, str) else 1
        rows.append({**record, "lines": lines})
    return rows


def _line_texts(row: dict[str, Any]) -> list[str]:
    """A row's lines, without their escape codes, for a search."""
    return strip_escapes(str(row.get("text", ""))).split("\n")


async def log_page(
    redis_client: RedisLike,
    source: str,
    *,
    start: datetime,
    end: datetime,
    offset: int,
    limit: int,
    order: str = "newest",
    by: str = "line",
) -> dict[str, Any]:
    """The rows (lines, or records `by="record"`) at `[offset, offset +
    limit)` of `source`'s log in `order`, their total, and how many records
    they are (`records`: a record of several lines is one entry,
    br-RECORD-000005-sJpO9KMY)."""
    _check_range(start, end)
    _check_order(order)
    _check_by(by)
    if offset < 0:
        raise QueryError("offset is 0 or more")
    if not 1 <= limit <= MAX_PAGE:
        raise QueryError(f"limit must be between 1 and {MAX_PAGE}, got {limit}")
    records = await _rows(redis_client, source, start, end, order)
    rows = _whole(records) if by == "record" else _lines(records)
    return {
        "total": len(rows),
        "records": len(records),
        "offset": offset,
        "by": by,
        "rows": rows[offset : offset + limit],
    }


async def find_row(
    redis_client: RedisLike,
    source: str,
    *,
    start: datetime,
    end: datetime,
    q: str,
    from_index: int,
    direction: str = "next",
    order: str = "newest",
    by: str = "line",
) -> dict[str, Any]:
    """The index of the next (or previous) row after (before) `from_index`
    whose text, without its escape codes, contains `q`, case-insensitively;
    `None` when there is none. `by="record"`, rows are records and `line`
    says which of its lines matched first."""
    _check_range(start, end)
    _check_order(order)
    _check_by(by)
    if direction not in ("next", "previous"):
        raise QueryError("direction is next or previous")
    if not q or len(q) > MAX_QUERY:
        raise QueryError(f"q is 1 to {MAX_QUERY} characters")
    needle = q.lower()
    records = await _rows(redis_client, source, start, end, order)
    rows = records if by == "record" else _lines(records)
    indexes = (
        range(from_index + 1, len(rows))
        if direction == "next"
        else range(min(from_index, len(rows)) - 1, -1, -1)
    )
    for i in indexes:
        for n, line in enumerate(_line_texts(rows[i])):
            if needle in line.lower():
                found: dict[str, Any] = {"index": i, "total": len(rows)}
                return {**found, "line": n} if by == "record" else found
    return {"index": None, "total": len(rows)}


async def nearest_row(
    redis_client: RedisLike,
    source: str,
    *,
    start: datetime,
    end: datetime,
    t: datetime,
    order: str = "newest",
    by: str = "line",
) -> dict[str, Any]:
    """The index of the row whose time is nearest `t` in `order`, the earlier
    index on a tie; `None` when there are no rows (REQ-000030-sJpO9KMY), for
    a panel following the cursor, as cttc's `index_at`."""
    _check_range(start, end)
    _check_order(order)
    _check_by(by)
    if t.tzinfo is None:
        raise QueryError("t needs a timezone")
    # A record's lines share its time: the earlier index is its first line.
    records = await _rows(redis_client, source, start, end, order)
    rows = records if by == "record" else _lines(records)
    best: int | None = None
    best_gap = 0.0
    for i, row in enumerate(rows):
        gap = abs((datetime.fromisoformat(row["ts"]) - t).total_seconds())
        if best is None or gap < best_gap:
            best, best_gap = i, gap
    return {"index": best, "total": len(rows)}


async def log_density(
    redis_client: RedisLike, source: str, *, start: datetime, end: datetime, buckets: int
) -> dict[str, Any]:
    """How many log records of `source` fall in each of `buckets` over
    `[start, end]` (a record of several lines counts once)."""
    _check_range(start, end)
    if not 1 <= buckets <= MAX_BUCKETS:
        raise QueryError(f"buckets must be between 1 and {MAX_BUCKETS}, got {buckets}")
    rows = await _rows(redis_client, source, start, end, "oldest")
    span = (end - start).total_seconds()
    counts = [0] * buckets
    for row in rows:
        t = datetime.fromisoformat(row["ts"])
        counts[min(buckets - 1, int((t - start).total_seconds() / span * buckets))] += 1
    return {"buckets": buckets, "counts": counts, "total": len(rows)}
