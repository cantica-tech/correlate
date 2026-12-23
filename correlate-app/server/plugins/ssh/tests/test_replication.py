"""A parent's replication of its sub-Sump's records (hierarchical Sumps,
Phase 2, `replication.py`):

- TEST-000327-sJpO9KMY (FR-000327, br-FED-000002, br-FED-000007): `self`'s
  sources pulled with `GET /records/since`, renamed, `ts` kept, stored once
  each (also across a stop mid-batch), the watermark written only after;
  backoff; catch-up oldest first with live pages between; bad names and
  records dropped and counted.
- TEST-000328-sJpO9KMY (FR-000328): a child trimmed past a watermark: a gap
  recorded and reported, never filled.
- TEST-000329-sJpO9KMY (FR-000329): the clock offset kept with the watermarks.
- TEST-000330-sJpO9KMY (FR-000330, br-FED-000010): another minor version
  stops replication, the watermarks kept, until the versions match again.
- TEST-000331-sJpO9KMY (FR-000331): a secondary from before backfilled from
  its cut; no pull on query once caught up; the events plugin firing on
  replicated lines, a late one flagged.

Two Sumps' stores in one process: the child is the core's real app on its
own fakeredis, reached by the parent's real `SecondaryClient` (logged in
with the parent's key), its `self` stream a fake kind listing containers;
the parent is its own fakeredis behind the core's ingest adapter.
"""

from __future__ import annotations

import asyncio
import json
import os
import stat
import sys
import time
from collections.abc import AsyncIterator
from dataclasses import dataclass, field
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import fakeredis.aioredis
import httpx
import pytest
from sump_plugin_events.engine import Engine, EventStore
from sump_plugin_ssh import replication
from sump_plugin_ssh.identity import ensure_identity
from sump_plugin_ssh.plugin import SumpPluginSSH
from sump_plugin_ssh.replication import (
    CHILD_ENTRY,
    Backoff,
    ChildStates,
    Replicator,
    versions_match,
)
from sump_plugin_ssh.secondary import SecondaryClient, SecondaryError
from sump_plugin_ssh.streams import StreamDef

from correlate_sump import __version__
from correlate_sump.app import create_app
from correlate_sump.federation import FederatedRedis
from correlate_sump.ingest import IngestAdapter, stream_key
from correlate_sump.records import query_records
from correlate_sump.streams import Followed
from correlate_sump.users import UserStore

SID = "ssh:ops@lab:22"
CHILD = "ch-test"
PARENT_USER = "parent-sump"
NOW_MS = int(time.time() * 1000)
#: The cut: an hour ago.
CUT_MS = NOW_MS - 3_600_000


def iso(ms: int) -> str:
    return datetime.fromtimestamp(ms / 1000, UTC).isoformat()


class SelfKind:
    """The child's `self` stream: its containers as the test sets them."""

    def __init__(self) -> None:
        self.containers: list[str] = ["web"]
        self.followed: list[str] = []

    @property
    def kinds(self) -> tuple[str, ...]:
        return ("self",)

    def detected(self) -> list[StreamDef]:
        return [StreamDef("self", "self")]

    async def create(self, body: dict[str, Any]) -> StreamDef:
        raise NotImplementedError

    async def targets(self, stream: StreamDef) -> dict[str, Any]:
        return {
            "containers": [{"id": n, "name": n, "image": "app"} for n in self.containers],
            "services": None,
        }

    def check_follow(self, stream: StreamDef) -> None:
        return None

    def apply(self, stream: StreamDef, followed: Followed) -> None:
        return None

    def removed(self, stream: StreamDef) -> None:
        return None

    def describe(self, stream: StreamDef) -> dict[str, Any]:
        return {}


@dataclass
class Link:
    """The parent's way to the child: its real client, which can be cut."""

    client: SecondaryClient
    down: bool = False
    #: `(source, kind, after)` of every `/records/since` asked.
    asked: list[tuple[str, str, str | None]] = field(default_factory=list)
    requests: int = 0

    async def request(self, method: str, path: str, **kwargs: Any) -> httpx.Response:
        self.requests += 1
        if self.down:
            raise SecondaryError("the secondary is unreachable: link down")
        if path == "/records/since":
            p = kwargs["params"]
            self.asked.append((p["source"], p["kind"], p.get("after")))
        return await self.client.request(method, path, **kwargs)

    async def check(self) -> dict[str, Any]:
        if self.down:
            return {"reachable": False, "error": "link down"}
        return {"reachable": True, "error": None}


