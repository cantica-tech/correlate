"""Creating a sub-Sump (a "secondary", br-FED-000001-sJpO9KMY,
REQ-000052-sJpO9KMY step 1, FR-000319): a Sump provisioned on a stream's
host through the parent's SSH access, as the app provisions one
(`app/main/src/provision/remote.ts`), but from the parent.

Each parent has its own place on a host (FR-000319, br-FED-000008): the
folder `~/.correlate-sump-child-<parent id>`, the compose project
`correlate-sump-child-<parent id>` and the user `parent-<parent id>` there,
where the parent id is 12 hex characters of the parent's key fingerprint
(`parent_id`). So two parents' children never share a folder or project,
and a parent's child is refused where one of its own already is.

On the host: Docker checked; the place checked free; the parent's own image
pulled; free loopback ports found (`find_ports`: the Sump's from 8775 up,
its log input's from 5150 up); the compose file checked as the app checks
its own (`check_compose_loopback`) and written; the Sump started and waited
for; the person who creates it made its owner, the parent added as a user,
and the parent marker (`parent.json`, br-FED-000006, FR-000320) written
into its data folder before any restart. Any failure takes down what was
started, in that child's own folder and project only, and removes that
folder, so nothing is left running and the parent keeps collecting the
stream. `uninstall_child` takes a child down the same way (FR-000322).

Phase 3 (lifecycle, br-FED-000008, br-FED-000009): `upgrade_child` brings a
child to the parent's image in its own folder and project, its data volume
kept (FR-000333); `detach_child` removes the parent's user and marker from
it, leaving it running on its own (FR-000334). Each step, uninstall
included, is safe to run again: one that finds its work already done
succeeds, so a parent that stopped in the middle finishes it at its next
start (FR-000337). Their failures are `LifecycleError`s, which say whether
the child's container is still on the host.

Commands go through the transport as argument lists or one `sh -c` script
built from constants and checked values; keys and files travel as base64,
which holds no character a shell reads.
"""

from __future__ import annotations

import asyncio
import base64
import hashlib
import json
import re
import shlex
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from typing import Any, Protocol

#: Where a secondary made before per-parent places went, and its project
#: (read for secondaries stored without a folder or project).
SECONDARY_DIR = "~/.correlate-sump-secondary"
SECONDARY_PROJECT = "correlate-sump-secondary"
#: A child's folder and compose project, each followed by its parent's id.
CHILD_DIR_PREFIX = "~/.correlate-sump-child-"
CHILD_PROJECT_PREFIX = "correlate-sump-child-"
#: The first loopback port tried on the host: the Sump's and its log input's.
SECONDARY_PORT = 8775
SECONDARY_FLUENT_PORT = 5150
#: How many ports upwards are tried before giving up.
PORT_TRIES = 200
DOCKER_SOCKET = "/var/run/docker.sock"
#: The Sump's data folder in its container.
DATA_DIR = "/var/lib/correlate-sump"
#: The parent marker, beside `streams.json` in the child's data folder.
PARENT_MARKER = "parent.json"
#: A user name on a Sump, as `correlate_sump.users.USER_NAME` accepts.
_USER = re.compile(r"^[a-z0-9._-]{1,64}$")
#: An image reference: no shell character.
_IMAGE = re.compile(r"^[A-Za-z0-9._/:@-]{1,255}$")
#: A child's folder: under the home folder, no shell character.
_FOLDER = re.compile(r"^~/\.correlate-sump-[a-z0-9-]{1,64}$")
#: A compose project name: no shell character.
_PROJECT = re.compile(r"^[a-z0-9][a-z0-9_-]{0,63}$")


def parent_id(public_key: str) -> str:
    """The parent's id: the first 12 lowercase hex characters of the SHA-256
    of its public key's blob (the base64 field of its OpenSSH line), so the
    same key always names the same place on a host (FR-000319, br-FED-000008)."""
    fields = public_key.split()
    if len(fields) < 2:
        raise ValueError("not an OpenSSH public key line")
    blob = base64.b64decode(fields[1])
    return hashlib.sha256(blob).hexdigest()[:12]


