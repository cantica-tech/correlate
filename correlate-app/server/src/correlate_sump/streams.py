"""The Sump's data streams, whichever plugin collects them
(br-PLUGIN-000010-sJpO9KMY, REQ-000056-sJpO9KMY; moved from the SSH plugin,
REQ-000025-sJpO9KMY).

A data stream is one source the Sump collects: a Docker host ("self", or one
reached over SSH), a log-sump host, an Elasticsearch-backed system... Each
plugin that has streams registers a `StreamKind` for them
(`register_stream_kind`); the core keeps every stream in one store and holds
the stream rules for all of them alike: the followed set
(br-STREAM-000002), pause, removal (br-STREAM-000004), who added it
(br-STREAM-000006), and that a stream is seen and changed by its creator
only, the owner included (br-STREAM-000007 and -000008 as amended for
FEAT-000097, FR-000371-sJpO9KMY). A kind does only its own part: making a
stream from what the app sends, listing what runs there, collecting a
followed set, and forgetting what it kept.

"This Sump's host" ("self") is every user's (FR-000372-sJpO9KMY): each
follows and pauses their own set of its containers, the Sump collects their
union, and a user sees the records of their own set only. A source another
user collects already is a new stream of this user's, its ID that source's
with `~<user>` after it (FEAT-000097 decision 14).

The store is the SSH plugin's file as it was (`SUMP_DATA_DIR/streams.json`,
owner-only, decided in FEAT-000026-sJpO9KMY). A file from before version 2
is moved once to its creators at start (FR-000373-sJpO9KMY): streams with
no creator, and "self"'s followed set, go to the owner (on a sub-Sump,
"self"'s to its parent's user); the private flags go.
"""

from __future__ import annotations

import json
import logging
import os
import re
import threading
from collections.abc import Callable
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Any, Protocol

logger = logging.getLogger(__name__)

#: The stream of the Sump's own host.
SELF_ID = "self"
#: The name of a host's own telemetry in its stream's sources (`<stream>/__host__`).
HOST_SOURCE = "__host__"
#: A container or service name, as Docker allows them.
_NAME = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.-]{0,254}$")


class StreamError(ValueError):
    """A stream or a followed set the Sump refuses, saying why (422)."""


class StreamRefused(Exception):
    """A stream call refused for a reason of its kind's: an HTTP status and why."""

    def __init__(self, status: int, detail: str) -> None:
        super().__init__(detail)
        self.status = status
        self.detail = detail


@dataclass(frozen=True)
class StreamDef:
    """One data stream. `user`, `host` and `port` say where it is reached
    (an SSH stream's; another kind's as fits it); `name` is its label when
    its kind gives one."""

    id: str
    kind: str
    user: str = ""
    host: str = ""
    port: int = 22
    name: str = ""

    @property
    def label(self) -> str:
        if self.name:
            return self.name
        if self.kind == "self":
            return "This Sump's host"
        if self.kind == "ssh":
            return f"{self.user}@{self.host}" + ("" if self.port == 22 else f":{self.port}")
        return self.id


@dataclass
class Followed:
    """What the Sump follows on one stream: its targets' names (containers,
    or what the stream's kind collects) and services."""

    containers: list[str] = field(default_factory=list)
    services: list[str] = field(default_factory=list)


def check_names(names: object, what: str) -> list[str]:
    """Target or service names, each as Docker allows, without repeats."""
    if not isinstance(names, list) or not all(isinstance(n, str) for n in names):
        raise StreamError(f"{what} is a list of names")
    for name in names:
        if not _NAME.match(name):
            raise StreamError(f"not a {what[:-1]} name: {name!r}")
    return sorted(set(names))


#: `streams.json`'s version: 2 since each stream is its creator's (FR-000373).
STORE_VERSION = 2


