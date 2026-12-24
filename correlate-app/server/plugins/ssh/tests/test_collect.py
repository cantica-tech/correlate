"""REQ-000025-sJpO9KMY Requirement 3: collection, against a fake transport."""

import asyncio
import contextlib
import heapq
import itertools
import json
from collections.abc import AsyncGenerator, AsyncIterator, Sequence
from datetime import UTC, datetime

from sump_plugin_ssh.collect import (
    CATCH_UP_LIMIT,
    Collection,
    HostReader,
    StoredTail,
    redis_stored_tail,
    size_bytes,
    split_timestamp,
    stats_record,
)
from sump_plugin_ssh.streams import Followed

from correlate_sump.ingest import validate_record
from correlate_sump.transport import ExecResult, StreamLine, Transport

NOW = datetime(2026, 11, 21, 18, 0, tzinfo=UTC)


class FakeDocker(Transport):
    """Answers `docker logs -f` with given lines, then ends; `docker stats` with rows."""

    def __init__(self, logs: dict[str, list[str]] | None = None, stats: list[dict] | None = None):
        self.logs = logs or {}
        self.stats = stats or []
        self.streamed: list[list[str]] = []
        self.ran: list[list[str]] = []

    def _shell_command(self, script: str) -> list[str]:
        return [script]

    async def run(self, args: Sequence[str]) -> ExecResult:
        self.ran.append(list(args))
        return ExecResult(0, "\n".join(json.dumps(r) for r in self.stats), "")

    @contextlib.asynccontextmanager
    async def stream_lines(self, args: Sequence[str]) -> AsyncGenerator[AsyncIterator[StreamLine]]:
        self.streamed.append(list(args))
        name = args[-1]

        async def lines():
            for text in self.logs.get(name, []):
                yield StreamLine("stderr" if text.startswith("!") else "stdout", text.lstrip("!"))
            await asyncio.sleep(3600)

        yield lines()


async def _settle() -> None:
    for _ in range(20):
        await asyncio.sleep(0)


def test_reads_docker_timestamps_to_microseconds() -> None:
    assert split_timestamp("2026-11-21T18:00:01.123456789Z hello world") == (
        "2026-11-21T18:00:01.123456+00:00",
        "hello world",
    )
    assert split_timestamp("2026-11-21T18:00:01Z x") == ("2026-11-21T18:00:01.000000+00:00", "x")
    assert split_timestamp("Error: No such container: web") is None


def test_reads_docker_sizes() -> None:
    assert size_bytes("0B") == 0
    assert size_bytes("1.5MiB") == 1572864
    assert size_bytes("12kB") == 12000
    assert size_bytes("2GiB") == 2 * 1024**3
    assert size_bytes("--") is None


def test_a_stats_row_is_a_valid_metric_record() -> None:
    row = {
        "Name": "web",
        "CPUPerc": "1.25%",
        "MemUsage": "12.5MiB / 1.9GiB",
        "NetIO": "1.2kB / 3kB",
        "BlockIO": "0B / 4.1MB",
        "PIDs": "7",
    }
    record = stats_record("self", row, NOW.isoformat())
    assert record["source"] == "self/web"
    assert record["cpu_percent"] == 1.25
    assert record["mem_used_bytes"] == round(12.5 * 1024**2)
    assert record["net_tx_bytes"] == 3000
    assert record["block_write_bytes"] == 4100000
    assert record["pids"] == 7
    assert validate_record(json.dumps(record).encode())[1] is None


async def test_follows_logs_and_stats_of_exactly_the_followed_set() -> None:
    stored: list[dict] = []

    async def sink(raw: bytes) -> bool:
        assert validate_record(raw)[1] is None
        stored.append(json.loads(raw))
        return True

    docker = FakeDocker(
        logs={
            "web": ["2026-11-21T18:00:01.5Z GET /", "!2026-11-21T18:00:02Z oops", "No such thing"],
            "api": ["2026-11-21T18:00:03Z ready"],
        },
        stats=[{"Name": "web", "CPUPerc": "1%"}, {"Name": "other", "CPUPerc": "9%"}],
    )
    collection = Collection(sink, lambda _id: docker, stats_every=0.01, now=lambda: NOW)
    collection.apply("self", Followed(["web"], ["api"]))
    await asyncio.sleep(0.05)
    assert collection.running() == [
        ("self", "container", "web"),
        ("self", "service", "api"),
        ("self", "stats", ""),
    ]
    logs = [r for r in stored if r["kind"] == "log"]
    assert [(r["source"], r["stream"], r["text"]) for r in logs if r["source"] == "self/web"] == [
        ("self/web", "stdout", "GET /"),
        ("self/web", "stderr", "oops"),
    ]
    assert {"service": "api", "text": "ready"}.items() <= next(
        r for r in logs if r["source"] == "self/api"
    ).items()
    metrics = [r for r in stored if r["kind"] == "metric"]
    assert metrics and {r["container"] for r in metrics} == {"web"}
    assert docker.streamed[0] == [
        "docker",
        "logs",
        "-f",
        "--timestamps",
        "--since",
        NOW.isoformat(),
        "web",
    ]
    assert docker.streamed[1][:6] == ["docker", "service", "logs", "-f", "--timestamps", "--raw"]
    # Unchecking stops exactly what left; another stream is untouched.
    collection.apply("ssh:ops@lab:22", Followed(["db"], []))
    collection.apply("self", Followed([], ["api"]))
    await _settle()
    assert collection.running() == [
        ("self", "service", "api"),
        ("ssh:ops@lab:22", "container", "db"),
        ("ssh:ops@lab:22", "stats", ""),
    ]
    await collection.stop()
    assert collection.running() == []


