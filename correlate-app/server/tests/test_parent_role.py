"""TEST-000335-sJpO9KMY (FR-000335, br-FED-000011): on a sub-Sump, the user
its `parent.json` names is a narrow user, checked once by the session guard
for every route, the events plugin's included.

In the real Sump app: a stub plugin gives it a "self" stream and a stream
kind of its own; the events plugin is registered as the image loads it.
The parent user reads every stream, other users' too, and their records;
sets "self"'s followed set and pause; and logs out. Anything else it asks is
refused 403. Every other user sees and changes their own streams and their
own "self" set only, the owner included (FR-000371, FR-000372-sJpO9KMY), and
without `parent.json` a user named like a parent is an ordinary user.
"""

from __future__ import annotations

import json
from collections.abc import AsyncIterator
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import fakeredis.aioredis
import httpx
import pytest
from cryptography.hazmat.primitives.asymmetric import ed25519
from sump_plugin_events.plugin import plugin as events_plugin

from correlate_sump.app import create_app
from correlate_sump.federation import PARENT_REFUSAL, parent_may
from correlate_sump.ingest import stream_key
from correlate_sump.plugins import PluginManager, hookimpl
from correlate_sump.sshsig import LOGIN_NAMESPACE, public_key_of, sign
from correlate_sump.streams import Followed, StreamDef

PARENT = "parent-0123456789ab"
T0 = datetime(2026, 12, 18, 9, 0, tzinfo=UTC)
EVENT = {
    "name": "busy",
    "stream": "self",
    "conditions": [{"type": "metric", "metric": "cpu", "op": ">", "threshold": 50}],
}


class HostKind:
    """A stub of the SSH plugin's kind: "self" detected, and hosts the app adds."""

    kinds: tuple[str, ...] = ("self", "stub")

    def __init__(self) -> None:
        self.applied: dict[str, Followed] = {}

    def detected(self) -> list[StreamDef]:
        return [StreamDef("self", "self")]

    async def create(self, body: dict[str, Any]) -> StreamDef:
        name = str(body.get("name", "web1"))
        return StreamDef(f"stub:{name}", "stub", host=name)

    async def targets(self, stream: StreamDef) -> dict[str, Any]:
        return {"containers": [{"id": "api", "name": "api", "image": "app"}], "services": None}

    def check_follow(self, stream: StreamDef) -> None:
        return None

    def apply(self, stream: StreamDef, followed: Followed) -> None:
        self.applied[stream.id] = followed

    def removed(self, stream: StreamDef) -> None:
        return None

    def describe(self, stream: StreamDef) -> dict[str, Any]:
        return {}


class HostPlugin:
    """Registers `HostKind`, as the SSH plugin registers its own."""

    def __init__(self) -> None:
        self.kind = HostKind()

    @hookimpl
    def sump_plugin_info(self) -> dict[str, Any]:
        return {"name": "host-stub", "version": "0.0.0"}

    @hookimpl
    def register_stream_kind(self, manager: Any) -> None:
        manager.streams.add_kind(self.kind)


@dataclass
class Child:
    http: httpx.AsyncClient
    headers: dict[str, dict[str, str]]
    kind: HostKind
    redis: Any
    data_dir: Path