@dataclass
class World:
    child: Any
    parent: Any
    adapter: IngestAdapter
    link: Link
    kind: SelfKind
    data_dir: Path
    clock: list[float]

    async def add(self, name: str, kind: str, ts_ms: int, **fields: Any) -> str:
        """A record on the child, as its collection stores it."""
        record = {"kind": kind, "source": f"self/{name}", "ts": iso(ts_ms), **fields}
        entry = await self.child.xadd(
            stream_key(f"self/{name}", kind), {"json": json.dumps(record)}
        )
        return entry.decode()

    async def stored(self, name: str, kind: str = "log") -> list[tuple[str | None, dict]]:
        """This Sump's entries of `<SID>/<name>`: their child entry id and record."""
        found = []
        for _id, f in await self.parent.xrange(stream_key(f"{SID}/{name}", kind)):
            child = f.get(CHILD_ENTRY.encode())
            found.append((child.decode() if child else None, json.loads(f[b"json"])))
        return found

    def states(self) -> ChildStates:
        return ChildStates(self.data_dir / "children")

    def replicator(
        self, states: ChildStates | None = None, version: str = __version__, ingest: Any = None
    ) -> Replicator:
        return Replicator(
            SID,
            CHILD,
            CUT_MS,
            lambda: self.link,
            self.parent,
            ingest or self.adapter.ingest,
            states or self.states(),
            version,
            clock=lambda: self.clock[0],
        )

    def file(self) -> dict[str, Any]:
        return json.loads((self.data_dir / "children" / f"{CHILD}.json").read_text())


@pytest.fixture
async def world(tmp_path: Path) -> AsyncIterator[World]:
    parent_key = ensure_identity(tmp_path / "parent-key")
    users = UserStore(tmp_path / "child")
    users.set_owner("alice", ensure_identity(tmp_path / "owner").public_key())
    users.add_key(PARENT_USER, parent_key.public_key())
    # A sub-Sump's marker names its parent's user, who reads every record of
    # "self" (br-FED-000011), not only what a user follows (FR-000372).
    (tmp_path / "child" / "parent.json").write_text(json.dumps({"parent_user": PARENT_USER}))
    child_redis = fakeredis.aioredis.FakeRedis()
    app = create_app(
        redis_client=child_redis, env={"SUMP_DATA_DIR": str(tmp_path / "child")}, start_ingest=False
    )
    kind = SelfKind()
    app.state.streams.add_kind(kind)

    async def url() -> str:
        return "http://child"

    client = SecondaryClient(
        PARENT_USER, parent_key.private_key, url, transport=httpx.ASGITransport(app=app)
    )
    parent = fakeredis.aioredis.FakeRedis()
    yield World(
        child_redis,
        parent,
        IngestAdapter(parent),
        Link(client),
        kind,
        tmp_path / "parent",
        [1000.0],
    )


# TEST-000327-sJpO9KMY: replication, once each.


async def test_TEST_000327_pulls_self_renamed_with_its_time_then_moves_the_watermark(
    world: World,
) -> None:
    """TEST-000327-sJpO9KMY: `self/web` (listed by the child's targets) and
    `self/__host__`, log and metric, stored as `<stream>/<name>`, `ts`
    unchanged, each with its child entry id; the watermarks in an
    owner-only `children/<id>.json`; a second step stores nothing again."""
    logs = [await world.add("web", "log", CUT_MS + i * 1000, text=f"line {i}") for i in range(3)]
    metric = await world.add("web", "metric", CUT_MS + 5000, cpu_percent=3.5)
    host = await world.add("__host__", "metric", CUT_MS + 6000, cpu_percent=9.0)
    rep = world.replicator()
    await rep.cycle()
    stored = await world.stored("web")
    assert [c for c, _ in stored] == logs
    assert [r["source"] for _, r in stored] == [f"{SID}/web"] * 3
    assert [r["ts"] for _, r in stored] == [iso(CUT_MS + i * 1000) for i in range(3)]
    assert [r["text"] for _, r in stored] == ["line 0", "line 1", "line 2"]
    assert [c for c, _ in await world.stored("web", "metric")] == [metric]
    assert [r["source"] for _, r in await world.stored("__host__", "metric")] == [f"{SID}/__host__"]
    saved = world.file()
    assert saved["watermarks"] == {
        "self/web:log": logs[-1],
        "self/web:metric": metric,
        "self/__host__:metric": host,
    }
    assert saved["replicated_until"]["self/web:log"] == CUT_MS + 2000
    if sys.platform != "win32":  # POSIX file modes; the Sump runs on Linux
        mode = stat.S_IMODE(os.stat(world.data_dir / "children" / f"{CHILD}.json").st_mode)
        assert mode == 0o600
    await rep.cycle()
    assert len(await world.stored("web")) == 3
    later = await world.add("web", "log", CUT_MS + 9000, text="line 9")
    await rep.cycle()
    assert [c for c, _ in await world.stored("web")] == [*logs, later]
    asked = {(s, k) for s, k, _ in world.link.asked}
    assert asked == {(f"self/{n}", k) for n in ("web", "__host__") for k in ("log", "metric")}


