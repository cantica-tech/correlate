"""A parent's continuous replication of its sub-Sumps' records (hierarchical
Sumps, Phase 2; design sections 5 and 6; br-FED-000002, br-FED-000007,
br-FED-000010; FR-000327 to FR-000331).

One supervised background task of the SSH plugin (`Replication`, run by
the core's `TaskSupervisor`, br-PLUGIN-000006, br-PLUGIN-000007) steps one
`Replicator` per child. A step, through the child's `Forward` and
`SecondaryClient`:

1. **Contact** (FR-000329, FR-000330): the child's `GET /federation/info`,
   at the first contact and then at most once a minute (or every step while
   the child is not known to be of this Sump's version). Its `now` against
   this Sump's clock, corrected by half the round trip, is the clock offset;
   its version is compared with `correlate_sump.__version__`: another major
   or minor version stops replication (the watermarks kept) until it is the
   same again (br-FED-000010).
2. **Discovery** (FR-000327): the child's `self/__host__` and `self/<name>`
   for every container its `GET /streams/self/targets` lists or follows,
   every service it follows, every name a watermark names and every name
   this Sump already has a stream of under the child's stream; at most every
   `DISCOVER_EVERY_S`. Only `self`'s sources are pulled.
3. **Pulls** (FR-000327, FR-000328): for each source and kind (log, metric),
   `GET /records/since` after its watermark, at most `PAGE` entries. Each
   record is renamed `<stream id>/<name>` (as `federated_source` names it),
   checked (the name against the Docker name rule or `__host__`, its
   `source` and `kind` against what was asked, then the core's ingest
   validation, br-RECORD-000001) and stored through the ingest adapter, its
   `ts` unchanged (br-RECORD-000002); a record that fails is dropped and
   counted, never stored. Records whose `ts` is before the cut are this
   Sump's own history and skipped. Only then does the watermark (the last
   child entry id) advance, in `SUMP_DATA_DIR/children/<id>.json`
   (owner-only, written to a temporary file and renamed). A child whose
   oldest entry is after the watermark trimmed what was not yet pulled: a
   gap `{source, kind, from, to}` is recorded (from the last stored
   record's time to the first available one's) and replication continues
   from what is there; nothing fills it. A trim of the watermark entry
   itself, and nothing after it, is no gap (FR-000346-sJpO9KMY): the child
   answers with each page how many entries its stream ever had (`added`)
   and holds (`length`), so `added - length` were trimmed, and the parent
   keeps with each watermark that entry's position among every entry the
   stream ever had (`positions`); a gap is recorded only when more were
   trimmed than that position, or when the position or the counts are not
   known. The position follows from the page: its last entry is the
   stream's newest (`last_id`, the position `added`), or its first is the
   oldest held (`first_id`, the position `added - length + 1`), or it goes
   on from a watermark entry still held, one per entry (the child holds
   every entry it ever added after its oldest, as ingest writes a record
   in each).
4. **Fairness** (design 5.5): every source gets one page; then, while some
   are behind (their page was full), the one with the oldest watermark gets
   another page, and after each such catch-up page one source that was not
   behind gets a live page, up to `CATCH_UP_PAGES` per step.

**Once each across a restart (br-FED-000007).** Each replicated record is
stored with the child's entry id in a stream field of its own beside the
record (`child_entry`; the record is unchanged). Before its first pull of a
source in a run, the replicator reads the newest entry of this Sump's
stream for it: if it carries a child entry id past the watermark file's,
ingest went that far and the parent stopped before the watermark was
written, so the watermark moves there. That stream has one writer after the
cut, this task, which stores oldest first, so its newest entry says exactly
how far ingest went: no record is stored twice, none skipped. Chosen over
the two alternatives: storing replicated entries under the child's own
entry ids would collide with this Sump's entries before the cut, made by
another clock (Redis refuses an id not after the last); writing records and
watermark in one Redis transaction would bypass the ingest adapter's
validation and counting, and move the watermark out of `children/<id>.json`.
A record dropped as invalid at the end of a batch is not in the stream, so
after such a crash it is pulled, and counted as dropped, again.

**Cadence (FR-000327).** A step every `LIVE_EVERY_S` while the child
answers; after a failure the next comes after `BACKOFF_START_S`, doubling to
`BACKOFF_CAP_S`, the delay starting over once the child has answered for
`STABLE_AFTER_S` (as br-SUMP-000008). A child that does not answer keeps its
watermarks; `GET /children` says it is unreachable (FR-000321).

**Pull on query retired (FR-000331).** A child is caught up once one step's
first page of every source was less than full; from then on (kept in its
file) `federated_source` answers None for its stream and queries read this
Sump's own store. A secondary made before replication has no file: it
starts from the child's oldest entry, records before its cut skipped, so it
is backfilled from its cut with no request of another kind.
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import logging
import os
import time
from collections.abc import Awaitable, Callable, Iterable, Mapping
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path
from typing import Any, Protocol

import httpx

from correlate_sump.ingest import KINDS, stream_key
from correlate_sump.records import ENTRY_ID
from correlate_sump.streams import StreamError, check_names
from sump_plugin_ssh.host import HOST_NAME
from sump_plugin_ssh.secondary import SecondaryError
from sump_plugin_ssh.streams import SELF_ID

logger = logging.getLogger(__name__)

#: Seconds between two steps while the child answers.
LIVE_EVERY_S = 2.0
#: Backoff after a failure: the first delay, the cap, and how long the child
#: must answer for the delay to start over (as br-SUMP-000008).
BACKOFF_START_S = 1.0
BACKOFF_CAP_S = 300.0
STABLE_AFTER_S = 60.0
#: Entries asked for per page (`GET /records/since`'s most).
PAGE = 1000
#: Catch-up pages one step pulls at most; the next step goes on.
CATCH_UP_PAGES = 50
#: How often the child's version and clock are read while all is well.
INFO_EVERY_S = 60.0
#: How often the child's sources are listed again.
DISCOVER_EVERY_S = 30.0
#: How long one step may take.
STEP_TIMEOUT_S = 120.0
#: How often the task looks for children due.
TICK_S = 0.5
#: The stream field holding a replicated record's child entry id.
CHILD_ENTRY = "child_entry"
#: The gaps kept per child, the newest.
MAX_GAPS = 200


def entry_order(entry_id: str) -> tuple[int, int]:
    """A Redis stream entry id (`ms-seq` or `ms`) as a sortable pair."""
    ms, _, seq = entry_id.partition("-")
    return int(ms), int(seq or 0)


def versions_match(child: str | None, parent: str) -> bool | None:
    """Whether a child's version may be replicated by this Sump's
    (br-FED-000010, FR-000330): the same major and minor, any patch; None
    when the child's is unknown; False when either is not `X.Y[.Z]`."""
    if not child:
        return None
    mine, theirs = parent.split("."), child.split(".")
    if len(mine) < 2 or len(theirs) < 2:
        return False
    return mine[:2] == theirs[:2]


