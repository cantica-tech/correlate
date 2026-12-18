"""TEST-000345-sJpO9KMY: a sub-Sump created before Phase 3 can be detached.

The host script `remove_user_script` builds is run by a real `sh`, against a
stand-in for `docker compose` that runs, on this machine, either the users
CLI of today or one built as before Phase 3 (no `remove-user`), on a
temporary data folder in place of the container's.
"""

from __future__ import annotations

import os
import stat
import subprocess
import sys
from pathlib import Path

import pytest
from sump_plugin_ssh.identity import ensure_identity
from sump_plugin_ssh.promote import DATA_DIR, remove_user_script

from correlate_sump.users import UserStore

pytestmark = pytest.mark.skipif(sys.platform == "win32", reason="the Sump runs on Linux; sh")

#: The stand-in for `docker compose -f … -p …`: `exec -T sump CMD…` runs CMD
#: here, the container's data folder replaced by `DATA`; `OLD` set, the
#: users CLI is the one from before Phase 3 (set-owner, list, add-key only).
COMPOSE = """#!{python}
import os, subprocess, sys
args = sys.argv[1:]
assert args[:3] == ["exec", "-T", "sump"], args
cmd = [os.environ["DATA"] if a == "{data_dir}" else a for a in args[3:]]
if cmd[0] == "python":
    cmd[0] = sys.executable
if os.environ.get("OLD") and cmd[1:3] == ["-m", "correlate_sump.users"]:
    import argparse
    parser = argparse.ArgumentParser(prog="python -m correlate_sump.users")
    sub = parser.add_subparsers(dest="command", required=True)
    sub.add_parser("set-owner")
    sub.add_parser("list")
    sub.add_parser("add-key")
    parser.parse_args(cmd[3:])
    sys.exit(0)
env = dict(os.environ, SUMP_DATA_DIR=os.environ["DATA"])
sys.exit(subprocess.run(cmd, env=env).returncode)
"""


@pytest.fixture
def child(tmp_path: Path) -> tuple[Path, Path]:
    """A child's data folder, owned by alice, with the parent's user; and the compose stand-in."""
    data = tmp_path / "data"
    users = UserStore(data)
    users.set_owner("alice", ensure_identity(tmp_path / "alice").public_key())
    users.add_key("parent-1", ensure_identity(tmp_path / "parent").public_key())
    compose = tmp_path / "compose"
    compose.write_text(COMPOSE.format(python=sys.executable, data_dir=DATA_DIR))
    compose.chmod(compose.stat().st_mode | stat.S_IXUSR)
    return data, compose


def _run(compose: Path, data: Path, user: str, old: bool) -> subprocess.CompletedProcess[str]:
    env = {k: v for k, v in os.environ.items() if k != "OLD"}
    env["DATA"] = str(data)
    if old:
        env["OLD"] = "1"
    script = remove_user_script(str(compose), user)
    return subprocess.run(["sh", "-c", script], env=env, capture_output=True, text=True)


@pytest.mark.parametrize("old", [False, True], ids=["remove-user", "before Phase 3"])
def test_TEST_000345_the_parent_user_is_removed_the_owner_kept(
    child: tuple[Path, Path], old: bool
) -> None:
    """TEST-000345-sJpO9KMY: with or without `remove-user`, the parent's
    keys are gone and the owner stays; run again, it finds its work done."""
    data, compose = child
    done = _run(compose, data, "parent-1", old)
    assert done.returncode == 0, done.stderr
    assert UserStore(data).users() == ["alice"]
    assert UserStore(data).owner() == "alice"
    again = _run(compose, data, "parent-1", old)
    assert again.returncode == 0, again.stderr


@pytest.mark.parametrize("old", [False, True], ids=["remove-user", "before Phase 3"])
def test_TEST_000345_the_owner_is_refused(child: tuple[Path, Path], old: bool) -> None:
    """TEST-000345-sJpO9KMY: the owner is never removed; the script fails, saying why."""
    data, compose = child
    refused = _run(compose, data, "alice", old)
    assert refused.returncode != 0
    assert "the owner cannot be removed" in refused.stderr
    assert UserStore(data).users() == ["alice", "parent-1"]


def test_TEST_000345_another_failure_is_not_taken_for_an_old_cli(
    child: tuple[Path, Path],
) -> None:
    """TEST-000345-sJpO9KMY: a `remove-user` failure other than an unknown
    command fails the script with its message; the keys are not touched."""
    data, compose = child
    (data / "owner").write_text("not a user name!\n")
    failed = _run(compose, data, "parent-1", old=False)
    assert failed.returncode != 0
    assert "does not hold a user name" in failed.stderr
    assert (data / "keys" / "parent-1.authorized_keys").exists()
