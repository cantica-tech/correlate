"""br-FED-000001-sJpO9KMY (REQ-000052-sJpO9KMY step 1): provisioning a
secondary Sump on a stream's host through the parent's SSH access; and
TEST-000319-sJpO9KMY (FR-000319, br-FED-000001, br-FED-000008): each
parent's own folder, project, user and free ports on the host, the compose
file checked as the app checks its own, and a rollback that touches that
child's place only. TEST-000320-sJpO9KMY: the parent marker it writes."""

import base64
import hashlib
import json
import re
import subprocess
import sys
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import pytest
from sump_plugin_ssh.promote import (
    GET_IMAGE,
    SECONDARY_DIR,
    PromoteError,
    check_compose_loopback,
    child_place,
    compose_file,
    free_ports,
    get_image,
    parent_id,
    provision_secondary,
    take_down_script,
    used_ports,
)

from correlate_sump.transport import ExecResult


@dataclass
class Shell:
    """A host: answers each script by the first rule whose text it holds."""

    fail_on: str = ""
    healthy_after: int = 0
    scripts: list[str] = field(default_factory=list)
    probes: int = 0
    #: Output of scripts holding a text, by that text.
    outputs: dict[str, str] = field(default_factory=dict)

    async def docker_prefix(self) -> list[str]:
        return ["sudo", "-n", "docker"]

    async def run(self, args: list[str]) -> ExecResult:
        assert args[:2] == ["sh", "-c"]
        script = args[2]
        self.scripts.append(script)
        if self.fail_on and self.fail_on in script:
            return ExecResult(1, "", f"{self.fail_on} went wrong")
        for text, out in self.outputs.items():
            if text in script:
                return ExecResult(0, out, "")
        if "--entrypoint stat" in script:
            return ExecResult(0, "998\n", "")
        if "exec -T sump python -c" in script:
            self.probes += 1
            ok = self.probes > self.healthy_after
            return ExecResult(0 if ok else 1, "True\n" if ok else "", "")
        return ExecResult(0, "", "")


async def _promote(shell: Shell, **overrides) -> None:
    slept: list[float] = []

    async def sleep(s: float) -> None:
        slept.append(s)

    kwargs: dict[str, Any] = {
        "image": "ghcr.io/cantica/correlate-sump:1.2.3",
        "owner": "alice",
        "owner_key": "ssh-ed25519 AAAAowner alice@laptop",
        "parent_user": "parent-sump",
        "parent_key": "ssh-ed25519 AAAAparent sump",
        "health_timeout": 10.0,
        "poll": 2.0,
        "sleep": sleep,
    } | overrides
    await provision_secondary(shell, **kwargs)


def _decoded(script: str) -> list[str]:
    return [base64.b64decode(b).decode() for b in re.findall(r"printf %s (\S+) \| base64", script)]


async def test_provisions_the_secondary_and_makes_the_promoter_its_owner() -> None:
    shell = Shell(healthy_after=2)
    await _promote(shell)
    joined = "\n".join(shell.scripts)
    assert "sudo -n docker version" in shell.scripts[0]
    assert "image inspect ghcr.io/cantica/correlate-sump:1.2.3" in joined
    compose = next(s for s in shell.scripts if "docker-compose.yml" in s and "printf" in s)
    text = _decoded(compose)[0]
    assert text == compose_file("ghcr.io/cantica/correlate-sump:1.2.3", 8775, 998, 5150)
    assert '"127.0.0.1:8775:8765"' in text and '"127.0.0.1:5150:5140"' in text
    assert "up -d" in joined and shell.probes == 3
    owner = next(s for s in shell.scripts if "set-owner" in s)
    assert _decoded(owner) == ["ssh-ed25519 AAAAowner alice@laptop"]
    assert owner.endswith("set-owner --user alice")
    parent = next(s for s in shell.scripts if "add-key" in s)
    assert _decoded(parent) == ["ssh-ed25519 AAAAparent sump"]
    assert "down -v" not in joined


@pytest.mark.parametrize(
    ("fail_on", "cleaned"),
    [("version", False), ("pull", False), ("up -d", True), ("add-key", True)],
)
async def test_a_failure_leaves_nothing_running(fail_on: str, cleaned: bool) -> None:
    shell = Shell(fail_on=fail_on)
    if fail_on == "pull":
        shell.fail_on = "image inspect"
    with pytest.raises(PromoteError):
        await _promote(shell)
    last = shell.scripts[-1]
    assert (f"down -v --rmi local; rm -rf {SECONDARY_DIR}" in last) is cleaned


