"""A parent's sub-Sumps through its API (hierarchical Sumps, Phase 1):

- TEST-000320-sJpO9KMY (FR-000320, br-FED-000006): a Sump marked by
  `parent.json` refuses to make a sub-Sump; `GET /federation/info`.
- TEST-000321-sJpO9KMY (FR-000321, br-FED-000004): `POST /children`,
  `GET /children`, `GET /children/{id}`: rights (403, 404, 409), states
  (active, unreachable, provisioning) and secondaries made before.
- TEST-000322-sJpO9KMY (FR-000322, br-FED-000008, br-SUMP-000004):
  `DELETE /children/{id}?mode=uninstall` over the stream's SSH, its success
  (the stream collected here again) and failure (the child kept, and
  whether its container remains).

- TEST-000333-sJpO9KMY (FR-000333, br-FED-000010, br-FED-000008):
  `POST /children/{id}/upgrade`: the parent's image, the child's own folder
  and project, the compose file checked loopback-only before it is
  written, the volume kept; `upgrading` meanwhile; rights; failures (502
  with the step and whether the container remains); the log line.
- TEST-000334-sJpO9KMY (FR-000334, br-FED-000009): `DELETE
  /children/{id}?mode=detach`: the parent's user and marker removed in the
  child's container, the child forgotten here and the stream collected here
  again; rights; failures (the child kept as it was); the child an ordinary
  Sump after.
- TEST-000336-sJpO9KMY (FR-000336): `PUT /children/{id}/followed` through
  the parent: rights, names checked first, an unreachable child.
- TEST-000337-sJpO9KMY (FR-000337): a step recorded at start is run again
  and reported; one whose work was done succeeds; never two at once.

- TEST-000329-sJpO9KMY (FR-000329): the child's clock offset, measured
  against the middle of the round trip, and its last contact, in the Child.
- TEST-000330-sJpO9KMY (FR-000330, br-FED-000010): a child of another major
  or minor version is `version-mismatch`, `version_ok` false; a patch
  difference is fine.

The host is a fake shell; the child's client a fake, as in `test_routes.py`.
"""

from __future__ import annotations

import asyncio
import base64
import hashlib
import json
import shlex
import time
from collections.abc import Callable, Sequence
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, cast

import fakeredis.aioredis
import httpx
import pytest
from fastapi import FastAPI
from sump_plugin_ssh.collect import Collection
from sump_plugin_ssh.datasource import DockerHostDataSource
from sump_plugin_ssh.identity import ensure_identity
from sump_plugin_ssh.plugin import SumpPluginSSH
from sump_plugin_ssh.promote import PromoteError, remove_user_script
from sump_plugin_ssh.secondary import SecondaryError
from sump_plugin_ssh.streams import Followed

from correlate_sump import __version__
from correlate_sump.app import create_app
from correlate_sump.federation import read_parent
from correlate_sump.plugins import PluginManager
from correlate_sump.stream_routes import add_stream_routes
from correlate_sump.transport import ExecResult, Transport
from correlate_sump.users import UserStore
from correlate_sump.users import main as users_main

SID = "ssh:ops@lab:22"
CHILD = "ch-" + hashlib.sha256(SID.encode()).hexdigest()[:12]
OWNER_KEY = "ssh-ed25519 AAAAowner alice@laptop"


@dataclass
class HostShell:
    """The stream's host: Docker answers, scripts are kept; one may fail or wait."""

    fail_on: str = ""
    #: Output of scripts holding a text, by that text.
    outputs: dict[str, str] = field(default_factory=dict)
    #: Scripts holding `wait_on` wait for `gate`.
    wait_on: str = ""
    gate: asyncio.Event = field(default_factory=asyncio.Event)
    reached: asyncio.Event = field(default_factory=asyncio.Event)
    scripts: list[str] = field(default_factory=list)
    #: Called with each script that succeeds: what it does to a child.
    effect: Callable[[str], None] | None = None
    #: Why copying the parent's image here fails, if it does (BUG-000121-sJpO9KMY).
    send_fails: str = ""

    async def docker_prefix(self) -> list[str]:
        return ["sudo", "-n", "docker"]

    async def send_output(self, source: Sequence[str], args: Sequence[str]) -> ExecResult:
        """The parent's `docker save` sent into `args` here: kept as a script."""
        self.scripts.append(f"{shlex.join(source)} | {shlex.join(args)}")
        return ExecResult(1, "", self.send_fails) if self.send_fails else ExecResult(0, "", "")

    async def run(self, args: Sequence[str]) -> ExecResult:
        if list(args[:2]) != ["sh", "-c"]:
            if args[:2] == ["docker", "ps"]:
                return ExecResult(0, "", "")
            return ExecResult(0, "29.0\n", "")
        script = args[2]
        self.scripts.append(script)
        if self.wait_on and self.wait_on in script:
            self.reached.set()
            await self.gate.wait()
        if self.fail_on and self.fail_on in script:
            return ExecResult(1, "", f"{self.fail_on} went wrong")
        if self.effect is not None:
            self.effect(script)
        for text, out in self.outputs.items():
            if text in script:
                return ExecResult(0, out, "")
        return ExecResult(0, "", "")


class FakeCollection:
    def __init__(self) -> None:
        self.applied: list[tuple[str, Followed]] = []

    def apply(self, stream_id: str, followed: Followed) -> None:
        self.applied.append((stream_id, followed))


@dataclass
class FakeClient:
    """A child as the parent reaches it."""

    reachable: bool = True
    error: str = "the secondary is unreachable: refused"
    #: Its port refused the forward, the SSH host having answered (br-SUMP-000005).
    refused: bool = False
    #: `/federation/info`'s status (404 on a child from before it).
    info_status: int = 200
    version: str = __version__  # the parent's own, unless a test says otherwise
    delay: float = 0.0
    #: The child's clock ahead of this Sump's, in ms (FR-000329).
    offset_ms: int = 0
    #: How long `/federation/info` takes to answer, in s.
    info_delay: float = 0.0
    #: Requests other than reads: `(method, path, json)` (FR-000336).
    sent: list[tuple[str, str, Any]] = field(default_factory=list)
    #: `PUT /streams/self/followed`'s status on the child (FR-000336).
    followed_status: int = 200
    #: Times the parent logged out of it (FR-000334).
    logouts: int = 0

    async def check(self) -> dict[str, Any]:
        await asyncio.sleep(self.delay)
        if not self.reachable:
            return {"reachable": False, "error": self.error, "refused": self.refused}
        return {"reachable": True, "error": None, "refused": False}

    async def logout(self) -> None:
        self.logouts += 1

    async def request(self, method: str, path: str, **kw: Any) -> httpx.Response:
        if not self.reachable:
            raise SecondaryError(self.error)
        if method != "GET":
            self.sent.append((method, path, kw.get("json")))
        if (method, path) == ("PUT", "/streams/self/followed"):
            if self.followed_status != 200:
                return httpx.Response(self.followed_status, json={"detail": "refused"})
            body = kw["json"]
            return httpx.Response(
                200,
                json={k: sorted(set(body[k])) for k in ("containers", "services")},
            )
        if path == "/federation/info":
            if self.info_status != 200:
                return httpx.Response(self.info_status, json={"detail": "Not Found"})
            # The child's clock read in the middle of the round trip.
            await asyncio.sleep(self.info_delay / 2)
            now = int(time.time() * 1000) + self.offset_ms
            await asyncio.sleep(self.info_delay / 2)
            return httpx.Response(200, json={"version": self.version, "now": now, "parent": {}})
        return httpx.Response(200, json={"status": "ok", "version": self.version})