async def test_TEST_000327_once_each_across_a_stop_in_the_middle_of_a_batch(
    world: World,
) -> None:
    """TEST-000327-sJpO9KMY (br-FED-000007): the parent stops after storing 4
    of 7 records, before any watermark is written; started again, it stores
    the other 3: each once, none missed."""
    ids = [await world.add("web", "log", CUT_MS + i, text=str(i)) for i in range(7)]
    count = {"n": 0}

    async def dying(raw: bytes, **kw: Any) -> bool:
        if count["n"] == 4:
            raise RuntimeError("the parent stops")
        count["n"] += 1
        return await world.adapter.ingest(raw, **kw)

    with pytest.raises(RuntimeError):
        await world.replicator(ingest=dying).cycle()
    assert len(await world.stored("web")) == 4
    saved = world.file()  # the contact was saved; no watermark yet
    assert "self/web:log" not in saved["watermarks"]
    await world.replicator().cycle()  # a new process: its state read again
    stored = await world.stored("web")
    assert [c for c, _ in stored] == ids
    assert [r["text"] for _, r in stored] == [str(i) for i in range(7)]
    assert world.file()["watermarks"]["self/web:log"] == ids[-1]


async def test_TEST_000327_once_each_when_stopped_before_the_watermark_is_written(
    world: World, monkeypatch
) -> None:
    """TEST-000327-sJpO9KMY (br-FED-000007): the batch stored, the parent
    stops writing its watermark; started again, nothing is stored twice."""
    ids = [await world.add("web", "log", CUT_MS + i, text=str(i)) for i in range(5)]
    states = world.states()
    rep = world.replicator(states)
    saves = {"n": 0}
    real_save = ChildStates.save

    def save(self: ChildStates, child_id: str) -> None:
        saves["n"] += 1
        if saves["n"] > 1:  # the contact's save goes through, the batch's not
            raise OSError("the parent stops")
        real_save(self, child_id)

    monkeypatch.setattr(ChildStates, "save", save)
    with pytest.raises(OSError):
        await rep.cycle()
    monkeypatch.setattr(ChildStates, "save", real_save)
    assert "self/web:log" not in world.file()["watermarks"]
    assert len(await world.stored("web")) == 5
    await world.replicator().cycle()
    assert [c for c, _ in await world.stored("web")] == ids
    assert world.file()["watermarks"]["self/web:log"] == ids[-1]


def test_TEST_000327_backoff_doubles_to_five_minutes_and_starts_over_after_a_minute_up() -> None:
    """TEST-000327-sJpO9KMY: 2 s while up; 1, 2, 4 ... 300 s after failures;
    after a minute up, 1 s again."""
    backoff = Backoff()
    assert backoff.succeeded(0) == 2.0
    delays = [backoff.failed(t) for t in range(12)]
    assert delays == [1, 2, 4, 8, 16, 32, 64, 128, 256, 300, 300, 300]
    assert backoff.succeeded(100) == 2.0
    assert backoff.failed(130) == 300  # up only 30 s: still backing off
    backoff.succeeded(200)
    backoff.succeeded(261)
    assert backoff.failed(262) == 1