async def test_a_follower_that_ends_is_retried_from_its_last_line() -> None:
    class Ending(FakeDocker):
        @contextlib.asynccontextmanager
        async def stream_lines(self, args):
            self.streamed.append(list(args))

            async def lines():
                yield StreamLine("stdout", "2026-11-21T18:00:05Z last")

            yield lines()

    async def sink(raw: bytes) -> bool:
        return True

    docker = Ending()
    collection = Collection(sink, lambda _id: docker, retry_after=0.01, now=lambda: NOW)
    collection.apply("self", Followed(["web"], []))
    await asyncio.sleep(0.05)
    await collection.stop()
    assert len(docker.streamed) >= 2
    assert docker.streamed[1][5] == "2026-11-21T18:00:05.000000+00:00"


async def test_a_reconnected_follower_stores_each_line_once() -> None:
    """BUG-000112-sJpO9KMY, br-STREAM-000014-sJpO9KMY: Docker's `--since`
    includes lines at that very time, so a follower that reconnects from its
    last line's time is given that line (and any of the same microsecond)
    again; each is stored once, and a new line of that microsecond still is."""
    first = [
        "2026-11-21T18:00:05.123456700Z A",
        "2026-11-21T18:00:05.123456900Z B",
    ]
    # Written after the first session ended: D in B's microsecond, then C.
    later = [*first, "2026-11-21T18:00:05.123456950Z D", "2026-11-21T18:00:06.000000000Z C"]

    class Replaying(FakeDocker):
        """`docker logs -f --since S`: every line at S or after, as Docker does;
        the first session ends after its lines, the second stays open."""

        @contextlib.asynccontextmanager
        async def stream_lines(self, args):
            self.streamed.append(list(args))
            since = datetime.fromisoformat(args[args.index("--since") + 1])
            session = len(self.streamed)

            async def lines():
                for line in first if session == 1 else later:
                    parsed = split_timestamp(line)
                    assert parsed is not None
                    if datetime.fromisoformat(parsed[0]) >= since:
                        yield StreamLine("stdout", line)
                if session > 1:
                    await asyncio.sleep(3600)

            yield lines()

    stored: list[str] = []

    async def sink(raw: bytes) -> bool:
        stored.append(json.loads(raw)["text"])
        return True

    docker = Replaying()
    collection = Collection(sink, lambda _id: docker, retry_after=0.01, now=lambda: NOW)
    collection.apply("self", Followed(["web"], []))
    await asyncio.sleep(0.05)
    await collection.stop()
    assert len(docker.streamed) == 2
    assert stored == ["A", "B", "D", "C"]


async def test_waits_while_a_stream_cannot_be_reached() -> None:
    async def sink(raw: bytes) -> bool:
        return True

    collection = Collection(sink, lambda _id: None, retry_after=0.01, stats_every=0.01)
    collection.apply("ssh:ops@gone:22", Followed(["web"], []))
    await asyncio.sleep(0.05)
    assert ("ssh:ops@gone:22", "container", "web") in collection.running()
    await collection.stop()


class VirtualTime:
    """A clock and a sleep for the collector: `run_until` wakes the sleepers in
    time order, so minutes pass at once."""

    def __init__(self) -> None:
        self.now = 0.0
        self._order = itertools.count()
        self._sleepers: list[tuple[float, int, asyncio.Future[None]]] = []

    def clock(self) -> float:
        return self.now

    async def sleep(self, seconds: float) -> None:
        wake = asyncio.get_running_loop().create_future()
        heapq.heappush(self._sleepers, (self.now + seconds, next(self._order), wake))
        await wake

    async def run_until(self, end: float) -> None:
        while True:
            await _settle()
            if not self._sleepers or self._sleepers[0][0] > end:
                self.now = end
                return
            at, _, wake = heapq.heappop(self._sleepers)
            self.now = max(self.now, at)
            if not wake.done():
                wake.set_result(None)