class FakeForward:
    def __init__(self) -> None:
        self.closed = False

    async def close(self) -> None:
        self.closed = True


@dataclass
class Env:
    plugin: SumpPluginSSH
    host: HostShell
    client: httpx.AsyncClient
    clients: dict[str, FakeClient]
    provisioned: list[dict[str, Any]]
    caller: dict[str, str]
    #: Set to make provisioning wait until it is set.
    gate: dict[str, asyncio.Event | None]
    #: Set to make provisioning fail.
    failure: dict[str, PromoteError | None]
    #: Set once provisioning has started.
    provisioning: asyncio.Event
    data_dir: Path


@pytest.fixture
async def env(tmp_path: Path, monkeypatch):
    plugin = SumpPluginSSH({"SUMP_DATA_DIR": str(tmp_path)})
    host = HostShell()
    plugin.self_source = DockerHostDataSource("self", cast(Transport, host))
    monkeypatch.setattr(plugin, "ssh_transport", lambda _stream: host)
    monkeypatch.setattr(plugin, "transport_for", lambda _sid: host)
    plugin.collection = cast(Collection, FakeCollection())
    monkeypatch.setattr(plugin, "sump_owner", lambda: "alice")
    monkeypatch.setenv("SUMP_IMAGE", "ghcr.io/cantica/correlate-sump:1.2.3")
    clients: dict[str, FakeClient] = {}

    def secondary_client(sid: str) -> FakeClient | None:
        if plugin.store().secondary(sid) is None:
            return None
        return clients.setdefault(sid, FakeClient())

    monkeypatch.setattr(plugin, "secondary_client", secondary_client)
    provisioned: list[dict[str, Any]] = []
    gate: dict[str, asyncio.Event | None] = {"event": None}
    failure: dict[str, PromoteError | None] = {"error": None}

    provisioning = asyncio.Event()

    async def provision(shell, **kwargs) -> tuple[int, int]:
        provisioned.append(kwargs)
        provisioning.set()
        if gate["event"] is not None:
            await gate["event"].wait()
        if failure["error"] is not None:
            raise failure["error"]
        return 8776, 5151

    monkeypatch.setattr("sump_plugin_ssh.plugin.provision_secondary", provision)
    caller = {"user": "alice"}
    app = FastAPI()

    @app.middleware("http")
    async def session(request, call_next):
        request.state.session = type("S", (), {"user": caller["user"]})()
        return await call_next(request)

    plugin.contribute_routes(app)
    add_stream_routes(app, plugin.registry())
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://sump"
    ) as client:
        yield Env(
            plugin,
            host,
            client,
            clients,
            provisioned,
            caller,
            gate,
            failure,
            provisioning,
            tmp_path,
        )


async def _add_stream(env: Env, target: str = "ops@lab", **extra: Any) -> str:
    added = await env.client.post("/streams", json={"target": target, "port": 22, **extra})
    assert added.status_code == 201, added.text
    return str(added.json()["id"])


async def _create(env: Env, sid: str = SID) -> httpx.Response:
    return await env.client.post("/children", json={"stream": sid, "owner_key": OWNER_KEY})


def _down(folder: str, project: str) -> str:
    """The uninstall's first script: down in the child's folder and project,
    or by project name once its compose file is gone (safe to run again)."""
    docker = "sudo -n docker"
    return (
        f"imgs=$({docker} ps -a --filter label=com.docker.compose.project={project} "
        "--format '{{.Image}}' | sort -u); "
        f"if [ -f {folder}/docker-compose.yml ]; then {docker} compose -f "
        f"{folder}/docker-compose.yml -p {project} down -v; "
        f'elif [ -n "$imgs" ]; then {docker} compose -p {project} down -v; fi || exit; '
        f'for i in $imgs; do [ -n "$({docker} ps -aq --filter ancestor=$i)" ] || '
        f"{docker} image rm $i >/dev/null 2>&1 || true; done"
    )


def _applied(env: Env) -> list[tuple[str, Followed]]:
    return cast(FakeCollection, env.plugin.collection).applied


# TEST-000320-sJpO9KMY: depth and federation info.


async def test_TEST_000320_a_sub_sump_refuses_to_create_a_sub_sump(env: Env) -> None:
    """TEST-000320-sJpO9KMY (br-FED-000006): with `parent.json` in its data
    folder, both routes answer 409 and nothing runs."""
    sid = await _add_stream(env)
    (env.data_dir / "parent.json").write_text(
        json.dumps({"parent_user": "parent-0123456789ab", "parent_id": "0123456789ab"})
    )
    for answer in (
        await _create(env, sid),
        await env.client.post(f"/streams/{sid}/promote", json={"owner_key": OWNER_KEY}),
    ):
        assert answer.status_code == 409
        assert answer.json()["detail"] == "a sub-Sump cannot create a sub-Sump"
    assert env.provisioned == [] and env.host.scripts == []
    assert env.plugin.store().secondary(sid) is None


async def test_TEST_000320_the_parent_marker_is_what_creation_writes(env: Env) -> None:
    """TEST-000320-sJpO9KMY: the marker names the parent's user, id and version."""
    await _add_stream(env)
    assert (await _create(env)).status_code == 200
    pid = env.plugin.parent_id()
    assert env.provisioned[0]["parent"] == {
        "parent_user": f"parent-{pid}",
        "parent_id": pid,
        "parent_version": __version__,
    }


async def test_TEST_000320_federation_info_gives_version_clock_and_parent(tmp_path: Path) -> None:
    """TEST-000320-sJpO9KMY (FR-000320): any logged-in user; `parent` null
    on an ordinary Sump, the marker on a sub-Sump; behind the session."""
    app = create_app(
        redis_client=fakeredis.aioredis.FakeRedis(),
        env={"SUMP_DATA_DIR": str(tmp_path)},
        start_ingest=False,
        plugin_manager=PluginManager(disable_autoload=True),
    )
    async with app.router.lifespan_context(app):
        token = await app.state.sessions.issue("carol")
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://sump") as client:
            assert (await client.get("/federation/info")).status_code == 401
            headers = {"Authorization": f"Bearer {token}"}
            before = int(time.time() * 1000)
            info = (await client.get("/federation/info", headers=headers)).json()
            assert info["version"] == __version__ and info["parent"] is None
            assert before - 1000 <= info["now"] <= int(time.time() * 1000) + 1000
            marker = {"parent_user": "parent-0123456789ab", "parent_id": "0123456789ab"}
            (tmp_path / "parent.json").write_text(json.dumps(marker))
            info = (await client.get("/federation/info", headers=headers)).json()
            assert info["parent"] == marker


# TEST-000321-sJpO9KMY: create, list, get; rights; states; secondaries from before.


