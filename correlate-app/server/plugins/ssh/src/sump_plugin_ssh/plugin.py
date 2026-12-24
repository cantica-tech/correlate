"""The `sump.plugins` entry point (REQ-000024-sJpO9KMY).

Registers the `local` and `ssh` transports (`ssh` with the Sump's own key),
its data streams' kind (`kind.py`; the streams, their store and routes are
the core's, br-PLUGIN-000010-sJpO9KMY), `GET /plugins/ssh/public-key` and
its sub-Sumps' routes (`routes.py`, FR-000319 to FR-000322, FR-000333 to
FR-000337), runs collection as its background task (resuming every saved
followed set), the replication of its sub-Sumps' records as another
(`replication.py`, FR-000327 to FR-000331), and, once at start, the
lifecycle steps (upgrade, detach, uninstall) a stop interrupted
(`finish_steps`, FR-000337), and
at start detects whether the Sump's host runs Docker: through the host's
Docker socket, mounted into the Sump's container by the app's provisioning
(decided in FEAT-000025-sJpO9KMY). If it does, a "self" data source is registered, the
Sump's own container left out of its list; if not, none, and the Sump
starts all the same (br-PLUGIN-000008-sJpO9KMY). Ported from correlator's
`sump-plugin-ssh`.
"""

from __future__ import annotations

import asyncio
import contextlib
import logging
import os
import socket
import time
from collections.abc import Awaitable, Callable
from dataclasses import asdict
from datetime import UTC, datetime
from typing import Any

from correlate_sump import __version__ as sump_version
from correlate_sump.datasource import DataSource
from correlate_sump.federation import Federated, parent_user, read_parent
from correlate_sump.plugins import hookimpl
from correlate_sump.streams import StreamRegistry, check_names
from correlate_sump.transport import Transport
from correlate_sump.users import UserStore, data_dir_from_env
from sump_plugin_ssh import __version__
from sump_plugin_ssh.children import (
    ACTIVE,
    DETACHING,
    PROVISIONING,
    STEPS,
    SUB_SUMP_REFUSAL,
    UNINSTALLING,
    UNREACHABLE,
    UPGRADING,
    VERSION_MISMATCH,
    child_id,
    child_view,
    stored_record,
)
from sump_plugin_ssh.collect import Collection, HostReader, redis_stored_tail
from sump_plugin_ssh.datasource import DockerHostDataSource
from sump_plugin_ssh.host import SCRIPT, helper_name, helper_removal, self_reader_args
from sump_plugin_ssh.identity import SumpIdentity, ensure_identity
from sump_plugin_ssh.kind import SSHStreamKind
from sump_plugin_ssh.promote import (
    LifecycleError,
    PromoteError,
    Secondary,
    SendImage,
    child_place,
    detach_child,
    parent_id,
    provision_secondary,
    uninstall_child,
    upgrade_child,
)
from sump_plugin_ssh.replication import (
    ChildState,
    ChildStates,
    Replication,
    Replicator,
    read_child_info,
    versions_match,
)
from sump_plugin_ssh.routes import add_promote_routes
from sump_plugin_ssh.secondary import (
    Forward,
    SecondaryClient,
    SecondaryError,
    ssh_channel_opener,
)
from sump_plugin_ssh.streams import SELF_ID, Followed, StreamDef, StreamStore
from sump_plugin_ssh.transport import LocalTransport, SSHTransport, forget_host_key

#: How long fetched secondary records are reused.
FETCH_CACHE_S = 2.0
#: How long checking one child may take, and how long a check is reused (FR-000321).
CHILD_CHECK_S = 5.0
CHILD_CACHE_S = 3.0
logger = logging.getLogger(__name__)

PLUGIN_NAME = "ssh"
#: What each lifecycle step is called in the parent's log and a child's error.
STEP_NAMES = {UPGRADING: "upgrade", DETACHING: "detach", UNINSTALLING: "uninstall"}
#: A recorded step's fields in a child's stored entry (FR-000337).
STEP_FIELDS = ("step", "step_by")
#: The data source of the Sump's own host.
SELF_SOURCE = SELF_ID


async def detect_self_host_data_source(transport: Transport | None = None) -> DataSource | None:
    """A "self" data source if `docker info` answers on the Sump's host, else
    `None`; never raises (no Docker, no socket, no CLI)."""
    transport = transport or LocalTransport()
    try:
        result = await transport.run(["docker", "info", "--format", "{{.ID}}"])
    except OSError as exc:
        logger.info("self-host detection: no docker command (%s)", exc)
        return None
    if result.returncode != 0:
        logger.info("self-host detection: docker info failed: %s", result.stderr.strip()[:200])
        return None
    return DockerHostDataSource(SELF_SOURCE, transport, include_self=False)


