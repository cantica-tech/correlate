"""Collection (REQ-000025-sJpO9KMY Requirement 3): the followed containers'
and services' logs, and the containers' stats, written as records.

As cttc's gateway did, but in the Sump (decided in FEAT-000026-sJpO9KMY):

- One log follower per followed container (`docker logs -f --timestamps`)
  or service (`docker service logs -f --timestamps --raw`), from its last
  stored record when the Sump starts again (at most an hour back,
  FEAT-000102-sJpO9KMY) or else from now, and from its last line after a
  drop; each line a `log` record. A follower that
  ends (a container stopped, a host away) is tried again after 5 s for as
  long as it is followed.
- One stats poll per stream that follows containers: `docker stats
  --no-stream` every 5 s, each followed container a `metric` record.
- One host reader per stream that follows anything (REQ-000032-sJpO9KMY):
  a loop on the host printing its `/proc` figures every 5 s
  (`sump_plugin_ssh.host`), each sample a `metric` record of
  `<stream>/__host__`; it starts and stops with the stream's collection and
  is tried again after 5 s when it ends.

A stream's readers share one `HostGate` (br-STREAM-000015-sJpO9KMY): once a
connection to the stream's host fails, none connects again until a single
probe gets through, the probes 1 s apart, then twice as long each time up to
5 minutes (replication's `Backoff`), so a host that refuses the Sump's key
is not flooded with connections. A refused key also holds the stream's
transport back 30 s, then longer (`transport.py`, BUG-000120-sJpO9KMY):
a probe before then fails without connecting.

`apply` makes one stream's running followers exactly its followed set
(br-STREAM-000002-sJpO9KMY); other streams are untouched. Records go to the
Sump's record store through its ingest adapter, `source` `<stream>/<name>`.
"""

from __future__ import annotations

import asyncio
import json
import logging
import re
import time
from collections import Counter, deque
from collections.abc import Awaitable, Callable
from datetime import UTC, datetime, timedelta
from typing import Any, NamedTuple

from correlate_sump.ingest import stream_key
from correlate_sump.transport import Transport
from sump_plugin_ssh.host import BEGIN, END, host_record, parse_sample
from sump_plugin_ssh.replication import Backoff
from sump_plugin_ssh.streams import Followed
from sump_plugin_ssh.transport import SSH_FAILURE_RETURNCODE, connect_failed

logger = logging.getLogger(__name__)

#: The longest a host reader's cleanup may take.
CLEANUP_TIMEOUT_S = 15

#: How often stats are read, and how long before a lost follower retries:
#: cttc's 5 s.
STATS_EVERY_S = 5.0
RETRY_AFTER_S = 5.0

#: Stores one raw record; the Sump's `IngestAdapter.ingest`.
Sink = Callable[[bytes], Awaitable[bool]]
#: The transport of a stream, or None while it cannot be reached.
TransportFor = Callable[[str], Transport | None]


#: How to read a stream's host: its transport, the reader's command, and the
#: host's name for the records; None when it cannot be read now.
class HostReader(NamedTuple):
    """How to read a stream's host: the command on a transport, the host's
    name, and the command removing what it leaves running once it stops."""

    transport: Transport
    args: list[str]
    host: str
    #: Run once the reader stops, ended or cancelled (BUG-000100-sJpO9KMY).
    cleanup: list[str] | None = None


HostReaderFor = Callable[[str], Awaitable[HostReader | None]]


class StoredTail(NamedTuple):
    """The end of a source's stored log (FEAT-000102-sJpO9KMY): the newest
    stored record's time, and the lines of every stored record of that time,
    oldest first, each a `(stream, text)` pair; a joined record (br-RECORD-000005)
    gives each of its lines."""

    ts: str
    lines: list[tuple[str, str]]


#: Reads the end of a source's (`<stream>/<name>`) stored log; None when
#: nothing is stored (FEAT-000102-sJpO9KMY).
StoredTailReader = Callable[[str], Awaitable[StoredTail | None]]

#: How far back a follower may catch up after the Sump starts again: the lines
#: written while it was down for at most an hour (FEAT-000102-sJpO9KMY, a
#: user decision); older ones are left out.
CATCH_UP_LIMIT = timedelta(hours=1)