async def test_TEST_000321_creates_a_child_and_answers_it(env: Env) -> None:
    """TEST-000321-sJpO9KMY: the owner creates it; the stream stops being
    collected here; the child is listed and got by its ID."""
    sid = await _add_stream(env)
    await env.client.put(f"/streams/{sid}/followed", json={"containers": ["web"]})
    before = int(time.time() * 1000)
    done = await _create(env, sid)
    assert done.status_code == 200, done.text
    child = done.json()["child"]
    pid = env.plugin.parent_id()
    assert child == {
        "id": CHILD,
        "stream": sid,
        "host": "lab",
        "ssh_user": "ops",
        "ssh_port": 22,
        "sump_port": 8776,
        "fluent_port": 5151,
        "folder": f"~/.correlate-sump-child-{pid}",
        "project": f"correlate-sump-child-{pid}",
        "owner": "alice",
        "parent_user": f"parent-{pid}",
        "created_at": child["created_at"],
        "cut": child["cut"],
        "state": "active",
        "error": None,
        "version": __version__,
        "version_ok": True,
        "clock_offset_ms": child["clock_offset_ms"],
        "last_contact_at": child["last_contact_at"],
        "replicated_until": {},
        "gaps": [],
        "dropped": 0,
        "port_refused": False,
    }
    assert abs(child["clock_offset_ms"]) < 1000
    assert before <= child["last_contact_at"] <= int(time.time() * 1000)
    assert before <= child["created_at"] <= child["cut"] <= int(time.time() * 1000)
    assert env.provisioned[0]["folder"] == child["folder"]
    assert env.provisioned[0]["project"] == child["project"]
    assert env.provisioned[0]["followed"] == {"containers": ["web"], "services": []}
    assert _applied(env)[-1] == (sid, Followed())
    assert (await env.client.get("/children")).json() == {"children": [child]}
    assert (await env.client.get(f"/children/{CHILD}")).json() == child
    stored = env.plugin.store().secondary(sid)
    assert stored is not None
    assert {k: stored[k] for k in ("id", "folder", "project", "fluent_port", "cut")} == {
        k: child[k] for k in ("id", "folder", "project", "fluent_port", "cut")
    }
    assert stored["created_at"] == child["created_at"] and stored["promoted_at"] == child["cut"]
    # GET /streams keeps the "via" and says the child's ID and state.
    listed = {s["id"]: s for s in (await env.client.get("/streams")).json()["streams"]}
    via = listed[sid]["secondary"]
    assert (via["id"], via["host"], via["state"]) == (CHILD, "lab", "active")
    assert (via["ssh_user"], via["ssh_port"], via["sump_port"]) == ("ops", 22, 8776)


async def test_TEST_000321_the_promote_route_is_an_alias(env: Env) -> None:
    """TEST-000321-sJpO9KMY: `POST /streams/{id}/promote` answers `{secondary: Child}`."""
    sid = await _add_stream(env)
    done = await env.client.post(f"/streams/{sid}/promote", json={"owner_key": OWNER_KEY})
    assert done.status_code == 200, done.text
    assert done.json()["secondary"]["id"] == CHILD
    assert done.json()["secondary"]["state"] == "active"


async def test_TEST_000321_rights_and_refusals(env: Env) -> None:
    """TEST-000321-sJpO9KMY: 404 for another user's stream, the owner's
    included, as for one unknown (FR-000371), 409 for one not over SSH, one
    with a child, a host with one, 502 with the step when provisioning
    fails."""
    sid = await _add_stream(env)
    env.caller["user"] = "bob"
    refused = await _create(env, sid)
    assert refused.status_code == 404
    env.caller["user"] = "alice"
    assert (await _create(env, "ssh:nobody@gone:22")).status_code == 404
    assert (await _create(env, "self")).status_code == 409
    env.failure["error"] = PromoteError("start the Sump", "no space left")
    failed = await _create(env, sid)
    assert failed.status_code == 502
    assert failed.json()["detail"] == "start the Sump: no space left"
    assert env.plugin.store().secondary(sid) is None
    assert (await env.client.get("/children")).json() == {"children": []}
    env.failure["error"] = None
    assert (await _create(env, sid)).status_code == 200
    again = await _create(env, sid)
    assert again.status_code == 409 and "already has a sub-Sump" in again.json()["detail"]
    other = await _add_stream(env, "root@LAB")
    same_host = await _create(env, other)
    assert same_host.status_code == 409
    assert "already has a sub-Sump on LAB" in same_host.json()["detail"]
    assert len(env.provisioned) == 2


async def test_TEST_000321_lists_only_children_the_caller_may_see(env: Env) -> None:
    """TEST-000321-sJpO9KMY (br-STREAM-000007 and br-FED-000001 as amended):
    bob makes his stream's child; it is hidden from carol and from alice,
    the owner (404, as unknown), seen by bob."""
    env.caller["user"] = "bob"
    sid = await _add_stream(env)
    env.caller["user"] = "alice"
    assert (await _create(env, sid)).status_code == 404
    env.caller["user"] = "bob"
    assert (await _create(env, sid)).status_code == 200
    for other in ("carol", "alice"):
        env.caller["user"] = other
        assert (await env.client.get("/children")).json() == {"children": []}
        assert (await env.client.get(f"/children/{CHILD}")).status_code == 404
    env.caller["user"] = "bob"
    assert [c["id"] for c in (await env.client.get("/children")).json()["children"]] == [CHILD]
    assert (await env.client.get(f"/children/{CHILD}")).status_code == 200
    assert (await env.client.get("/children/ch-000000000000")).status_code == 404


async def test_TEST_000321_states_active_and_unreachable(env: Env, monkeypatch) -> None:
    """TEST-000321-sJpO9KMY: active while it answers, with its version
    (`/health`'s on a child without `/federation/info`); unreachable with
    why, or after the bounded wait; a check reused a few seconds."""
    await _add_stream(env)
    await _create(env)
    fake = env.clients[SID]
    fake.info_status, fake.version = 404, "0.1.1"
    env.plugin._probed.clear()
    child = (await env.client.get(f"/children/{CHILD}")).json()
    assert (child["state"], child["error"], child["version"]) == ("active", None, "0.1.1")
    fake.reachable = False
    # Checked within CHILD_CACHE_S: the same answer.
    assert (await env.client.get(f"/children/{CHILD}")).json()["state"] == "active"
    monkeypatch.setattr("sump_plugin_ssh.plugin.CHILD_CACHE_S", 0.0)
    child = (await env.client.get(f"/children/{CHILD}")).json()
    assert (child["state"], child["error"]) == ("unreachable", fake.error)
    assert child["version"] == "0.1.1"
    listed = {s["id"]: s for s in (await env.client.get("/streams")).json()["streams"]}
    assert listed[SID]["secondary"]["state"] == "unreachable"
    fake.reachable, fake.delay = True, 1.0
    monkeypatch.setattr("sump_plugin_ssh.plugin.CHILD_CHECK_S", 0.05)
    started = time.monotonic()
    child = (await env.client.get("/children")).json()["children"][0]
    assert time.monotonic() - started < 0.9
    assert child["state"] == "unreachable" and "no answer" in child["error"]


