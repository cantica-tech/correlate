"""Ingestion (REQ-000004-sJpO9KMY Requirement 1): br-RECORD-000001-sJpO9KMY
(validation), br-RECORD-000002-sJpO9KMY (one stream per source and kind) and
br-RECORD-000004-sJpO9KMY (bounded streams) and br-RECORD-000005-sJpO9KMY
(a message written as several lines is one record)."""

import asyncio
import json
from datetime import UTC, datetime, timedelta

import fakeredis.aioredis
import pytest

from correlate_sump.ingest import (
    DEFAULT_MAXLEN,
    JOIN_HOLD_S,
    JOIN_MAX_LINES,
    JOIN_SPAN,
    IngestAdapter,
    handle_connection,
    maxlen_from_env,
    run_ingest_server,
    stream_key,
    validate_record,
)
from correlate_sump.otel import SumpMetrics


def record(**overrides) -> bytes:
    """A valid record, with any field replaced or removed (value None)."""
    fields = {"kind": "log", "source": "h1", "ts": "2026-11-21T10:00:00+00:00", "line": "hi"}
    fields.update(overrides)
    return json.dumps({k: v for k, v in fields.items() if v is not None}).encode()


@pytest.fixture
def redis_client():
    return fakeredis.aioredis.FakeRedis()


class _Reader:
    def __init__(self, lines: list[bytes]) -> None:
        self._lines = list(lines)

    async def readline(self) -> bytes:
        return self._lines.pop(0) if self._lines else b""


class _Writer:
    closed = False

    def close(self) -> None:
        self.closed = True


# --- br-RECORD-000001: validation ---------------------------------------------


def test_valid_record_passes() -> None:
    parsed, reason = validate_record(record())
    assert reason is None
    assert parsed is not None and parsed["source"] == "h1"


@pytest.mark.parametrize(
    ("raw", "reason"),
    [
        (b"not json", "invalid_json"),
        (b"\xff\xfe", "invalid_json"),
        (b"[1, 2]", "not_object"),
        (record(kind=None), "missing_field"),
        (record(source=None), "missing_field"),
        (record(ts=None), "missing_field"),
        (record(kind="container"), "bad_kind"),
        (record(source=""), "bad_source"),
        (record(source=7), "bad_source"),
        (record(ts="yesterday"), "bad_ts"),
        (record(ts="2026-11-21T10:00:00"), "bad_ts"),
    ],
)
def test_invalid_records_are_dropped_with_a_reason(raw: bytes, reason: str) -> None:
    assert validate_record(raw) == (None, reason)


async def test_dropped_record_is_counted_and_not_stored(redis_client, otel, metric_points) -> None:
    _, reader = otel
    adapter = IngestAdapter(redis_client, metrics=SumpMetrics())
    assert await adapter.ingest(record(ts="nope")) is False
    assert await redis_client.keys("sump:records:*") == []
    points = metric_points(reader, "sump.records.dropped")
    assert any(p.attributes == {"reason": "bad_ts"} and p.value >= 1 for p in points)


async def test_bad_record_does_not_stop_the_connection(redis_client) -> None:
    adapter = IngestAdapter(redis_client)
    lines = [record(line="a") + b"\n", b"garbage\n", record(line="b") + b"\n"]
    writer = _Writer()
    await handle_connection(_Reader(lines), writer, adapter)
    assert await redis_client.xlen(stream_key("h1", "log")) == 2
    assert writer.closed


# --- br-RECORD-000002: one stream per source and kind ------------------------------


async def test_records_go_to_their_source_and_kind_stream(redis_client) -> None:
    adapter = IngestAdapter(redis_client)
    await adapter.ingest(record(source="h1", kind="log"))
    await adapter.ingest(record(source="h1", kind="metric", cpu=0.5))
    await adapter.ingest(record(source="h2", kind="log"))
    assert await redis_client.xlen(stream_key("h1", "log")) == 1
    assert await redis_client.xlen(stream_key("h1", "metric")) == 1
    assert await redis_client.xlen(stream_key("h2", "log")) == 1


async def test_record_is_stored_unchanged_with_its_event_time(redis_client) -> None:
    adapter = IngestAdapter(redis_client)
    raw = record(ts="2020-01-01T00:00:00+00:00", nested={"a": [1, 2]})
    await adapter.ingest(raw)
    entries = await redis_client.xrange(stream_key("h1", "log"))
    assert entries[0][1][b"json"] == raw


async def test_ingest_is_traced_and_counted(redis_client, otel, metric_points) -> None:
    exporter, reader = otel
    adapter = IngestAdapter(redis_client, metrics=SumpMetrics())
    await adapter.ingest(record())
    spans = {s.name: s for s in exporter.get_finished_spans()}
    assert spans["sump.ingest"].attributes["sump.ingest.stream"] == stream_key("h1", "log")
    ingested = metric_points(reader, "sump.records.ingested")
    assert any(p.attributes == {"kind": "log"} for p in ingested)