@dataclass(frozen=True)
class ChildPlace:
    """Where a parent's child lives on a host, and who the parent is there."""

    folder: str
    project: str
    parent_user: str


def child_place(pid: str) -> ChildPlace:
    """The folder, compose project and parent user of parent `pid`'s child (FR-000319)."""
    return ChildPlace(f"{CHILD_DIR_PREFIX}{pid}", f"{CHILD_PROJECT_PREFIX}{pid}", f"parent-{pid}")


class PromoteError(Exception):
    """A promotion that failed: the step, and why."""

    def __init__(self, step: str, message: str) -> None:
        super().__init__(f"{step}: {message}")
        self.step = step
        self.message = message


class ShellLike(Protocol):
    """The part of the SSH transport a promotion uses."""

    async def run(self, args: list[str]) -> Any: ...

    async def docker_prefix(self) -> list[str]: ...


@dataclass
class Secondary:
    """A secondary Sump (a sub-Sump), as its parent keeps it in
    `streams.json` (FR-000321): `promoted_at` is the cut, kept under its old
    name too, since secondaries stored before per-parent places have only it."""

    host: str
    ssh_port: int
    ssh_user: str
    sump_port: int
    owner: str
    parent_user: str
    promoted_at: int
    id: str = ""
    folder: str = SECONDARY_DIR
    project: str = SECONDARY_PROJECT
    fluent_port: int = SECONDARY_FLUENT_PORT
    cut: int = 0
    created_at: int = 0


def compose_file(image: str, port: int, socket_group: int, fluent_port: int) -> str:
    """The secondary's compose file: every port on the host's loopback only."""
    return "\n".join(
        [
            "# Written by a parent Sump (REQ-000052-sJpO9KMY); every port is loopback only.",
            "services:",
            "  sump:",
            f"    image: {image}",
            "    restart: unless-stopped",
            "    ports:",
            f'      - "127.0.0.1:{port}:8765"',
            f'      - "127.0.0.1:{fluent_port}:5140"',
            "    environment:",
            f"      SUMP_DATA_DIR: {DATA_DIR}",
            "    group_add:",
            f'      - "{socket_group}"',
            "    volumes:",
            f"      - sump-data:{DATA_DIR}",
            f"      - {DOCKER_SOCKET}:{DOCKER_SOCKET}",
            "volumes:",
            "  sump-data:",
            "",
        ]
    )


#: A list item of a compose file, unquoted (as the app's check reads one).
_ITEM = re.compile(r"""^\s*-\s*["']?([^"'\s]+)["']?\s*$""")
#: A port mapping: `[ip:]host:container[/proto]`.
_MAPPING = re.compile(r"^[\d.:\[\]a-fA-F]+:\d+(?:/\w+)?$")
_LOOPBACK = re.compile(r"^127\.0\.0\.1:\d+:\d+(?:/\w+)?$")
_HOST_NETWORK = re.compile(r"""^\s*network_mode:\s*["']?host""", re.MULTILINE)


def check_compose_loopback(text: str) -> None:
    """Refuse a compose file that publishes a port on anything but 127.0.0.1,
    or uses host networking, before it is written anywhere: the same rule as
    the app's `checkComposeLoopback` (`app/main/src/provision/local.ts`,
    br-SUMP-000009-sJpO9KMY, FR-000319)."""
    if _HOST_NETWORK.search(text):
        raise PromoteError("check the compose file", "it uses host networking")
    for line in text.split("\n"):
        found = _ITEM.match(line)
        port = found.group(1) if found else None
        if not port or not _MAPPING.match(port):
            continue
        if not _LOOPBACK.match(port):
            raise PromoteError(
                "check the compose file", f"port {port} is not bound to 127.0.0.1 only"
            )