class Refusing(FakeDocker):
    """A host whose sshd refuses the Sump's key while `refuse` is set; each
    connection's time is kept. Accepted, a log gives one line and ends."""

    def __init__(self, time: VirtualTime) -> None:
        super().__init__()
        self.time = time
        self.refuse = True
        self.connections: list[float] = []

    async def run(self, args: Sequence[str]) -> ExecResult:
        self.connections.append(self.time.now)
        if self.refuse:
            return ExecResult(255, "", "ssh connect failed: Authentication failed.")
        return ExecResult(0, "", "")

    @contextlib.asynccontextmanager
    async def stream_lines(self, args: Sequence[str]) -> AsyncGenerator[AsyncIterator[StreamLine]]:
        self.connections.append(self.time.now)
        refused = self.refuse

        async def lines():
            if refused:
                yield StreamLine("stderr", "ssh connect failed: Authentication failed.")
            else:
                yield StreamLine("stdout", "2026-11-21T18:00:05Z up")

        yield lines()


def _refusing_collection(host: Refusing, time: VirtualTime) -> Collection:
    async def sink(raw: bytes) -> bool:
        return True

    async def host_reader(_id: str) -> HostReader:
        return HostReader(host, ["loop"], "h")

    return Collection(
        sink,
        lambda _id: host,
        host_reader=host_reader,
        clock=time.clock,
        sleep=time.sleep,
        now=lambda: NOW,
    )


async def test_a_refusing_host_is_probed_with_backoff() -> None:
    """br-STREAM-000015-sJpO9KMY: two followers, stats and the host reader
    fail at most once each (the first failure keeps the others back); then
    one probe at a time, 1 s, 2 s, 4 s ... apart, at most every 5 minutes;
    never every 5 s from each reader."""
    time = VirtualTime()
    host = Refusing(time)
    collection = _refusing_collection(host, time)
    collection.apply("ssh:ops@h:22", Followed(["web", "db"], []))
    await time.run_until(1200)
    await collection.stop()
    first = [t for t in host.connections if t == 0]
    probes = [t for t in host.connections if t > 0]
    assert 1 <= len(first) <= 4
    gaps = [b - a for a, b in itertools.pairwise([0.0, *probes])]
    assert gaps[:9] == [1, 2, 4, 8, 16, 32, 64, 128, 256]
    assert all(gap == 300 for gap in gaps[9:])
    assert len([t for t in host.connections if t >= 600]) <= 3


async def test_the_readers_come_back_with_the_host_and_the_wait_starts_over() -> None:
    """Once a probe gets through every reader connects again; a host lost
    after a minute connected is probed 1 s later, not after the last wait."""
    time = VirtualTime()
    host = Refusing(time)
    collection = _refusing_collection(host, time)
    collection.apply("ssh:ops@h:22", Followed(["web"], []))
    await time.run_until(100)
    host.refuse = False
    await time.run_until(400)
    back = [t for t in host.connections if 100 < t < 400]
    assert back and back[0] == 127  # the probe due then
    assert len(back) > 50  # the follower, stats and host reader, every 5 s
    host.refuse = True
    await time.run_until(410)
    await collection.stop()
    lost = [t for t in host.connections if t >= 400]
    assert lost[1] - lost[0] == 1  # the first probe: 1 s after the failure
    assert len(lost) <= 5


# FEAT-000102-sJpO9KMY: a follower catching up after the Sump starts again.


class History(FakeDocker):
    """`docker logs -f --since S` over a container's whole log: every line at
    S or after, as Docker does; the first `ending` sessions end after their
    lines, the later ones stay open, and read `later` when given (the log as
    it grew meanwhile)."""

    def __init__(self, history: list[str], ending: int = 0, later: list[str] | None = None):
        super().__init__()
        self.history = history
        self.ending = ending
        self.later = later

    @contextlib.asynccontextmanager
    async def stream_lines(self, args):
        self.streamed.append(list(args))
        since = datetime.fromisoformat(args[args.index("--since") + 1])
        session = len(self.streamed)

        async def lines():
            log = self.later if self.later and session > self.ending else self.history
            for line in log:
                parsed = split_timestamp(line.lstrip("!"))
                assert parsed is not None
                if datetime.fromisoformat(parsed[0]) >= since:
                    yield StreamLine(
                        "stderr" if line.startswith("!") else "stdout", line.lstrip("!")
                    )
            if session > self.ending:
                await asyncio.sleep(3600)

        yield lines()


async def _caught_up(docker: History, stored_tail, now: datetime = NOW) -> list[str]:
    """The texts a follower of `self/web` stores, given what is stored already."""
    stored: list[str] = []

    async def sink(raw: bytes) -> bool:
        stored.append(json.loads(raw)["text"])
        return True

    collection = Collection(
        sink, lambda _id: docker, retry_after=0.01, now=lambda: now, stored_tail=stored_tail
    )
    collection.apply("self", Followed(["web"], []))
    await asyncio.sleep(0.05)
    await collection.stop()
    return stored