async def test_without_docker_compose_says_so_and_makes_nothing() -> None:
    """BUG-000115-sJpO9KMY (br-SUMP-000012-sJpO9KMY): a host without Docker
    Compose v2 is told plainly, before any folder, image or file."""
    shell = Shell(fail_on="docker compose version")
    with pytest.raises(PromoteError) as raised:
        await _promote(shell)
    assert raised.value.step == "check Docker Compose on the host"
    assert "Docker Compose v2 is not installed on the host" in str(raised.value)
    assert "docker-compose-v2" in str(raised.value)
    assert shell.scripts == [
        "sudo -n docker version --format '{{.Server.Version}}'",
        "sudo -n docker compose version",
    ]


async def test_a_sump_that_never_answers_is_taken_down() -> None:
    shell = Shell(healthy_after=100)
    with pytest.raises(PromoteError, match="wait for the Sump"):
        await _promote(shell)
    assert "down -v" in shell.scripts[-1]


@pytest.mark.parametrize(
    "override",
    [
        {"owner": "alice; reboot"},
        {"parent_user": "$(id)"},
        {"image": "img`id`"},
        {"image": "img with space"},
    ],
)
async def test_refuses_names_and_images_a_shell_would_read(override) -> None:
    shell = Shell()
    with pytest.raises(PromoteError, match="check"):
        await _promote(shell, **override)
    assert shell.scripts == []


async def test_the_secondary_follows_what_the_stream_followed_here() -> None:
    """br-FED-000003-sJpO9KMY: it collects on its own, from its first start."""
    shell = Shell()
    await _promote(shell, followed={"containers": ["web", "db"], "services": ["api"]})
    write = next(s for s in shell.scripts if "streams.json" in s)
    inner = re.search(r"printf %s (\S+) \| base64 -d > /var/lib/correlate-sump/streams.json", write)
    assert inner is not None
    saved = json.loads(base64.b64decode(inner.group(1)))
    assert saved["followed"] == {"self": {"containers": ["web", "db"], "services": ["api"]}}
    after = shell.scripts[shell.scripts.index(write) + 1 :]
    assert "restart sump" in after[0] and "exec -T sump python -c" in after[1]


async def test_nothing_followed_writes_nothing() -> None:
    shell = Shell()
    await _promote(shell, followed={"containers": [], "services": []})
    assert not any("streams.json" in s or "restart" in s for s in shell.scripts)


#: A parent's public key, and its id: SHA-256 of the key's blob, 12 hex characters.
_BLOB = b"\x00\x00\x00\x0bssh-ed25519\x00\x00\x00\x20" + bytes(range(32))
PARENT_KEY = f"ssh-ed25519 {base64.b64encode(_BLOB).decode()} correlate-sump"
PID = hashlib.sha256(_BLOB).hexdigest()[:12]


def _child_kwargs() -> dict[str, Any]:
    place = child_place(PID)
    return {
        "folder": place.folder,
        "project": place.project,
        "parent_user": place.parent_user,
        "parent_key": PARENT_KEY,
        "parent": {"parent_user": place.parent_user, "parent_id": PID, "parent_version": "0.1.2"},
    }


def test_TEST_000319_the_place_is_named_from_the_parent_key_fingerprint() -> None:
    """TEST-000319-sJpO9KMY: folder, project and parent user from the key's id."""
    assert parent_id(PARENT_KEY) == PID
    assert re.fullmatch(r"[0-9a-f]{12}", PID)
    assert parent_id(PARENT_KEY.replace("correlate-sump", "another comment")) == PID
    place = child_place(PID)
    assert place.folder == f"~/.correlate-sump-child-{PID}"
    assert place.project == f"correlate-sump-child-{PID}"
    assert place.parent_user == f"parent-{PID}"