#: Lists what holds TCP ports on the host, in three parts split by `---`:
#: the kernel's listening sockets (`/proc/net/tcp*`, any Linux, no tool
#: needed), `ss` or `netstat`'s listening sockets (where there is no
#: `/proc`), and the ports Docker publishes (which, without Docker's
#: userland proxy, no socket shows). Its status is `docker ps`'s.
_PORTS_SCRIPT = (
    "cat /proc/net/tcp /proc/net/tcp6 2>/dev/null; echo ---; "
    "(ss -Hltn 2>/dev/null || netstat -ltn 2>/dev/null || netstat -an 2>/dev/null); echo ---; "
    "{docker} ps --format '{{{{.Ports}}}}'"
)
_LOCAL_PORT = re.compile(r"[:.](\d+)$")
_PUBLISHED = re.compile(r":(\d+)(?:-(\d+))?->")


def used_ports(listing: str) -> set[int]:
    """The TCP ports taken on a host, from `_PORTS_SCRIPT`'s output."""
    parts: list[list[str]] = [[], [], []]
    part = 0
    for line in listing.splitlines():
        if line.strip() == "---":
            part = min(part + 1, 2)
        else:
            parts[part].append(line)
    kernel, sockets, docker = parts
    used: set[int] = set()
    for line in kernel:
        fields = line.split()
        # `sl local_address rem_address st ...`; st 0A is LISTEN.
        if len(fields) > 3 and fields[3] == "0A" and ":" in fields[1]:
            used.add(int(fields[1].rsplit(":", 1)[1], 16))
    for line in sockets:
        fields = line.split()
        # `ss -Hltn` and `netstat`: the local address is the fourth field.
        if "LISTEN" in line and len(fields) > 3:
            found = _LOCAL_PORT.search(fields[3])
            if found:
                used.add(int(found.group(1)))
    for first, last in _PUBLISHED.findall("\n".join(docker)):
        used.update(range(int(first), int(last or first) + 1))
    return used


def free_ports(used: set[int]) -> tuple[int, int]:
    """The first free Sump port from 8775 and log-input port from 5150 (FR-000319)."""

    def first(start: int, taken: set[int]) -> int:
        for port in range(start, start + PORT_TRIES):
            if port not in taken:
                return port
        raise PromoteError(
            "find free ports", f"no free port from {start} to {start + PORT_TRIES - 1}"
        )

    sump = first(SECONDARY_PORT, used)
    return sump, first(SECONDARY_FLUENT_PORT, used | {sump})


def _b64(text: str) -> str:
    return base64.b64encode(text.encode()).decode()


#: What the sub-Sump's install says when the host has no Docker Compose v2
#: (br-SUMP-000012-sJpO9KMY), in place of Docker's own "unknown shorthand flag".
COMPOSE_MISSING = (
    "Docker Compose v2 is not installed on the host: `docker compose version` fails. "
    "Install the Compose plugin (the docker-compose-v2 or docker-compose-plugin package), "
    "then try again."
)


#: Sends the parent's image to a sub-Sump's host when that host cannot pull
#: it (BUG-000121-sJpO9KMY): `docker save` here into `docker load` there; its
#: result, as `ShellLike.run`'s.
SendImage = Callable[[str], Awaitable[Any]]

#: The step that gets the Sump's image on the sub-Sump's host.
GET_IMAGE = "get the Sump's image"


async def get_image(
    shell: ShellLike, docker: str, image: str, send_image: SendImage | None
) -> None:
    """Get `image` on `shell`'s host: there already, or pulled; else, with
    `send_image`, copied from the parent's host (an image loaded there from a
    file is in no registry, BUG-000121-sJpO9KMY) and checked there.
    `PromoteError(GET_IMAGE)` when none of that works."""
    img = shlex.quote(image)
    got = await shell.run(
        ["sh", "-c", f"{docker} image inspect {img} >/dev/null 2>&1 || {docker} pull {img}"]
    )
    if got.returncode == 0:
        return
    pulled = (got.stderr or got.stdout).strip()[:300] or "failed"
    if send_image is None:
        raise PromoteError(GET_IMAGE, pulled)
    sent = await send_image(image)
    if sent.returncode != 0:
        why = (sent.stderr or sent.stdout).strip()[:300] or "failed"
        raise PromoteError(GET_IMAGE, f"{pulled}; copying it from this Sump's host: {why}")
    await _must(shell, GET_IMAGE, f"{docker} image inspect {img} >/dev/null")