class StreamStore:
    """Streams and followed sets, in one JSON file, written whole each time.
    "self"'s followed set and pause are kept per user (FR-000372-sJpO9KMY)."""

    def __init__(self, path: Path) -> None:
        self.path = path
        self._lock = threading.Lock()
        self._streams: dict[str, StreamDef] = {}
        self._followed: dict[str, Followed] = {}
        #: Streams paused by Close Data Streams: their set kept, not collected.
        self._paused: set[str] = set()
        #: Promoted streams' secondaries (br-FED-000002): collected there, not here.
        self._secondaries: dict[str, dict[str, Any]] = {}
        #: Who added each stream (br-STREAM-000006): the only one who sees it.
        self._creators: dict[str, str] = {}
        #: "self"'s followed set and pause, per user (FR-000372-sJpO9KMY).
        self._self_followed: dict[str, Followed] = {}
        self._self_paused: set[str] = set()
        self.version = STORE_VERSION
        if path.exists():
            saved = json.loads(path.read_text(encoding="utf-8"))
            self.version = int(saved.get("version", 1))
            self._paused = set(saved.get("paused", []))
            self._secondaries = dict(saved.get("secondaries", {}))
            self._creators = {str(k): str(v) for k, v in saved.get("creators", {}).items()}
            for s in saved.get("streams", []):
                stream = StreamDef(**{k: v for k, v in s.items() if k in _FIELDS})
                self._streams[stream.id] = stream
            for sid, f in saved.get("followed", {}).items():
                self._followed[sid] = _followed_of(f)
            for user, f in saved.get("self_followed", {}).items():
                self._self_followed[str(user)] = _followed_of(f)
            self._self_paused = set(saved.get("self_paused", []))

    def migrate(self, owner: str | None, self_user: str | None) -> list[str] | None:
        """Move a file from before version 2 to its creators, once
        (FR-000373-sJpO9KMY): streams with no creator go to `owner`, and
        "self"'s followed set and pause to `self_user`; the private flags
        go. What moved, said in lines; None when nothing was to move, or it
        cannot move yet (no owner, while it has something to give)."""
        with self._lock:
            if self.version >= STORE_VERSION:
                return None
            orphans = [sid for sid in self._streams if sid not in self._creators]
            had_self = SELF_ID in self._followed or SELF_ID in self._paused
            if (orphans or had_self) and not (owner and (self_user or owner)):
                return None
            moved: list[str] = []
            for sid in orphans:
                self._creators[sid] = str(owner)
                moved.append(f"{sid} to {owner}")
            heir = str(self_user or owner)
            if SELF_ID in self._followed:
                self._self_followed[heir] = self._followed.pop(SELF_ID)
                moved.append(f"self's followed set to {heir}")
            if SELF_ID in self._paused:
                self._paused.discard(SELF_ID)
                self._self_paused.add(heir)
            self.version = STORE_VERSION
            self._save()
        return moved

    def streams(self) -> list[StreamDef]:
        """The SSH streams kept, oldest first ("self" is not kept: it is detected)."""
        return list(self._streams.values())

    def get(self, stream_id: str) -> StreamDef | None:
        return self._streams.get(stream_id)

    def add(self, stream: StreamDef, created_by: str | None = None) -> StreamDef:
        """Keep a stream, and who added it; adding one already kept keeps the
        first, and its creator."""
        with self._lock:
            if stream.id not in self._streams:
                self._streams[stream.id] = stream
                if created_by:
                    self._creators[stream.id] = created_by
            self._save()
        return self._streams[stream.id]

    def remove(self, stream_id: str) -> StreamDef | None:
        """Forget an SSH stream: its definition, followed set and paused mark."""
        with self._lock:
            stream = self._streams.pop(stream_id, None)
            self._followed.pop(stream_id, None)
            self._paused.discard(stream_id)
            self._creators.pop(stream_id, None)
            self._save()
        return stream

    def creator(self, stream_id: str) -> str | None:
        """Who added the stream; None for "self" (every user's) and for
        streams from before version 2 not yet moved."""
        return self._creators.get(stream_id)

    def forget_user(self, user: str) -> None:
        """A user who left (FR-000369-sJpO9KMY): their "self" set and pause go."""
        with self._lock:
            self._self_followed.pop(user, None)
            self._self_paused.discard(user)
            self._save()

    def paused(self, stream_id: str, user: str | None = None) -> bool:
        """Whether a stream is paused; "self" for `user`, or, with no user,
        for everyone (nothing of it collected)."""
        if stream_id == SELF_ID:
            if user is not None:
                return user in self._self_paused
            return not any(u not in self._self_paused for u in self._self_followed)
        return stream_id in self._paused

    def set_paused(self, stream_id: str, paused: bool, user: str | None = None) -> None:
        """Pause (Close Data Streams) or resume a stream, its followed set
        kept; "self" for `user` only."""
        with self._lock:
            marks = self._self_paused if stream_id == SELF_ID else self._paused
            key = _self_user(user) if stream_id == SELF_ID else stream_id
            if paused:
                marks.add(key)
            else:
                marks.discard(key)
            self._save()

    def followed(self, stream_id: str, user: str | None = None) -> Followed:
        """What is followed on `stream_id` (nothing, if never set); "self"'s
        is `user`'s set, or, with no user, what is collected: the union of
        the sets of every user who has not paused it (FR-000372-sJpO9KMY)."""
        if stream_id == SELF_ID:
            if user is not None:
                return _copy(self._self_followed.get(user))
            containers: set[str] = set()
            services: set[str] = set()
            for who, f in self._self_followed.items():
                if who not in self._self_paused:
                    containers.update(f.containers)
                    services.update(f.services)
            return Followed(sorted(containers), sorted(services))
        return _copy(self._followed.get(stream_id))

    def all_followed(self) -> dict[str, Followed]:
        """Every stream's followed set, paused and promoted ones left out: what
        a start resumes; "self"'s, its users' union."""
        found = {
            sid: self.followed(sid)
            for sid in self._followed
            if sid not in self._paused and sid not in self._secondaries
        }
        if not self.paused(SELF_ID):
            found[SELF_ID] = self.followed(SELF_ID)
        return found

    def secondary(self, stream_id: str) -> dict[str, Any] | None:
        """The stream's secondary Sump, when it was promoted (REQ-000052-sJpO9KMY)."""
        found = self._secondaries.get(stream_id)
        return dict(found) if found else None

    def secondaries(self) -> dict[str, dict[str, Any]]:
        """Every promoted stream's secondary, by stream ID (FR-000321)."""
        return {sid: dict(found) for sid, found in self._secondaries.items()}

    def set_secondary(self, stream_id: str, secondary: dict[str, Any]) -> None:
        """Keep the stream's secondary: from now on it collects the stream."""
        with self._lock:
            self._secondaries[stream_id] = dict(secondary)
            self._save()

    def forget_secondary(self, stream_id: str) -> dict[str, Any] | None:
        """Forget the stream's secondary, once uninstalled (br-FED-000008,
        FR-000322): from now on this Sump collects the stream again."""
        with self._lock:
            found = self._secondaries.pop(stream_id, None)
            self._save()
        return found

    def set_followed(self, stream_id: str, followed: Followed, user: str | None = None) -> Followed:
        """Make `stream_id`'s followed set exactly `followed` ("self"'s,
        `user`'s), saved before it returns."""
        wanted = Followed(sorted(set(followed.containers)), sorted(set(followed.services)))
        with self._lock:
            if stream_id == SELF_ID:
                self._self_followed[_self_user(user)] = wanted
            else:
                self._followed[stream_id] = wanted
            self._save()
        return self.followed(stream_id, user)

    def _save(self) -> None:
        data = {
            "version": self.version,
            "streams": [asdict(s) for s in self._streams.values()],
            "followed": {sid: asdict(f) for sid, f in self._followed.items()},
            "paused": sorted(self._paused),
            "secondaries": self._secondaries,
            "creators": self._creators,
            "self_followed": {u: asdict(f) for u, f in self._self_followed.items()},
            "self_paused": sorted(self._self_paused),
        }
        tmp = self.path.with_suffix(".tmp")
        fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(data, f, indent=2)
        os.replace(tmp, self.path)