async def test_TEST_000319_provisions_in_the_parents_own_folder_and_project() -> None:
    """TEST-000319-sJpO9KMY: every compose command names the child's own file and project."""
    shell = Shell()
    ports = await _promote_child(shell)
    assert ports == (8775, 5150)
    place = child_place(PID)
    compose = f"compose -f {place.folder}/docker-compose.yml -p {place.project}"
    assert any(f"mkdir -p {place.folder} &&" in s for s in shell.scripts)
    assert any(f"{compose} up -d" in s for s in shell.scripts)
    assert not any(SECONDARY_DIR in s for s in shell.scripts)
    user = next(s for s in shell.scripts if "add-key" in s)
    assert user.endswith(f"add-key --user parent-{PID}")


async def _promote_child(shell: Shell, **overrides) -> tuple[int, int]:
    async def sleep(_s: float) -> None:
        return None

    kwargs: dict[str, Any] = {
        "image": "ghcr.io/cantica/correlate-sump:1.2.3",
        "owner": "alice",
        "owner_key": "ssh-ed25519 AAAAowner alice@laptop",
        "health_timeout": 10.0,
        "sleep": sleep,
        **_child_kwargs(),
    } | overrides
    return await provision_secondary(shell, **kwargs)


async def test_TEST_000319_skips_ports_already_used_on_the_host() -> None:
    """TEST-000319-sJpO9KMY: 8775 listened on, 5150 and 5151 published by Docker."""
    listing = (
        "  sl  local_address rem_address   st\n"
        "   0: 0100007F:2247 00000000:0000 0A 00000000:00000000\n"  # 127.0.0.1:8775 LISTEN
        "   1: 0100007F:2248 0100007F:9C40 01 00000000:00000000\n"  # 8776, established only
        "---\n"
        "---\n"
        "127.0.0.1:5150-5151->5140/tcp\n"
    )
    shell = Shell(outputs={"/proc/net/tcp": listing})
    assert await _promote_child(shell) == (8776, 5152)
    write = next(s for s in shell.scripts if "docker-compose.yml" in s and "printf" in s)
    text = _decoded(write)[0]
    assert '"127.0.0.1:8776:8765"' in text and '"127.0.0.1:5152:5140"' in text


def test_TEST_000319_reads_used_ports_from_ss_netstat_and_docker() -> None:
    """TEST-000319-sJpO9KMY: hosts without /proc, and ports Docker publishes."""
    listing = (
        "---\n"
        "LISTEN 0      4096       127.0.0.1:8775       0.0.0.0:*\n"
        "tcp4       0      0  127.0.0.1.8776         *.*                    LISTEN\n"
        "tcp        0      0 0.0.0.0:5150            0.0.0.0:*               LISTEN\n"
        "---\n"
        "0.0.0.0:8777->8765/tcp, :::8777->8765/tcp\n"
    )
    used = used_ports(listing)
    assert {8775, 8776, 8777, 5150} <= used
    assert free_ports(used) == (8778, 5151)
    with pytest.raises(PromoteError, match="find free ports"):
        free_ports(set(range(8775, 9775)))


@pytest.mark.parametrize(
    ("text", "why"),
    [
        ('    ports:\n      - "0.0.0.0:8775:8765"\n', "not bound to 127.0.0.1"),
        ("    ports:\n      - 8775:8765\n", "not bound to 127.0.0.1"),
        ("    ports:\n      - '[::]:8775:8765'\n", "not bound to 127.0.0.1"),
        ("  sump:\n    network_mode: host\n", "host networking"),
        ('  sump:\n    network_mode: "host"\n', "host networking"),
    ],
)
def test_TEST_000319_the_compose_check_refuses_what_the_apps_refuses(text: str, why: str) -> None:
    """TEST-000319-sJpO9KMY: the rule of the app's `checkComposeLoopback`."""
    with pytest.raises(PromoteError, match=why) as refused:
        check_compose_loopback(text)
    assert refused.value.step == "check the compose file"


def test_TEST_000319_the_compose_check_accepts_the_childs_own_file() -> None:
    """TEST-000319-sJpO9KMY: loopback ports, volumes and the group pass."""
    check_compose_loopback(compose_file("ghcr.io/cantica/correlate-sump:1.2.3", 8776, 998, 5152))
    check_compose_loopback('    ports:\n      - "127.0.0.1:8775:8765/tcp"\n')