async def _must(shell: ShellLike, step: str, script: str) -> str:
    """Run `script` on the host; its output, or `PromoteError(step)` when it fails."""
    result = await shell.run(["sh", "-c", script])
    if result.returncode != 0:
        raise PromoteError(step, (result.stderr or result.stdout).strip()[:500] or "failed")
    return str(result.stdout)


def _checked_place(folder: str, project: str) -> None:
    if not _FOLDER.match(folder):
        raise PromoteError("check", f"{folder!r} is not a sub-Sump's folder")
    if not _PROJECT.match(project):
        raise PromoteError("check", f"{project!r} is not a compose project")


#: Run in the Sump's container: whether its Redis answers its own `/health`.
_HEALTH_PROBE = (
    "import json,urllib.request;"
    "print(json.load(urllib.request.urlopen('http://127.0.0.1:8765/health'))['redis'])"
)


async def wait_healthy(
    shell: ShellLike,
    compose: str,
    *,
    health_timeout: float = 60.0,
    poll: float = 2.0,
    sleep: Callable[[float], Awaitable[None]] = asyncio.sleep,
) -> None:
    """Wait until the Sump of `compose` (a checked compose command) answers
    its own `/health` with Redis up, asked in its container; `PromoteError`
    step "wait for the Sump" after `health_timeout` seconds."""
    waited = 0.0
    while True:
        result = await shell.run(
            ["sh", "-c", f"{compose} exec -T sump python -c {shlex.quote(_HEALTH_PROBE)}"]
        )
        if result.returncode == 0 and str(result.stdout).strip() == "True":
            return
        if waited >= health_timeout:
            raise PromoteError("wait for the Sump", "no healthy answer on the host")
        await sleep(poll)
        waited += poll


async def find_ports(shell: ShellLike, docker: str) -> tuple[int, int]:
    """Free loopback ports on the host for the Sump and its log input: the
    first not listened on nor published by Docker, from 8775 and 5150 up
    (FR-000319). Read from the host's socket lists rather than by binding,
    so the host needs no Python and nothing is started to look."""
    listing = await _must(shell, "find free ports", _PORTS_SCRIPT.format(docker=docker))
    return free_ports(used_ports(listing))