#: How many of a source's newest stored records the default reader looks at.
TAIL_COUNT = 50

#: Waits a number of seconds; `asyncio.sleep`, replaced in tests.
Sleep = Callable[[float], Awaitable[None]]

#: What a probe of a refusing host runs: the cheapest command that needs a
#: connection.
PROBE = ("true",)


class HostGate:
    """When a stream's readers may connect to its host (br-STREAM-000015-sJpO9KMY).

    Open while connections get through. A reader whose connection fails
    closes it (`failed`); then every reader waits in `admit`, where one at a
    time, once the backoff has passed, probes the host with `PROBE`: a probe
    that connects opens the gate for all, one that does not doubles the wait
    (1 s up to 5 minutes, started over after a minute connected)."""

    def __init__(self, name: str, clock: Callable[[], float], sleep: Sleep) -> None:
        self._name = name
        self._clock = clock
        self._sleep = sleep
        self._backoff = Backoff()
        self._lock = asyncio.Lock()
        self._next_at = 0.0
        #: Whether the host's last connection failed and no probe got through since.
        self.refused = False

    async def admit(self, transport: Transport) -> None:
        """Return once a reader may connect: at once while the gate is open,
        else when a probe (this reader's or another's) got through."""
        while self.refused:
            async with self._lock:
                if not self.refused:
                    return
                wait = self._next_at - self._clock()
                if wait > 0:
                    await self._sleep(wait)
                    continue
                result = await transport.run(list(PROBE))
                if result.returncode == SSH_FAILURE_RETURNCODE and connect_failed(result.stderr):
                    self._refuse(result.stderr)
                else:
                    self.connected()

    def failed(self, reason: str) -> None:
        """A reader's connection failed: close the gate, unless it already is
        (the readers of one stream fail together; only probes double the wait)."""
        if not self.refused:
            self._refuse(reason)

    def connected(self) -> None:
        """A connection got through: open the gate."""
        if self.refused:
            logger.info("collection: %s answers again", self._name)
        self.refused = False
        self._backoff.succeeded(self._clock())

    def _refuse(self, reason: str) -> None:
        now = self._clock()
        delay = self._backoff.failed(now)
        self.refused = True
        self._next_at = now + delay
        logger.warning(
            "collection: cannot connect to %s (%s); trying again in %.0f s",
            self._name,
            reason.strip()[:200],
            delay,
        )


_TS = re.compile(r"^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.(\d+))?(Z|[+-]\d\d:\d\d) ?(.*)$", re.S)
_SIZE = re.compile(r"^\s*([\d.]+)\s*([A-Za-z]*)\s*$")
_UNITS = {
    "": 1,
    "b": 1,
    "kb": 1000,
    "mb": 1000**2,
    "gb": 1000**3,
    "tb": 1000**4,
    "kib": 1024,
    "mib": 1024**2,
    "gib": 1024**3,
    "tib": 1024**4,
}


def split_timestamp(line: str) -> tuple[str, str] | None:
    """`docker logs --timestamps`' `<RFC 3339 time> <text>`, as an ISO time
    Python reads (microseconds at most) and the text; None without a time."""
    m = _TS.match(line)
    if not m:
        return None
    base, fraction, zone, text = m.groups()
    micro = (fraction or "0")[:6].ljust(6, "0")
    zone = "+00:00" if zone == "Z" else zone
    return f"{base}.{micro}{zone}", text


def size_bytes(text: str) -> int | None:
    """A Docker size ("1.5MiB", "12kB", "0B") in bytes; None if unreadable."""
    m = _SIZE.match(text)
    if not m or m.group(2).lower() not in _UNITS:
        return None
    return round(float(m.group(1)) * _UNITS[m.group(2).lower()])


def _pair(text: str) -> tuple[int | None, int | None]:
    left, _, right = text.partition("/")
    return size_bytes(left), size_bytes(right)