async def test_TEST_000327_an_unreachable_child_keeps_its_watermarks_and_backs_off(
    world: World,
) -> None:
    """TEST-000327-sJpO9KMY: a step that cannot reach the child says why,
    waits 1 s then 2 s, keeps the watermarks; answering again, it catches
    up from them and steps every 2 s."""
    first = await world.add("web", "log", CUT_MS + 1, text="a")
    rep = world.replicator()
    await rep.step()
    assert rep.error is None and rep.next_at == world.clock[0] + 2.0
    world.link.down = True
    await world.add("web", "log", CUT_MS + 2, text="b")
    await rep.step()
    assert "link down" in (rep.error or "") and rep.next_at == world.clock[0] + 1.0
    await rep.step()
    assert rep.next_at == world.clock[0] + 2.0
    await rep.step()
    assert rep.next_at == world.clock[0] + 4.0
    assert world.file()["watermarks"]["self/web:log"] == first
    world.link.down = False
    await rep.step()
    assert rep.error is None and rep.next_at == world.clock[0] + 2.0
    assert [r["text"] for _, r in await world.stored("web")] == ["a", "b"]


async def test_TEST_000327_catches_up_oldest_first_with_a_live_page_between(
    world: World, monkeypatch
) -> None:
    """TEST-000327-sJpO9KMY: pages of 2 here: after one page of every
    source, the source with the oldest watermark gets the next page, and a
    source that is not behind gets one between each two."""
    monkeypatch.setattr(replication, "PAGE", 2)
    for i in range(5):
        await world.add("web", "metric", CUT_MS + i, cpu_percent=i)
    await asyncio.sleep(0.005)  # the log entries' ids a later ms: older is the metrics
    for i in range(7):
        await world.add("web", "log", CUT_MS + 100 + i, text=str(i))
    await world.add("__host__", "metric", CUT_MS, cpu_percent=1)
    rep = world.replicator()
    await rep.cycle()
    pulled = [(s.removeprefix("self/"), k) for s, k, _ in world.link.asked]
    host_log, host_metric = ("__host__", "log"), ("__host__", "metric")
    web_log, web_metric = ("web", "log"), ("web", "metric")
    assert pulled == [
        # One page of each.
        host_log,
        host_metric,
        web_log,
        web_metric,
        # The oldest behind (the metrics, older entries), then a live page, ...
        web_metric,
        host_log,
        web_metric,
        host_metric,
        web_log,
        host_log,
        web_log,
        host_metric,
        web_log,
        host_log,
    ]
    assert len(await world.stored("web")) == 7
    assert len(await world.stored("web", "metric")) == 5
    assert not world.file()["caught_up"]  # its first pages were full


async def test_TEST_000327_bad_names_and_bad_records_are_dropped_and_counted(
    world: World,
) -> None:
    """TEST-000327-sJpO9KMY (br-RECORD-000001): a name the parent's rule
    refuses, a record naming another source, another kind, or a bad time:
    dropped and counted once, never stored; the rest stored."""
    world.kind.containers = ["web", "bad name!"]
    await world.add("bad name!", "log", CUT_MS + 1, text="x")
    await world.add("bad name!", "log", CUT_MS + 2, text="y")
    await world.add("web", "log", CUT_MS + 3, text="good")
    await world.child.xadd(
        stream_key("self/web", "log"),
        {"json": json.dumps({"kind": "log", "source": "self/db", "ts": iso(CUT_MS + 4)})},
    )
    await world.child.xadd(
        stream_key("self/web", "log"),
        {"json": json.dumps({"kind": "metric", "source": "self/web", "ts": iso(CUT_MS + 5)})},
    )
    await world.child.xadd(
        stream_key("self/web", "log"),
        {"json": json.dumps({"kind": "log", "source": "self/web", "ts": "yesterday"})},
    )
    rep = world.replicator()
    await rep.cycle()
    await rep.cycle()
    assert [r["text"] for _, r in await world.stored("web")] == ["good"]
    assert world.file()["dropped"] == 5
    keys = [k.decode() async for k in world.parent.scan_iter(match="sump:records:*")]
    assert not [k for k in keys if "bad" in k]


# TEST-000328-sJpO9KMY: gaps.


