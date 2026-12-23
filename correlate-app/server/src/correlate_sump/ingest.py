"""Record ingestion: Fluent Bit's `tcp` output -> this adapter -> Redis Streams.

Fluent Bit forwards each record unchanged, one JSON object per line. The
adapter validates it (br-RECORD-000001-sJpO9KMY) and appends a valid record to
its stream, one per source and kind (br-RECORD-000002-sJpO9KMY), trimmed to
`SUMP_RECORD_MAXLEN` records (br-RECORD-000004-sJpO9KMY). An invalid record is
logged, counted by reason and dropped; it never stops ingestion.

A message written as several lines is one record (br-RECORD-000005-sJpO9KMY):
Docker stamps each line of one write on its own, microseconds apart, and a
collector makes a record of each. Here, once for every source, a log line of
the same source and output stream stamped within `JOIN_GAP` of the line
before joins that line's record, held up to `JOIN_HOLD_S` for its further
lines; the record keeps its first line's time.

Started from correlator's `server/src/correlator_sump/ingest.py` (decision D6
of `docs/roadmap/correlate-app-rewrite.md`), with REQ-000004-sJpO9KMY's
changes: the event time `ts` is required, `docker_host` is now `source`, and
correlator's extra write of every record to an unbounded flat list is gone.
"""

from __future__ import annotations

import asyncio
import json
import logging
from collections.abc import Awaitable, Mapping
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from typing import Any, Protocol

from opentelemetry import trace

from correlate_sump.otel import SumpMetrics, get_tracer

logger = logging.getLogger(__name__)

#: Record kinds the Sump accepts.
KINDS = ("log", "metric")

#: Fields every record must carry.
REQUIRED_FIELDS = ("kind", "source", "ts")

#: Environment variable capping each record stream, and its default.
MAXLEN_VAR = "SUMP_RECORD_MAXLEN"
DEFAULT_MAXLEN = 100_000

#: A log line stamped less than this after the line before, of the same
#: source and output stream, continues that line's record: Docker stamps the
#: lines of one write microseconds apart (br-RECORD-000005-sJpO9KMY).
JOIN_GAP = timedelta(milliseconds=1)

#: How long the Sump holds a log record for its further lines, in seconds.
JOIN_HOLD_S = 0.2

#: Where the adapter listens for Fluent Bit, inside the Sump's container.
DEFAULT_HOST = "127.0.0.1"
DEFAULT_PORT = 5170


class RedisLike(Protocol):
    """The part of `redis.asyncio.Redis` the adapter uses.

    Parameters are loose (`Any`) so the real client, whose stubs type them
    more broadly, and fakeredis both satisfy it.
    """

    def xadd(self, name: Any, fields: Any, *args: Any, **kwargs: Any) -> Awaitable[Any]: ...

    def xlen(self, name: Any) -> Awaitable[Any]: ...


class StreamReaderLike(Protocol):
    """The part of `asyncio.StreamReader` a connection handler uses."""

    async def readline(self) -> bytes: ...


class StreamWriterLike(Protocol):
    """The part of `asyncio.StreamWriter` a connection handler uses."""

    def close(self) -> Any: ...


def stream_key(source: str, kind: str) -> str:
    """The Redis stream holding the records of one source and kind."""
    return f"sump:records:{source}:{kind}"


def maxlen_from_env(env: Mapping[str, str]) -> int:
    """Read the stream cap from `SUMP_RECORD_MAXLEN`, or the default if unset.

    Raises `ValueError`, naming the variable, if it is set to anything but a
    positive integer, so the Sump refuses to start rather than run uncapped.
    """
    value = env.get(MAXLEN_VAR, "").strip()
    if not value:
        return DEFAULT_MAXLEN
    try:
        maxlen = int(value)
    except ValueError:
        maxlen = 0
    if maxlen <= 0:
        raise ValueError(f"{MAXLEN_VAR} must be a positive integer, got {value!r}")
    return maxlen