def stats_record(stream_id: str, row: dict[str, str], ts: str) -> dict[str, object]:
    """One `docker stats` row as a `metric` record."""
    mem_used, mem_limit = _pair(row.get("MemUsage", ""))
    net_rx, net_tx = _pair(row.get("NetIO", ""))
    block_read, block_write = _pair(row.get("BlockIO", ""))
    cpu = row.get("CPUPerc", "").rstrip("%")
    pids = row.get("PIDs", "")
    return {
        "kind": "metric",
        "source": f"{stream_id}/{row['Name']}",
        "ts": ts,
        "container": row["Name"],
        "cpu_percent": float(cpu) if cpu.replace(".", "", 1).isdigit() else None,
        "mem_used_bytes": mem_used,
        "mem_limit_bytes": mem_limit,
        "net_rx_bytes": net_rx,
        "net_tx_bytes": net_tx,
        "block_read_bytes": block_read,
        "block_write_bytes": block_write,
        "pids": int(pids) if pids.isdigit() else None,
    }


def _now() -> datetime:
    return datetime.now(UTC)


def _text(value: Any) -> str:
    """A Redis value as text, whether the client decodes responses or not."""
    return value.decode() if isinstance(value, bytes) else str(value)


def redis_stored_tail(redis: Any, count: int = TAIL_COUNT) -> StoredTailReader:
    """The default `StoredTailReader` (FEAT-000102-sJpO9KMY): over the Sump's
    Redis client, the source's `log` stream read newest first (`XREVRANGE`,
    `count` entries); the newest time among them, and the lines of the records
    of that time in the order they were stored."""

    async def read(source: str) -> StoredTail | None:
        entries = await redis.xrevrange(stream_key(source, "log"), count=count)
        records: list[tuple[datetime, str, dict[str, Any]]] = []
        for _id, fields in reversed(entries or []):
            raw = fields.get(b"json", fields.get("json"))
            if raw is None:
                continue
            try:
                record = json.loads(_text(raw))
                ts = datetime.fromisoformat(record["ts"])
            except (ValueError, KeyError, TypeError):
                continue
            if ts.tzinfo is None:
                continue
            records.append((ts, record["ts"], record))
        if not records:
            return None
        newest = max(ts for ts, _, _ in records)
        lines = [
            (str(record.get("stream", "stdout")), line)
            for ts, _, record in records
            if ts == newest
            for line in str(record.get("text", "")).split("\n")
        ]
        return StoredTail(next(text for ts, text, _ in records if ts == newest), lines)

    return read