async def test_TEST_000328_a_trim_past_the_watermark_is_a_gap_never_filled(
    world: World,
) -> None:
    """TEST-000328-sJpO9KMY: 3 pulled; while the link is down 5 more come and
    the child keeps only the last 2: a gap from the last stored record's
    time to the first available one's, kept in the file; replication goes
    on from what is there, once."""
    for i in range(3):
        await world.add("web", "log", CUT_MS + i * 1000, text=str(i))
    rep = world.replicator()
    await rep.cycle()
    for i in range(3, 8):
        await world.add("web", "log", CUT_MS + i * 1000, text=str(i))
    await world.child.xtrim(stream_key("self/web", "log"), maxlen=2, approximate=False)
    await rep.cycle()
    gap = {"source": "self/web", "kind": "log", "from": CUT_MS + 2000, "to": CUT_MS + 6000}
    assert world.file()["gaps"] == [gap]
    assert [r["text"] for _, r in await world.stored("web")] == ["0", "1", "2", "6", "7"]
    await rep.cycle()
    assert world.file()["gaps"] == [gap]
    assert len(await world.stored("web")) == 5


async def test_TEST_000328_a_trim_of_what_was_pulled_is_no_gap(world: World) -> None:
    """TEST-000328-sJpO9KMY: the child trims records already pulled (the
    watermark's own entry kept): no gap."""
    for i in range(4):
        await world.add("web", "log", CUT_MS + i, text=str(i))
    rep = world.replicator()
    await rep.cycle()
    await world.add("web", "log", CUT_MS + 10, text="4")
    await world.child.xtrim(stream_key("self/web", "log"), maxlen=2, approximate=False)
    await rep.cycle()
    assert world.file()["gaps"] == []
    assert len(await world.stored("web")) == 5


# TEST-000329-sJpO9KMY: the clock offset, kept.


async def test_TEST_000329_the_offset_and_contact_are_kept_with_the_watermarks(
    world: World,
) -> None:
    """TEST-000329-sJpO9KMY: the child (here this machine's clock) is about
    0 ms off; offset and last contact are in the child's file; the clock is
    read again at most once a minute."""
    rep = world.replicator()
    before = int(time.time() * 1000)
    await rep.cycle()
    saved = world.file()
    assert abs(saved["clock_offset_ms"]) < 1000
    assert before <= saved["last_contact_at"] <= int(time.time() * 1000)
    world.link.asked.clear()
    requests = world.link.requests
    await rep.cycle()
    # 4 pulls (targets listed again only every 30 s), no clock read.
    assert world.link.requests - requests == 4
    world.clock[0] += 61
    requests = world.link.requests
    await rep.cycle()
    assert world.link.requests - requests == 4 + 1 + 1  # pulls, targets, info


# TEST-000330-sJpO9KMY: versions.


def test_TEST_000330_major_and_minor_must_match_a_patch_may_differ() -> None:
    """TEST-000330-sJpO9KMY (br-FED-000010)."""
    assert versions_match("0.1.9", "0.1.2") is True
    assert versions_match("0.2.0", "0.1.2") is False
    assert versions_match("1.1.2", "0.1.2") is False
    assert versions_match("dev", "0.1.2") is False
    assert versions_match(None, "0.1.2") is None


async def test_TEST_000330_another_version_stops_replication_until_it_matches(
    world: World,
) -> None:
    """TEST-000330-sJpO9KMY: a child of another minor version: nothing
    pulled, the watermarks kept, said; the same again: replication goes on
    from the watermarks."""
    first = await world.add("web", "log", CUT_MS + 1, text="a")
    rep = world.replicator()
    await rep.cycle()
    await world.add("web", "log", CUT_MS + 2, text="b")
    rep.parent_version = "0.9.0"  # as if this Sump were upgraded alone
    world.clock[0] += 61
    world.link.asked.clear()
    await rep.step()
    assert rep.version_ok is False and world.link.asked == []
    assert "not this Sump's 0.9.0" in (rep.error or "")
    assert rep.next_at == world.clock[0] + 2.0  # it answers: asked again soon
    assert world.file()["watermarks"]["self/web:log"] == first
    assert len(await world.stored("web")) == 1
    rep.parent_version = __version__
    await rep.step()
    assert rep.version_ok is True and rep.error is None
    assert [r["text"] for _, r in await world.stored("web")] == ["a", "b"]


# TEST-000331-sJpO9KMY: backfill, pull on query retired, events.