# --- br-RECORD-000004: bounded streams --------------------------------------------


async def test_stream_is_trimmed_to_the_cap_oldest_first(redis_client) -> None:
    adapter = IngestAdapter(redis_client, maxlen=5)
    for i in range(30):
        await adapter.ingest(record(line=f"l{i}"))
    entries = await redis_client.xrange(stream_key("h1", "log"))
    lines = [json.loads(fields[b"json"])["line"] for _, fields in entries]
    assert len(lines) == 5
    assert lines[-5:] == [f"l{i}" for i in range(25, 30)]
    assert "l0" not in lines


def test_maxlen_defaults_when_unset() -> None:
    assert maxlen_from_env({}) == DEFAULT_MAXLEN == 100_000
    assert maxlen_from_env({"SUMP_RECORD_MAXLEN": " "}) == DEFAULT_MAXLEN


def test_maxlen_reads_a_positive_integer() -> None:
    assert maxlen_from_env({"SUMP_RECORD_MAXLEN": "500"}) == 500


@pytest.mark.parametrize("value", ["0", "-3", "lots", "1.5"])
def test_invalid_maxlen_is_refused(value: str) -> None:
    with pytest.raises(ValueError, match="SUMP_RECORD_MAXLEN must be a positive integer"):
        maxlen_from_env({"SUMP_RECORD_MAXLEN": value})


# --- the TCP server ----------------------------------------------------------------


async def test_server_ingests_lines_over_tcp(redis_client) -> None:
    adapter = IngestAdapter(redis_client)
    server = await run_ingest_server(adapter, port=0)
    port = server.sockets[0].getsockname()[1]
    async with server:
        _, writer = await asyncio.open_connection("127.0.0.1", port)
        writer.write(record(line="over tcp") + b"\n")
        await writer.drain()
        writer.close()
        await writer.wait_closed()
        for _ in range(50):
            if await redis_client.exists(stream_key("h1", "log")):
                break
            await asyncio.sleep(0.02)
    assert await redis_client.xlen(stream_key("h1", "log")) == 1


def test_server_listens_on_loopback_by_default() -> None:
    import inspect

    assert inspect.signature(run_ingest_server).parameters["host"].default == "127.0.0.1"


# --- br-RECORD-000005-sJpO9KMY: a message written as several lines is one record ---

T0 = datetime(2026, 12, 23, 10, tzinfo=UTC)


def line(text: str, ms: float, *, source: str = "s/web", stream: str = "stderr") -> bytes:
    """A log line as a collector makes it: stamped `ms` after 10:00:00."""
    ts = (T0 + timedelta(milliseconds=ms)).isoformat()
    return json.dumps(
        {"kind": "log", "source": source, "ts": ts, "stream": stream, "text": text}
    ).encode()


async def stored(redis_client, source: str = "s/web") -> list[dict]:
    """The log records stored for `source`, oldest first."""
    entries = await redis_client.xrange(stream_key(source, "log"))
    return [json.loads(fields[b"json"]) for _, fields in entries]


async def texts(adapter: IngestAdapter, redis_client, lines: list[str], gap_ms: float) -> list[str]:
    """Ingest `lines` `gap_ms` apart, flush, and return the stored texts."""
    for i, text in enumerate(lines):
        assert await adapter.ingest(line(text, i * gap_ms))
    await adapter.flush()
    return [r["text"] for r in await stored(redis_client)]


PYTHON = [
    "2026-12-23 10:00:00,000 ERROR    [app] Unhandled exception",
    "Traceback (most recent call last):",
    '  File "app.py", line 9, in run',
    "    handle()",
    "KeyError: 'id'",
    "",
    "During handling of the above exception, another exception occurred:",
    "",
    "Traceback (most recent call last):",
    '  File "app.py", line 11, in run',
    "ValueError: bad",
]

JAVA = [
    "10:00:00.000 [main] ERROR App - request failed",
    "java.lang.IllegalStateException: closed",
    "\tat app.Server.handle(Server.java:42)",
    "Caused by: java.io.IOException: reset",
    "\tat app.Net.read(Net.java:7)",
    "\t... 3 more",
]

GO = [
    "panic: runtime error: index out of range [3] with length 3",
    "",
    "goroutine 1 [running]:",
    "main.main()",
    "\t/app/main.go:8 +0x1d",
    "created by main.start in goroutine 1",
    "\t/app/main.go:3 +0x2b",
]


@pytest.mark.parametrize("gap_ms", [0.01, 150])
async def test_a_python_traceback_is_one_record_with_its_first_time(
    redis_client, gap_ms: float
) -> None:
    adapter = IngestAdapter(redis_client, hold=JOIN_HOLD_S)
    for i, text in enumerate(PYTHON):
        assert await adapter.ingest(line(text, i * gap_ms))
    assert await stored(redis_client) == []  # held for further lines
    await adapter.flush()
    [joined] = await stored(redis_client)
    assert joined["text"] == "\n".join(PYTHON)
    assert joined["ts"] == T0.isoformat()
    assert joined["stream"] == "stderr"


