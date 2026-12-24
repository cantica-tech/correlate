"""REQ-000029-sJpO9KMY Requirement 1: a source's log rows by index, search,
and density."""

import json
from datetime import UTC, datetime, timedelta
from typing import Any

import fakeredis.aioredis
import httpx
import pytest

from correlate_sump.app import create_app
from correlate_sump.ingest import stream_key
from correlate_sump.logs import find_row, log_density, log_page, nearest_row, strip_escapes
from correlate_sump.records import QueryError

T0 = datetime(2026, 11, 21, 18, 0, tzinfo=UTC)


def at(seconds: float) -> datetime:
    return T0 + timedelta(seconds=seconds)


async def logs(n: int = 10) -> fakeredis.aioredis.FakeRedis:
    """`n` rows of `self/web`, one a second, "line 0" to "line n-1", plus one
    outside the range and one of another source."""
    redis = fakeredis.aioredis.FakeRedis()
    for i in range(n):
        record = {"kind": "log", "source": "self/web", "ts": at(i).isoformat(), "text": f"line {i}"}
        await redis.xadd(stream_key("self/web", "log"), {"json": json.dumps(record)})
    outside = {"kind": "log", "source": "self/web", "ts": at(-100).isoformat(), "text": "old"}
    await redis.xadd(stream_key("self/web", "log"), {"json": json.dumps(outside)})
    other = {"kind": "log", "source": "self/db", "ts": at(1).isoformat(), "text": "line 1"}
    await redis.xadd(stream_key("self/db", "log"), {"json": json.dumps(other)})
    return redis


async def test_pages_by_index_newest_or_oldest_first_with_the_total() -> None:
    redis = await logs()
    newest = await log_page(redis, "self/web", start=at(0), end=at(60), offset=0, limit=3)
    assert newest["total"] == 10
    assert [r["text"] for r in newest["rows"]] == ["line 9", "line 8", "line 7"]
    oldest = await log_page(
        redis, "self/web", start=at(0), end=at(60), offset=8, limit=5, order="oldest"
    )
    assert [r["text"] for r in oldest["rows"]] == ["line 8", "line 9"]
    past = await log_page(redis, "self/web", start=at(0), end=at(60), offset=50, limit=5)
    assert (past["total"], past["rows"]) == (10, [])


async def test_finds_the_next_and_previous_match() -> None:
    redis = await logs(30)
    args: dict[str, Any] = {"start": at(0), "end": at(60), "order": "oldest"}
    assert (await find_row(redis, "self/web", q="LINE 2", from_index=-1, **args))["index"] == 2
    assert (await find_row(redis, "self/web", q="line 2", from_index=2, **args))["index"] == 20
    assert (
        await find_row(redis, "self/web", q="line 2", from_index=20, direction="previous", **args)
    )["index"] == 2
    assert (await find_row(redis, "self/web", q="line 2", from_index=29, **args))["index"] is None
    assert (await find_row(redis, "self/web", q="nowhere", from_index=-1, **args))["index"] is None


async def test_finds_the_row_nearest_a_time_in_either_order() -> None:
    """REQ-000030-sJpO9KMY Requirement 1."""
    redis = await logs()
    args: dict[str, Any] = {"start": at(0), "end": at(60)}
    assert (await nearest_row(redis, "self/web", t=at(3.2), order="oldest", **args))["index"] == 3
    # Newest first, "line 3" is at index 6.
    assert (await nearest_row(redis, "self/web", t=at(3.2), **args))["index"] == 6
    # A tie goes to the earlier index; a time past the rows, to the end.
    assert (await nearest_row(redis, "self/web", t=at(3.5), order="oldest", **args))["index"] == 3
    assert (await nearest_row(redis, "self/web", t=at(500), order="oldest", **args))["index"] == 9
    empty = await nearest_row(redis, "self/none", t=at(1), **args)
    assert empty == {"index": None, "total": 0}


async def test_counts_rows_per_bucket() -> None:
    redis = await logs()
    density = await log_density(redis, "self/web", start=at(0), end=at(10), buckets=5)
    assert density["counts"] == [2, 2, 2, 2, 2]
    assert density["total"] == 10