class Collection:
    """The Sump's running followers and stats polls, per stream."""

    def __init__(
        self,
        sink: Sink,
        transport_for: TransportFor,
        *,
        stats_every: float = STATS_EVERY_S,
        retry_after: float = RETRY_AFTER_S,
        now: Callable[[], datetime] = _now,
        host_reader: HostReaderFor | None = None,
        clock: Callable[[], float] = time.monotonic,
        sleep: Sleep = asyncio.sleep,
        stored_tail: StoredTailReader | None = None,
    ) -> None:
        """`stored_tail`, when given, has each follower start from its source's
        last stored record, at most `CATCH_UP_LIMIT` back, so the lines written
        while the Sump was down are collected (FEAT-000102-sJpO9KMY); without
        it a follower starts from now."""
        self._sink = sink
        self._stored_tail = stored_tail
        self._transport_for = transport_for
        self._stats_every = stats_every
        self._retry_after = retry_after
        self._now = now
        self._host_reader = host_reader
        self._clock = clock
        self._sleep = sleep
        self._gates: dict[str, HostGate] = {}
        self._followed: dict[str, Followed] = {}
        self._tasks: dict[tuple[str, str, str], asyncio.Task[None]] = {}

    def running(self) -> list[tuple[str, str, str]]:
        """What runs: `(stream, "container" | "service" | "stats" | "host", name)`."""
        return sorted(key for key, task in self._tasks.items() if not task.done())

    def apply(self, stream_id: str, followed: Followed) -> None:
        """Make `stream_id`'s followers exactly `followed`; others untouched."""
        self._followed[stream_id] = followed
        wanted = {(stream_id, "container", n) for n in followed.containers}
        wanted |= {(stream_id, "service", n) for n in followed.services}
        if followed.containers:
            wanted.add((stream_id, "stats", ""))
        if self._host_reader is not None and (followed.containers or followed.services):
            wanted.add((stream_id, "host", ""))
        mine = {key for key in self._tasks if key[0] == stream_id}
        for key in sorted(mine - wanted):
            logger.info("collection: stop %s %s on %s", key[1], key[2] or "", stream_id)
            self._tasks.pop(key).cancel()
        if not wanted:
            self._gates.pop(stream_id, None)
        for key in sorted(wanted - mine):
            logger.info("collection: start %s %s on %s", key[1], key[2] or "", stream_id)
            if key[1] == "stats":
                self._tasks[key] = asyncio.create_task(self._stats(stream_id))
            elif key[1] == "host":
                self._tasks[key] = asyncio.create_task(self._host(stream_id))
            else:
                self._tasks[key] = asyncio.create_task(self._follow(stream_id, key[1], key[2]))

    async def stop(self) -> None:
        """Stop every follower and poll, and wait for them."""
        tasks = list(self._tasks.values())
        self._tasks.clear()
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)

    def _gate(self, stream_id: str) -> HostGate:
        """The stream's `HostGate`, shared by its readers."""
        if stream_id not in self._gates:
            self._gates[stream_id] = HostGate(stream_id, self._clock, self._sleep)
        return self._gates[stream_id]

    async def _store(self, record: dict[str, object]) -> None:
        await self._sink(json.dumps(record).encode())

    async def _follow(self, stream_id: str, kind: str, name: str) -> None:
        """Follow one container's (or service's) log into the Sump, from now on,
        reconnecting from its last line's time whenever `docker logs -f` ends.

        Docker's `--since` includes the lines at that very time (to the
        microsecond the follower keeps), so a reconnection is given again the
        lines already stored at it: those are skipped, each line stored once
        (br-STREAM-000014-sJpO9KMY, BUG-000112-sJpO9KMY), while a line of that
        same time not read before is still stored.

        With a `stored_tail` reader the first connection starts from the
        source's last stored record instead, at most `CATCH_UP_LIMIT` back
        (FEAT-000102-sJpO9KMY): the replayed lines matching that record's lines
        are skipped until the first that does not, which and every later line
        is stored."""
        since, expected = await self._start(stream_id, name)
        # The lines stored at `since`, by (stream, text): what a reconnection repeats.
        at_since: Counter[tuple[str, str]] = Counter()
        while True:
            transport = self._transport_for(stream_id)
            if transport is not None:
                gate = self._gate(stream_id)
                await gate.admit(transport)
                replayed, replayed_at = Counter(at_since), since
                if kind == "service":
                    args = ["docker", "service", "logs", "-f", "--timestamps", "--raw"]
                else:
                    args = ["docker", "logs", "-f", "--timestamps"]
                args += ["--since", since, name]
                try:
                    async with transport.stream_lines(args) as lines:
                        async for line in lines:
                            if line.stream == "stderr" and connect_failed(line.text):
                                gate.failed(line.text)
                                continue
                            gate.connected()
                            parsed = split_timestamp(line.text)
                            if parsed is None:
                                # Docker's own words (no such container, ...).
                                logger.warning(
                                    "collection: %s %s on %s: %s",
                                    kind,
                                    name,
                                    stream_id,
                                    line.text[:200],
                                )
                                continue
                            ts, text = parsed
                            key = (line.stream, text)
                            if ts == replayed_at and replayed[key] > 0:
                                replayed[key] -= 1
                                continue
                            if ts != since:
                                since, at_since = ts, Counter()
                            at_since[key] += 1
                            if expected:
                                if expected[0] == key:
                                    # Stored before the Sump stopped.
                                    expected.popleft()
                                    continue
                                expected.clear()
                            await self._store(
                                {
                                    "kind": "log",
                                    "source": f"{stream_id}/{name}",
                                    "ts": ts,
                                    kind: name,
                                    "stream": line.stream,
                                    "text": text,
                                }
                            )
                except asyncio.CancelledError:
                    raise
                except Exception as exc:  # noqa: BLE001 -- one follower never stops the others
                    logger.warning("collection: %s %s on %s failed: %s", kind, name, stream_id, exc)
            await self._sleep(self._retry_after)

    async def _start(self, stream_id: str, name: str) -> tuple[str, deque[tuple[str, str]]]:
        """Where a follower starts, and the replayed lines it skips
        (FEAT-000102-sJpO9KMY): the source's last stored record's time and
        lines; now − `CATCH_UP_LIMIT` with nothing to skip when that record is
        older; now when nothing is stored, no reader is given or it fails."""
        now = self._now()
        if self._stored_tail is None:
            return now.isoformat(), deque()
        try:
            tail = await self._stored_tail(f"{stream_id}/{name}")
        except Exception as exc:  # noqa: BLE001 -- a follower starts anyway
            logger.warning("collection: last record of %s/%s unread: %s", stream_id, name, exc)
            return now.isoformat(), deque()
        if tail is None:
            return now.isoformat(), deque()
        stored = datetime.fromisoformat(tail.ts)
        if stored < now - CATCH_UP_LIMIT:
            return (now - CATCH_UP_LIMIT).isoformat(timespec="microseconds"), deque()
        return stored.isoformat(timespec="microseconds"), deque(tail.lines)

    async def _stats(self, stream_id: str) -> None:
        while True:
            transport = self._transport_for(stream_id)
            names = set(self._followed.get(stream_id, Followed()).containers)
            if transport is not None and names:
                gate = self._gate(stream_id)
                await gate.admit(transport)
                try:
                    result = await transport.run(
                        ["docker", "stats", "--no-stream", "--format", "{{json .}}"]
                    )
                    if result.returncode == SSH_FAILURE_RETURNCODE and connect_failed(
                        result.stderr
                    ):
                        gate.failed(result.stderr)
                    else:
                        gate.connected()
                    if result.returncode != 0:
                        logger.warning(
                            "collection: stats on %s: %s", stream_id, result.stderr.strip()[:200]
                        )
                    ts = self._now().isoformat()
                    for line in result.stdout.splitlines():
                        line = line.strip()
                        if not line:
                            continue
                        row = json.loads(line)
                        if row.get("Name") in names:
                            await self._store(stats_record(stream_id, row, ts))
                except asyncio.CancelledError:
                    raise
                except Exception as exc:  # noqa: BLE001
                    logger.warning("collection: stats on %s failed: %s", stream_id, exc)
            await self._sleep(self._stats_every)

    async def _host(self, stream_id: str) -> None:
        """Read the stream's host until cancelled; a reader that ends is tried
        again after a while, its CPU % starting over."""
        assert self._host_reader is not None
        while True:
            try:
                reader = await self._host_reader(stream_id)
                if reader is not None:
                    await self._gate(stream_id).admit(reader.transport)
                    try:
                        await self._read_host(stream_id, reader)
                    finally:
                        await self._clean_up(stream_id, reader)
                    logger.warning("collection: host reader of %s ended", stream_id)
            except asyncio.CancelledError:
                raise
            except Exception as exc:  # noqa: BLE001 -- the host never stops the others
                logger.warning("collection: host of %s failed: %s", stream_id, exc)
            await self._sleep(self._retry_after)

    async def _clean_up(self, stream_id: str, reader: HostReader) -> None:
        """Run the reader's cleanup, if any, for at most 15 s; never raises."""
        if not reader.cleanup:
            return
        try:
            async with asyncio.timeout(CLEANUP_TIMEOUT_S):
                await reader.transport.run(reader.cleanup)
        except Exception as exc:  # noqa: BLE001 -- best effort, said
            logger.warning("collection: host reader of %s left behind: %s", stream_id, exc)

    async def _read_host(self, stream_id: str, reader: HostReader) -> None:
        """Store the reader's samples until its command ends, its CPU % from
        the second sample on."""
        previous = None
        gate = self._gate(stream_id)
        async with reader.transport.stream_lines(reader.args) as lines:
            block: list[str] | None = None
            async for line in lines:
                text = line.text.strip()
                if line.stream == "stderr" and connect_failed(text):
                    gate.failed(text)
                    continue
                gate.connected()
                if line.stream == "stderr":
                    logger.warning("collection: host of %s: %s", stream_id, text[:200])
                elif text == BEGIN:
                    block = []
                elif text == END and block is not None:
                    sample = parse_sample(block)
                    ts = self._now().isoformat()
                    await self._store(host_record(stream_id, reader.host, sample, previous, ts))
                    previous, block = sample, None
                elif block is not None:
                    block.append(text)
