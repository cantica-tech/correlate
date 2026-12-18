"""Regression corpus of cttc's bugs: Sump-hosted events (EVENT).

One test per cttc bug whose behavior the Sump owns (br-BUILD-000006-sJpO9KMY).
Each is a skipped placeholder until its roadmap item builds the code; then a
strict expected failure (`xfail(strict=True)`) until the code exists; then a
passing test. See README.md in this folder for the whole corpus.

cttc evaluated events in its window, on what the charts showed; the Sump
evaluates them on its own live streams (`sump_plugin_events`), here on a fake
Redis with the engine's clock set by the test.
"""

from __future__ import annotations

import json
import time
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import fakeredis.aioredis
import pytest
from sump_plugin_events.artifacts import ArtifactRefused, Artifacts
from sump_plugin_events.engine import LOG_PAGE, Engine, EventStore

from correlate_sump.ingest import stream_key

CPU_OVER_50 = {"type": "metric", "metric": "cpu", "op": ">", "threshold": 50}
ALERT = {"type": "log", "pattern": "ALERT"}


class Sump:
    """A fake Sump: its Redis, a clock, its events, engine and artifacts."""

    def __init__(self, folder: Path) -> None:
        self.redis = fakeredis.aioredis.FakeRedis()
        self.now = float(int(time.time() * 1000))
        self.folder = folder
        self.store = EventStore(self.redis)
        self.artifacts = Artifacts(self.redis, folder)
        self.engine = Engine(self.redis, self.store, lambda: self.now, self.artifacts)

    def _ts(self, ago_ms: float) -> str:
        return datetime.fromtimestamp((self.now - ago_ms) / 1000, UTC).isoformat()

    async def metric(self, source: str, cpu: float, ago_ms: float = 0) -> None:
        record = {"kind": "metric", "source": source, "ts": self._ts(ago_ms), "cpu_percent": cpu}
        await self.redis.xadd(stream_key(source, "metric"), {"json": json.dumps(record)})

    async def log(self, source: str, text: str) -> None:
        record = {"kind": "log", "source": source, "ts": self._ts(0), "text": text}
        await self.redis.xadd(stream_key(source, "log"), {"json": json.dumps(record)})

    async def event(self, **spec: Any) -> Any:
        base = {"name": "busy", "stream": "self", "conditions": [CPU_OVER_50]}
        return await self.store.create({**base, **spec}, "ann", int(self.now))


@pytest.fixture
def sump(tmp_path: Path) -> Sump:
    return Sump(tmp_path / "artifacts")


async def test_cttc_bug_000015_ui_metric_events_are_evaluated_against_displayed(
    sump: Sump,
) -> None:
    """cttc BUG-000015-uKKrzikI (High): UI metric events are evaluated against displayed,
    not live, data.

    cttc read the chart's visible window, loaded files included, so panning to
    history fired on old values. The Sump reads each watched source's latest
    record of its own stream only, and only while it is live (15 s): a breach
    in the past, or on another stream, never fires.

    br-EVENT-000004-sJpO9KMY, roadmap Item 45 (RM-000046-sJpO9KMY).
    """
    await sump.event()
    # History: a breach, then a calm live value.
    await sump.metric("self/web", cpu=99, ago_ms=600_000)
    await sump.metric("self/web", cpu=10)
    # Another stream (as a loaded file's would be): breaching, never watched.
    await sump.metric("file/web", cpu=99)
    assert await sump.engine.tick() == []
    # A breach that is the latest but no longer live does not fire either.
    await sump.metric("self/api", cpu=99, ago_ms=20_000)
    assert await sump.engine.tick() == []
    # Live and breaching: fires.
    await sump.metric("self/web", cpu=80)
    assert [f["detail"] for f in await sump.engine.tick()] == ["web cpu 80.0 > 50"]


async def test_cttc_bug_000022_metric_condition_checks_only_the_first_series(
    sump: Sump,
) -> None:
    """cttc BUG-000022-uKKrzikI (High): Metric condition checks only the first series with
    data.

    cttc returned at the first series with a value, passing or not. Every
    watched series is checked: a breach on the last one fires.

    br-EVENT-000004-sJpO9KMY, roadmap Item 45 (RM-000046-sJpO9KMY).
    """
    await sump.event()
    for name in ("api", "db", "web"):
        await sump.metric(f"self/{name}", cpu=5)
    await sump.metric("self/zeta", cpu=99)
    assert [f["detail"] for f in await sump.engine.tick()] == ["zeta cpu 99.0 > 50"]


async def test_cttc_bug_000023_log_condition_skips_lines_beyond_200_per_tick(
    sump: Sump,
) -> None:
    """cttc BUG-000023-uKKrzikI (High): Log condition skips lines beyond 200 per tick.

    cttc read 200 rows from its cursor, then moved the cursor to the end. The
    Sump reads every line since its position, page after page: a match after
    more than two pages of other lines in one tick fires.

    br-EVENT-000004-sJpO9KMY, roadmap Item 45 (RM-000046-sJpO9KMY).
    """
    await sump.log("self/web", "before the event")
    await sump.event(conditions=[ALERT])
    for n in range(2 * LOG_PAGE + 50):
        await sump.log("self/web", f"line {n}")
    await sump.log("self/web", "ALERT at the very end")
    assert [f["detail"] for f in await sump.engine.tick()] == ["web: ALERT at the very end"]