def _followed_of(saved: dict[str, Any]) -> Followed:
    """A followed set as `streams.json` keeps it."""
    return Followed(list(saved.get("containers", [])), list(saved.get("services", [])))


def _copy(found: Followed | None) -> Followed:
    """A copy of a kept followed set; an empty one when there is none."""
    return Followed(list(found.containers), list(found.services)) if found else Followed()


def _self_user(user: str | None) -> str:
    """Whose "self" set a change is: a user's, always (FR-000372-sJpO9KMY)."""
    if not user:
        raise StreamError("This Sump's host is followed per user: whose is not known")
    return user


#: A stream's saved fields: older files lack `name`, newer kinds may add none.
_FIELDS = {"id", "kind", "user", "host", "port", "name"}


class StreamKind(Protocol):
    """What a plugin implements for its data streams (br-PLUGIN-000010)."""

    @property
    def kinds(self) -> tuple[str, ...]:
        """The `kind` values of its streams (e.g. `("self", "ssh")`)."""
        ...

    def detected(self) -> list[StreamDef]:
        """Streams it finds rather than keeps (e.g. "self"), listed first."""
        ...

    async def create(
        self, body: dict[str, Any], id_for: Callable[[str], str] | None = None
    ) -> StreamDef:
        """A new stream from what the app sent, once it answers; raises
        `StreamError` (422) or `StreamRefused`. Its ID is `id_for` of the
        source's own: another user's source is a stream of its own for this
        user (FEAT-000097 decision 14)."""
        ...

    async def targets(self, stream: StreamDef) -> dict[str, Any]:
        """What runs there: `containers` (`{id, name, image}`) and `services`
        (or None); raises `StreamRefused`."""
        ...

    def check_follow(self, stream: StreamDef) -> None:
        """Raise `StreamRefused` when its followed set may not change now."""
        ...

    def apply(self, stream: StreamDef, followed: Followed) -> None:
        """Collect exactly `followed` on `stream` (nothing: stop)."""
        ...

    def removed(self, stream: StreamDef) -> None:
        """Forget what it kept for `stream`, now removed; raise
        `StreamRefused` before anything is removed for one it cannot be."""
        ...

    def describe(self, stream: StreamDef) -> dict[str, Any]:
        """Fields of its own for `GET /streams` (e.g. a secondary)."""
        ...