async def provision_secondary(
    shell: ShellLike,
    *,
    image: str,
    owner: str,
    owner_key: str,
    parent_user: str,
    parent_key: str,
    folder: str = SECONDARY_DIR,
    project: str = SECONDARY_PROJECT,
    parent: dict[str, Any] | None = None,
    port: int | None = None,
    fluent_port: int | None = None,
    health_timeout: float = 60.0,
    poll: float = 2.0,
    sleep: Callable[[float], Awaitable[None]] = asyncio.sleep,
    followed: dict[str, list[str]] | None = None,
    send_image: SendImage | None = None,
) -> tuple[int, int]:
    """Provision the secondary on `shell`'s host in `folder` and compose
    `project`, or leave nothing behind; answers its Sump and log-input ports.

    Refused (step "check") when `folder` or `project` is already on the host
    (br-FED-000008). Ports not given are the first free ones (`find_ports`).
    `parent` (`parent_user`, `parent_id`, `parent_version`) is written as the
    child's `parent.json` before any restart (br-FED-000006, FR-000320).
    `followed` (`containers`, `services`) is what the stream followed here:
    the secondary follows it on its own host ("self") from its first start
    after provisioning (br-FED-000003). `send_image` copies the image there
    when the host cannot pull it (`get_image`)."""
    for name, value in (("owner", owner), ("parent", parent_user)):
        if not _USER.match(value) or value in {".", ".."}:
            raise PromoteError("check", f"{name} {value!r} is not a user name")
    if not _IMAGE.match(image):
        raise PromoteError("check", f"{image!r} is not an image")
    _checked_place(folder, project)
    docker = " ".join(shlex.quote(a) for a in await shell.docker_prefix())
    compose = f"{docker} compose -f {folder}/docker-compose.yml -p {project}"
    img = shlex.quote(image)

    async def must(step: str, script: str) -> str:
        return await _must(shell, step, script)

    started = False
    try:
        await must(
            "check Docker on the host", f"{docker} version --format '{{{{.Server.Version}}}}'"
        )
        # Before anything is made there (br-SUMP-000012-sJpO9KMY).
        has_compose = await shell.run(["sh", "-c", f"{docker} compose version"])
        if has_compose.returncode != 0:
            raise PromoteError("check Docker Compose on the host", COMPOSE_MISSING)
        taken = await must(
            "check the host",
            f'if [ -e {folder} ] || [ -n "$({docker} ps -aq --filter '
            f'label=com.docker.compose.project={project})" ]; then echo taken; fi',
        )
        if taken.strip():
            raise PromoteError("check", f"this Sump already has a sub-Sump there ({folder})")
        await get_image(shell, docker, image, send_image)
        group_out = await must(
            "find the Docker socket's group",
            f"{docker} run --rm --entrypoint stat -v {DOCKER_SOCKET}:{DOCKER_SOCKET} "
            f"{img} -c %g {DOCKER_SOCKET}",
        )
        group = group_out.strip()
        if not group.isdigit():
            raise PromoteError(
                "find the Docker socket's group", f"expected a group ID, got {group[:80]!r}"
            )
        if port is None or fluent_port is None:
            port, fluent_port = await find_ports(shell, docker)
        text = compose_file(image, port, int(group), fluent_port)
        check_compose_loopback(text)
        started = True
        await must(
            "write the compose file",
            f"mkdir -p {folder} && printf %s {_b64(text)} | base64 -d "
            f"> {folder}/docker-compose.yml",
        )
        await must("start the Sump", f"{compose} up -d")

        def write_data(name: str, content: str) -> str:
            # Written by the Sump's own user, in its data folder.
            return f"{compose} exec -T sump sh -c " + shlex.quote(
                f"printf %s {_b64(content)} | base64 -d > {DATA_DIR}/{name}"
            )

        async def healthy() -> None:
            await wait_healthy(
                shell, compose, health_timeout=health_timeout, poll=poll, sleep=sleep
            )

        await healthy()
        users = f"{compose} exec -T sump python -m correlate_sump.users"
        await must(
            "make you its owner",
            f"printf %s {_b64(owner_key)} | base64 -d | {users} set-owner --user {owner}",
        )
        await must(
            "add the parent as a user",
            f"printf %s {_b64(parent_key)} | base64 -d | {users} add-key --user {parent_user}",
        )
        if parent is not None:
            await must("mark it as a sub-Sump", write_data(PARENT_MARKER, json.dumps(parent)))
        if followed and (followed.get("containers") or followed.get("services")):
            streams = json.dumps(
                {
                    "streams": [],
                    "followed": {
                        "self": {
                            "containers": list(followed.get("containers", [])),
                            "services": list(followed.get("services", [])),
                        }
                    },
                }
            )
            # Read at its next start.
            await must("give it what the stream followed", write_data("streams.json", streams))
            await must("restart the Sump", f"{compose} restart sump")
            await healthy()
    except Exception:
        if started:
            # Only this child's own folder and project (br-FED-000008).
            await shell.run(["sh", "-c", f"{compose} down -v --rmi local; rm -rf {folder}"])
        raise
    return port, fluent_port


class LifecycleError(Exception):
    """A step on a child that failed (an uninstall, upgrade or detach,
    FR-000322, FR-000333, FR-000334): the step, why, and whether the
    child's container is still on the host."""

    def __init__(self, step: str, message: str, container_remains: bool) -> None:
        super().__init__(f"{step}: {message}")
        self.step = step
        self.message = message
        self.container_remains = container_remains


class UninstallError(LifecycleError):
    """An uninstall that failed (FR-000322)."""


