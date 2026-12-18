"""TEST-000326-sJpO9KMY (FR-000326, br-FED-000007): `GET /records/since`, a
source's entries after a Redis entry id, with their ids, oldest first, and
the oldest id still held; behind the session, a hidden source 404, a bad
kind, id or limit refused."""

from __future__ import annotations

import json
from collections.abc import AsyncIterator
from typing import Any

import fakeredis.aioredis
import httpx
import pytest

from correlate_sump.app import create_app
from correlate_sump.ingest import stream_key
from correlate_sump.plugins import PluginManager, hookimpl

SOURCE = "self/web"
HIDDEN = "self/secret"


class Private:
    """`self/secret` is hidden from everyone but alice."""

    @hookimpl
    def source_hidden(self, source: str, user: str | None) -> bool | None:
        return user != "alice" if source == HIDDEN else None


@pytest.fixture
async def sump(tmp_path) -> AsyncIterator[tuple[httpx.AsyncClient, Any, dict[str, dict]]]:
    manager = PluginManager(disable_autoload=True)
    manager.register(Private(), name="private")
    redis = fakeredis.aioredis.FakeRedis()
    app = create_app(
        redis_client=redis,
        plugin_manager=manager,
        env={"SUMP_DATA_DIR": str(tmp_path)},
        start_ingest=False,
    )
    async with app.router.lifespan_context(app):
        headers = {
            user: {"Authorization": f"Bearer {await app.state.sessions.issue(user)}"}
            for user in ("alice", "carol")
        }
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://sump") as client:
            yield client, redis, headers


async def _add(redis: Any, source: str, kind: str, n: int) -> list[str]:
    ids = []
    for i in range(n):
        record = {"kind": kind, "source": source, "ts": f"2026-12-18T10:00:{i:02d}+00:00", "n": i}
        entry = await redis.xadd(stream_key(source, kind), {"json": json.dumps(record)})
        ids.append(entry.decode())
    return ids


async def test_TEST_000326_entries_after_an_id_oldest_first_with_the_first_id(sump) -> None:
    """TEST-000326-sJpO9KMY: from the oldest without `after`; strictly after
    it with; `limit` pages; `first_id` the oldest still held, also once
    trimmed; an unknown source is empty with `first_id` null."""
    client, redis, headers = sump
    ids = await _add(redis, SOURCE, "log", 5)
    await _add(redis, SOURCE, "metric", 2)
    got = (
        await client.get(
            "/records/since", params={"source": SOURCE, "kind": "log"}, headers=headers["carol"]
        )
    ).json()
    assert [r["id"] for r in got["records"]] == ids
    assert [r["record"]["n"] for r in got["records"]] == [0, 1, 2, 3, 4]
    assert got["first_id"] == ids[0]
    params = {"source": SOURCE, "kind": "log", "after": ids[1], "limit": 2}
    got = (await client.get("/records/since", params=params, headers=headers["carol"])).json()
    assert [r["id"] for r in got["records"]] == ids[2:4]
    await redis.xtrim(stream_key(SOURCE, "log"), maxlen=2, approximate=False)
    got = (await client.get("/records/since", params=params, headers=headers["carol"])).json()
    assert got["first_id"] == ids[3] and [r["id"] for r in got["records"]] == ids[3:5]
    params = {"source": SOURCE, "kind": "metric", "after": "0"}
    got = (await client.get("/records/since", params=params, headers=headers["carol"])).json()
    assert len(got["records"]) == 2 and all(r["record"]["kind"] == "metric" for r in got["records"])
    got = (
        await client.get(
            "/records/since",
            params={"source": "self/none", "kind": "log"},
            headers=headers["carol"],
        )
    ).json()
    assert got == {"records": [], "first_id": None}


async def test_TEST_000326_limit_defaults_to_and_is_capped_at_1000(sump) -> None:
    """TEST-000326-sJpO9KMY: 1,000 by default, never more."""
    client, redis, headers = sump
    key = stream_key(SOURCE, "log")
    record = json.dumps({"kind": "log", "source": SOURCE, "ts": "2026-12-18T10:00:00+00:00"})
    for _ in range(1005):
        await redis.xadd(key, {"json": record})
    got = await client.get(
        "/records/since", params={"source": SOURCE, "kind": "log"}, headers=headers["carol"]
    )
    assert len(got.json()["records"]) == 1000
    over = await client.get(
        "/records/since",
        params={"source": SOURCE, "kind": "log", "limit": 1001},
        headers=headers["carol"],
    )
    assert over.status_code == 422


async def test_TEST_000326_session_rights_and_malformed_requests(sump) -> None:
    """TEST-000326-sJpO9KMY: no session 401; a source hidden from the caller
    404 (as `/records` hides it, br-STREAM-000007); a bad kind or id 422."""
    client, redis, headers = sump
    await _add(redis, HIDDEN, "log", 1)
    assert (
        await client.get("/records/since", params={"source": SOURCE, "kind": "log"})
    ).status_code == 401
    params = {"source": HIDDEN, "kind": "log"}
    assert (
        await client.get("/records/since", params=params, headers=headers["carol"])
    ).status_code == 404
    mine = await client.get("/records/since", params=params, headers=headers["alice"])
    assert mine.status_code == 200 and len(mine.json()["records"]) == 1
    for bad in (
        {"source": SOURCE, "kind": "both"},
        {"source": SOURCE, "kind": "trace"},
        {"source": SOURCE, "kind": "log", "after": "yesterday"},
        {"source": SOURCE, "kind": "log", "after": "1-2-3"},
        {"source": SOURCE, "kind": "log", "limit": 0},
        {"source": SOURCE},
    ):
        got = await client.get("/records/since", params=bad, headers=headers["carol"])
        assert got.status_code in (400, 422), bad


async def test_TEST_000346_the_counts_come_with_the_page(sump) -> None:
    """TEST-000346-sJpO9KMY (FR-000346): `added` (every entry the stream
    ever had), `length` (those held) and `last_id` (the newest) answered
    with the page; after a trim, `added - length` were trimmed; none of
    them for an unknown source."""
    client, redis, headers = sump
    ids = await _add(redis, SOURCE, "log", 5)
    params = {"source": SOURCE, "kind": "log", "limit": 2}
    got = (await client.get("/records/since", params=params, headers=headers["carol"])).json()
    assert (got["added"], got["length"], got["last_id"]) == (5, 5, ids[-1])
    await redis.xtrim(stream_key(SOURCE, "log"), maxlen=2, approximate=False)
    got = (await client.get("/records/since", params=params, headers=headers["carol"])).json()
    assert (got["first_id"], got["added"], got["length"], got["last_id"]) == (
        ids[3],
        5,
        2,
        ids[-1],
    )
    params = {"source": "self/none", "kind": "log"}
    got = (await client.get("/records/since", params=params, headers=headers["carol"])).json()
    assert got == {"records": [], "first_id": None}