@pytest.mark.parametrize(
    ("call", "why"),
    [
        (lambda r: log_page(r, "s", start=at(0), end=at(0), offset=0, limit=1), "after from"),
        (lambda r: log_page(r, "s", start=at(0), end=at(1), offset=-1, limit=1), "0 or more"),
        (
            lambda r: log_page(r, "s", start=at(0), end=at(1), offset=0, limit=1001),
            "between 1 and 1000",
        ),
        (
            lambda r: log_page(r, "s", start=at(0), end=at(1), offset=0, limit=1, order="up"),
            "newest or oldest",
        ),
        (lambda r: find_row(r, "s", start=at(0), end=at(1), q="", from_index=0), "1 to 200"),
        (
            lambda r: find_row(r, "s", start=at(0), end=at(1), q="x", from_index=0, direction="up"),
            "next or previous",
        ),
        (lambda r: log_density(r, "s", start=at(0), end=at(1), buckets=0), "between 1 and 2000"),
        (
            lambda r: nearest_row(r, "s", start=at(0), end=at(1), t=datetime(2026, 1, 1)),
            "timezone",
        ),
        (
            lambda r: nearest_row(r, "s", start=at(0), end=at(1), t=at(0), order="up"),
            "newest or oldest",
        ),
    ],
)
async def test_refuses_a_bad_query(call, why: str) -> None:
    with pytest.raises(QueryError, match=why):
        await call(fakeredis.aioredis.FakeRedis())


async def test_the_routes_answer_behind_the_session() -> None:
    redis = await logs()
    app = create_app(redis_client=redis, env={}, start_ingest=False)
    async with app.router.lifespan_context(app):
        token = await app.state.sessions.issue("alice")
        auth = {"Authorization": f"Bearer {token}"}
        span = {"source": "self/web", "from": at(0).isoformat(), "to": at(60).isoformat()}
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://sump") as client:
            for path in (
                "/records/logs",
                "/records/logs/find",
                "/records/logs/at",
                "/records/density",
            ):
                assert (await client.get(path, params={**span, "q": "x"})).status_code == 401
            page = await client.get("/records/logs", params={**span, "limit": 2}, headers=auth)
            assert page.json()["total"] == 10
            found = await client.get(
                "/records/logs/find", params={**span, "q": "line 3"}, headers=auth
            )
            assert found.json()["index"] == 6
            density = await client.get(
                "/records/density", params={**span, "buckets": 6}, headers=auth
            )
            assert sum(density.json()["counts"]) == 10
            near = await client.get(
                "/records/logs/at", params={**span, "t": at(2).isoformat()}, headers=auth
            )
            assert near.json() == {"index": 7, "total": 10}
            bad = await client.get("/records/logs", params={**span, "limit": 0}, headers=auth)
            assert bad.status_code == 422


async def traceback_logs() -> fakeredis.aioredis.FakeRedis:
    """`self/web`: "before" at 0 s, a record of three lines at 1 s, "after" at 2 s
    (br-RECORD-000005-sJpO9KMY)."""
    redis = fakeredis.aioredis.FakeRedis()
    for t, text in ((0, "before"), (1, "boom\nTraceback\nValueError: bad"), (2, "after")):
        record = {"kind": "log", "source": "self/web", "ts": at(t).isoformat(), "text": text}
        await redis.xadd(stream_key("self/web", "log"), {"json": json.dumps(record)})
    return redis


async def test_a_record_of_several_lines_is_a_row_per_line_in_either_order() -> None:
    redis = await traceback_logs()
    oldest = await log_page(
        redis, "self/web", start=at(0), end=at(60), offset=0, limit=10, order="oldest"
    )
    assert (oldest["total"], oldest["records"]) == (5, 3)  # 5 lines, 3 entries
    assert [(r["text"], r.get("cont", False)) for r in oldest["rows"]] == [
        ("before", False),
        ("boom", False),
        ("Traceback", True),
        ("ValueError: bad", True),
        ("after", False),
    ]
    assert {r["ts"] for r in oldest["rows"][1:4]} == {at(1).isoformat()}
    assert oldest["rows"][1]["kind"] == "log"  # the first line keeps the record's fields
    newest = await log_page(redis, "self/web", start=at(0), end=at(60), offset=0, limit=10)
    assert [r["text"] for r in newest["rows"]] == [
        "after",
        "boom",
        "Traceback",
        "ValueError: bad",
        "before",
    ]