async def _compose(shell: ShellLike, folder: str, project: str) -> tuple[str, str]:
    """The host's Docker command, and the compose command of a child's own
    folder and project, both checked (br-FED-000008)."""
    _checked_place(folder, project)
    docker = " ".join(shlex.quote(a) for a in await shell.docker_prefix())
    return docker, f"{docker} compose -f {folder}/docker-compose.yml -p {project}"


async def _container_remains(shell: ShellLike, compose: str) -> bool:
    """Whether the child's container is still on the host (`compose ps -a
    -q sump`); assumed there when that cannot be asked."""
    left = await shell.run(["sh", "-c", f"{compose} ps -a -q sump"])
    return left.returncode != 0 or bool(str(left.stdout).strip())


def take_down_script(docker: str, compose: str, folder: str, project: str) -> str:
    """The script taking a child down with its data volume and its image
    (br-SUMP-000004, BUG-000119-sJpO9KMY): the images its containers run are
    noted first, then each is removed unless another container on the host
    still runs it (another Sump's, br-FED-000008). Without its compose file,
    what is left of its project is taken down by name; nothing left is no
    failure."""
    return (
        f"imgs=$({docker} ps -a --filter label=com.docker.compose.project={project} "
        f"--format '{{{{.Image}}}}' | sort -u); "
        f"if [ -f {folder}/docker-compose.yml ]; then {compose} down -v; "
        f'elif [ -n "$imgs" ]; then {docker} compose -p {project} down -v; fi || exit; '
        f"for i in $imgs; do "
        f'[ -n "$({docker} ps -aq --filter ancestor=$i)" ] || '
        f"{docker} image rm $i >/dev/null 2>&1 || true; done"
    )


async def uninstall_child(shell: ShellLike, *, folder: str, project: str) -> None:
    """Take a child down in its own folder and compose project, its data
    volume and its image with it (`take_down_script`), then remove the
    folder (FR-000322, br-FED-000008, br-SUMP-000004). Safe to run again
    (FR-000337). Raises `UninstallError`, saying whether the child's
    container is still there."""
    docker, compose = await _compose(shell, folder, project)
    try:
        await _must(
            shell, "take the sub-Sump down", take_down_script(docker, compose, folder, project)
        )
        await _must(shell, "remove its folder", f"rm -rf {folder}")
    except PromoteError as exc:
        remains = await _container_remains(shell, compose)
        raise UninstallError(exc.step, exc.message, remains) from exc


async def upgrade_child(
    shell: ShellLike,
    *,
    image: str,
    folder: str,
    project: str,
    port: int,
    fluent_port: int,
    health_timeout: float = 60.0,
    poll: float = 2.0,
    sleep: Callable[[float], Awaitable[None]] = asyncio.sleep,
    send_image: SendImage | None = None,
) -> None:
    """Bring a child to the parent's `image` (FR-000333, br-FED-000010,
    Decision 8): in its own folder and compose project only
    (br-FED-000008), the image got on the host (`get_image`: there
    already, pulled, or copied with `send_image`), the compose file written
    again with it (same ports, checked loopback-only before it is written,
    br-SUMP-000009), and the container
    recreated by `up -d`, its data volume kept (nothing here removes a
    volume); then waited for until healthy. Run again, it writes the same
    file and `up -d` finds nothing to change (FR-000337). Raises
    `LifecycleError` with the step, saying whether the child's container is
    still there."""
    if not _IMAGE.match(image):
        raise LifecycleError("check", f"{image!r} is not an image", True)
    for name, value in (("port", port), ("log input port", fluent_port)):
        if not 0 < int(value) < 65536:
            raise LifecycleError("check", f"{name} {value!r} is not a port", True)
    docker, compose = await _compose(shell, folder, project)
    img = shlex.quote(image)

    async def must(step: str, script: str) -> str:
        return await _must(shell, step, script)

    try:
        await must(
            "check the host",
            f"[ -f {folder}/docker-compose.yml ] || "
            f"{{ echo 'the sub-Sump is not in {folder}' >&2; exit 1; }}",
        )
        await get_image(shell, docker, image, send_image)
        group = (
            await must(
                "find the Docker socket's group",
                f"{docker} run --rm --entrypoint stat -v {DOCKER_SOCKET}:{DOCKER_SOCKET} "
                f"{img} -c %g {DOCKER_SOCKET}",
            )
        ).strip()
        if not group.isdigit():
            raise PromoteError(
                "find the Docker socket's group", f"expected a group ID, got {group[:80]!r}"
            )
        text = compose_file(image, int(port), int(group), int(fluent_port))
        check_compose_loopback(text)
        # Written beside, then moved over: never half a compose file.
        await must(
            "write the compose file",
            f"printf %s {_b64(text)} | base64 -d > {folder}/docker-compose.yml.new && "
            f"mv {folder}/docker-compose.yml.new {folder}/docker-compose.yml",
        )
        await must("recreate the Sump", f"{compose} up -d")
        await wait_healthy(shell, compose, health_timeout=health_timeout, poll=poll, sleep=sleep)
    except PromoteError as exc:
        remains = await _container_remains(shell, compose)
        raise LifecycleError(exc.step, exc.message, remains) from exc