async def test_TEST_000355_the_child_says_when_its_port_refused(env: Env, monkeypatch) -> None:
    """TEST-000355-sJpO9KMY (br-SUMP-000005, design section 7): `port_refused`
    is true only while the child is unreachable because its port refused the
    forward through an SSH host that answered; the app's audit reads it."""
    await _add_stream(env)
    await _create(env)
    fake = env.clients[SID]
    monkeypatch.setattr("sump_plugin_ssh.plugin.CHILD_CACHE_S", 0.0)
    child = (await env.client.get(f"/children/{CHILD}")).json()
    assert (child["state"], child["port_refused"]) == ("active", False)
    fake.reachable, fake.refused = False, True
    child = (await env.client.get(f"/children/{CHILD}")).json()
    assert (child["state"], child["port_refused"]) == ("unreachable", True)
    listed = (await env.client.get("/children")).json()["children"][0]
    assert listed["port_refused"] is True
    fake.refused = False  # the host did not answer SSH: nothing can be said
    child = (await env.client.get(f"/children/{CHILD}")).json()
    assert (child["state"], child["port_refused"]) == ("unreachable", False)
    fake.reachable = True
    assert (await env.client.get(f"/children/{CHILD}")).json()["port_refused"] is False


async def test_TEST_000321_a_child_being_made_is_listed_as_provisioning(env: Env) -> None:
    """TEST-000321-sJpO9KMY: while `POST /children` runs, the child is listed
    with what is known, its ports not yet."""
    await _add_stream(env)
    env.gate["event"] = asyncio.Event()
    creating = asyncio.create_task(_create(env))
    await env.provisioning.wait()
    listed = (await env.client.get("/children")).json()["children"]
    assert len(listed) == 1
    child = listed[0]
    assert (child["id"], child["state"], child["host"]) == (CHILD, "provisioning", "lab")
    assert child["sump_port"] is None and child["folder"].startswith("~/.correlate-sump-child-")
    assert (await env.client.get(f"/children/{CHILD}")).json()["state"] == "provisioning"
    assert (await _create(env)).status_code == 409
    env.gate["event"].set()
    done = await creating
    assert done.status_code == 200 and done.json()["child"]["state"] == "active"


async def test_TEST_000321_a_secondary_from_before_reads_with_its_old_place(env: Env) -> None:
    """TEST-000321-sJpO9KMY: stored without folder or project: listed in
    `~/.correlate-sump-secondary`, project `correlate-sump-secondary`, log
    input 5150, cut at its promotion, its own parent user."""
    sid = await _add_stream(env)
    env.plugin.store().set_secondary(
        sid,
        {
            "host": "lab",
            "ssh_port": 22,
            "ssh_user": "ops",
            "sump_port": 8775,
            "owner": "alice",
            "parent_user": "parent-sump-3c1f",
            "promoted_at": 1765900000000,
        },
    )
    child = (await env.client.get("/children")).json()["children"][0]
    assert child == {
        "id": CHILD,
        "stream": sid,
        "host": "lab",
        "ssh_user": "ops",
        "ssh_port": 22,
        "sump_port": 8775,
        "fluent_port": 5150,
        "folder": "~/.correlate-sump-secondary",
        "project": "correlate-sump-secondary",
        "owner": "alice",
        "parent_user": "parent-sump-3c1f",
        "created_at": 1765900000000,
        "cut": 1765900000000,
        "state": "active",
        "error": None,
        "version": __version__,
        "version_ok": True,
        "clock_offset_ms": child["clock_offset_ms"],
        "last_contact_at": child["last_contact_at"],
        "replicated_until": {},
        "gaps": [],
        "dropped": 0,
        "port_refused": False,
    }
    via = {s["id"]: s for s in (await env.client.get("/streams")).json()["streams"]}[sid]
    assert (via["secondary"]["id"], via["secondary"]["host"]) == (CHILD, "lab")
    assert via["secondary"]["promoted_at"] == 1765900000000


# TEST-000322-sJpO9KMY: uninstall through the parent.


async def test_TEST_000322_uninstalls_and_collects_the_stream_again(env: Env) -> None:
    """TEST-000322-sJpO9KMY: `down -v` in the child's own folder and
    project, its image removed unless another container runs it
    (BUG-000119-sJpO9KMY), then its folder removed; forgotten, its forward closed,
    its fetched records dropped, and its followed set collected here again."""
    sid = await _add_stream(env)
    await env.client.put(f"/streams/{sid}/followed", json={"containers": ["web", "db"]})
    child = (await _create(env, sid)).json()["child"]
    forward = FakeForward()
    env.plugin._secondaries[sid] = (cast(Any, forward), cast(Any, env.clients[sid]))
    env.plugin._fetched[(f"{sid}/web", "log")] = (time.monotonic(), [])
    env.plugin._fetched[("self/web", "log")] = (time.monotonic(), [])
    done = await env.client.delete(f"/children/{CHILD}", params={"mode": "uninstall"})
    assert done.status_code == 204, done.text
    folder, project = child["folder"], child["project"]
    assert env.host.scripts == [_down(folder, project), f"rm -rf {folder}"]
    assert env.plugin.store().secondary(sid) is None
    assert forward.closed and sid not in env.plugin._secondaries
    assert list(env.plugin._fetched) == [("self/web", "log")]
    assert _applied(env)[-1] == (sid, Followed(["db", "web"], []))
    assert sid in env.plugin.store().all_followed()
    assert (await env.client.get("/children")).json() == {"children": []}
    assert (await env.client.get(f"/children/{CHILD}")).status_code == 404
    put = await env.client.put(f"/streams/{sid}/followed", json={"containers": ["web"]})
    assert put.status_code == 200
    listed = {s["id"]: s for s in (await env.client.get("/streams")).json()["streams"]}
    assert "secondary" not in listed[sid]


async def test_TEST_000322_a_secondary_from_before_is_uninstalled_in_its_old_place(
    env: Env,
) -> None:
    """TEST-000322-sJpO9KMY: a secondary stored without a folder is taken
    down in `~/.correlate-sump-secondary`, project `correlate-sump-secondary`."""
    sid = await _add_stream(env)
    env.plugin.store().set_secondary(
        sid,
        {
            "host": "lab",
            "ssh_port": 22,
            "ssh_user": "ops",
            "sump_port": 8775,
            "owner": "alice",
            "parent_user": "parent-sump-3c1f",
            "promoted_at": 1765900000000,
        },
    )
    done = await env.client.delete(f"/children/{CHILD}", params={"mode": "uninstall"})
    assert done.status_code == 204
    assert env.host.scripts == [
        _down("~/.correlate-sump-secondary", "correlate-sump-secondary"),
        "rm -rf ~/.correlate-sump-secondary",
    ]