async def test_search_and_the_nearest_row_count_lines() -> None:
    redis = await traceback_logs()
    found = await find_row(
        redis, "self/web", start=at(0), end=at(60), order="oldest", q="valueerror", from_index=-1
    )
    assert found == {"index": 3, "total": 5}
    near = await nearest_row(redis, "self/web", start=at(0), end=at(60), order="oldest", t=at(1))
    assert near == {"index": 1, "total": 5}  # the record's first line
    newest = await nearest_row(redis, "self/web", t=at(1), start=at(0), end=at(60))
    assert newest == {"index": 1, "total": 5}
    density = await log_density(redis, "self/web", start=at(0), end=at(3), buckets=3)
    assert density["counts"] == [1, 1, 1]  # records, not lines


async def test_by_record_a_row_is_a_whole_record_with_its_lines_and_id() -> None:
    """REQ-000124-sJpO9KMY, br-LOGV-000002-sJpO9KMY: a panel pages records,
    so it can show a record as its first line and open it in place."""
    redis = await traceback_logs()
    args: dict[str, Any] = {"start": at(0), "end": at(60), "order": "oldest", "by": "record"}
    page = await log_page(redis, "self/web", offset=0, limit=10, **args)
    assert (page["total"], page["records"], page["by"]) == (3, 3, "record")
    assert [(r["text"], r["lines"]) for r in page["rows"]] == [
        ("before", 1),
        ("boom\nTraceback\nValueError: bad", 3),
        ("after", 1),
    ]
    assert all("cont" not in r for r in page["rows"])
    again = await log_page(redis, "self/web", offset=1, limit=1, **args)
    assert again["rows"][0]["id"] == page["rows"][1]["id"]  # the same in every read
    lines = await log_page(
        redis, "self/web", start=at(0), end=at(60), offset=0, limit=10, order="oldest"
    )
    assert lines["by"] == "line"
    # By line, a record of several lines keeps its id and line count on its
    # first line (FR-000385-sJpO9KMY), the others none.
    marked = [(r["text"], r.get("lines"), r.get("id")) for r in lines["rows"]]
    assert marked == [
        ("before", None, None),
        ("boom", 3, page["rows"][1]["id"]),
        ("Traceback", None, None),
        ("ValueError: bad", None, None),
        ("after", None, None),
    ]


async def test_by_record_the_search_says_which_line_and_the_cursor_counts_records() -> None:
    redis = await traceback_logs()
    args: dict[str, Any] = {"start": at(0), "end": at(60), "order": "oldest", "by": "record"}
    found = await find_row(redis, "self/web", q="valueerror", from_index=-1, **args)
    assert found == {"index": 1, "total": 3, "line": 2}
    first = await find_row(redis, "self/web", q="boom", from_index=-1, **args)
    assert first == {"index": 1, "total": 3, "line": 0}
    assert (await find_row(redis, "self/web", q="after", from_index=-1, **args))["index"] == 2
    near = await nearest_row(redis, "self/web", t=at(2), **args)
    assert near == {"index": 2, "total": 3}
    with pytest.raises(QueryError, match="by is line or record"):
        await log_page(redis, "self/web", start=at(0), end=at(60), offset=0, limit=1, by="x")


async def test_a_search_reads_the_text_without_its_escape_codes() -> None:
    """br-LOGV-000003-sJpO9KMY: a colour code inside a word does not hide it."""
    redis = fakeredis.aioredis.FakeRedis()
    text = "\x1b[1;31mER\x1b[0mROR \x1b]0;title\x07disk full\x1b[2K"
    record = {"kind": "log", "source": "self/web", "ts": at(0).isoformat(), "text": text}
    await redis.xadd(stream_key("self/web", "log"), {"json": json.dumps(record)})
    args: dict[str, Any] = {"start": at(-1), "end": at(60), "from_index": -1}
    assert (await find_row(redis, "self/web", q="error disk", **args))["index"] == 0
    assert (await find_row(redis, "self/web", q="title", **args))["index"] is None
    assert strip_escapes(text) == "ERROR disk full"