async def test_TEST_000319_a_refused_compose_file_is_never_written(monkeypatch) -> None:
    """TEST-000319-sJpO9KMY: checked before writing; nothing to take down."""
    monkeypatch.setattr(
        "sump_plugin_ssh.promote.compose_file",
        lambda *_a: '    ports:\n      - "0.0.0.0:8775:8765"\n',
    )
    shell = Shell()
    with pytest.raises(PromoteError, match="check the compose file"):
        await _promote_child(shell)
    assert not any("docker-compose.yml" in s and "printf" in s for s in shell.scripts)
    assert not any("down -v" in s or "rm -rf" in s for s in shell.scripts)


@pytest.mark.parametrize("fail_on", ["up -d", "add-key", "parent.json"])
async def test_TEST_000319_a_rollback_touches_only_the_childs_own_place(fail_on: str) -> None:
    """TEST-000319-sJpO9KMY: `down -v --rmi local` and `rm -rf` in the child's
    folder and project, never another Sump's on the host."""
    shell = Shell(fail_on=fail_on)
    with pytest.raises(PromoteError):
        await _promote_child(shell)
    place = child_place(PID)
    assert shell.scripts[-1] == (
        f"sudo -n docker compose -f {place.folder}/docker-compose.yml -p {place.project} "
        f"down -v --rmi local; rm -rf {place.folder}"
    )
    assert sum("down -v" in s for s in shell.scripts) == 1


async def test_TEST_000319_refuses_a_place_already_on_the_host() -> None:
    """TEST-000319-sJpO9KMY (br-FED-000008): this parent's child already
    there: refused, nothing written, nothing taken down."""
    shell = Shell(outputs={"then echo taken": "taken\n"})
    with pytest.raises(PromoteError, match="already has a sub-Sump") as refused:
        await _promote_child(shell)
    assert refused.value.step == "check"
    assert not any("mkdir" in s or "down -v" in s or "pull" in s for s in shell.scripts)


@pytest.mark.parametrize("owner", ["Alice", "ALICE", "alice bob", ".."])
async def test_TEST_000319_user_names_are_those_the_sump_accepts(owner: str) -> None:
    """TEST-000319-sJpO9KMY: capitals refused, as `correlate_sump.users` refuses them."""
    shell = Shell()
    with pytest.raises(PromoteError, match="is not a user name"):
        await _promote_child(shell, owner=owner)
    assert shell.scripts == []


async def test_TEST_000320_the_parent_marker_is_written_before_any_restart() -> None:
    """TEST-000320-sJpO9KMY (br-FED-000006): `parent.json` beside
    `streams.json` in the child's data folder, before its restart."""
    shell = Shell()
    marker = {"parent_user": f"parent-{PID}", "parent_id": PID, "parent_version": "0.1.2"}
    await _promote_child(shell, parent=marker, followed={"containers": ["web"], "services": []})
    write = next(i for i, s in enumerate(shell.scripts) if "parent.json" in s)
    script = shell.scripts[write]
    assert "exec -T sump sh -c" in script
    inner = re.search(r"printf %s (\S+) \| base64 -d > /var/lib/correlate-sump/parent.json", script)
    assert inner is not None
    assert json.loads(base64.b64decode(inner.group(1))) == marker
    restart = next(i for i, s in enumerate(shell.scripts) if "restart sump" in s)
    assert write < restart
    assert write < next(i for i, s in enumerate(shell.scripts) if "streams.json" in s)


# --- BUG-000119-sJpO9KMY: a sub-Sump's uninstall removes its image ---------------

FAKE_DOCKER = """#!/bin/sh
echo "$*" >> "$LOG"
case "$*" in
  "ps -a --filter label=com.docker.compose.project="*)
    [ -z "$GONE" ] && printf 'img:1\\nimg:1\\n' ;;
  "compose "*) exit "${DOWN_EXIT:-0}" ;;
  "ps -aq --filter ancestor=img:1") [ -n "$IN_USE" ] && echo 0123abcd ;;
esac
exit 0
"""


#: The take-down script runs in `sh`, as on the Sump's Linux hosts.
POSIX_SH = pytest.mark.skipif(sys.platform == "win32", reason="the Sump runs on Linux; sh")