@pytest.mark.parametrize(
    ("fail_on", "left", "step", "remains"),
    [
        ("down -v", "4f2a9c\n", "take the sub-Sump down", True),
        ("rm -rf", "", "remove its folder", False),
    ],
)
async def test_TEST_000322_a_failed_uninstall_keeps_the_child_and_says_what_remains(
    env: Env, fail_on: str, left: str, step: str, remains: bool
) -> None:
    """TEST-000322-sJpO9KMY: 502 with the step, why, and whether the
    container is still there (`compose ps -a -q sump`); the child kept and
    the stream still collected by it."""
    sid = await _add_stream(env)
    await _create(env, sid)
    applied = len(_applied(env))
    env.host.fail_on = fail_on
    env.host.outputs["ps -a -q sump"] = left
    failed = await env.client.delete(f"/children/{CHILD}", params={"mode": "uninstall"})
    assert failed.status_code == 502
    assert failed.json()["detail"] == {
        "step": step,
        "message": f"{fail_on} went wrong",
        "container_remains": remains,
    }
    assert "ps -a -q sump" in env.host.scripts[-1]
    assert env.plugin.store().secondary(sid) is not None
    assert len(_applied(env)) == applied
    assert (await env.client.get(f"/children/{CHILD}")).json()["state"] == "active"


async def test_TEST_000322_a_child_being_uninstalled_is_listed_as_uninstalling(env: Env) -> None:
    """TEST-000322-sJpO9KMY (br-SUMP-000004): busy while it is taken down."""
    await _add_stream(env)
    await _create(env)
    env.host.wait_on = "down -v"
    deleting = asyncio.create_task(
        env.client.delete(f"/children/{CHILD}", params={"mode": "uninstall"})
    )
    await env.host.reached.wait()
    assert (await env.client.get(f"/children/{CHILD}")).json()["state"] == "uninstalling"
    busy = await env.client.delete(f"/children/{CHILD}", params={"mode": "uninstall"})
    assert busy.status_code == 409
    env.host.gate.set()
    assert (await deleting).status_code == 204


async def test_TEST_000322_rights_and_modes(env: Env) -> None:
    """TEST-000322-sJpO9KMY: its stream's creator only, anyone else 404; a mode missing
    (422) or unknown (400); nothing runs."""
    sid = await _add_stream(env)
    await _create(env, sid)
    env.caller["user"] = "bob"
    refused = await env.client.delete(f"/children/{CHILD}", params={"mode": "uninstall"})
    assert refused.status_code == 404
    env.caller["user"] = "alice"
    unknown = await env.client.delete("/children/ch-000000000000", params={"mode": "uninstall"})
    assert unknown.status_code == 404
    assert (await env.client.delete(f"/children/{CHILD}")).status_code == 422
    other = await env.client.delete(f"/children/{CHILD}", params={"mode": "wipe"})
    assert other.status_code == 400
    assert env.host.scripts == []
    assert env.plugin.store().secondary(sid) is not None


# TEST-000329-sJpO9KMY: the clock offset.


async def test_TEST_000329_the_offset_is_the_child_s_clock_at_the_round_trip_s_middle(
    env: Env,
) -> None:
    """TEST-000329-sJpO9KMY: a child 5 s ahead, answering in 0.4 s: the
    offset is 5 s, not 5 s less half the round trip; `last_contact_at` is
    when it answered; both null for a child not yet reached."""
    await _add_stream(env)
    await _create(env)
    fake = env.clients[SID]
    fake.offset_ms, fake.info_delay = 5000, 0.4
    env.plugin._probed.clear()
    before = int(time.time() * 1000)
    child = (await env.client.get(f"/children/{CHILD}")).json()
    assert abs(child["clock_offset_ms"] - 5000) < 60, child["clock_offset_ms"]
    assert before + 300 <= child["last_contact_at"] <= int(time.time() * 1000)
    fake.offset_ms, fake.info_delay = -1500, 0.0
    env.plugin._probed.clear()
    child = (await env.client.get(f"/children/{CHILD}")).json()
    assert abs(child["clock_offset_ms"] + 1500) < 60


async def test_TEST_000329_a_child_never_reached_has_no_offset(env: Env) -> None:
    """TEST-000329-sJpO9KMY: unreachable from the start: no offset, no contact."""
    await _add_stream(env)
    await _create(env)
    env.plugin.child_states().remove(CHILD)  # as before its first answer
    env.clients[SID].reachable = False
    env.plugin._probed.clear()
    child = (await env.client.get(f"/children/{CHILD}")).json()
    assert child["state"] == "unreachable"
    assert (child["clock_offset_ms"], child["last_contact_at"]) == (None, None)


# TEST-000330-sJpO9KMY: the child's version.


@pytest.mark.parametrize(
    ("version", "state", "ok"),
    [
        ("0.1.2", "active", True),
        ("0.1.9", "active", True),
        ("0.1.0", "active", True),
        ("0.2.0", "version-mismatch", False),
        ("1.1.2", "version-mismatch", False),
    ],
)
async def test_TEST_000330_another_major_or_minor_version_is_a_mismatch(
    env: Env, version: str, state: str, ok: bool
) -> None:
    """TEST-000330-sJpO9KMY: this Sump is 0.1.x; a patch apart is fine,
    a minor or major apart is `version-mismatch` with `version_ok` false
    and says why; the same again, active again."""
    await _add_stream(env)
    await _create(env)
    fake = env.clients[SID]
    fake.version = version
    env.plugin._probed.clear()
    child = (await env.client.get(f"/children/{CHILD}")).json()
    assert (child["state"], child["version"], child["version_ok"]) == (state, version, ok)
    if not ok:
        assert __version__ in child["error"] and version in child["error"]
        listed = (await env.client.get("/children")).json()["children"][0]
        assert listed["state"] == "version-mismatch"
    fake.version = __version__
    env.plugin._probed.clear()
    child = (await env.client.get(f"/children/{CHILD}")).json()
    assert (child["state"], child["version_ok"], child["error"]) == ("active", True, None)


# TEST-000333-sJpO9KMY: upgrade through the parent.


def _upgradable(env: Env) -> None:
    """The host answers the socket's group and the upgraded Sump's health."""
    env.host.outputs["%g"] = "998\n"
    env.host.outputs["urlopen"] = "True\n"


def _compose_written(env: Env) -> str:
    """The compose file the upgrade wrote, decoded from its script."""
    [script] = [s for s in env.host.scripts if "docker-compose.yml.new" in s]
    encoded = script.split("printf %s ", 1)[1].split(" | base64 -d", 1)[0]
    return base64.b64decode(encoded).decode()


def _recorded(env: Env, sid: str = SID) -> Any:
    """The child's stored entry's recorded step, as `streams.json` keeps it."""
    saved = json.loads((env.data_dir / "streams.json").read_text())
    return saved["secondaries"][sid].get("step")