class SumpPluginSSH:
    """The plugin: its hooks, and the Sump's SSH identity once made."""

    def __init__(self, env: dict[str, str] | None = None) -> None:
        self._env = env
        self._identity: SumpIdentity | None = None
        #: The Sump's stream registry (the core's, from `register_stream_kind`;
        #: else its own, when the plugin runs alone, as in its tests).
        self._registry: StreamRegistry | None = None
        self.kind = SSHStreamKind(self)
        #: The "self" data source, once detected.
        self.self_source: DataSource | None = None
        #: The running collection, once the background task has started.
        self.collection: Collection | None = None
        self._ssh: dict[str, SSHTransport] = {}
        #: The Sump's own image, for the "self" host reader (REQ-000032-sJpO9KMY).
        self._image: str | None = None
        #: Promoted streams' forwards and clients, made on first use.
        self._secondaries: dict[str, tuple[Forward, SecondaryClient]] = {}
        #: The secondaries' records lately fetched, by (source, kind): one
        #: chart's queries in a row ask the secondary once.
        self._fetched: dict[tuple[str, str], tuple[float, list[dict[str, Any]]]] = {}
        self._image_warned = False
        #: Children being provisioned or uninstalled: their state and what is known.
        self._busy: dict[str, tuple[str, dict[str, Any]]] = {}
        #: Children's last checks, by stream: when, and (state, error, version).
        self._probed: dict[str, tuple[float, tuple[str, str | None, str | None]]] = {}
        #: Per child, whether its last check found its port refused through an
        #: SSH host that answered (`port_refused`, br-SUMP-000005's audit).
        self._port_refused: dict[str, bool] = {}
        #: Children's versions, as last read.
        self._versions: dict[str, str] = {}
        #: Children's replication state (`SUMP_DATA_DIR/children/`), made on first use.
        self._child_states: ChildStates | None = None
        #: Children's replicators, by stream, while replication runs.
        self._replicators: dict[str, Replicator] = {}
        #: Why a child's last lifecycle step failed, by stream, until the
        #: next one starts (FR-000337): said in its `error`.
        self._failures: dict[str, str] = {}

    def _data_dir(self):
        env = self._env if self._env is not None else dict(os.environ)
        return data_dir_from_env(env)

    def sump_owner(self) -> str | None:
        """This Sump's owner, or `None` before one is set (or when unreadable)."""
        try:
            return UserStore(self._data_dir()).owner()
        except Exception:  # noqa: BLE001 - a corrupt store owns nothing
            return None

    def identity(self) -> SumpIdentity:
        """The Sump's key pair, made on first use (`SUMP_DATA_DIR/ssh/`)."""
        if self._identity is None:
            self._identity = ensure_identity(self._data_dir())
        return self._identity

    def registry(self) -> StreamRegistry:
        """The Sump's streams: the core's registry, or one of its own (alone)."""
        if self._registry is None:
            self.identity()  # makes the data directory owner-only too
            self._registry = StreamRegistry(
                self._data_dir() / "streams.json",
                self.sump_owner,
                lambda: parent_user(self._data_dir()),
            )
            self._registry.add_kind(self.kind)
        return self._registry

    def store(self) -> StreamStore:
        """The data streams and followed sets (`SUMP_DATA_DIR/streams.json`)."""
        return self.registry().store()

    def streams(self) -> list[StreamDef]:
        """Every stream the Sump has: "self" first when detected, then the kept ones."""
        return self.registry().streams()

    def stream(self, stream_id: str) -> StreamDef | None:
        return self.registry().stream(stream_id)

    def ssh_transport(self, stream: StreamDef) -> SSHTransport:
        return SSHTransport(stream.host, stream.user, port=stream.port, identity=self.identity())

    def remove_stream(self, stream_id: str) -> StreamDef | None:
        """Stop the stream's collection, then forget it and its host key
        (br-STREAM-000004-sJpO9KMY); its records stay."""
        stream = self.stream(stream_id)
        if stream is not None:
            self.registry().remove(stream)
        return stream

    def forget_stream(self, stream: StreamDef) -> None:
        """A removed SSH stream's transport, and its host key unless another
        user's stream reaches that host too (FEAT-000097 decision 14)."""
        self._ssh.pop(stream.id, None)
        others = [
            s
            for s in self.store().streams()
            if s.id != stream.id
            and s.kind == "ssh"
            and (s.host, s.port) == (stream.host, stream.port)
        ]
        if not others:
            forget_host_key(self.identity(), stream.host, stream.port)

    def is_sub_sump(self) -> bool:
        """Whether this Sump is a sub-Sump: its parent marked it at creation
        (`parent.json`, br-FED-000006, FR-000320)."""
        return read_parent(self._data_dir()) is not None

    def parent_id(self) -> str:
        """This Sump's id as a parent: 12 hex characters of its key's
        fingerprint, naming its children's place on a host (FR-000319)."""
        return parent_id(self.identity().public_key())

    def child_states(self) -> ChildStates:
        """Every child's replication state, kept in `SUMP_DATA_DIR/children/`."""
        if self._child_states is None:
            self._child_states = ChildStates(self._data_dir() / "children")
        return self._child_states

    def child_state(self, stream_id: str) -> ChildState:
        """The replication state of the stream's child (FR-000327)."""
        return self.child_states().get(child_id(stream_id))

    def replicators(self, adapter: Any) -> list[Replicator]:
        """A replicator for every stored child not being made or removed
        (FR-000327), made on first use; those of forgotten children dropped."""
        stored = self.store().secondaries()
        for sid in [s for s in self._replicators if s not in stored]:
            self._replicators.pop(sid).retired = True
        found = []
        for sid, secondary in sorted(stored.items()):
            # Not while a lifecycle step runs on it, or waits to be finished.
            if sid in self._busy or secondary.get("step") or self.store().get(sid) is None:
                continue
            if sid not in self._replicators:
                record = stored_record(sid, secondary)

                def client(sid: str = sid) -> Any:
                    return self.secondary_client(sid)

                async def contact(client: Any, state: ChildState, sid: str = sid) -> str | None:
                    version = await read_child_info(client, state)
                    if version is not None:
                        self._versions[sid] = version
                    return version

                self._replicators[sid] = Replicator(
                    sid,
                    str(record["id"]),
                    int(record["cut"] or 0),
                    client,
                    adapter.redis,
                    adapter.ingest,
                    self.child_states(),
                    sump_version,
                    contact=contact,
                )
            found.append(self._replicators[sid])
        return found

    def _child_stream(self, child: str) -> str | None:
        """The stream of the child with ID `child`, stored or in flight."""
        ids = set(self.store().secondaries()) | set(self._busy)
        return next((sid for sid in sorted(ids) if child_id(sid) == child), None)

    async def promote_stream(self, stream_id: str, owner: str, owner_key: str) -> dict[str, Any]:
        """Create a sub-Sump on an SSH stream's host (br-FED-000001,
        REQ-000052-sJpO9KMY, FR-000319, FR-000321): provisioned through this
        Sump's SSH access in this parent's own place there, owned by `owner`,
        this Sump a user on it; then collected there, not here. Answers the
        stored record. Raises `PromoteError` (nothing left running, still
        collected here): step "depth" on a sub-Sump, "check" for a stream
        that may not have one (br-FED-000004, br-FED-000008)."""
        if self.is_sub_sump():
            raise PromoteError("depth", SUB_SUMP_REFUSAL)
        stream = self.store().get(stream_id)
        if stream is None or stream.kind != "ssh":
            raise PromoteError("check", "only a data stream over SSH can have a sub-Sump")
        if self.store().secondary(stream_id) is not None or stream_id in self._busy:
            raise PromoteError("check", "this data stream already has a sub-Sump")
        others = [r for sid, r in self.store().secondaries().items() if sid != stream_id]
        others += [r for sid, (_state, r) in self._busy.items() if sid != stream_id]
        if any(str(r.get("host", "")).lower() == stream.host.lower() for r in others):
            raise PromoteError("check", f"this Sump already has a sub-Sump on {stream.host}")
        image = await self.children_image()
        pid = self.parent_id()
        place = child_place(pid)
        parent_key = self.identity().public_key()
        created_at = int(time.time() * 1000)
        known: dict[str, Any] = {
            "id": child_id(stream_id),
            "host": stream.host,
            "ssh_port": stream.port,
            "ssh_user": stream.user,
            "owner": owner,
            "parent_user": place.parent_user,
            "folder": place.folder,
            "project": place.project,
            "created_at": created_at,
        }
        # Listed as provisioning while it is made (FR-000321).
        self._busy[stream_id] = (PROVISIONING, known)
        try:
            sump_port, fluent_port = await provision_secondary(
                self.transport_for(stream_id),
                image=image,
                owner=owner,
                owner_key=owner_key,
                parent_user=place.parent_user,
                parent_key=parent_key,
                folder=place.folder,
                project=place.project,
                parent={
                    "parent_user": place.parent_user,
                    "parent_id": pid,
                    "parent_version": sump_version,
                },
                followed=asdict(self.store().followed(stream_id)),
                send_image=self.image_sender(stream_id),
            )
        finally:
            self._busy.pop(stream_id, None)
        cut = int(time.time() * 1000)
        secondary = asdict(
            Secondary(
                host=stream.host,
                ssh_port=stream.port,
                ssh_user=stream.user,
                sump_port=sump_port,
                owner=owner,
                parent_user=place.parent_user,
                promoted_at=cut,
                id=child_id(stream_id),
                folder=place.folder,
                project=place.project,
                fluent_port=fluent_port,
                cut=cut,
                created_at=created_at,
            )
        )
        self.store().set_secondary(stream_id, secondary)
        self._probed.pop(stream_id, None)
        if self.collection is not None:
            self.collection.apply(stream_id, Followed())
        logger.info("streams: %s promoted; its sub-Sump collects it", stream_id)
        return secondary

    async def children_image(self) -> str:
        """The image this Sump's children run: its own (`SUMP_IMAGE`, else its
        container's), so a child runs its parent's version (br-BUILD-000007,
        Decision 8). `PromoteError` step "check" when it cannot be told."""
        image = os.environ.get("SUMP_IMAGE")
        local = self.self_source.transport if self.self_source is not None else None
        if not image and local is not None:
            image = await self._own_image(local)
        if not image:
            raise PromoteError("check", "this Sump cannot tell its own image (no Docker socket)")
        return image

    def image_sender(self, stream_id: str) -> SendImage:
        """Copies this Sump's image to the stream's host, which cannot pull it
        (BUG-000121-sJpO9KMY): `docker save` on this Sump's host, through its
        Docker socket, into `docker load` there over the stream's SSH."""

        async def send(image: str) -> Any:
            transport = self.transport_for(stream_id)
            logger.info("streams: copying %s to the host of %s", image, stream_id)
            return await transport.send_output(["docker", "save", image], ["docker", "load"])

        return send

    async def child(self, stream_id: str) -> dict[str, Any] | None:
        """The stream's child as `GET /children` shows it (FR-000321), or None:
        provisioning, upgrading, detaching or uninstalling while that runs,
        or while such a step waits for this Sump's start to finish it
        (FR-000337); else as last checked, a failed step's reason in `error`."""
        busy = self._busy.get(stream_id)
        if busy is not None:
            state, known = busy
            return child_view(stream_id, known, state=state, version=self._versions.get(stream_id))
        stored = self.store().secondary(stream_id)
        if stored is None:
            return None
        recorded = stored.get("step")
        if recorded in STEPS:
            return child_view(
                stream_id,
                stored_record(stream_id, stored),
                state=str(recorded),
                version=self._versions.get(stream_id),
                replication=self.child_state(stream_id).to_json(),
            )
        state, error, version = await self._probe(stream_id)
        version_ok = versions_match(version, sump_version)
        if state == ACTIVE and version_ok is False:
            state = VERSION_MISMATCH
            error = f"version {version} is not this Sump's {sump_version}; not replicated"
        failure = self._failures.get(stream_id)
        if failure is not None:
            error = failure if error is None else f"{failure}; {error}"
        return child_view(
            stream_id,
            stored_record(stream_id, stored),
            state=state,
            error=error,
            version=version,
            version_ok=version_ok,
            replication=self.child_state(stream_id).to_json(),
            port_refused=state == UNREACHABLE and self._port_refused.get(stream_id, False),
        )

    async def children(self, user: str | None) -> list[dict[str, Any]]:
        """Every child whose stream `user` may see (br-STREAM-000007), each
        checked at once, concurrently (FR-000321)."""
        ids = sorted(set(self.store().secondaries()) | set(self._busy))
        seen = [sid for sid in ids if self.stream(sid) is not None and self.may_see(sid, user)]
        found = await asyncio.gather(*(self.child(sid) for sid in seen))
        return [c for c in found if c is not None]

    def child_stream(self, child: str, user: str | None) -> str | None:
        """The stream of child `child` if `user` may see it, else None."""
        sid = self._child_stream(child)
        if sid is None or self.stream(sid) is None or not self.may_see(sid, user):
            return None
        return sid

    async def _probe(self, stream_id: str) -> tuple[str, str | None, str | None]:
        """`(state, error, version)` of a stored child: active when it answers
        the parent through its forward within `CHILD_CHECK_S`, unreachable
        with why otherwise; reused for `CHILD_CACHE_S`."""
        cached = self._probed.get(stream_id)
        if cached is not None and time.monotonic() - cached[0] < CHILD_CACHE_S:
            return cached[1]
        state, error = UNREACHABLE, "this Sump cannot reach it"
        refused = False
        try:
            client = self.secondary_client(stream_id)
        except Exception as exc:  # noqa: BLE001 -- said as the child's error
            client, error = None, f"this Sump cannot reach it: {exc}"
        if client is not None:
            try:
                async with asyncio.timeout(CHILD_CHECK_S):
                    checked = await client.check()
                    state = ACTIVE if checked.get("reachable") else UNREACHABLE
                    error = None if state == ACTIVE else checked.get("error")
                    refused = state == UNREACHABLE and checked.get("refused") is True
                    if state == ACTIVE:
                        version = await self._child_version(stream_id, client)
                        if version is not None:
                            self._versions[stream_id] = version
            except TimeoutError:
                state, error = UNREACHABLE, f"no answer in {CHILD_CHECK_S:.0f} s"
        found = (state, error, self._versions.get(stream_id))
        self._probed[stream_id] = (time.monotonic(), found)
        self._port_refused[stream_id] = refused
        return found

    async def _child_version(self, stream_id: str, client: Any) -> str | None:
        """The child's version: its `GET /federation/info`'s, its clock offset
        and contact time measured on the way (FR-000329), else its `/health`'s."""
        try:
            return await read_child_info(client, self.child_state(stream_id))
        except Exception:  # noqa: BLE001 -- a version is shown when known
            return None

    def secondary_brief(self, stream_id: str) -> dict[str, Any] | None:
        """A promoted stream's secondary for `GET /streams` (br-FED-000004): the
        stored record, its `id`, and its `state` as last known (no check here)."""
        stored = self.store().secondary(stream_id)
        if stored is None:
            return None
        busy = self._busy.get(stream_id)
        cached = self._probed.get(stream_id)
        recorded = stored.get("step")
        state = (
            busy[0]
            if busy
            else str(recorded)
            if recorded in STEPS
            else cached[1][0]
            if cached
            else ACTIVE
        )
        record = {k: v for k, v in stored_record(stream_id, stored).items() if k not in STEP_FIELDS}
        return {**record, "state": state}

    def _begin(
        self, stream_id: str, state: str, user: str | None, *, resume: bool = False
    ) -> dict[str, Any]:
        """Start lifecycle step `state` on the stream's child (FR-000337):
        refused (`PromoteError` step "check" for no child, "busy" while
        another step runs on it or one recorded waits to be finished, unless
        `resume` is finishing that one), else the child held busy (the
        per-child lock: taken and checked with no wait between, so two steps
        never run at once on one child) and the step recorded in its stored
        entry before anything is done. Answers its stored record."""
        stored = self.store().secondary(stream_id)
        if stored is None:
            raise PromoteError("check", f"{stream_id} has no sub-Sump")
        if stream_id in self._busy:
            raise PromoteError("busy", f"the sub-Sump is {self._busy[stream_id][0]}")
        recorded = stored.get("step")
        if recorded and not resume:
            raise PromoteError("busy", f"the sub-Sump's {recorded} step is to be finished first")
        record = stored_record(stream_id, stored)
        self._busy[stream_id] = (state, record)
        self._failures.pop(stream_id, None)
        self.store().set_secondary(stream_id, {**stored, "step": state, "step_by": user})
        return record

    def _settle(self, stream_id: str, failure: str | None = None) -> None:
        """A lifecycle step over (FR-000337): its record cleared from the
        child's stored entry, if the child is still kept, and why it failed
        kept for `GET /children`'s `error`."""
        stored = self.store().secondary(stream_id)
        if stored is not None and any(k in stored for k in STEP_FIELDS):
            kept = {k: v for k, v in stored.items() if k not in STEP_FIELDS}
            self.store().set_secondary(stream_id, kept)
        if failure is not None:
            self._failures[stream_id] = failure

    async def _run_step(
        self,
        stream_id: str,
        state: str,
        user: str | None,
        work: Callable[[dict[str, Any]], Awaitable[None]],
        *,
        resume: bool = False,
    ) -> None:
        """Run one lifecycle step on the stream's child (FR-000333,
        FR-000334, FR-000322, FR-000337): begun and recorded (`_begin`),
        `work` run with its stored record, then settled; one line in this
        Sump's own log with the user, the host and the outcome (design
        section 7, br-SUMP-000005). Stopped by this Sump stopping, the step
        stays recorded, to be finished at its next start. Raises what
        `work` raised, the child kept as it was."""
        record = self._begin(stream_id, state, user, resume=resume)
        what = STEP_NAMES[state]
        child, host = record.get("id"), record.get("host")
        try:
            await work(record)
        except asyncio.CancelledError:
            logger.info(
                "sub-Sump %s: %s on %s by %s: interrupted; finished at the next start",
                child,
                what,
                host,
                user,
            )
            raise
        except Exception as exc:
            self._settle(stream_id, f"{what} failed: {exc}")
            logger.warning("sub-Sump %s: %s on %s by %s: failed: %s", child, what, host, user, exc)
            raise
        else:
            self._settle(stream_id)
            logger.info("sub-Sump %s: %s on %s by %s: done", child, what, host, user)
        finally:
            self._busy.pop(stream_id, None)

    async def uninstall_child(
        self, stream_id: str, user: str | None = None, *, resume: bool = False
    ) -> None:
        """Delete the stream's child through this Sump (FR-000322,
        br-FED-000008, br-SUMP-000004): taken down in its own folder and
        project, the folder removed; then forgotten, and the stream collected
        here again. Raises `UninstallError` (the child kept) or
        `PromoteError` (step "check" or "busy") when it may not start."""

        async def work(record: dict[str, Any]) -> None:
            await uninstall_child(
                self.transport_for(stream_id),
                folder=str(record["folder"]),
                project=str(record["project"]),
            )
            await self._forget_child(stream_id)
            logger.info("streams: %s's sub-Sump uninstalled; collected here again", stream_id)

        await self._run_step(stream_id, UNINSTALLING, user, work, resume=resume)

    async def upgrade_child(
        self, stream_id: str, user: str | None = None, *, resume: bool = False
    ) -> None:
        """Bring the stream's child to this Sump's version (FR-000333,
        br-FED-000010, br-FED-000008): this Sump's own image got on its host,
        its compose file written again with it (same folder, project and
        ports, checked loopback-only), its container recreated with its data
        volume kept; done once it is healthy and answers this Sump's major
        and minor version. `upgrading` meanwhile; replication then goes on
        from its watermarks. Raises `LifecycleError` (the step, and whether
        its container remains) or `PromoteError` when it may not start."""
        image = await self.children_image()

        async def work(record: dict[str, Any]) -> None:
            await upgrade_child(
                self.transport_for(stream_id),
                image=image,
                folder=str(record["folder"]),
                project=str(record["project"]),
                port=int(record["sump_port"]),
                fluent_port=int(record["fluent_port"]),
                send_image=self.image_sender(stream_id),
            )
            self._probed.pop(stream_id, None)
            step = "check its version"
            client = self.secondary_client(stream_id)
            if client is None:
                raise LifecycleError(step, "this Sump cannot reach it", True)
            try:
                version = await read_child_info(client, self.child_state(stream_id))
            except SecondaryError as exc:
                raise LifecycleError(step, str(exc), True) from exc
            if version is not None:
                self._versions[stream_id] = version
            if versions_match(version, sump_version) is not True:
                raise LifecycleError(
                    step, f"it runs {version or 'no known version'}, not {sump_version}", True
                )

        await self._run_step(stream_id, UPGRADING, user, work, resume=resume)

    async def detach_child(
        self, stream_id: str, user: str | None = None, *, resume: bool = False
    ) -> None:
        """Leave the stream's child running on its own (FR-000334,
        br-FED-000009, br-FED-000011): this Sump logs out of it, then, in
        the child's own container through this Sump's SSH, removes its own
        user and keys there and the parent marker; then stops replicating
        it, deletes its watermark file and forgets it, and collects the
        stream itself again from now on. `detaching` meanwhile. Raises
        `LifecycleError` (the child kept as it was) or `PromoteError` when
        it may not start."""

        async def work(record: dict[str, Any]) -> None:
            client = self.secondary_client(stream_id)
            logout = getattr(client, "logout", None)
            if logout is not None:
                # No token of this Sump's left there; one it cannot end expires.
                with contextlib.suppress(Exception):
                    async with asyncio.timeout(CHILD_CHECK_S):
                        await logout()
            await detach_child(
                self.transport_for(stream_id),
                folder=str(record["folder"]),
                project=str(record["project"]),
                parent_user=str(record["parent_user"]),
            )
            await self._forget_child(stream_id)
            logger.info("streams: %s's sub-Sump detached; collected here again", stream_id)

        await self._run_step(stream_id, DETACHING, user, work, resume=resume)

    async def finish_steps(self) -> None:
        """At this Sump's start, run again every lifecycle step a stop
        interrupted, as recorded in its children's entries (FR-000337,
        design section 6): each is safe to repeat, so one whose work was
        done already succeeds. Until then the child shows the step's state;
        after, its state or, if it failed, why in its `error`. Never raises."""
        steps = {UPGRADING: self.upgrade_child, DETACHING: self.detach_child}
        steps[UNINSTALLING] = self.uninstall_child
        pending = [
            (sid, str(stored["step"]), stored.get("step_by"))
            for sid, stored in sorted(self.store().secondaries().items())
            if stored.get("step") in STEPS
        ]

        async def finish(stream_id: str, step: str, user: str | None) -> None:
            logger.info("sub-Sump of %s: its %s was interrupted; run again", stream_id, step)
            try:
                await steps[step](stream_id, user, resume=True)
            except Exception as exc:  # noqa: BLE001 -- said in the child's error, not raised
                # Settled already unless it could not start (no image, say).
                self._settle(stream_id, f"{STEP_NAMES[step]} failed: {exc}")

        await asyncio.gather(*(finish(*p) for p in pending))

    async def set_child_followed(self, stream_id: str, wanted: Followed) -> dict[str, list[str]]:
        """Make the stream's child follow `wanted` on its own host (FR-000336,
        br-FED-000011, br-STREAM-000008): sent to its `PUT
        /streams/self/followed` through this Sump's forward, as this Sump's
        user there; its answer, checked as names, is kept here too (what
        `GET /streams` shows, and what this Sump collects if the child goes).
        Raises `SecondaryError` when the child cannot be reached or refuses,
        `PromoteError` step "busy" while a lifecycle step runs on it."""
        stored = self.store().secondary(stream_id)
        if stream_id in self._busy or (stored or {}).get("step"):
            raise PromoteError("busy", "a step runs on the sub-Sump")
        client = self.secondary_client(stream_id)
        if client is None:
            raise SecondaryError("this Sump cannot reach the sub-Sump")
        body = {"containers": wanted.containers, "services": wanted.services}
        response = await client.request("PUT", f"/streams/{SELF_ID}/followed", json=body)
        if response.status_code != 200:
            raise SecondaryError(
                f"the sub-Sump answered {response.status_code}: {response.text[:300]}"
            )
        try:
            got = response.json()
            followed = Followed(
                check_names(got.get("containers") or [], "containers"),
                check_names(got.get("services") or [], "services"),
            )
        except (ValueError, AttributeError) as exc:  # StreamError is a ValueError
            raise SecondaryError(f"the sub-Sump answered no followed set: {exc}") from exc
        kept = self.store().set_followed(stream_id, followed)
        logger.info(
            "streams: %s's sub-Sump follows %d containers, %d services",
            stream_id,
            len(kept.containers),
            len(kept.services),
        )
        return {"containers": kept.containers, "services": kept.services}

    async def _forget_child(self, stream_id: str) -> None:
        """Forget an uninstalled or detached child (its stored entry, its
        watermark file, its replicator and any failure), close its forward,
        drop what was fetched from it, and collect its stream here again
        (FR-000322, FR-000334)."""
        self.store().forget_secondary(stream_id)
        self._failures.pop(stream_id, None)
        self._probed.pop(stream_id, None)
        self._versions.pop(stream_id, None)
        held = self._secondaries.pop(stream_id, None)
        if held is not None:
            await held[0].close()
        for key in [k for k in self._fetched if k[0].startswith(f"{stream_id}/")]:
            self._fetched.pop(key, None)
        # Its watermarks mean nothing now; what was replicated stays.
        retired = self._replicators.pop(stream_id, None)
        if retired is not None:
            retired.retired = True
        self.child_states().remove(child_id(stream_id))
        if self.collection is not None and not self.store().paused(stream_id):
            self.collection.apply(stream_id, self.store().followed(stream_id))

    def creator(self, stream_id: str) -> str | None:
        """Who added the stream (br-STREAM-000006-sJpO9KMY), as the core says."""
        return self.registry().creator(stream_id)

    def may_see(self, stream_id: str, user: str | None) -> bool:
        return self.registry().may_see(stream_id, user)

    def may_change(self, stream_id: str, user: str | None) -> bool:
        return self.registry().may_change(stream_id, user)

    def secondary_client(self, stream_id: str) -> SecondaryClient | None:
        """The parent's client of a promoted stream's secondary (br-FED-000002,
        REQ-000052-sJpO9KMY): through its own SSH forward, as `parent_user`."""
        secondary = self.store().secondary(stream_id)
        stream = self.store().get(stream_id)
        if secondary is None or stream is None:
            return None
        if stream_id not in self._secondaries:
            # The stream's own transport: a key its host refused holds the
            # forward back too (BUG-000120-sJpO9KMY).
            transport = self.transport_for(stream_id)
            forward = Forward(
                ssh_channel_opener(transport.connect, int(secondary["sump_port"])),
                label=stream_id,
            )

            async def base_url() -> str:
                return f"http://127.0.0.1:{await forward.port()}"

            client = SecondaryClient(
                str(secondary["parent_user"]),
                self.identity().private_key,
                base_url,
                refused=lambda: forward.refused,
            )
            self._secondaries[stream_id] = (forward, client)
        return self._secondaries[stream_id][1]

    def pause_stream(self, stream_id: str, paused: bool) -> None:
        """Close Data Streams: stop collecting, the followed set kept; or resume."""
        stream = self.stream(stream_id)
        if stream is not None:
            self.registry().pause(stream, paused)

    def transport_for(self, stream_id: str) -> Any:
        """A stream's transport: "self"'s local one, or one SSH transport per stream."""
        if stream_id == SELF_ID:
            return self.self_source.transport if self.self_source is not None else None
        stream = self.store().get(stream_id)
        if stream is None:
            return None
        if stream_id not in self._ssh:
            self._ssh[stream_id] = self.ssh_transport(stream)
        return self._ssh[stream_id]

    async def host_reader(self, stream_id: str) -> HostReader | None:
        """How to read a stream's host (REQ-000032-sJpO9KMY): over SSH, the loop
        as a shell command; for "self", in a container of the Sump's own image
        on the host's network. None when it cannot be read now."""
        transport = self.transport_for(stream_id)
        if transport is None:
            return None
        if stream_id != SELF_ID:
            stream = self.store().get(stream_id)
            return HostReader(
                transport, transport.shell_args(SCRIPT), stream.host if stream else stream_id
            )
        image = await self._own_image(transport)
        if image is None:
            return None
        # Its container outlives the killed `docker run`: removed once it stops
        # (BUG-000100-sJpO9KMY).
        name = helper_name(self._own_container())
        return HostReader(
            transport, self_reader_args(image, name), "localhost", helper_removal(name)
        )

    @staticmethod
    def _own_container() -> str:
        """The Sump's own container: Docker names its host after it."""
        return os.environ.get("HOSTNAME") or socket.gethostname()

    async def _own_image(self, transport: Transport) -> str | None:
        """The Sump's own image, found once by inspecting its container."""
        if self._image is not None:
            return self._image
        result = await transport.run(
            ["docker", "inspect", "--format", "{{.Config.Image}}", self._own_container()]
        )
        image = result.stdout.strip()
        if result.returncode != 0 or not image:
            if not self._image_warned:
                self._image_warned = True
                logger.warning(
                    "host telemetry: the Sump's own image is not known (%s); no host figures"
                    " for self",
                    (result.stderr or result.stdout).strip()[:200],
                )
            return None
        self._image = image
        return image

    @hookimpl
    def sump_plugin_info(self) -> dict[str, Any]:
        return {"name": PLUGIN_NAME, "version": __version__}

    @hookimpl
    def register_transport(self, manager: Any) -> None:
        identity = self.identity()
        manager.add_transport_type("local", LocalTransport)

        def ssh(host: str, user: str, port: int = 22) -> SSHTransport:
            return SSHTransport(host, user, port=port, identity=identity)

        manager.add_transport_type("ssh", ssh)

    @hookimpl
    async def register_data_source(self, manager: Any) -> None:
        source = await detect_self_host_data_source()
        if source is not None:
            self.self_source = source
            manager.add_data_source(source.name, source)
            logger.info("self-host detection: Docker found; data source %r registered", source.name)

    @hookimpl
    def register_background_task(self, manager: Any) -> None:
        async def collect() -> None:
            adapter = manager.ingest_adapter
            if adapter is None:
                logger.warning("collection: no record store; nothing will be collected")
                await asyncio.Event().wait()
            # Catch up on what was written while the Sump was down, read from
            # the record store when the adapter has one (FEAT-000102-sJpO9KMY).
            redis = getattr(adapter, "redis", None)
            collection = Collection(
                adapter.ingest,
                self.transport_for,
                host_reader=self.host_reader,
                stored_tail=redis_stored_tail(redis) if redis is not None else None,
            )
            self.collection = collection
            try:
                # Resume what was followed before the Sump stopped.
                self.registry().resume(self.kind)
                await asyncio.Event().wait()
            finally:
                self.collection = None
                await collection.stop()

        manager.add_background_task("collection", collect)

        async def replicate() -> None:
            adapter = manager.ingest_adapter
            if adapter is None:
                logger.warning("replication: no record store; nothing will be replicated")
                await asyncio.Event().wait()
            await Replication(lambda: self.replicators(adapter)).run()

        manager.add_background_task("replication", replicate)

        async def lifecycle() -> None:
            # Once at start: the steps a stop interrupted (FR-000337).
            await self.finish_steps()

        manager.add_background_task("lifecycle", lifecycle)

    @hookimpl
    def register_stream_kind(self, manager: Any) -> None:
        """Its streams' kind, in the core's registry (br-PLUGIN-000010-sJpO9KMY)."""
        registry = getattr(manager, "streams", None)
        if registry is not None:
            registry.add_kind(self.kind)
            self._registry = registry

    def source_hidden(self, source: str, user: str | None) -> bool | None:
        """A source of a stream hidden from `user` (br-STREAM-000007-sJpO9KMY),
        as the core rules it; None for a source that is no stream's."""
        return self.registry().source_hidden(source, user)

    @hookimpl
    def federated_source(self, source: str) -> Federated | None:
        """A promoted stream's source, joined at its promotion time
        (br-FED-000002, REQ-000052-sJpO9KMY): on its secondary the host is
        "self", so `<stream>/<name>` is asked there as `self/<name>`. None
        once its child has caught up (FR-000331): its records are then in
        this Sump's store, replicated, and queries read only that."""
        stream_id, sep, name = source.partition("/")
        if not sep or not name:
            return None
        secondary = self.store().secondary(stream_id)
        if secondary is not None and self.child_state(stream_id).caught_up:
            return None
        client = self.secondary_client(stream_id) if secondary else None
        if secondary is None or client is None:
            return None
        cut_ms = secondary.get("cut") or secondary["promoted_at"]
        cut = datetime.fromtimestamp(int(cut_ms) / 1000, UTC)

        async def fetch(kind: str) -> list[dict[str, Any]]:
            key = (source, kind)
            cached = self._fetched.get(key)
            if cached is not None and time.monotonic() - cached[0] < FETCH_CACHE_S:
                return cached[1]
            records = await client.records(f"{SELF_ID}/{name}", kind, cut)
            renamed = [{**r, "source": source} for r in records]
            self._fetched[key] = (time.monotonic(), renamed)
            return renamed

        return Federated(cut=cut, fetch=fetch)

    @hookimpl
    def contribute_routes(self, app: Any) -> None:
        identity = self.identity()

        @app.get("/plugins/ssh/public-key")
        async def public_key() -> dict[str, str]:
            """The Sump's SSH public key, to add to a data stream host's
            `authorized_keys`; the private key never leaves the Sump."""
            return {"public_key": identity.public_key()}

        add_promote_routes(app, self)


#: The instance the `sump.plugins` entry point names.
plugin = SumpPluginSSH()