async def test_TEST_000331_a_secondary_from_before_is_backfilled_from_its_cut(
    world: World,
) -> None:
    """TEST-000331-sJpO9KMY: no file yet: from the child's oldest entry, its
    records before the cut skipped (this Sump's own history kept, not
    counted as dropped), those from the cut on stored."""
    own = {"kind": "log", "source": f"{SID}/web", "ts": iso(CUT_MS - 5000), "text": "own"}
    await world.parent.xadd(stream_key(f"{SID}/web", "log"), {"json": json.dumps(own)})
    await world.add("web", "log", CUT_MS - 2000, text="before")
    await world.add("web", "log", CUT_MS - 1000, text="before")
    after = [await world.add("web", "log", CUT_MS + i, text=f"after {i}") for i in range(3)]
    await world.replicator().cycle()
    stored = await world.stored("web")
    assert [(c, r["text"]) for c, r in stored] == [
        (None, "own"),
        *[(c, f"after {i}") for i, c in enumerate(after)],
    ]
    assert world.file()["dropped"] == 0


async def _plugin(world: World, monkeypatch) -> SumpPluginSSH:
    plugin = SumpPluginSSH({"SUMP_DATA_DIR": str(world.data_dir)})
    plugin.store().add(StreamDef(SID, "ssh", user="ops", host="lab", port=22))
    plugin.store().set_secondary(
        SID,
        {
            "host": "lab",
            "ssh_port": 22,
            "ssh_user": "ops",
            "sump_port": 8775,
            "owner": "alice",
            "parent_user": PARENT_USER,
            "promoted_at": CUT_MS,
        },
    )
    monkeypatch.setattr(plugin, "secondary_client", lambda _sid: world.link)
    return plugin


async def test_TEST_000331_once_caught_up_queries_read_only_this_sump(
    world: World, monkeypatch
) -> None:
    """TEST-000331-sJpO9KMY: while behind, a query still joins the child's
    part; once a step's first pages were all less than full,
    `federated_source` answers None, also after a restart, and a query
    reads this Sump's store with no request to the child. The Child shows
    what was replicated."""
    monkeypatch.setattr(replication, "PAGE", 2)
    for i in range(5):
        await world.add("web", "log", CUT_MS + i * 1000, text=str(i))
    plugin = await _plugin(world, monkeypatch)
    [rep] = plugin.replicators(world.adapter)
    source = f"{SID}/web"
    await rep.cycle()
    assert plugin.federated_source(source) is not None  # its first page was full
    await rep.cycle()
    assert plugin.federated_source(source) is None
    assert SumpPluginSSH({"SUMP_DATA_DIR": str(world.data_dir)}).federated_source(source) is None
    queries = FederatedRedis(world.parent, plugin.federated_source)
    requests = world.link.requests
    got = await query_records(
        queries, source, kind="log", start=datetime.fromtimestamp(CUT_MS / 1000 - 60, UTC)
    )
    assert [r["text"] for r in got["records"]] == [str(i) for i in range(5)]
    assert world.link.requests == requests
    child = await plugin.child(SID)
    assert child is not None
    assert child["replicated_until"] == {"self/web:log": CUT_MS + 4000}
    assert (child["gaps"], child["dropped"], child["version_ok"]) == ([], 0, True)
    assert child["state"] == "active" and abs(child["clock_offset_ms"]) < 1000
    assert child["last_contact_at"] is not None


async def test_TEST_000331_the_child_s_gaps_are_in_its_child_json(
    world: World, monkeypatch
) -> None:
    """TEST-000331-sJpO9KMY with TEST-000328-sJpO9KMY: `GET /children`'s
    Child carries the gaps replication recorded; a child forgotten
    (uninstalled) leaves no file."""
    plugin = await _plugin(world, monkeypatch)
    [rep] = plugin.replicators(world.adapter)
    await world.add("web", "log", CUT_MS + 1000, text="a")
    await rep.cycle()
    for i in range(2, 6):
        await world.add("web", "log", CUT_MS + i * 1000, text="b")
    await world.child.xtrim(stream_key("self/web", "log"), maxlen=1, approximate=False)
    await rep.cycle()
    child = await plugin.child(SID)
    assert child is not None
    assert child["gaps"] == [
        {"source": "self/web", "kind": "log", "from": CUT_MS + 1000, "to": CUT_MS + 5000}
    ]
    path = world.data_dir / "children" / f"{child['id']}.json"
    assert path.exists()
    await plugin._forget_child(SID)
    assert not path.exists() and plugin.replicators(world.adapter) == []