async def test_java_and_go_traces_join_from_their_shapes(redis_client) -> None:
    adapter = IngestAdapter(redis_client, hold=JOIN_HOLD_S)
    # Java's exception line follows a dated line: not a continuation's shape.
    assert await texts(adapter, redis_client, JAVA, 100) == [
        JAVA[0],
        "\n".join(JAVA[1:]),
    ]
    await redis_client.delete(stream_key("s/web", "log"))
    assert await texts(adapter, redis_client, GO, 100) == ["\n".join(GO)]


async def test_separate_lines_stay_separate_however_close(redis_client) -> None:
    adapter = IngestAdapter(redis_client, hold=JOIN_HOLD_S)
    burst = [f"lsmoke first {i}" for i in range(20)]
    assert await texts(adapter, redis_client, burst, 0.001) == burst


async def test_a_dated_line_starts_a_new_record_even_when_indented(redis_client) -> None:
    adapter = IngestAdapter(redis_client, hold=JOIN_HOLD_S)
    lines = [
        "first",
        "  2026-12-23T10:00:00 second",
        "[2026/12/23 10:00:00] third",
        "Dec 23 10:00:00 host fourth",
        "  goes on",
    ]
    assert await texts(adapter, redis_client, lines, 0.001) == [
        "first",
        "  2026-12-23T10:00:00 second",
        "[2026/12/23 10:00:00] third",
        "Dec 23 10:00:00 host fourth\n  goes on",
    ]


async def test_an_exception_or_blank_line_joins_only_within_a_traceback(redis_client) -> None:
    adapter = IngestAdapter(redis_client, hold=JOIN_HOLD_S)
    lines = ["request failed", "ValueError: bad", "", "  indented"]
    assert await texts(adapter, redis_client, lines, 1) == [
        "request failed",
        "ValueError: bad",
        "\n  indented",
    ]


async def test_another_stream_or_source_starts_a_new_record(redis_client) -> None:
    adapter = IngestAdapter(redis_client, hold=JOIN_HOLD_S)
    await adapter.ingest(line("first", 0))
    await adapter.ingest(line("  other stream", 1, stream="stdout"))
    await adapter.ingest(line("  other source", 2, source="s/db"))
    await adapter.ingest(line("  goes on", 3, stream="stdout"))
    await adapter.flush()
    assert [r["text"] for r in await stored(redis_client)] == [
        "first",
        "  other stream\n  goes on",
    ]
    assert [r["text"] for r in await stored(redis_client, "s/db")] == ["  other source"]


async def test_a_record_joins_over_at_most_2_seconds(redis_client) -> None:
    adapter = IngestAdapter(redis_client, hold=JOIN_HOLD_S)
    await adapter.ingest(line("start", 0))
    await adapter.ingest(line("  at 2 s", JOIN_SPAN.total_seconds() * 1000))
    await adapter.ingest(line("  after 2 s", JOIN_SPAN.total_seconds() * 1000 + 1))
    await adapter.flush()
    assert [r["text"] for r in await stored(redis_client)] == ["start\n  at 2 s", "  after 2 s"]


async def test_a_record_joins_at_most_500_lines(redis_client) -> None:
    adapter = IngestAdapter(redis_client, hold=JOIN_HOLD_S)
    lines = ["start"] + [f"  {i}" for i in range(JOIN_MAX_LINES)]
    stored_texts = await texts(adapter, redis_client, lines, 0.001)
    assert [t.count("\n") + 1 for t in stored_texts] == [JOIN_MAX_LINES, 1]


async def test_a_lone_line_is_stored_unchanged_once_its_hold_ends(redis_client) -> None:
    adapter = IngestAdapter(redis_client, hold=0.01)
    raw = line("alone", 0)
    await adapter.ingest(raw)
    await asyncio.sleep(0.1)
    entries = await redis_client.xrange(stream_key("s/web", "log"))
    assert [fields[b"json"] for _, fields in entries] == [raw]


async def test_a_metric_or_a_replicated_record_is_stored_at_once(redis_client) -> None:
    adapter = IngestAdapter(redis_client, hold=JOIN_HOLD_S)
    await adapter.ingest(record(kind="metric", source="s/web"))
    await adapter.ingest(line("from a child", 0), extra={"child_entry": "1-0"})
    assert await redis_client.xlen(stream_key("s/web", "metric")) == 1
    assert [r["text"] for r in await stored(redis_client)] == ["from a child"]
    await adapter.ingest(line("  its next line", 1), extra={"child_entry": "2-0"})
    assert [r["text"] for r in await stored(redis_client)] == ["from a child", "  its next line"]


async def test_without_a_hold_each_line_is_its_own_record(redis_client) -> None:
    adapter = IngestAdapter(redis_client)
    for i, text in enumerate(PYTHON):
        await adapter.ingest(line(text, i))
    assert len(await stored(redis_client)) == len(PYTHON)