async def test_TEST_000333_upgrades_in_its_own_place_with_the_parent_s_image(
    env: Env, caplog
) -> None:
    """TEST-000333-sJpO9KMY: only the child's folder and project, the
    parent's image, the same ports, a loopback-only compose file written
    whole, `up -d` (the volume kept: nothing is taken down), health waited
    for; answers the child active and of the parent's version; its
    watermarks kept; one log line with user, host and outcome."""
    caplog.set_level("INFO")
    sid = await _add_stream(env)
    child = (await _create(env, sid)).json()["child"]
    state = env.plugin.child_state(sid)
    state.watermarks["self/web:log"] = "1765900000000-0"
    env.plugin.child_states().save(CHILD)
    _upgradable(env)
    done = await env.client.post(f"/children/{CHILD}/upgrade")
    assert done.status_code == 200, done.text
    answered = done.json()["child"]
    assert (answered["id"], answered["state"]) == (CHILD, "active")
    assert (answered["version"], answered["version_ok"]) == (__version__, True)
    folder, project = child["folder"], child["project"]
    compose = f"sudo -n docker compose -f {folder}/docker-compose.yml -p {project}"
    image = "ghcr.io/cantica/correlate-sump:1.2.3"
    scripts = env.host.scripts
    assert scripts[0].startswith(f"[ -f {folder}/docker-compose.yml ] ||")
    assert scripts[1] == (
        f"sudo -n docker image inspect {image} >/dev/null 2>&1 || sudo -n docker pull {image}"
    )
    assert f"{image} -c %g /var/run/docker.sock" in scripts[2]
    assert scripts[3].endswith(
        f"> {folder}/docker-compose.yml.new && "
        f"mv {folder}/docker-compose.yml.new {folder}/docker-compose.yml"
    )
    assert scripts[4] == f"{compose} up -d"
    assert scripts[5].startswith(f"{compose} exec -T sump python -c")
    assert len(scripts) == 6
    for script in scripts:
        assert not any(w in script for w in (" down", "--rmi", "volume", "rm -rf", "rm -f"))
    written = _compose_written(env)
    assert f"image: {image}" in written
    assert '"127.0.0.1:8776:8765"' in written and '"127.0.0.1:5151:5140"' in written
    assert "sump-data:/var/lib/correlate-sump" in written and '- "998"' in written
    assert env.plugin.child_state(sid).watermarks == {"self/web:log": "1765900000000-0"}
    assert _recorded(env) is None
    lines = [r.getMessage() for r in caplog.records if "upgrade on" in r.getMessage()]
    assert lines == [f"sub-Sump {CHILD}: upgrade on lab by alice: done"]


async def test_TEST_000333_rights_and_a_step_already_running(env: Env) -> None:
    """TEST-000333-sJpO9KMY: 404 for a user not its stream's creator, as for
    an unknown child, nothing run; `upgrading` while it runs, and 409 for any
    other step on that child meanwhile."""
    await _add_stream(env)
    await _create(env)
    _upgradable(env)
    env.caller["user"] = "bob"
    refused = await env.client.post(f"/children/{CHILD}/upgrade")
    assert refused.status_code == 404
    env.caller["user"] = "alice"
    assert (await env.client.post("/children/ch-000000000000/upgrade")).status_code == 404
    assert env.host.scripts == []
    env.host.wait_on = " up -d"
    upgrading = asyncio.create_task(env.client.post(f"/children/{CHILD}/upgrade"))
    await env.host.reached.wait()
    assert (await env.client.get(f"/children/{CHILD}")).json()["state"] == "upgrading"
    listed = {s["id"]: s for s in (await env.client.get("/streams")).json()["streams"]}
    assert listed[SID]["secondary"]["state"] == "upgrading"
    assert _recorded(env) == "upgrading"
    for busy in (
        await env.client.post(f"/children/{CHILD}/upgrade"),
        await env.client.delete(f"/children/{CHILD}", params={"mode": "detach"}),
        await env.client.delete(f"/children/{CHILD}", params={"mode": "uninstall"}),
        await env.client.put(f"/children/{CHILD}/followed", json={"containers": ["web"]}),
    ):
        assert busy.status_code == 409, busy.text
    env.host.gate.set()
    assert (await upgrading).status_code == 200
    assert (await env.client.get(f"/children/{CHILD}")).json()["state"] == "active"


@pytest.mark.parametrize(
    ("fail_on", "left", "step", "remains"),
    [
        ("docker pull", "4f2a9c\n", "get the Sump's image", True),
        (" up -d", "", "recreate the Sump", False),
    ],
)
async def test_TEST_000333_a_failed_upgrade_says_the_step_and_what_remains(
    env: Env, caplog, fail_on: str, left: str, step: str, remains: bool
) -> None:
    """TEST-000333-sJpO9KMY: a failed pull or recreate answers 502 with the
    step and whether the container is still there; nothing after it runs;
    the child is not said active by the step: its error says the upgrade
    failed; the step is no longer recorded; logged as failed."""
    caplog.set_level("INFO")
    await _add_stream(env)
    await _create(env)
    _upgradable(env)
    env.host.fail_on = fail_on
    env.host.send_fails = "no Docker socket"
    env.host.outputs["ps -a -q sump"] = left
    failed = await env.client.post(f"/children/{CHILD}/upgrade")
    assert failed.status_code == 502
    message = f"{fail_on.strip()} went wrong"
    if step == "get the Sump's image":  # the copy tried too (BUG-000121-sJpO9KMY)
        message += "; copying it from this Sump's host: no Docker socket"
    assert failed.json()["detail"] == {
        "step": step,
        "message": message,
        "container_remains": remains,
    }
    assert "ps -a -q sump" in env.host.scripts[-1]
    assert not any("urlopen" in s for s in env.host.scripts)
    child = (await env.client.get(f"/children/{CHILD}")).json()
    assert child["error"].startswith(f"upgrade failed: {step}: ")
    assert _recorded(env) is None
    assert any(
        r.getMessage().startswith(f"sub-Sump {CHILD}: upgrade on lab by alice: failed")
        for r in caplog.records
    )


async def test_TEST_000333_a_child_still_of_another_version_is_a_failure(env: Env) -> None:
    """TEST-000333-sJpO9KMY: recreated, healthy, but answering another minor
    version: 502 "check its version", and the child `version-mismatch`."""
    await _add_stream(env)
    await _create(env)
    _upgradable(env)
    env.clients[SID].version = "0.2.0"
    failed = await env.client.post(f"/children/{CHILD}/upgrade")
    assert failed.status_code == 502
    assert failed.json()["detail"]["step"] == "check its version"
    assert "0.2.0" in failed.json()["detail"]["message"]
    env.plugin._probed.clear()
    child = (await env.client.get(f"/children/{CHILD}")).json()
    assert (child["state"], child["version_ok"]) == ("version-mismatch", False)


async def test_TEST_000333_the_compose_file_is_checked_before_it_is_written(
    env: Env, monkeypatch
) -> None:
    """TEST-000333-sJpO9KMY (br-SUMP-000009): a compose file publishing a
    port beyond loopback is refused (502) and never written."""
    await _add_stream(env)
    await _create(env)
    _upgradable(env)

    def wide(image: str, port: int, group: int, fluent: int) -> str:
        return f'services:\n  sump:\n    image: {image}\n    ports:\n      - "{port}:8765"\n'

    monkeypatch.setattr("sump_plugin_ssh.promote.compose_file", wide)
    failed = await env.client.post(f"/children/{CHILD}/upgrade")
    assert failed.status_code == 502
    assert failed.json()["detail"]["step"] == "check the compose file"
    assert not any("docker-compose.yml.new" in s or " up -d" in s for s in env.host.scripts)


# TEST-000334-sJpO9KMY: detach through the parent.