def valid_name(name: str) -> bool:
    """Whether a child's source name may become a key here (design 5.2): the
    host's `__host__`, or a name as Docker allows it (the followed sets' rule)."""
    if name == HOST_NAME:
        return True
    try:
        check_names([name], "names")
    except StreamError:
        return False
    return True


def _ts_ms(record: Any) -> int | None:
    """A record's event time in epoch ms, or None if it has no valid one."""
    try:
        ts = datetime.fromisoformat(record["ts"])
    except (KeyError, TypeError, ValueError):
        return None
    return int(ts.timestamp() * 1000) if ts.tzinfo is not None else None


def _text(value: Any) -> str:
    return value.decode() if isinstance(value, bytes) else str(value)


def wall_ms() -> int:
    """This Sump's clock, in epoch ms."""
    return int(time.time() * 1000)


@dataclass
class ChildState:
    """What the parent keeps of one child's replication (design 9.3), keyed
    `self/<name>:<kind>` as the child names its sources."""

    #: The last child entry id stored (or passed over), per source and kind.
    watermarks: dict[str, str] = field(default_factory=dict)
    #: The event time (ms) of the last record stored, per source and kind.
    replicated_until: dict[str, int] = field(default_factory=dict)
    #: Each watermark entry's position among every entry the child's stream
    #: ever had (1 for its first), when known (FR-000346-sJpO9KMY).
    positions: dict[str, int] = field(default_factory=dict)
    #: Ranges the child trimmed before they were pulled: `{source, kind, from, to}`.
    gaps: list[dict[str, Any]] = field(default_factory=list)
    #: Records dropped as invalid, never stored.
    dropped: int = 0
    #: The child's clock minus this Sump's, in ms, as last measured.
    clock_offset_ms: int | None = None
    #: When the child last answered (epoch ms).
    last_contact_at: int | None = None
    #: Whether replication has caught up once: queries then read only here.
    caught_up: bool = False

    def to_json(self) -> dict[str, Any]:
        return {
            "watermarks": self.watermarks,
            "replicated_until": self.replicated_until,
            "positions": self.positions,
            "gaps": self.gaps,
            "dropped": self.dropped,
            "clock_offset_ms": self.clock_offset_ms,
            "last_contact_at": self.last_contact_at,
            "caught_up": self.caught_up,
        }

    @classmethod
    def from_json(cls, data: Mapping[str, Any]) -> ChildState:
        return cls(
            watermarks={str(k): str(v) for k, v in dict(data.get("watermarks") or {}).items()},
            replicated_until={
                str(k): int(v) for k, v in dict(data.get("replicated_until") or {}).items()
            },
            positions={str(k): int(v) for k, v in dict(data.get("positions") or {}).items()},
            gaps=[dict(g) for g in data.get("gaps") or []],
            dropped=int(data.get("dropped") or 0),
            clock_offset_ms=data.get("clock_offset_ms"),
            last_contact_at=data.get("last_contact_at"),
            caught_up=bool(data.get("caught_up")),
        )


