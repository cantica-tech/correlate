"""REQ-000025-sJpO9KMY Requirements 1 and 2: the data streams and their
followed sets, kept in the Sump's data volume."""

import json
import os
import sys
from pathlib import Path

import pytest
from sump_plugin_ssh.streams import (
    Followed,
    StreamDef,
    StreamError,
    StreamStore,
    check_names,
    parse_target,
)


def test_a_streams_identity_includes_its_ssh_user_host_and_port() -> None:
    a = parse_target("ops@lab", 22)
    b = parse_target("ops@lab", 2222)
    assert (a.id, b.id) == ("ssh:ops@lab:22", "ssh:ops@lab:2222")
    assert (a.label, b.label) == ("ops@lab", "ops@lab:2222")


@pytest.mark.parametrize(
    ("target", "port", "why"),
    [
        ("lab", 22, "user@host"),
        ("ops@lab; reboot", 22, "host name"),
        ("o ps@lab", 22, "user name"),
        ("ops@lab", 0, "1 to 65535"),
        ("ops@lab", True, "1 to 65535"),
    ],
)
def test_refuses_a_bad_target(target: str, port: object, why: str) -> None:
    with pytest.raises(StreamError, match=why):
        parse_target(target, port)


def test_names_are_checked_and_deduplicated() -> None:
    assert check_names(["web", "db", "web"], "containers") == ["db", "web"]
    with pytest.raises(StreamError):
        check_names(["web; rm"], "containers")
    with pytest.raises(StreamError):
        check_names("web", "containers")


def test_followed_sets_are_kept_per_stream_across_restarts(tmp_path: Path) -> None:
    path = tmp_path / "streams.json"
    store = StreamStore(path)
    a = store.add(parse_target("ops@lab", 22))
    b = store.add(parse_target("ops@lab", 2222))
    store.set_followed(a.id, Followed(["web", "db"], []))
    store.set_followed(b.id, Followed(["cache"], ["api"]))
    store.set_followed(a.id, Followed(["db"], []))
    again = StreamStore(path)
    assert [s.id for s in again.streams()] == [a.id, b.id]
    assert again.followed(a.id) == Followed(["db"], [])
    assert again.followed(b.id) == Followed(["cache"], ["api"])
    assert again.followed("ssh:nobody@else:22") == Followed()


def test_adding_a_stream_twice_keeps_one(tmp_path: Path) -> None:
    store = StreamStore(tmp_path / "streams.json")
    store.add(parse_target("ops@lab", 22))
    store.add(parse_target("ops@lab", 22))
    assert len(store.streams()) == 1


@pytest.mark.skipif(sys.platform == "win32", reason="POSIX file modes")
def test_the_file_is_owner_only(tmp_path: Path) -> None:
    store = StreamStore(tmp_path / "streams.json")
    store.add(parse_target("ops@lab", 22))
    assert os.stat(store.path).st_mode & 0o077 == 0


def test_a_removed_stream_is_forgotten_with_its_set_and_mark(tmp_path: Path) -> None:
    store = StreamStore(tmp_path / "streams.json")
    lab = store.add(parse_target("ops@lab", 22))
    store.set_followed(lab.id, Followed(["web"], []))
    store.set_paused(lab.id, True)
    assert store.remove(lab.id) == lab
    again = StreamStore(tmp_path / "streams.json")
    assert again.streams() == []
    assert again.followed(lab.id) == Followed()
    assert not again.paused(lab.id)


def test_a_paused_stream_keeps_its_set_and_is_not_resumed_at_start(tmp_path: Path) -> None:
    store = StreamStore(tmp_path / "streams.json")
    store.set_followed("self", Followed(["web"], []), "ann")
    store.set_paused("self", True, "ann")
    again = StreamStore(tmp_path / "streams.json")
    assert again.paused("self", "ann") and again.paused("self")
    assert again.followed("self", "ann") == Followed(["web"], [])
    assert again.all_followed() == {}
    again.set_paused("self", False, "ann")
    assert again.all_followed() == {"self": Followed(["web"], [])}