def _child_folder(env: Env, sid: str = SID) -> Path:
    """A child's data folder as the host's scripts act on it: its users,
    the parent's included, and its parent marker."""
    folder = env.data_dir / "child"
    stored = env.plugin.store().secondary(sid) or {}
    users = UserStore(folder)
    users.set_owner("alice", ensure_identity(env.data_dir / "alice").public_key())
    users.add_key(str(stored["parent_user"]), env.plugin.identity().public_key())
    marker = {"parent_user": stored["parent_user"], "parent_id": env.plugin.parent_id()}
    (folder / "parent.json").write_text(json.dumps(marker))

    def effect(script: str) -> None:
        if " remove-user --user " in script:
            user = script.split("remove-user --user ", 1)[1].split()[0]
            assert users_main(["remove-user", "--user", user], {"SUMP_DATA_DIR": str(folder)}) == 0
        if "rm -f /var/lib/correlate-sump/parent.json" in script:
            (folder / "parent.json").unlink(missing_ok=True)

    env.host.effect = effect
    return folder


async def test_TEST_000334_detaches_and_collects_the_stream_here_again(env: Env, caplog) -> None:
    """TEST-000334-sJpO9KMY: in the child's own container, the parent's user
    removed then its marker; the parent logged out of it first; here, the
    child forgotten, its forward closed, its watermark file deleted, the
    stream without a secondary and collected again; on the child, no parent
    user, no parent, and a sub-Sump of its own allowed; logged."""
    caplog.set_level("INFO")
    sid = await _add_stream(env)
    await env.client.put(f"/streams/{sid}/followed", json={"containers": ["web"]})
    child = (await _create(env, sid)).json()["child"]
    env.plugin.child_states().save(CHILD)
    watermarks = env.data_dir / "children" / f"{CHILD}.json"
    assert watermarks.exists()
    forward = FakeForward()
    env.plugin._secondaries[sid] = (cast(Any, forward), cast(Any, env.clients[sid]))
    folder = _child_folder(env)
    done = await env.client.delete(f"/children/{CHILD}", params={"mode": "detach"})
    assert done.status_code == 204, done.text
    compose = (
        f"sudo -n docker compose -f {child['folder']}/docker-compose.yml -p {child['project']}"
    )
    assert env.host.scripts == [
        remove_user_script(compose, child["parent_user"]),
        f"{compose} exec -T sump rm -f /var/lib/correlate-sump/parent.json",
    ]
    assert env.clients[sid].logouts == 1
    assert env.plugin.store().secondary(sid) is None
    assert forward.closed and not watermarks.exists()
    assert _applied(env)[-1] == (sid, Followed(["web"], []))
    assert (await env.client.get("/children")).json() == {"children": []}
    listed = {s["id"]: s for s in (await env.client.get("/streams")).json()["streams"]}
    assert "secondary" not in listed[sid]
    put = await env.client.put(f"/streams/{sid}/followed", json={"containers": ["web", "db"]})
    assert put.status_code == 200
    assert UserStore(folder).users() == ["alice"]
    assert read_parent(folder) is None
    assert not SumpPluginSSH({"SUMP_DATA_DIR": str(folder)}).is_sub_sump()
    assert any(
        r.getMessage() == f"sub-Sump {CHILD}: detach on lab by alice: done" for r in caplog.records
    )


async def test_TEST_000334_rights(env: Env) -> None:
    """TEST-000334-sJpO9KMY: 404 for a user not its stream's creator, as for
    an unknown child; nothing run, the child kept."""
    await _add_stream(env)
    await _create(env)
    env.caller["user"] = "bob"
    refused = await env.client.delete(f"/children/{CHILD}", params={"mode": "detach"})
    assert refused.status_code == 404
    env.caller["user"] = "alice"
    unknown = await env.client.delete("/children/ch-000000000000", params={"mode": "detach"})
    assert unknown.status_code == 404
    assert env.host.scripts == [] and env.plugin.store().secondary(SID) is not None


@pytest.mark.parametrize(
    ("fail_on", "step"),
    [("remove-user", "remove the parent's user"), ("rm -f", "remove the parent marker")],
)
async def test_TEST_000334_a_failed_detach_keeps_the_child_as_it_was(
    env: Env, fail_on: str, step: str
) -> None:
    """TEST-000334-sJpO9KMY: 502 naming the step; the child kept here as it
    was (its entry, its watermark file, its stream not collected here)."""
    sid = await _add_stream(env)
    await _create(env, sid)
    env.plugin.child_states().save(CHILD)
    stored = env.plugin.store().secondary(sid)
    applied = len(_applied(env))
    env.host.fail_on = fail_on
    env.host.outputs["ps -a -q sump"] = "4f2a9c\n"
    failed = await env.client.delete(f"/children/{CHILD}", params={"mode": "detach"})
    assert failed.status_code == 502
    assert failed.json()["detail"] == {
        "step": step,
        "message": f"{fail_on} went wrong",
        "container_remains": True,
    }
    assert env.plugin.store().secondary(sid) == stored
    assert (env.data_dir / "children" / f"{CHILD}.json").exists()
    assert len(_applied(env)) == applied
    child = (await env.client.get(f"/children/{CHILD}")).json()
    assert child["state"] == "active" and child["error"].startswith(f"detach failed: {step}")


async def test_TEST_000334_a_child_being_detached_is_listed_as_detaching(env: Env) -> None:
    """TEST-000334-sJpO9KMY: `detaching` while it runs."""
    await _add_stream(env)
    await _create(env)
    env.host.wait_on = "remove-user"
    detaching = asyncio.create_task(
        env.client.delete(f"/children/{CHILD}", params={"mode": "detach"})
    )
    await env.host.reached.wait()
    assert (await env.client.get(f"/children/{CHILD}")).json()["state"] == "detaching"
    env.host.gate.set()
    assert (await detaching).status_code == 204


# TEST-000336-sJpO9KMY: the child's followed set through the parent.


async def test_TEST_000336_the_creator_sets_what_the_child_follows(env: Env) -> None:
    """TEST-000336-sJpO9KMY: bob added the stream and made its child: bob
    gets the child's set back, sent to its `self` as the parent; the
    parent's stream shows it; carol and alice (owner) find no such child
    (404) and nothing is sent."""
    env.caller["user"] = "bob"
    sid = await _add_stream(env)
    await _create(env, sid)
    fake = env.clients[sid]
    env.caller["user"] = "bob"
    done = await env.client.put(
        f"/children/{CHILD}/followed", json={"containers": ["web", "db"], "services": []}
    )
    assert done.status_code == 200, done.text
    assert done.json() == {"containers": ["db", "web"], "services": []}
    assert fake.sent[-1] == (
        "PUT",
        "/streams/self/followed",
        {"containers": ["db", "web"], "services": []},
    )
    listed = {s["id"]: s for s in (await env.client.get("/streams")).json()["streams"]}
    assert listed[sid]["followed"] == {"containers": ["db", "web"], "services": []}
    again = await env.client.put(f"/children/{CHILD}/followed", json={"services": ["api"]})
    assert again.json() == {"containers": [], "services": ["api"]}
    sent = len(fake.sent)
    for other in ("carol", "alice"):
        env.caller["user"] = other
        refused = await env.client.put(f"/children/{CHILD}/followed", json={"containers": []})
        assert refused.status_code == 404
    assert len(fake.sent) == sent