class ChildStates:
    """`SUMP_DATA_DIR/children/<id>.json`, one per child: owner-only, each
    written whole to a temporary file then renamed over (design 9.3)."""

    def __init__(self, folder: Path) -> None:
        self.folder = folder
        self._loaded: dict[str, ChildState] = {}

    def path(self, child_id: str) -> Path:
        return self.folder / f"{child_id}.json"

    def get(self, child_id: str) -> ChildState:
        """The child's state, read on first use; a missing or unreadable file
        reads as a fresh start (the watermarks then come back from the
        stored records, see the module's docstring)."""
        if child_id not in self._loaded:
            path = self.path(child_id)
            state = ChildState()
            if path.exists():
                try:
                    state = ChildState.from_json(json.loads(path.read_text(encoding="utf-8")))
                except (OSError, ValueError, TypeError, AttributeError) as exc:
                    logger.warning("replication: %s cannot be read (%s); starting over", path, exc)
            self._loaded[child_id] = state
        return self._loaded[child_id]

    def save(self, child_id: str) -> None:
        """Write the child's state: owner-only, atomically."""
        state = self.get(child_id)
        self.folder.mkdir(parents=True, exist_ok=True, mode=0o700)
        path = self.path(child_id)
        tmp = path.with_suffix(".json.tmp")
        fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(state.to_json(), f, indent=2)
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp, path)

    def remove(self, child_id: str) -> None:
        """Forget a child that is gone, its file deleted."""
        self._loaded.pop(child_id, None)
        with contextlib.suppress(FileNotFoundError):
            self.path(child_id).unlink()


class ClientLike(Protocol):
    """The part of `SecondaryClient` replication uses."""

    async def request(self, method: str, path: str, **kwargs: Any) -> httpx.Response: ...


async def read_child_info(
    client: ClientLike, state: ChildState, wall: Callable[[], int] = wall_ms
) -> str | None:
    """The child's version, its clock offset measured on the way (FR-000329,
    FR-000320): `GET /federation/info`'s `now` against this Sump's clock at
    the middle of the round trip; on a child without that route, `/health`'s
    version and no offset. Raises `SecondaryError` when the child cannot be
    reached; None when it answers no version."""
    t0 = wall()
    response = await client.request("GET", "/federation/info")
    t1 = wall()
    if response.status_code == 200:
        state.last_contact_at = t1
        body = response.json()
        now = body.get("now")
        if isinstance(now, int | float) and not isinstance(now, bool):
            state.clock_offset_ms = round(now - (t0 + t1) / 2)
        if body.get("version"):
            return str(body["version"])
    response = await client.request("GET", "/health")
    if response.status_code == 200:
        state.last_contact_at = wall()
        version = response.json().get("version")
        return str(version) if version else None
    return None