def test_FR_000372_self_is_followed_and_paused_per_user_and_collected_as_one(
    tmp_path: Path,
) -> None:
    """FR-000372-sJpO9KMY: each user's own set and pause; what is collected
    is the union of those not paused; a user who left takes theirs along."""
    store = StreamStore(tmp_path / "streams.json")
    store.set_followed("self", Followed(["web", "db"], []), "ann")
    store.set_followed("self", Followed(["db", "cache"], ["api"]), "bob")
    assert store.followed("self", "ann") == Followed(["db", "web"], [])
    assert store.followed("self") == Followed(["cache", "db", "web"], ["api"])
    store.set_paused("self", True, "bob")
    assert store.followed("self") == Followed(["db", "web"], [])
    assert not store.paused("self") and store.paused("self", "bob")
    again = StreamStore(tmp_path / "streams.json")
    assert again.followed("self", "bob") == Followed(["cache", "db"], ["api"])
    again.forget_user("ann")
    assert again.followed("self", "ann") == Followed()
    assert again.paused("self") and again.all_followed() == {}
    with pytest.raises(StreamError):
        again.set_followed("self", Followed(["x"], []))


def test_FR_000373_an_old_store_moves_to_its_creators_once(tmp_path: Path) -> None:
    """FR-000373-sJpO9KMY: streams with no creator, and "self"'s set and
    pause, go to the owner; the private flags go; nothing followed is lost;
    a second start moves nothing more."""
    path = tmp_path / "streams.json"
    path.write_text(
        json.dumps(
            {
                "streams": [
                    {"id": "ssh:ops@old:22", "kind": "ssh", "user": "ops", "host": "old"},
                    {"id": "ssh:ops@lab:22", "kind": "ssh", "user": "ops", "host": "lab"},
                ],
                "followed": {
                    "self": {"containers": ["web"]},
                    "ssh:ops@old:22": {"containers": ["a"]},
                },
                "paused": ["self"],
                "creators": {"ssh:ops@lab:22": "bob"},
                "private": ["ssh:ops@lab:22"],
            }
        )
    )
    store = StreamStore(path)
    assert store.migrate(None, None) is None and store.version == 1
    assert store.migrate("alice", "alice") == [
        "ssh:ops@old:22 to alice",
        "self's followed set to alice",
    ]
    assert (store.creator("ssh:ops@old:22"), store.creator("ssh:ops@lab:22")) == ("alice", "bob")
    assert store.followed("self", "alice") == Followed(["web"], [])
    assert store.paused("self", "alice")
    assert store.followed("ssh:ops@old:22") == Followed(["a"], [])
    saved = json.loads(path.read_text())
    assert saved["version"] == 2 and "private" not in saved
    again = StreamStore(path)
    assert again.migrate("alice", "alice") is None
    assert again.followed("self", "alice") == Followed(["web"], [])


def test_FR_000373_a_sub_sump_s_self_goes_to_its_parent(tmp_path: Path) -> None:
    """FR-000373-sJpO9KMY: on a sub-Sump, "self"'s set is its parent's,
    which sets it; an empty store needs no owner to move."""
    path = tmp_path / "streams.json"
    path.write_text(json.dumps({"streams": [], "followed": {"self": {"containers": ["web"]}}}))
    store = StreamStore(path)
    assert store.migrate("carol", "parent-0123456789ab") == [
        "self's followed set to parent-0123456789ab"
    ]
    assert store.followed("self", "parent-0123456789ab") == Followed(["web"], [])
    empty = tmp_path / "empty.json"
    empty.write_text(json.dumps({"streams": [], "followed": {}}))
    assert StreamStore(empty).migrate(None, None) == []


def test_creators_are_kept(tmp_path: Path) -> None:
    """br-STREAM-000006-sJpO9KMY: kept across restarts; adding one kept
    keeps the first creator."""
    path = tmp_path / "streams.json"
    store = StreamStore(path)
    store.add(StreamDef("ssh:ops@lab:22", "ssh", "ops", "lab", 22), created_by="bob")
    store.add(StreamDef("ssh:ops@lab:22", "ssh", "ops", "lab", 22), created_by="carol")
    assert StreamStore(path).creator("ssh:ops@lab:22") == "bob"
    StreamStore(path).remove("ssh:ops@lab:22")
    assert StreamStore(path).creator("ssh:ops@lab:22") is None