async def test_TEST_000336_names_are_checked_before_anything_is_sent(env: Env) -> None:
    """TEST-000336-sJpO9KMY: a name Docker does not allow: 422, as the stream
    route answers, and nothing sent; unknown child 404."""
    await _add_stream(env)
    await _create(env)
    for bad in ({"containers": ["-bad"]}, {"services": ["a b"]}, {"containers": "web"}):
        answer = await env.client.put(f"/children/{CHILD}/followed", json=bad)
        assert answer.status_code == 422, bad
    assert env.clients[SID].sent == []
    unknown = await env.client.put("/children/ch-000000000000/followed", json={})
    assert unknown.status_code == 404


async def test_TEST_000336_an_unreachable_or_refusing_child_is_a_502(env: Env) -> None:
    """TEST-000336-sJpO9KMY: the child cannot be reached, or refuses: 502
    saying why; the parent's followed set unchanged."""
    await _add_stream(env)
    await _create(env)
    fake = env.clients[SID]
    fake.reachable = False
    down = await env.client.put(f"/children/{CHILD}/followed", json={"containers": ["web"]})
    assert down.status_code == 502 and "unreachable" in down.json()["detail"]
    fake.reachable, fake.followed_status = True, 403
    refused = await env.client.put(f"/children/{CHILD}/followed", json={"containers": ["web"]})
    assert refused.status_code == 502 and "403" in refused.json()["detail"]
    assert env.plugin.store().followed(SID) == Followed()


# TEST-000337-sJpO9KMY: a step interrupted, finished at the parent's start.


def _record_step(env: Env, step: str, sid: str = SID) -> None:
    """Record `step` in the child's stored entry, as a stop in its middle leaves it."""
    stored = env.plugin.store().secondary(sid)
    assert stored is not None
    env.plugin.store().set_secondary(sid, {**stored, "step": step, "step_by": "alice"})


async def test_TEST_000337_a_recorded_upgrade_is_shown_then_run_again(env: Env) -> None:
    """TEST-000337-sJpO9KMY: at start, a recorded `upgrading` shows as such,
    is not replicated, and refuses another step (409); `finish_steps` runs
    it again: then active, no longer recorded."""
    await _add_stream(env)
    await _create(env)
    _record_step(env, "upgrading")
    env.plugin._probed.clear()
    assert (await env.client.get(f"/children/{CHILD}")).json()["state"] == "upgrading"
    assert env.plugin.replicators(cast(Any, type("A", (), {"redis": None, "ingest": None}))) == []
    busy = await env.client.delete(f"/children/{CHILD}", params={"mode": "uninstall"})
    assert busy.status_code == 409 and "upgrading step is to be finished" in busy.json()["detail"]
    _upgradable(env)
    await env.plugin.finish_steps()
    assert any(" up -d" in s for s in env.host.scripts)
    assert _recorded(env) is None
    child = (await env.client.get(f"/children/{CHILD}")).json()
    assert (child["state"], child["error"]) == ("active", None)


@pytest.mark.parametrize("step", ["uninstalling", "detaching"])
async def test_TEST_000337_a_step_whose_work_was_done_succeeds(env: Env, step: str) -> None:
    """TEST-000337-sJpO9KMY: the host already done (no compose file, no
    parent user, no marker: every script finds nothing to do), the step run
    again succeeds and the child is forgotten, its stream collected here."""
    sid = await _add_stream(env)
    await _create(env, sid)
    folder = _child_folder(env)
    if step == "detaching":
        users_main(
            ["remove-user", "--user", f"parent-{env.plugin.parent_id()}"],
            {"SUMP_DATA_DIR": str(folder)},
        )
        (folder / "parent.json").unlink()
    _record_step(env, step)
    await env.plugin.finish_steps()
    assert env.plugin.store().secondary(sid) is None
    assert (await env.client.get("/children")).json() == {"children": []}
    assert _applied(env)[-1][0] == sid


async def test_TEST_000337_a_step_that_fails_again_is_reported(env: Env) -> None:
    """TEST-000337-sJpO9KMY: the recorded uninstall fails again: no longer
    recorded, the child kept, its state as checked and why in its error."""
    await _add_stream(env)
    await _create(env)
    _record_step(env, "uninstalling")
    env.host.fail_on = "rm -rf"
    await env.plugin.finish_steps()
    assert _recorded(env) is None and env.plugin.store().secondary(SID) is not None
    child = (await env.client.get(f"/children/{CHILD}")).json()
    assert child["state"] == "active"
    assert child["error"] == "uninstall failed: remove its folder: rm -rf went wrong"


async def test_TEST_000337_a_step_that_cannot_start_is_reported(env: Env, monkeypatch) -> None:
    """TEST-000337-sJpO9KMY: an upgrade recorded, this Sump's image unknown
    now: reported in the child's error, not left `upgrading` for ever."""
    await _add_stream(env)
    await _create(env)
    _record_step(env, "upgrading")
    monkeypatch.delenv("SUMP_IMAGE")
    env.plugin.self_source = None
    await env.plugin.finish_steps()
    assert _recorded(env) is None
    child = (await env.client.get(f"/children/{CHILD}")).json()
    assert child["state"] == "active" and "cannot tell its own image" in child["error"]


async def test_TEST_000337_a_stop_in_the_middle_leaves_the_step_recorded(env: Env) -> None:
    """TEST-000337-sJpO9KMY: the parent stopped (its task cancelled) during
    an upgrade: the step stays in `streams.json`; a parent started on the
    same data folder shows it, runs it again, and finishes it."""
    await _add_stream(env)
    await _create(env)
    _upgradable(env)
    env.host.wait_on = " up -d"
    running = asyncio.create_task(env.plugin.upgrade_child(SID, "alice"))
    await env.host.reached.wait()
    running.cancel()
    with pytest.raises(asyncio.CancelledError):
        await running
    assert _recorded(env) == "upgrading" and SID not in env.plugin._busy
    env.host.wait_on = ""
    again = SumpPluginSSH({"SUMP_DATA_DIR": str(env.data_dir)})
    again.self_source = env.plugin.self_source
    again.transport_for = env.plugin.transport_for
    again.secondary_client = env.plugin.secondary_client
    again.sump_owner = env.plugin.sump_owner
    shown = await again.child(SID)
    assert shown is not None and shown["state"] == "upgrading"
    await again.finish_steps()
    assert _recorded(env) is None
    shown = await again.child(SID)
    assert shown is not None and (shown["state"], shown["error"]) == ("active", None)


async def test_TEST_000337_never_two_steps_at_once_for_one_child(env: Env) -> None:
    """TEST-000337-sJpO9KMY: an upgrade and a detach asked together: one
    runs, the other is refused 409; another child is not held."""
    await _add_stream(env)
    await _create(env)
    _upgradable(env)
    env.host.wait_on = " up -d"
    first = asyncio.create_task(env.client.post(f"/children/{CHILD}/upgrade"))
    await env.host.reached.wait()
    second = await env.client.delete(f"/children/{CHILD}", params={"mode": "detach"})
    assert second.status_code == 409
    with pytest.raises(PromoteError, match="busy"):
        await env.plugin.upgrade_child(SID, "alice")
    env.host.gate.set()
    assert (await first).status_code == 200
    assert not any("remove-user" in s for s in env.host.scripts)