async def test_TEST_000331_events_fire_on_replicated_lines_a_late_one_flagged(
    world: World,
) -> None:
    """TEST-000331-sJpO9KMY (design 5.6): a log event on the stream fires on
    a line replicated into this Sump's Redis; a line two minutes old when
    it arrives (a catch-up) fires flagged `late_ms`."""
    store = EventStore(world.parent)
    now = {"ms": int(time.time() * 1000)}
    engine = Engine(world.parent, store, now=lambda: now["ms"])
    spec = {
        "name": "errors",
        "stream": SID,
        "containers": ["web"],
        "conditions": [{"type": "log", "pattern": "ERROR"}],
    }
    await store.create(spec, "alice", now["ms"] - 10)
    rep = world.replicator()
    await world.add("web", "log", now["ms"] - 500, text="ERROR boom")
    await rep.cycle()
    [firing] = await engine.tick()
    assert firing["detail"] == "web: ERROR boom" and "late_ms" not in firing
    assert await engine.tick() == []  # nothing new: armed again
    await world.add("web", "log", now["ms"] - 120_000, text="ERROR while away")
    await rep.cycle()
    [late] = await engine.tick()
    assert late["detail"] == "web: ERROR while away"
    assert 119_000 <= int(late["late_ms"]) <= 121_000


async def test_TEST_000327_one_supervised_task_steps_the_children_due(
    world: World, monkeypatch
) -> None:
    """TEST-000327-sJpO9KMY (br-PLUGIN-000006): the plugin registers
    "replication" as a background task beside "collection" (and
    "lifecycle", FR-000337); a tick steps only the children whose step is due."""
    registered: dict[str, Any] = {}

    class Manager:
        ingest_adapter = world.adapter

        def add_background_task(self, name: str, factory: Any) -> None:
            registered[name] = factory

    plugin = await _plugin(world, monkeypatch)
    plugin.register_background_task(Manager())
    assert set(registered) == {"collection", "replication", "lifecycle"}
    [rep] = plugin.replicators(world.adapter)
    await world.add("web", "log", CUT_MS + 1, text="a")
    clock = [0.0]
    task = replication.Replication(lambda: [rep], clock=lambda: clock[0])
    rep.next_at = 5.0
    await task.tick()
    assert await world.stored("web") == []
    clock[0] = 5.0
    await task.tick()
    assert [r["text"] for _, r in await world.stored("web")] == ["a"]


async def test_TEST_000336_the_parent_sets_self_s_followed_set_on_a_real_child(
    world: World,
) -> None:
    """TEST-000336-sJpO9KMY, TEST-000335-sJpO9KMY (br-FED-000011): on the
    real child app marked with `parent.json`, the parent's own client
    (logged in with its key as its user there) sets `self`'s followed set
    and pauses it, and is refused 403 anything else (adding a stream)."""
    marker = {"parent_user": PARENT_USER, "parent_id": "0123456789ab"}
    (world.data_dir.parent / "child" / "parent.json").write_text(json.dumps(marker))
    client = world.link.client
    put = await client.request(
        "PUT", "/streams/self/followed", json={"containers": ["web"], "services": []}
    )
    assert put.status_code == 200, put.text
    assert put.json() == {"containers": ["web"], "services": []}
    paused = await client.request("PUT", "/streams/self/paused", json={"paused": True})
    assert paused.status_code == 200
    refused = await client.request("POST", "/streams", json={"kind": "self"})
    assert refused.status_code == 403


async def test_TEST_000334_the_parent_logs_out_of_a_real_child(world: World) -> None:
    """TEST-000334-sJpO9KMY: before detaching, the parent ends its session
    on the child: its token is revoked there and forgotten here; with no
    token, logging out asks nothing."""
    client = world.link.client
    assert (await client.request("GET", "/streams")).status_code == 200
    token = client._token
    assert token is not None
    await client.logout()
    assert client._token is None
    async with httpx.AsyncClient(transport=client._transport, base_url="http://child") as http:
        answer = await http.get("/streams", headers={"Authorization": f"Bearer {token}"})
    assert answer.status_code == 401
    await client.logout()


# TEST-000346-sJpO9KMY: a trim of exactly what was pulled is no gap.