class StreamRegistry:
    """Every plugin's data streams, in one store, the stream rules held for all."""

    def __init__(
        self,
        path: Path,
        owner: Callable[[], str | None],
        parent_user: Callable[[], str | None] | None = None,
    ) -> None:
        self._path = path
        self._owner = owner
        #: On a sub-Sump, its parent's user (`parent.json`'s `parent_user`),
        #: who may see every stream and change "self"'s followed set and
        #: pause (br-FED-000011, FR-000335); None elsewhere.
        self._parent_user = parent_user
        self._store: StreamStore | None = None
        self._kinds: list[StreamKind] = []

    def add_kind(self, kind: StreamKind) -> None:
        """Register a plugin's stream kind; its `kind` values are its alone."""
        taken = {k for known in self._kinds for k in known.kinds}
        clash = taken.intersection(kind.kinds)
        if clash:
            raise ValueError(f"stream kind {sorted(clash)} is already registered")
        self._kinds.append(kind)

    def store(self) -> StreamStore:
        """The streams' store, made on first use in an owner-only folder; a
        file from before version 2 moved to its creators first
        (FR-000373-sJpO9KMY), once the Sump has an owner."""
        if self._store is None:
            self._path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
            self._store = StreamStore(self._path)
        if self._store.version < STORE_VERSION:
            owner = self.owner()
            moved = self._store.migrate(owner, self.parent_user() or owner)
            if moved is not None:
                logger.info(
                    "streams: each stream is its creator's now; moved %s",
                    ", ".join(moved) or "nothing",
                )
        return self._store

    def owner(self) -> str | None:
        try:
            return self._owner()
        except Exception:  # noqa: BLE001 - a corrupt user store owns nothing
            return None

    def kind_of(self, stream: StreamDef) -> StreamKind | None:
        return next((k for k in self._kinds if stream.kind in k.kinds), None)

    def kind_named(self, name: str) -> StreamKind | None:
        return next((k for k in self._kinds if name in k.kinds), None)

    def streams(self) -> list[StreamDef]:
        """Every kind's detected streams first, then the kept ones whose kind is here."""
        found = [s for k in self._kinds for s in k.detected()]
        seen = {s.id for s in found}
        kept = [s for s in self.store().streams() if s.id not in seen and self.kind_of(s)]
        return found + kept

    def stream(self, stream_id: str) -> StreamDef | None:
        return next((s for s in self.streams() if s.id == stream_id), None)

    def creator(self, stream_id: str) -> str | None:
        """Who added it; the Sump's owner for streams from before version 2
        not yet moved (br-STREAM-000006-sJpO9KMY); None for "self", every
        user's (FR-000372-sJpO9KMY)."""
        if stream_id == SELF_ID:
            return None
        return self.store().creator(stream_id) or self.owner()

    def parent_user(self) -> str | None:
        """This Sump's parent's user when it is a sub-Sump (br-FED-000011,
        FR-000335), else None; a failure to tell names no one."""
        if self._parent_user is None:
            return None
        try:
            return self._parent_user()
        except Exception:  # noqa: BLE001 - an unreadable marker gives no one rights
            return None

    def is_parent(self, user: str | None) -> bool:
        """Whether `user` is this sub-Sump's parent (br-FED-000011, FR-000335)."""
        return user is not None and user == self.parent_user()

    def id_for(self, base: str, user: str | None) -> str:
        """The ID a new stream of source `base` takes for `user`: `base`
        itself, unless another user's stream has it, then `base~user`
        (FEAT-000097 decision 14)."""
        kept = self.store().get(base)
        if kept is None or user is None or self.creator(base) == user:
            return base
        return f"{base}~{user}"

    def may_see(self, stream_id: str, user: str | None) -> bool:
        """Only its creator sees a stream, the owner included
        (br-STREAM-000007, FR-000371-sJpO9KMY); "self" is every user's
        (FR-000372); a sub-Sump's parent sees every stream, which it
        replicates (br-FED-000011, FR-000335)."""
        if user is None:
            return False
        if stream_id == SELF_ID or self.is_parent(user):
            return True
        return user == self.creator(stream_id)

    def may_change(self, stream_id: str, user: str | None) -> bool:
        """Only its creator changes a stream (br-STREAM-000008); each user
        their own "self" set (FR-000372); a sub-Sump's parent may change its
        "self" (its followed set and pause, the session guard refusing it
        anything else, br-FED-000011, FR-000335)."""
        if user is None:
            return False
        if stream_id == SELF_ID:
            return True
        return user == self.creator(stream_id)

    def source_hidden(self, source: str, user: str | None) -> bool | None:
        """Whether a stream's source (`<stream>/<name>`) is hidden from
        `user`; None for a source that is no stream's. Of "self", a user sees
        what they follow and its host's own telemetry (FR-000372-sJpO9KMY)."""
        stream_id, sep, name = source.partition("/")
        if not sep or self.stream(stream_id) is None:
            return None
        if not self.may_see(stream_id, user):
            return True
        if stream_id != SELF_ID or self.is_parent(user) or name == HOST_SOURCE:
            return False
        mine = self.store().followed(SELF_ID, user)
        return name not in mine.containers and name not in mine.services

    def set_followed(
        self, stream: StreamDef, followed: Followed, user: str | None = None
    ) -> Followed:
        """Exactly `followed` ("self"'s, `user`'s), saved; a paused stream
        resumed; collection following ("self": its users' union)."""
        kind = self.kind_of(stream)
        if kind is not None:
            kind.check_follow(stream)
        kept = self.store().set_followed(stream.id, followed, user)
        self.store().set_paused(stream.id, False, user)
        if kind is not None:
            kind.apply(stream, self.store().followed(stream.id) if stream.id == SELF_ID else kept)
        return kept

    def pause(self, stream: StreamDef, paused: bool, user: str | None = None) -> None:
        """Close Data Streams: collection stops, the followed set kept; or
        resume. "self" for `user` only: what others follow goes on."""
        self.store().set_paused(stream.id, paused, user)
        kind = self.kind_of(stream)
        if kind is not None:
            if stream.id == SELF_ID:
                kind.apply(stream, self.store().followed(SELF_ID))
            else:
                kind.apply(stream, Followed() if paused else self.store().followed(stream.id))
        logger.info("streams: %s %s", stream.id, "paused" if paused else "resumed")

    def forget_user(self, user: str) -> None:
        """A user who left (FR-000369-sJpO9KMY): their "self" set goes, and
        "self" collects what the others follow."""
        self.store().forget_user(user)
        stream = self.stream(SELF_ID)
        kind = self.kind_of(stream) if stream is not None else None
        if stream is not None and kind is not None:
            kind.apply(stream, self.store().followed(SELF_ID))

    def remove(self, stream: StreamDef) -> None:
        """Stop its collection, then forget it (br-STREAM-000004); its records stay."""
        kind = self.kind_of(stream)
        if kind is not None:
            kind.removed(stream)
            kind.apply(stream, Followed())
        self.store().remove(stream.id)
        logger.info("streams: removed %s; its collection stopped", stream.id)

    def resume(self, kind: StreamKind) -> None:
        """At start: collect again what `kind`'s streams followed (not paused,
        not promoted)."""
        for stream_id, followed in self.store().all_followed().items():
            stream = self.stream(stream_id)
            if stream is not None and stream.kind in kind.kinds:
                kind.apply(stream, followed)