async def test_cttc_bug_000024_new_log_condition_starts_at_row_0(sump: Sump) -> None:
    """cttc BUG-000024-uKKrzikI (Medium): New log condition starts at row 0.

    cttc's new event read the source from its first row. A new event's
    position is the stream's tail: matching lines from before it never fire,
    the next matching line does.

    br-EVENT-000004-sJpO9KMY, roadmap Item 45 (RM-000046-sJpO9KMY).
    """
    for n in range(3):
        await sump.log("self/web", f"ALERT old {n}")
    await sump.event(conditions=[ALERT])
    assert await sump.engine.tick() == []
    await sump.log("self/web", "ALERT new")
    assert [f["detail"] for f in await sump.engine.tick()] == ["web: ALERT new"]


async def test_cttc_bug_000025_event_tick_overwrites_concurrent_event_edits(
    sump: Sump,
) -> None:
    """cttc BUG-000025-uKKrzikI (High): Event tick overwrites concurrent event edits.

    cttc's tick loaded the event list, awaited the network, then saved its
    stale copy over any edit made meanwhile. The engine writes only an
    event's state, and only for the definition version it evaluated: an edit
    made during an evaluation is kept, and that evaluation neither saves nor
    fires.

    br-EVENT-000007-sJpO9KMY, roadmap Item 46 (RM-000047-sJpO9KMY).
    """
    event = await sump.event()
    await sump.metric("self/web", cpu=80)
    # The engine's copy, loaded before the owner's edit lands.
    loaded = await sump.store.get(event.id)
    assert loaded is not None
    await sump.store.update(event.id, {"version": 1, "name": "renamed"}, "ann")
    assert await sump.engine.evaluate(loaded) is None
    stored = await sump.store.get(event.id)
    assert stored is not None
    assert (stored.name, stored.version, stored.trigger_count) == ("renamed", 2, 0)
    # The next tick reads the edited event, and fires once.
    assert [f["name"] for f in await sump.engine.tick()] == ["renamed"]
    stored = await sump.store.get(event.id)
    assert stored is not None
    assert (stored.name, stored.trigger_count) == ("renamed", 1)


async def test_cttc_bug_000027_event_artifact_name_allows_path_traversal(
    sump: Sump,
) -> None:
    """cttc BUG-000027-uKKrzikI (Critical): Event artifact name allows path traversal.

    cttc joined the user-typed event name into its artifact's path, so
    `../` wrote outside its folder. The Sump names an artifact's file from
    the id it makes, whatever the event is called, and refuses any other
    name: an event named to climb out leaves its artifact in the folder.

    br-EVENT-000005-sJpO9KMY, roadmap Item 47 (RM-000048-sJpO9KMY).
    """
    escape = sump.folder.parent / "escaped.recording"
    await sump.event(
        name="../escaped",
        action={"kind": "snapshot", "minutes": 1, "keep_days": 0},
    )
    await sump.metric("self/web", cpu=80)
    [firing] = await sump.engine.tick()
    record = await sump.artifacts.get(firing["artifact"])
    assert record is not None
    assert record["status"] == "complete"
    assert [p.name for p in sump.folder.iterdir()] == [f"{record['id']}.recording"]
    assert not escape.exists()
    assert list(sump.folder.parent.glob("*.recording")) == []
    for bad in ("../escaped", "../../etc/passwd", "a/b"):
        with pytest.raises(ArtifactRefused):
            sump.artifacts.path(bad)


async def test_cttc_bug_000032_pending_session_is_polled_forever(sump: Sump) -> None:
    """cttc BUG-000032-uKKrzikI (High): Pending session is polled forever.

    cttc polled a gateway session every tick, without end, whatever went
    wrong. A recording is made on the Sump: once its time is up it is
    completed, or failed with why when its stream holds no data any more, and
    never looked at again; nothing stays pending.

    br-EVENT-000006-sJpO9KMY, roadmap Item 47 (RM-000048-sJpO9KMY).
    """
    await sump.event(
        containers=["web"],
        action={"kind": "recording", "minutes": 1, "keep_days": 0},
    )
    await sump.metric("self/web", cpu=80)
    [firing] = await sump.engine.tick()
    artifact = firing["artifact"]
    record = await sump.artifacts.get(artifact)
    assert record is not None
    assert record["status"] == "pending"
    # Its stream goes away before the recording is due.
    await sump.redis.delete(stream_key("self/web", "metric"))
    sump.now += 61_000
    await sump.engine.tick()
    record = await sump.artifacts.get(artifact)
    assert record is not None
    assert (record["status"], record["reason"]) == ("failed", "the stream has no data")
    # Settled: later ticks leave it as it is.
    sump.now += 5_000
    assert await sump.artifacts.complete_due(int(sump.now)) == []