@pytest.fixture
async def child(tmp_path: Path, monkeypatch) -> AsyncIterator[Child]:
    """A Sump whose users are alice (the owner), bob, and the parent user;
    "bob" adds a private stream; `parent.json` names the parent."""
    monkeypatch.setattr(
        "correlate_sump.plugins._discover_entry_points", lambda group="sump.plugins": []
    )
    monkeypatch.setitem(events_plugin.env, "SUMP_DATA_DIR", str(tmp_path))
    before = events_plugin.store
    host = HostPlugin()
    manager = PluginManager(disable_autoload=True)
    manager.register(host, name="host-stub")
    manager.register(events_plugin, name="events")
    redis = fakeredis.aioredis.FakeRedis()
    app = create_app(
        redis_client=redis,
        plugin_manager=manager,
        env={"SUMP_DATA_DIR": str(tmp_path)},
        start_ingest=False,
    )
    keys = {u: ed25519.Ed25519PrivateKey.generate() for u in ("alice", "bob", PARENT)}
    app.state.users.set_owner("alice", public_key_of(keys["alice"]).line())
    for user in ("bob", PARENT):
        app.state.users.add_key(user, public_key_of(keys[user]).line())
    (tmp_path / "parent.json").write_text(
        json.dumps({"parent_user": PARENT, "parent_id": "0123456789ab", "parent_version": "0"})
    )
    try:
        async with app.router.lifespan_context(app):
            transport = httpx.ASGITransport(app=app)
            async with httpx.AsyncClient(transport=transport, base_url="http://sump") as http:
                headers = {}
                for user, key in keys.items():
                    got = (await http.post("/session/challenge", json={"user": user})).json()
                    signature = sign(key, got["challenge"].encode(), LOGIN_NAMESPACE)
                    done = await http.post(
                        "/session/login",
                        json={"user": user, "challenge": got["challenge"], "signature": signature},
                    )
                    headers[user] = {"Authorization": f"Bearer {done.json()['token']}"}
                made = await http.post(
                    "/streams", json={"kind": "stub", "private": True}, headers=headers["bob"]
                )
                assert made.status_code == 201, made.text
                yield Child(http, headers, host.kind, redis, tmp_path)
    finally:
        events_plugin.store = before


def test_TEST_000335_the_parent_s_requests_are_one_list() -> None:
    """TEST-000335-sJpO9KMY: reads, "self"'s followed set and pause, and
    logging out; nothing else, not another stream's followed set."""
    assert parent_may("GET", "/anything") and parent_may("HEAD", "/health")
    assert parent_may("PUT", "/streams/self/followed")
    assert parent_may("PUT", "/streams/self/paused")
    assert parent_may("POST", "/session/logout")
    for method, path in [
        ("PUT", "/streams/stub:web1/followed"),
        ("PUT", "/streams/self/private"),
        ("POST", "/streams"),
        ("DELETE", "/streams/self"),
        ("POST", "/events"),
        ("POST", "/children"),
        ("PATCH", "/streams/self/followed"),
    ]:
        assert not parent_may(method, path), (method, path)


async def test_TEST_000335_the_parent_reads_every_stream_and_follows_and_pauses_self(
    child: Child,
) -> None:
    """TEST-000335-sJpO9KMY: bob's stream is listed for the parent and
    its records read (`/records/since`, `/records/logs`); "self"'s followed
    set and pause are the parent's to change; logging out works."""
    http, parent = child.http, child.headers[PARENT]
    listed = (await http.get("/streams", headers=parent)).json()["streams"]
    assert [s["id"] for s in listed] == ["self", "stub:web1"]
    record = {"ts": (T0 + timedelta(minutes=1)).isoformat(), "kind": "log"}
    record |= {"source": "stub:web1/api", "text": "private line"}
    await child.redis.xadd(stream_key("stub:web1/api", "log"), {"json": json.dumps(record)})
    since = await http.get(
        "/records/since", params={"source": "stub:web1/api", "kind": "log"}, headers=parent
    )
    assert since.status_code == 200, since.text
    assert [r["record"]["text"] for r in since.json()["records"]] == ["private line"]
    window = {"from": T0.isoformat(), "to": (T0 + timedelta(hours=1)).isoformat()}
    logs = await http.get(
        "/records/logs", params={"source": "stub:web1/api", **window}, headers=parent
    )
    assert logs.json()["total"] == 1
    assert (await http.get("/streams/stub:web1/targets", headers=parent)).status_code == 200
    assert (await http.get("/federation/info", headers=parent)).json()["parent"]["parent_user"]
    followed = await http.put(
        "/streams/self/followed", json={"containers": ["api"]}, headers=parent
    )
    assert followed.status_code == 200, followed.text
    assert followed.json() == {"containers": ["api"], "services": []}
    assert child.kind.applied["self"] == Followed(["api"], [])
    paused = await http.put("/streams/self/paused", json={"paused": True}, headers=parent)
    assert paused.status_code == 200 and child.kind.applied["self"] == Followed()
    assert (await http.post("/session/logout", headers=parent)).status_code == 204
    assert (await http.get("/streams", headers=parent)).status_code == 401