async def test_TEST_000346_a_trim_of_exactly_the_watermark_entry_is_no_gap(world: World) -> None:
    """TEST-000346-sJpO9KMY (br-FED-000007): 3 pulled; 2 more come and the
    child keeps only those 2, the watermark entry trimmed and nothing after
    it: no gap, each record once; the position kept in the file."""
    for i in range(3):
        await world.add("web", "log", CUT_MS + i * 1000, text=str(i))
    rep = world.replicator()
    await rep.cycle()
    assert world.file()["positions"] == {"self/web:log": 3}
    for i in range(3, 5):
        await world.add("web", "log", CUT_MS + i * 1000, text=str(i))
    await world.child.xtrim(stream_key("self/web", "log"), maxlen=2, approximate=False)
    await rep.cycle()
    assert world.file()["gaps"] == []
    assert [r["text"] for _, r in await world.stored("web")] == ["0", "1", "2", "3", "4"]
    assert world.file()["positions"] == {"self/web:log": 5}
    # One more trimmed than was pulled: a gap, as before.
    for i in range(5, 8):
        await world.add("web", "log", CUT_MS + i * 1000, text=str(i))
    await world.child.xtrim(stream_key("self/web", "log"), maxlen=2, approximate=False)
    await rep.cycle()
    assert world.file()["gaps"] == [
        {"source": "self/web", "kind": "log", "from": CUT_MS + 4000, "to": CUT_MS + 6000}
    ]


async def test_TEST_000346_the_position_follows_page_by_page(world: World, monkeypatch) -> None:
    """TEST-000346-sJpO9KMY: pages of 2 over 7 entries: the position from
    the oldest held, then on from the watermark, then the newest's; a trim
    of all 7 then is no gap."""
    monkeypatch.setattr("sump_plugin_ssh.replication.PAGE", 2)
    for i in range(7):
        await world.add("web", "log", CUT_MS + i * 1000, text=str(i))
    rep = world.replicator()
    await rep.cycle()
    assert len(await world.stored("web")) == 7
    assert world.file()["positions"] == {"self/web:log": 7}
    await world.add("web", "log", CUT_MS + 7000, text="7")
    await world.child.xtrim(stream_key("self/web", "log"), maxlen=1, approximate=False)
    await rep.cycle()
    assert world.file()["gaps"] == []
    assert len(await world.stored("web")) == 8


async def test_TEST_000346_without_the_counts_a_trimmed_watermark_entry_is_a_gap(
    world: World, monkeypatch
) -> None:
    """TEST-000346-sJpO9KMY: a child that does not send `added` (before
    this change): the watermark entry trimmed is a gap, as before."""
    import correlate_sump.app as core

    real = core.records_since

    async def older(*args: Any, **kwargs: Any) -> dict[str, Any]:
        got = await real(*args, **kwargs)
        return {"records": got["records"], "first_id": got["first_id"]}

    monkeypatch.setattr(core, "records_since", older)
    for i in range(3):
        await world.add("web", "log", CUT_MS + i * 1000, text=str(i))
    rep = world.replicator()
    await rep.cycle()
    for i in range(3, 5):
        await world.add("web", "log", CUT_MS + i * 1000, text=str(i))
    await world.child.xtrim(stream_key("self/web", "log"), maxlen=2, approximate=False)
    await rep.cycle()
    assert len(world.file()["gaps"]) == 1
    assert len(await world.stored("web")) == 5


async def test_TEST_000346_a_watermark_moved_by_recovery_has_no_position(world: World) -> None:
    """TEST-000346-sJpO9KMY: stopped between ingest and the watermark write,
    the watermark moved to what was stored has no known position: a trim of
    it would be a gap, as before; the next page that reaches the newest
    entry gives it one again."""
    ids = [await world.add("web", "log", CUT_MS + i, text=str(i)) for i in range(3)]
    states = world.states()
    rep = world.replicator(states)
    await rep.cycle()
    state = states.get(CHILD)
    state.watermarks["self/web:log"] = ids[0]
    state.positions["self/web:log"] = 1
    states.save(CHILD)
    await world.replicator().cycle()
    assert world.file()["watermarks"]["self/web:log"] == ids[-1]
    assert "self/web:log" not in world.file()["positions"]
    await world.add("web", "log", CUT_MS + 10, text="3")
    await world.replicator().cycle()
    assert world.file()["positions"] == {"self/web:log": 4}