def _parse_ts(value: Any) -> datetime | None:
    """An ISO 8601 timestamp with a timezone, or `None` if `value` is not one."""
    if not isinstance(value, str):
        return None
    try:
        parsed = datetime.fromisoformat(value)
    except ValueError:
        return None
    return parsed if parsed.tzinfo is not None else None


def validate_record(raw: bytes) -> tuple[dict[str, Any] | None, str | None]:
    """Parse and check one raw record.

    Returns `(record, None)` if it is valid, or `(None, reason)` naming why it
    must be dropped: `invalid_json`, `not_object`, `missing_field`,
    `bad_kind`, `bad_source` or `bad_ts`.
    """
    try:
        parsed = json.loads(raw)
    except (json.JSONDecodeError, UnicodeDecodeError):
        return None, "invalid_json"
    if not isinstance(parsed, dict):
        return None, "not_object"
    if any(field not in parsed for field in REQUIRED_FIELDS):
        return None, "missing_field"
    if parsed["kind"] not in KINDS:
        return None, "bad_kind"
    if not isinstance(parsed["source"], str) or not parsed["source"]:
        return None, "bad_source"
    if _parse_ts(parsed["ts"]) is None:
        return None, "bad_ts"
    return parsed, None


def _joinable(record: Mapping[str, Any]) -> bool:
    """Whether a valid record may hold further lines: a log record with text."""
    return record["kind"] == "log" and isinstance(record.get("text"), str)


@dataclass
class _Held:
    """A log record held for its further lines (br-RECORD-000005-sJpO9KMY)."""

    record: dict[str, Any]
    #: The record as it came, stored unchanged when no line joined it.
    raw: bytes
    #: Its last line's time, which the next line is measured from.
    last: datetime
    joined: bool = False
    timer: asyncio.TimerHandle | None = field(default=None, repr=False)

    def continued_by(self, record: Mapping[str, Any], ts: datetime) -> bool:
        """Whether `record`, a log line of the same source, continues this one."""
        return (
            _joinable(record)
            and record.get("stream") == self.record.get("stream")
            and timedelta(0) <= ts - self.last < JOIN_GAP
        )