async def test_TEST_000335_the_parent_is_refused_everything_else(child: Child) -> None:
    """TEST-000335-sJpO9KMY: adding or removing a stream, another stream's
    followed set, the events routes that change anything,
    `/users` (the owner's, read or written), and making a sub-Sump: 403."""
    http, parent, alice = child.http, child.headers[PARENT], child.headers["alice"]
    made = await http.post("/events", json=EVENT, headers=alice)
    assert made.status_code == 201, made.text
    event = made.json()
    refused = [
        await http.post("/streams", json={"kind": "stub", "name": "web2"}, headers=parent),
        await http.delete("/streams/stub:web1", headers=parent),
        await http.put("/streams/stub:web1/followed", json={"containers": []}, headers=parent),
        await http.put("/streams/stub:web1/paused", json={"paused": True}, headers=parent),
        await http.post("/events", json=EVENT, headers=parent),
        await http.put(f"/events/{event['id']}", json=EVENT, headers=parent),
        await http.delete(
            f"/events/{event['id']}", params={"version": event["version"]}, headers=parent
        ),
        await http.post(f"/events/{event['id']}/reset", headers=parent),
        await http.post("/users/bob/keys", json={"public_key": "ssh-ed25519 AAAA"}, headers=parent),
        await http.get("/users", headers=parent),
        await http.post("/children", json={"stream": "self", "owner_key": "x"}, headers=parent),
    ]
    assert [r.status_code for r in refused] == [403] * len(refused)
    assert refused[0].json()["detail"] == PARENT_REFUSAL
    # Reads of the events stay open to it.
    assert (await http.get("/events", headers=parent)).status_code == 200
    # Nothing changed.
    streams = (await http.get("/streams", headers=child.headers["bob"])).json()["streams"]
    assert [s["id"] for s in streams] == ["self", "stub:web1"]
    assert (await http.get(f"/events/{event['id']}", headers=alice)).status_code == 200


async def test_TEST_000335_the_owner_and_others_keep_their_rights(child: Child) -> None:
    """TEST-000335-sJpO9KMY, FR-000371 and FR-000372-sJpO9KMY: alice (owner)
    and bob each follow their own set of "self", and change their own
    streams only: another user's, the owner's included, is absent (404)."""
    http, alice, bob = child.http, child.headers["alice"], child.headers["bob"]
    put = await http.put("/streams/self/followed", json={"containers": ["api"]}, headers=alice)
    assert put.status_code == 200
    bob_self = await http.put("/streams/self/followed", json={"containers": ["db"]}, headers=bob)
    assert bob_self.json() == {"containers": ["db"], "services": []}
    assert child.kind.applied["self"] == Followed(["api", "db"], [])
    bob_put = await http.put("/streams/stub:web1/followed", json={"containers": []}, headers=bob)
    assert bob_put.status_code == 200
    owner_put = await http.put(
        "/streams/stub:web1/followed", json={"containers": []}, headers=alice
    )
    assert owner_put.status_code == 404
    made = await http.post("/streams", json={"kind": "stub", "name": "web3"}, headers=alice)
    assert made.status_code == 201
    bob_sees = [s["id"] for s in (await http.get("/streams", headers=bob)).json()["streams"]]
    assert bob_sees == ["self", "stub:web1"]
    alice_sees = [s["id"] for s in (await http.get("/streams", headers=alice)).json()["streams"]]
    assert alice_sees == ["self", "stub:web3"]
    assert (await http.get("/users", headers=alice)).status_code == 200
    assert (await http.post("/events", json=EVENT, headers=bob)).status_code == 201
    assert (await http.delete("/streams/stub:web3", headers=alice)).status_code == 204


async def test_TEST_000335_without_parent_json_a_parent_named_user_is_ordinary(
    child: Child,
) -> None:
    """TEST-000335-sJpO9KMY: once `parent.json` is gone (a detached child),
    the same user may add a stream and make an event, no longer sees bob's
    stream, and follows "self" as any user: their own set."""
    (child.data_dir / "parent.json").unlink()
    http, parent = child.http, child.headers[PARENT]
    listed = [s["id"] for s in (await http.get("/streams", headers=parent)).json()["streams"]]
    assert listed == ["self"]
    own = await http.put("/streams/self/followed", json={"containers": ["x"]}, headers=parent)
    assert own.json() == {"containers": ["x"], "services": []}
    made = await http.post("/streams", json={"kind": "stub", "name": "web4"}, headers=parent)
    assert made.status_code == 201, made.text
    assert (await http.post("/events", json=EVENT, headers=parent)).status_code == 201