class Backoff:
    """When a child's next step is due (FR-000327): `LIVE_EVERY_S` while it
    answers; 1 s doubling to 5 minutes after failures, starting over once it
    has answered for a minute."""

    def __init__(self) -> None:
        self.delay = 0.0
        self.up_since: float | None = None

    def succeeded(self, now: float) -> float:
        """The wait after a step that went through."""
        if self.up_since is None:
            self.up_since = now
        if now - self.up_since >= STABLE_AFTER_S:
            self.delay = 0.0
        return LIVE_EVERY_S

    def failed(self, now: float) -> float:
        """The wait after a step that failed."""
        if self.up_since is not None and now - self.up_since >= STABLE_AFTER_S:
            self.delay = 0.0
        self.up_since = None
        self.delay = BACKOFF_START_S if self.delay <= 0 else min(self.delay * 2, BACKOFF_CAP_S)
        return self.delay


class Replicator:
    """One child's replication into this Sump's store (FR-000327 to FR-000331)."""

    def __init__(
        self,
        stream_id: str,
        child_id: str,
        cut_ms: int,
        client: Callable[[], ClientLike | None],
        redis: Any,
        ingest: Callable[..., Awaitable[bool]],
        states: ChildStates,
        parent_version: str,
        *,
        contact: Callable[[ClientLike, ChildState], Awaitable[str | None]] | None = None,
        clock: Callable[[], float] = time.monotonic,
        wall: Callable[[], int] = wall_ms,
    ) -> None:
        self.stream_id = stream_id
        self.child_id = child_id
        self.cut_ms = cut_ms
        self._client = client
        self._redis = redis
        self._ingest = ingest
        self._states = states
        self.parent_version = parent_version
        self._contact = contact or (lambda c, s: read_child_info(c, s, wall))
        self._clock = clock
        self._wall = wall
        self.backoff = Backoff()
        #: When the next step is due (on `clock`).
        self.next_at = 0.0
        #: The child's version as last read, and whether it may be replicated.
        self.version: str | None = None
        self.version_ok: bool | None = None
        #: Why the last step failed, or None.
        self.error: str | None = None
        #: Sources the child refused on the last pull, with why.
        self.source_errors: dict[str, str] = {}
        self._info_at: float | None = None
        self._names: list[str] = []
        self._names_at: float | None = None
        self._recovered: set[str] = set()
        #: Set when the child is forgotten: a step still running writes nothing.
        self.retired = False

    @property
    def state(self) -> ChildState:
        return self._states.get(self.child_id)

    def _save(self) -> None:
        if not self.retired:
            self._states.save(self.child_id)

    async def step(self) -> None:
        """One step, its outcome setting when the next is due; never raises
        but for cancellation (the task's supervisor stops it so)."""
        try:
            async with asyncio.timeout(STEP_TIMEOUT_S):
                await self.cycle()
        except asyncio.CancelledError:
            raise
        except (SecondaryError, TimeoutError, httpx.HTTPError, OSError, ValueError) as exc:
            self.error = str(exc) or type(exc).__name__
            self.next_at = self._clock() + self.backoff.failed(self._clock())
            logger.info("replication: %s: %s", self.stream_id, self.error)
            return
        except Exception as exc:  # noqa: BLE001 -- one child's failure, said, not the task's
            logger.exception("replication: %s failed", self.stream_id)
            self.error = f"{type(exc).__name__}: {exc}"
            self.next_at = self._clock() + self.backoff.failed(self._clock())
            return
        # Answered, even if of another version: checked again at the live pace.
        self.next_at = self._clock() + self.backoff.succeeded(self._clock())

    async def cycle(self) -> None:
        """Contact, discover and pull once (see the module's docstring).
        Raises `SecondaryError` when the child cannot be reached or tells
        no version; sets `error` when it is of another version (br-FED-000010)
        and pulls nothing then."""
        client = self._client()
        if client is None:
            self.error = "this Sump cannot reach it"
            return
        now = self._clock()
        if self._info_at is None or now - self._info_at >= INFO_EVERY_S or not self.version_ok:
            self.version = await self._contact(client, self.state)
            self.version_ok = versions_match(self.version, self.parent_version)
            self._info_at = now
            self._save()  # the offset and contact just measured (design 9.3)
        if self.version_ok is None:
            raise SecondaryError("its version cannot be read")
        if self.version_ok is False:
            self.error = f"version {self.version} is not this Sump's {self.parent_version}"
            return
        names = await self._discover(client)
        keys = [(name, kind) for name in names for kind in KINDS]
        full = {key: await self._pull(client, *key) for key in keys}
        if not any(full.values()) and not self.state.caught_up:
            self.state.caught_up = True
            self._save()
            logger.info("replication: %s caught up; queries read this Sump", self.stream_id)
        behind = [key for key in keys if full[key]]
        live = [key for key in keys if not full[key]]
        turn = 0
        for _ in range(CATCH_UP_PAGES):
            if not behind:
                break
            oldest = min(behind, key=lambda k: entry_order(self._watermark(*k) or "0-0"))
            if not await self._pull(client, *oldest):
                behind.remove(oldest)
            if live:
                await self._pull(client, *live[turn % len(live)])
                turn += 1
        self.error = None

    def _watermark(self, name: str, kind: str) -> str | None:
        return self.state.watermarks.get(f"{SELF_ID}/{name}:{kind}")

    async def _discover(self, client: ClientLike) -> list[str]:
        """The child's `self` sources' names (FR-000327), listed again every
        `DISCOVER_EVERY_S`."""
        now = self._clock()
        if self._names_at is not None and now - self._names_at < DISCOVER_EVERY_S:
            return self._names
        names = {HOST_NAME}
        for key in self.state.watermarks:
            source = key.rpartition(":")[0]
            names.add(source.partition("/")[2])
        names.update(await self._local_names())
        response = await client.request("GET", f"/streams/{SELF_ID}/targets")
        if response.status_code == 200:
            body = response.json()
            followed = body.get("followed") or {}
            names.update(str(c.get("name")) for c in body.get("containers") or [] if c.get("name"))
            names.update(str(n) for n in followed.get("containers") or [])
            names.update(str(n) for n in followed.get("services") or [])
        else:
            logger.info(
                "replication: %s's targets answered %s", self.stream_id, response.status_code
            )
        self._names = sorted(n for n in names if n)
        self._names_at = now
        return self._names

    async def _local_names(self) -> Iterable[str]:
        """Names this Sump already has a stream of under the child's stream."""
        prefix = f"sump:records:{self.stream_id}/"
        pattern = "".join(f"\\{c}" if c in "*?[]\\" else c for c in prefix) + "*"
        found = set()
        async for key in self._redis.scan_iter(match=pattern):
            source = _text(key)[len("sump:records:") :].rpartition(":")[0]
            found.add(source.partition("/")[2])
        return found

    async def _recover(self, name: str, kind: str) -> None:
        """Move the watermark to the newest child entry this Sump stored for
        the source, when a stop came between ingest and the watermark write
        (the once-each mechanism of the module's docstring)."""
        mark = f"{SELF_ID}/{name}:{kind}"
        if mark in self._recovered:
            return
        tail = await self._redis.xrevrange(stream_key(f"{self.stream_id}/{name}", kind), count=1)
        if tail:
            fields = tail[0][1] or {}
            stored = fields.get(CHILD_ENTRY.encode(), fields.get(CHILD_ENTRY))
            current = self.state.watermarks.get(mark)
            if stored is not None:
                stored_id = _text(stored)
                if current is None or entry_order(stored_id) > entry_order(current):
                    logger.info(
                        "replication: %s's %s resumes after %s, stored before its watermark",
                        self.stream_id,
                        mark,
                        stored_id,
                    )
                    self.state.watermarks[mark] = stored_id
                    # Its position is not known: a trim of it is a gap, as before.
                    self.state.positions.pop(mark, None)
                    data = fields.get(b"json", fields.get("json"))
                    ts = _ts_ms(json.loads(_text(data))) if data is not None else None
                    if ts is not None:
                        self.state.replicated_until[mark] = ts
                    self._save()
        self._recovered.add(mark)

    @staticmethod
    def _position(
        entries: list[dict[str, Any]],
        first_id: Any,
        last_id: Any,
        added: Any,
        length: Any,
        counted: bool,
        held: bool,
        position: int | None,
    ) -> int | None:
        """The page's last entry's position among every entry the child's
        stream ever had (FR-000346-sJpO9KMY), or None when it cannot be told:
        `added` if it is the newest; from the oldest held if the page starts
        there; else on from the watermark's, its entry still `held`."""
        if counted and str(entries[-1]["id"]) == last_id:
            return int(added)
        if counted and str(entries[0]["id"]) == first_id:
            return int(added) - int(length) + len(entries)
        if held and position is not None:
            return position + len(entries)
        return None

    async def _pull(self, client: ClientLike, name: str, kind: str) -> bool:
        """One page of one source and kind; whether it was full (more may
        wait). Raises `SecondaryError` when the child cannot be reached."""
        await self._recover(name, kind)
        source = f"{SELF_ID}/{name}"
        mark = f"{source}:{kind}"
        after = self.state.watermarks.get(mark)
        params: dict[str, Any] = {"source": source, "kind": kind, "limit": PAGE}
        if after is not None:
            params["after"] = after
        response = await client.request("GET", "/records/since", params=params)
        self.state.last_contact_at = self._wall()
        if response.status_code != 200:
            self.source_errors[mark] = f"the child answered {response.status_code}"
            return False
        self.source_errors.pop(mark, None)
        body = response.json()
        entries = [
            e
            for e in body.get("records") or []
            if isinstance(e, dict)
            and ENTRY_ID.match(str(e.get("id", "")))
            and (after is None or entry_order(str(e["id"])) > entry_order(after))
        ]
        first_id = body.get("first_id")
        added, length, last_id = body.get("added"), body.get("length"), body.get("last_id")
        counted = (
            type(added) is int
            and type(length) is int
            and 0 <= length <= added
            and isinstance(last_id, str)
            and isinstance(first_id, str)
        )
        position = self.state.positions.get(mark)
        changed = False
        trimmed_past = (
            after is not None
            and isinstance(first_id, str)
            and ENTRY_ID.match(first_id) is not None
            and entry_order(first_id) > entry_order(after)
        )
        # Only what was pulled trimmed, the watermark entry at most: no gap (FR-000346).
        if (
            trimmed_past
            and counted
            and position is not None
            and int(added) - int(length) <= position
        ):
            trimmed_past = False
        if trimmed_past and after is not None:
            changed = True
            first_ts = _ts_ms(entries[0].get("record")) if entries else None
            gap = {
                "source": source,
                "kind": kind,
                "from": self.state.replicated_until.get(mark, entry_order(after)[0]),
                "to": first_ts if first_ts is not None else entry_order(first_id)[0],
            }
            self.state.gaps = [*self.state.gaps, gap][-MAX_GAPS:]
            logger.warning(
                "replication: %s lost %s between %s and %s",
                self.stream_id,
                mark,
                gap["from"],
                gap["to"],
            )
        target = f"{self.stream_id}/{name}"
        name_ok = valid_name(name)
        last_ts: int | None = None
        for entry in entries:
            record = entry.get("record")
            fits = (
                name_ok
                and isinstance(record, dict)
                and record.get("source") == source
                and record.get("kind") == kind
            )
            ts = _ts_ms(record) if fits else None
            if ts is not None and ts < self.cut_ms:
                continue  # this Sump's own history, from before the cut
            stored = False
            if fits and isinstance(record, dict):
                raw = json.dumps({**record, "source": target}).encode()
                stored = await self._ingest(raw, extra={CHILD_ENTRY: str(entry["id"])})
            if stored:
                last_ts = ts
            else:
                self.state.dropped += 1
        if entries:
            changed = True
            held = after is not None and not (
                isinstance(first_id, str)
                and ENTRY_ID.match(first_id)
                and entry_order(first_id) > entry_order(after)
            )
            new_position = self._position(
                entries, first_id, last_id, added, length, counted, held, position
            )
            if new_position is None:
                self.state.positions.pop(mark, None)
            else:
                self.state.positions[mark] = new_position
            self.state.watermarks[mark] = str(entries[-1]["id"])
            if last_ts is not None:
                self.state.replicated_until[mark] = last_ts
        if changed:
            self._save()
        return len(body.get("records") or []) >= PAGE


class Replication:
    """The background task: every child due, stepped together, then a short
    wait (FR-000327). `children` lists the replicators of the children to
    replicate now; sleep and clock are passed in for tests."""

    def __init__(
        self,
        children: Callable[[], list[Replicator]],
        *,
        sleep: Callable[[float], Awaitable[None]] = asyncio.sleep,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self._children = children
        self._sleep = sleep
        self._clock = clock

    async def tick(self) -> None:
        """Step every child whose step is due."""
        now = self._clock()
        due = [r for r in self._children() if r.next_at <= now]
        if due:
            await asyncio.gather(*(r.step() for r in due))

    async def run(self) -> None:
        """Tick forever."""
        while True:
            await self.tick()
            await self._sleep(TICK_S)