def take_down(tmp_path: Path, *, compose_file: bool = True, **env: str) -> tuple[int, list[str]]:
    """Run the take-down script against a stub `docker`; its exit code and
    the docker commands it ran."""
    docker = tmp_path / "docker"
    docker.write_text(FAKE_DOCKER)
    docker.chmod(0o755)
    folder = tmp_path / "child"
    folder.mkdir(exist_ok=True)
    if compose_file:
        (folder / "docker-compose.yml").write_text("services: {}\n")
    log = tmp_path / "log"
    log.write_text("")
    compose = f"{docker} compose -f {folder}/docker-compose.yml -p sub-p"
    script = take_down_script(str(docker), compose, str(folder), "sub-p")
    done = subprocess.run(
        ["sh", "-c", script], env={"LOG": str(log), "PATH": "/usr/bin:/bin", **env}
    )
    return done.returncode, log.read_text().splitlines()


@POSIX_SH
def test_the_take_down_removes_the_image_its_containers_ran(tmp_path: Path) -> None:
    code, ran = take_down(tmp_path)
    assert code == 0
    assert [r for r in ran if r.startswith(("compose", "image"))] == [
        f"compose -f {tmp_path}/child/docker-compose.yml -p sub-p down -v",
        "image rm img:1",
    ]


@POSIX_SH
def test_the_take_down_keeps_an_image_another_container_runs(tmp_path: Path) -> None:
    code, ran = take_down(tmp_path, IN_USE="1")
    assert code == 0
    assert "ps -aq --filter ancestor=img:1" in ran
    assert not any(r.startswith("image rm") for r in ran)


@POSIX_SH
def test_the_take_down_stops_when_down_fails(tmp_path: Path) -> None:
    code, ran = take_down(tmp_path, DOWN_EXIT="3")
    assert code == 3
    assert not any(r.startswith(("image rm", "ps -aq")) for r in ran)


@POSIX_SH
def test_the_take_down_without_its_compose_file(tmp_path: Path) -> None:
    code, ran = take_down(tmp_path, compose_file=False)
    assert code == 0
    assert "compose -p sub-p down -v" in ran and "image rm img:1" in ran
    code, ran = take_down(tmp_path, compose_file=False, GONE="1")
    assert code == 0  # nothing left: no failure
    assert not any(r.startswith(("compose", "image")) for r in ran)


# --- BUG-000121-sJpO9KMY: an image the sub-Sump's host cannot pull is copied ------

IMG = "scn-correlate-sump:local"


def sender(answer: ExecResult) -> tuple[list[str], Any]:
    """A `send_image` answering `answer`, and the images it was asked for."""
    sent: list[str] = []

    async def send(image: str) -> ExecResult:
        sent.append(image)
        return answer

    return sent, send


async def test_an_image_there_or_pulled_is_not_copied() -> None:
    shell = Shell()
    sent, send = sender(ExecResult(0, "", ""))
    await get_image(shell, "sudo -n docker", IMG, send)
    assert sent == []
    assert shell.scripts == [
        f"sudo -n docker image inspect {IMG} >/dev/null 2>&1 || sudo -n docker pull {IMG}"
    ]


async def test_an_image_the_host_cannot_pull_is_copied_then_checked() -> None:
    shell = Shell(fail_on="docker pull")
    sent, send = sender(ExecResult(0, f"Loaded image: {IMG}\n", ""))
    await get_image(shell, "sudo -n docker", IMG, send)
    assert sent == [IMG]
    assert shell.scripts[-1] == f"sudo -n docker image inspect {IMG} >/dev/null"


async def test_a_failed_copy_says_why_the_pull_and_the_copy_failed() -> None:
    shell = Shell(fail_on="docker pull")
    _sent, send = sender(ExecResult(1, "", "docker save: no Docker socket"))
    with pytest.raises(PromoteError) as failed:
        await get_image(shell, "sudo -n docker", IMG, send)
    assert failed.value.step == GET_IMAGE
    assert failed.value.message == (
        "docker pull went wrong; copying it from this Sump's host: docker save: no Docker socket"
    )
    with pytest.raises(PromoteError) as without:
        await get_image(shell, "sudo -n docker", IMG, None)
    assert without.value.message == "docker pull went wrong"


async def test_a_sub_sump_is_made_with_a_copied_image() -> None:
    """br-FED-000001-sJpO9KMY: a parent installed from an image file makes its
    sub-Sump all the same, nothing pulled from a registry."""
    shell = Shell(fail_on="docker pull")
    sent, send = sender(ExecResult(0, "", ""))
    await _promote_child(shell, image=IMG, send_image=send)
    assert sent == [IMG]
    assert any(" up -d" in s for s in shell.scripts)
