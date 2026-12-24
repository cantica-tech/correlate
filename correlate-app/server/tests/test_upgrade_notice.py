"""FEAT-000102-sJpO9KMY: the upgrade notice a user leaves before upgrading the
Sump, carried by `GET /health` so other users' apps pause, and cleared once
the Sump runs the version it named."""

import json

import fakeredis.aioredis
import pytest

from correlate_sump import __version__
from correlate_sump.app import UPGRADE_KEY, UPGRADE_NOTICE_SECONDS
from tests.test_app import make_app, running


@pytest.fixture
def redis_client():
    return fakeredis.aioredis.FakeRedis()


async def test_a_notice_shows_in_health_until_withdrawn(redis_client) -> None:
    async with running(make_app(redis_client)) as client:
        response = await client.post("/upgrade/notice", json={"to": "99.0.0", "by": "alice"})
        assert response.status_code == 200
        assert response.json() == {"ok": True}
        assert 0 < await redis_client.ttl(UPGRADE_KEY) <= UPGRADE_NOTICE_SECONDS
        upgrading = (await client.get("/health")).json()["upgrading"]
        assert {k: upgrading[k] for k in ("to", "by")} == {"to": "99.0.0", "by": "alice"}
        assert upgrading["since"].endswith("+00:00")
        response = await client.delete("/upgrade/notice")
        assert response.json() == {"ok": True}
        assert "upgrading" not in (await client.get("/health")).json()
        assert await redis_client.get(UPGRADE_KEY) is None


async def test_a_notice_for_this_version_is_done(redis_client) -> None:
    async with running(make_app(redis_client)) as client:
        await client.post("/upgrade/notice", json={"to": __version__, "by": "alice"})
        assert "upgrading" not in (await client.get("/health")).json()
        assert await redis_client.get(UPGRADE_KEY) is None


async def test_startup_clears_a_notice_for_this_version(redis_client) -> None:
    notice = {"to": __version__, "by": "alice", "since": "2026-12-24T10:00:00+00:00"}
    await redis_client.set(UPGRADE_KEY, json.dumps(notice))
    async with running(make_app(redis_client)):
        assert await redis_client.get(UPGRADE_KEY) is None


async def test_startup_keeps_a_notice_for_another_version(redis_client) -> None:
    notice = {"to": "99.0.0", "by": "alice", "since": "2026-12-24T10:00:00+00:00"}
    await redis_client.set(UPGRADE_KEY, json.dumps(notice))
    async with running(make_app(redis_client), user=None) as client:
        assert (await client.get("/health")).json()["upgrading"] == notice


@pytest.mark.parametrize(
    "body",
    [
        {"to": "", "by": "alice"},
        {"to": "1.2", "by": "alice"},
        {"to": "latest", "by": "alice"},
        {"to": "1.2.3", "by": ""},
        {"to": "1.2.3"},
        {"by": "alice"},
        {"to": 1, "by": "alice"},
    ],
)
async def test_a_bad_notice_is_refused(redis_client, body) -> None:
    async with running(make_app(redis_client)) as client:
        response = await client.post("/upgrade/notice", json=body)
    assert response.status_code == 422
    assert await redis_client.get(UPGRADE_KEY) is None


async def test_a_notice_needs_a_session(redis_client) -> None:
    async with running(make_app(redis_client), user=None) as client:
        posted = await client.post("/upgrade/notice", json={"to": "99.0.0", "by": "alice"})
        deleted = await client.delete("/upgrade/notice")
    assert posted.status_code == 401
    assert deleted.status_code == 401
    assert await redis_client.get(UPGRADE_KEY) is None


async def test_a_redis_failure_never_breaks_health() -> None:
    class Broken(fakeredis.aioredis.FakeRedis):
        async def get(self, *args, **kwargs):
            raise ConnectionError("no redis")

    async with running(make_app(Broken()), user=None) as client:
        response = await client.get("/health")
    assert response.status_code == 200
    assert "upgrading" not in response.json()