#: Run in a child's container whose users CLI predates `remove-user`
#: (FR-000345-sJpO9KMY): argv data folder, user. Removes the user's keys
#: file as `UserStore.remove_user` does, refusing the owner; a user already
#: gone is no error, so a detach run again finds its work done.
REMOVE_USER_FALLBACK = (
    "import os,sys\n"
    "d,u=sys.argv[1],sys.argv[2]\n"
    "o=os.path.join(d,'owner')\n"
    "if os.path.exists(o) and open(o,encoding='utf-8').read().strip()==u:\n"
    "    sys.exit('error: the owner cannot be removed')\n"
    "p=os.path.join(d,'keys',u+'.authorized_keys')\n"
    "if os.path.exists(p):\n"
    "    os.unlink(p)\n"
)


def remove_user_script(compose: str, parent_user: str) -> str:
    """The host script removing `parent_user` in a child's container
    (FR-000334, FR-000345-sJpO9KMY): the users CLI's `remove-user`; when
    the child's image predates it (argparse answers "invalid choice"), its
    keys file removed directly by `REMOVE_USER_FALLBACK`. Any other failure
    is said on standard error and fails the script."""
    users = f"{compose} exec -T sump python -m correlate_sump.users"
    fallback = (
        f"{compose} exec -T sump python -c {shlex.quote(REMOVE_USER_FALLBACK)} "
        f"{DATA_DIR} {parent_user}"
    )
    return (
        f"out=$({users} remove-user --user {parent_user} 2>&1) && exit 0; "
        'case "$out" in *"invalid choice"*) ;; '
        "*) printf '%s\\n' \"$out\" >&2; exit 1 ;; esac; "
        f"{fallback}"
    )


async def detach_child(shell: ShellLike, *, folder: str, project: str, parent_user: str) -> None:
    """Leave a child running on its own (FR-000334, br-FED-000009,
    br-FED-000011): in its own container, through the parent's SSH, in its
    own folder and project only (br-FED-000008), the parent's user and its
    keys removed (`users remove-user`, which refuses the owner, or, on a
    child created before it, its keys file directly, FR-000345), then its
    parent marker deleted, so it is an ordinary Sump owned by its user. The
    user goes first: stopped between the two, the child has no parent user
    left rather than a parent user with ordinary rights. Run again, both
    find nothing to do and succeed (FR-000337). Raises `LifecycleError`
    with the step, saying whether the child's container is still there."""
    if not _USER.match(parent_user) or parent_user in {".", ".."}:
        raise LifecycleError("check", f"parent {parent_user!r} is not a user name", True)
    _docker, compose = await _compose(shell, folder, project)
    try:
        await _must(shell, "remove the parent's user", remove_user_script(compose, parent_user))
        await _must(
            shell,
            "remove the parent marker",
            f"{compose} exec -T sump rm -f {DATA_DIR}/{PARENT_MARKER}",
        )
    except PromoteError as exc:
        remains = await _container_remains(shell, compose)
        raise LifecycleError(exc.step, exc.message, remains) from exc