def _since(docker: History, session: int = 0) -> str:
    args = docker.streamed[session]
    return args[args.index("--since") + 1]


def _tail(ts: str, *lines: tuple[str, str]):
    async def read(source: str) -> StoredTail | None:
        assert source == "self/web"
        return StoredTail(ts, list(lines))

    return read


async def test_a_restart_resumes_from_the_last_stored_record() -> None:
    """Only the lines written after the last stored one are stored, also when
    the first connection drops right after the replayed lines."""
    docker = History(
        [
            "2026-11-21T18:00:04Z old",
            "2026-11-21T18:00:05Z A",
            "2026-11-21T18:00:06Z B",
            "2026-11-21T18:00:07Z C",
        ]
    )
    later = NOW.replace(minute=10)
    stored_tail = _tail("2026-11-21T18:00:05.000000+00:00", ("stdout", "A"))
    assert await _caught_up(docker, stored_tail, later) == ["B", "C"]
    assert _since(docker) == "2026-11-21T18:00:05.000000+00:00"
    # A drop right after the skipped line: the reconnection does not store it.
    docker = History(
        ["2026-11-21T18:00:05Z A"],
        ending=1,
        later=["2026-11-21T18:00:05Z A", "2026-11-21T18:00:06Z B"],
    )
    assert await _caught_up(docker, stored_tail, later) == ["B"]
    assert len(docker.streamed) == 2
    assert _since(docker, 1) == "2026-11-21T18:00:05.000000+00:00"


async def test_a_joined_record_stored_last_has_its_lines_skipped() -> None:
    """br-RECORD-000005: the last stored record joined a traceback's lines, its
    time the first line's; Docker replays each line, all skipped, read from
    the Sump's own record store by the default reader."""
    import fakeredis.aioredis

    from correlate_sump.ingest import IngestAdapter

    redis = fakeredis.aioredis.FakeRedis()
    adapter = IngestAdapter(redis)

    def log(ts: str, text: str, stream: str = "stdout") -> bytes:
        record = {"kind": "log", "source": "self/web", "ts": ts, "stream": stream, "text": text}
        return json.dumps(record).encode()

    await adapter.ingest(log("2026-11-21T18:00:04.000000+00:00", "before"))
    await adapter.ingest(
        log(
            "2026-11-21T18:00:05.100000+00:00",
            "Traceback (most recent call last):\n  File x\nValueError: boom",
            "stderr",
        )
    )
    docker = History(
        [
            "2026-11-21T18:00:04Z before",
            "!2026-11-21T18:00:05.1Z Traceback (most recent call last):",
            "!2026-11-21T18:00:05.2Z   File x",
            "!2026-11-21T18:00:05.3Z ValueError: boom",
            "2026-11-21T18:00:06Z next",
        ]
    )
    assert await _caught_up(docker, redis_stored_tail(redis), NOW.replace(minute=10)) == ["next"]
    assert _since(docker) == "2026-11-21T18:00:05.100000+00:00"


async def test_a_record_older_than_an_hour_starts_an_hour_back() -> None:
    docker = History(["2026-11-21T16:00:00Z A", "2026-11-21T17:30:00Z B"])
    stored_tail = _tail("2026-11-21T16:00:00.000000+00:00", ("stdout", "A"))
    assert await _caught_up(docker, stored_tail) == ["B"]
    assert _since(docker) == (NOW - CATCH_UP_LIMIT).isoformat(timespec="microseconds")
    assert _since(docker) == "2026-11-21T17:00:00.000000+00:00"


async def test_nothing_stored_starts_from_now() -> None:
    docker = History(["2026-11-21T17:59:00Z before", "2026-11-21T18:00:01Z after"])

    async def nothing(source: str) -> StoredTail | None:
        return None

    assert await _caught_up(docker, nothing) == ["after"]
    assert _since(docker) == NOW.isoformat()
    # The default reader over an empty store says nothing is stored.
    import fakeredis.aioredis

    assert await redis_stored_tail(fakeredis.aioredis.FakeRedis())("self/web") is None


async def test_a_replayed_line_that_differs_ends_the_skipping() -> None:
    """The first replayed line not stored (here X, of the same time) is stored,
    and so is every later one, even one that matched a stored line."""
    docker = History(
        [
            "2026-11-21T18:00:05Z A",
            "2026-11-21T18:00:05Z X",
            "2026-11-21T18:00:05Z B",
            "2026-11-21T18:00:06Z C",
        ]
    )
    stored_tail = _tail("2026-11-21T18:00:05.000000+00:00", ("stdout", "A"), ("stdout", "B"))
    assert await _caught_up(docker, stored_tail, NOW.replace(minute=10)) == ["X", "B", "C"]
