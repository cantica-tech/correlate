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

- TEST-000329-sJpO9KMY (FR-000329): the child's clock offset, measured
  against the middle of the round trip, and its last contact, in the Child.
- TEST-000330-sJpO9KMY (FR-000330, br-FED-000010): a child of another major
  or minor version is `version-mismatch`, `version_ok` false; a patch
  difference is fine.

The host is a fake shell; the child's client a fake, as in `test_routes.py`.
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import time
from collections.abc import Sequence
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, cast

import fakeredis.aioredis
import httpx
import pytest
from fastapi import FastAPI
from sump_plugin_ssh.collect import Collection
from sump_plugin_ssh.datasource import DockerHostDataSource
from sump_plugin_ssh.plugin import SumpPluginSSH
from sump_plugin_ssh.promote import PromoteError
from sump_plugin_ssh.streams import Followed

from correlate_sump import __version__
from correlate_sump.app import create_app
from correlate_sump.plugins import PluginManager
from correlate_sump.stream_routes import add_stream_routes
from correlate_sump.transport import ExecResult, Transport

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

    async def docker_prefix(self) -> list[str]:
        return ["sudo", "-n", "docker"]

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
    #: `/federation/info`'s status (404 on a child from before it).
    info_status: int = 200
    version: str = "0.1.2"
    delay: float = 0.0
    #: The child's clock ahead of this Sump's, in ms (FR-000329).
    offset_ms: int = 0
    #: How long `/federation/info` takes to answer, in s.
    info_delay: float = 0.0

    async def check(self) -> dict[str, Any]:
        await asyncio.sleep(self.delay)
        if not self.reachable:
            return {"reachable": False, "error": self.error}
        return {"reachable": True, "error": None}

    async def request(self, method: str, path: str, **_kw: Any) -> httpx.Response:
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
        "version": "0.1.2",
        "version_ok": True,
        "clock_offset_ms": child["clock_offset_ms"],
        "last_contact_at": child["last_contact_at"],
        "replicated_until": {},
        "gaps": [],
        "dropped": 0,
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
    """TEST-000321-sJpO9KMY: 403 for a user not the owner, 404 for a stream
    unknown, 409 for one not over SSH, one with a child, a host with one,
    502 with the step when provisioning fails."""
    sid = await _add_stream(env)
    env.caller["user"] = "bob"
    refused = await _create(env, sid)
    assert refused.status_code == 403
    assert refused.json()["detail"] == "only the Sump's owner can create a sub-Sump"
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
    """TEST-000321-sJpO9KMY (br-STREAM-000007): bob's private stream's child
    is hidden from carol (404, as unknown), seen by bob and the owner."""
    env.caller["user"] = "bob"
    sid = await _add_stream(env, private=True)
    env.caller["user"] = "alice"
    assert (await _create(env, sid)).status_code == 200
    env.caller["user"] = "carol"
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
        "version": "0.1.2",
        "version_ok": True,
        "clock_offset_ms": child["clock_offset_ms"],
        "last_contact_at": child["last_contact_at"],
        "replicated_until": {},
        "gaps": [],
        "dropped": 0,
    }
    via = {s["id"]: s for s in (await env.client.get("/streams")).json()["streams"]}[sid]
    assert (via["secondary"]["id"], via["secondary"]["host"]) == (CHILD, "lab")
    assert via["secondary"]["promoted_at"] == 1765900000000


# TEST-000322-sJpO9KMY: uninstall through the parent.


async def test_TEST_000322_uninstalls_and_collects_the_stream_again(env: Env) -> None:
    """TEST-000322-sJpO9KMY: `down -v --rmi local` in the child's own folder
    and project, then its folder removed; forgotten, its forward closed,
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
    compose = f"sudo -n docker compose -f {folder}/docker-compose.yml -p {project}"
    assert env.host.scripts == [f"{compose} down -v --rmi local", f"rm -rf {folder}"]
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
        "sudo -n docker compose -f ~/.correlate-sump-secondary/docker-compose.yml "
        "-p correlate-sump-secondary down -v --rmi local",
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
    """TEST-000322-sJpO9KMY: the owner only; 404 unknown; detach comes later
    (501); a mode missing (422) or unknown (400); nothing runs."""
    sid = await _add_stream(env)
    await _create(env, sid)
    env.caller["user"] = "bob"
    refused = await env.client.delete(f"/children/{CHILD}", params={"mode": "uninstall"})
    assert refused.status_code == 403
    env.caller["user"] = "alice"
    unknown = await env.client.delete("/children/ch-000000000000", params={"mode": "uninstall"})
    assert unknown.status_code == 404
    detach = await env.client.delete(f"/children/{CHILD}", params={"mode": "detach"})
    assert detach.status_code == 501
    assert detach.json()["detail"] == "detaching a sub-Sump comes in a later phase"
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
    """TEST-000330-sJpO9KMY: this Sump is 0.1.2; a patch apart is fine,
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
        assert "0.1.2" in child["error"] and version in child["error"]
        listed = (await env.client.get("/children")).json()["children"][0]
        assert listed["state"] == "version-mismatch"
    fake.version = __version__
    env.plugin._probed.clear()
    child = (await env.client.get(f"/children/{CHILD}")).json()
    assert (child["state"], child["version_ok"], child["error"]) == ("active", True, None)