class IngestAdapter:
    """Validates and stores incoming records; one per Sump process.

    With `hold` above 0 (the Sump's `JOIN_HOLD_S`), a log record is held that
    long after its last line for further ones (br-RECORD-000005-sJpO9KMY);
    `flush` stores what is held. With 0, each record is stored as it comes.
    """

    def __init__(
        self,
        redis_client: RedisLike,
        maxlen: int = DEFAULT_MAXLEN,
        metrics: SumpMetrics | None = None,
        hold: float = 0.0,
    ) -> None:
        self.redis = redis_client
        self.maxlen = maxlen
        self.hold = hold
        self._metrics = metrics
        self._tracer = get_tracer()
        #: The held log record of each stream key.
        self._held: dict[str, _Held] = {}
        #: Stores started by a hold's end, kept until done.
        self._flushing: set[asyncio.Task[None]] = set()

    async def ingest(self, raw: bytes, *, extra: Mapping[str, str] | None = None) -> bool:
        """Take one raw record; return whether it was accepted.

        A record that fails validation is logged, counted and dropped; this
        never raises for a bad record. `extra` adds stream fields beside the
        record's `json` (a replicated record's child entry id, FR-000327);
        such a record was joined where it was made and is stored unchanged,
        at once. A log line continuing the held record of its source joins
        it; any other record of that source stores the held one first.
        """
        with self._tracer.start_as_current_span("sump.ingest") as span:
            span.set_attribute("sump.ingest.raw_bytes", len(raw))
            record, reason = validate_record(raw)
            if record is None:
                logger.warning("dropping invalid record (%s): %r", reason, raw[:200])
                span.set_attribute("sump.ingest.dropped", reason or "invalid")
                if self._metrics is not None:
                    self._metrics.records_dropped.add(1, {"reason": reason or "invalid"})
                return False
            key = stream_key(record["source"], record["kind"])
            held = self._held.get(key)
            ts = _parse_ts(record["ts"])
            if self.hold > 0 and extra is None and _joinable(record) and ts is not None:
                if held is not None and held.continued_by(record, ts):
                    held.record["text"] += "\n" + record["text"]
                    held.last = ts
                    held.joined = True
                    self._arm(key, held)
                    span.set_attribute("sump.ingest.joined", True)
                    return True
                # The new record is held before the old one is stored, so a
                # line arriving meanwhile finds it.
                fresh = _Held(record, raw, ts)
                self._held[key] = fresh
                self._arm(key, fresh)
                if held is not None:
                    await self._store_held(key, held)
                return True
            if held is not None:
                del self._held[key]
                await self._store_held(key, held)
            await self._store(key, raw, record["kind"], extra)
            return True

    async def flush(self) -> None:
        """Store every held record now (at shutdown, and in tests)."""
        for key, held in list(self._held.items()):
            if self._held.get(key) is held:
                del self._held[key]
            await self._store_held(key, held)
        if self._flushing:
            await asyncio.gather(*self._flushing, return_exceptions=True)

    def _arm(self, key: str, held: _Held) -> None:
        """(Re)start `held`'s hold: stored `hold` seconds after its last line."""
        if held.timer is not None:
            held.timer.cancel()
        held.timer = asyncio.get_running_loop().call_later(self.hold, self._expire, key, held)

    def _expire(self, key: str, held: _Held) -> None:
        """`held`'s hold is over: store it unless something else did."""
        if self._held.get(key) is not held:
            return
        del self._held[key]
        task = asyncio.ensure_future(self._store_held(key, held))
        self._flushing.add(task)
        task.add_done_callback(self._flushing.discard)

    async def _store_held(self, key: str, held: _Held) -> None:
        """Store a held record: unchanged, or re-encoded once lines joined it."""
        if held.timer is not None:
            held.timer.cancel()
            held.timer = None
        raw = json.dumps(held.record).encode() if held.joined else held.raw
        try:
            await self._store(key, raw, "log", None)
        except Exception:
            logger.exception("could not store a held record of %s", key)
            raise

    async def _store(
        self, key: str, raw: bytes, kind: str, extra: Mapping[str, str] | None
    ) -> None:
        """Append one valid record to its stream, trimmed to `maxlen`; noted on
        the current span (`sump.ingest`, or none when a hold ends)."""
        span = trace.get_current_span()
        # The whole record as one JSON field: nested fields survive, which
        # Redis Streams' flat string fields could not hold. Exact trimming:
        # approximate trimming removes whole internal nodes (about 100
        # entries) and so never trims a small stream, while exact trimming
        # removes at most one old record per new one.
        fields: dict[str, Any] = {"json": raw, **(extra or {})}
        await self.redis.xadd(key, fields, maxlen=self.maxlen, approximate=False)
        span.set_attribute("sump.ingest.stream", key)
        span.set_attribute("sump.ingest.kind", kind)
        if self._metrics is not None:
            self._metrics.records_ingested.add(1, {"kind": kind})
            self._metrics.stream_depth.set(await self.redis.xlen(key), {"stream": key})


async def handle_connection(
    reader: StreamReaderLike, writer: StreamWriterLike, adapter: IngestAdapter
) -> None:
    """Serve one Fluent Bit connection: one record per line, until it closes."""
    try:
        while True:
            line = await reader.readline()
            if not line:
                break
            raw = line.rstrip(b"\r\n")
            if raw:
                await adapter.ingest(raw)
    finally:
        writer.close()


async def run_ingest_server(
    adapter: IngestAdapter, host: str = DEFAULT_HOST, port: int = DEFAULT_PORT
) -> asyncio.Server:
    """Start the TCP server Fluent Bit forwards records to; the caller owns its lifecycle."""
    return await asyncio.start_server(
        lambda r, w: handle_connection(r, w, adapter), host=host, port=port
    )
