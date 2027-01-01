"""Users, keys, the owner and the SSH-key login (br-CONN-000007-sJpO9KMY,
REQ-000011-sJpO9KMY Requirements 2 and 3)."""

import io
import os
import stat
import sys

import fakeredis.aioredis
import httpx
import pytest
from cryptography.hazmat.primitives.asymmetric import ed25519, rsa

from correlate_sump.app import create_app
from correlate_sump.sessions import CHALLENGE_SECONDS
from correlate_sump.sshsig import LOGIN_NAMESPACE, public_key_of, sign
from correlate_sump.users import CorruptKeyStore, UserError, UserStore, main

POSIX = sys.platform != "win32"


def new_key():
    return ed25519.Ed25519PrivateKey.generate()


def line(key, comment: str = "") -> str:
    return public_key_of(key, comment).line()


# -- the store ---------------------------------------------------------------


def test_add_list_and_remove_keys(tmp_path) -> None:
    store = UserStore(tmp_path)
    a, b = new_key(), new_key()
    store.add_key("alice", line(a, "laptop"))
    store.add_key("alice", line(a, "laptop"))  # the same key once
    store.add_key("alice", line(b))
    assert store.users() == ["alice"]
    assert [k.comment for k in store.keys("alice")] == ["laptop", ""]
    store.remove_key("alice", public_key_of(a).fingerprint)
    assert [k.blob for k in store.keys("alice")] == [public_key_of(b).blob]
    store.remove_key("alice", public_key_of(b).fingerprint)
    assert store.users() == []
    with pytest.raises(LookupError):
        store.remove_key("alice", "SHA256:none")


def test_files_are_written_owner_only_in_authorized_keys_format(tmp_path) -> None:
    store = UserStore(tmp_path)
    key = new_key()
    store.set_owner("alice", line(key, "laptop"))
    text = (tmp_path / "keys" / "alice.authorized_keys").read_text()
    assert text == f"{line(key, 'laptop')}\n"
    assert (tmp_path / "owner").read_text() == "alice\n"
    assert [p.name for p in (tmp_path / "keys").iterdir()] == ["alice.authorized_keys"]
    if POSIX:
        for path in (tmp_path / "keys", tmp_path / "keys" / "alice.authorized_keys"):
            assert stat.S_IMODE(os.stat(path).st_mode) & 0o077 == 0


@pytest.mark.parametrize("name", ["", "Alice", "a/b", "..", "a b", "x" * 65, "é"])
def test_user_names_are_checked(tmp_path, name) -> None:
    with pytest.raises(UserError):
        UserStore(tmp_path).add_key(name, line(new_key()))


def test_refused_key_types_are_not_added(tmp_path) -> None:
    short = rsa.generate_private_key(65537, 2048)
    with pytest.raises(UserError, match="3072"):
        UserStore(tmp_path).add_key("alice", public_key_of_unchecked(short))


def public_key_of_unchecked(private_key) -> str:
    from cryptography.hazmat.primitives import serialization

    return (
        private_key.public_key()
        .public_bytes(serialization.Encoding.OpenSSH, serialization.PublicFormat.OpenSSH)
        .decode()
    )


def test_the_owners_last_key_stays(tmp_path) -> None:
    store = UserStore(tmp_path)
    key = new_key()
    store.set_owner("alice", line(key))
    with pytest.raises(UserError, match="last key"):
        store.remove_key("alice", public_key_of(key).fingerprint)


def test_a_different_owner_needs_replace(tmp_path) -> None:
    store = UserStore(tmp_path)
    store.set_owner("alice", line(new_key()))
    store.set_owner("alice", line(new_key()))  # same owner, another key: fine
    with pytest.raises(UserError, match="already owns"):
        store.set_owner("bob", line(new_key()))
    store.set_owner("bob", line(new_key()), replace=True)
    assert store.owner() == "bob"


@pytest.mark.parametrize(
    ("relative", "content"),
    [
        ("keys/alice.authorized_keys", "ssh-ed25519 garbage!!\n"),
        ("keys/alice.authorized_keys", "ssh-dss AAAAB3NzaC1kc3M=\n"),
        ("owner", "Not A Name\n"),
    ],
)
def test_a_corrupt_store_is_refused_and_left_alone(tmp_path, relative, content) -> None:
    store = UserStore(tmp_path)
    store.set_owner("alice", line(new_key()))
    (tmp_path / relative).write_text(content)
    with pytest.raises(CorruptKeyStore):
        store.keys("alice") if relative.startswith("keys") else store.owner()
    assert (tmp_path / relative).read_text() == content


def test_the_owner_command(tmp_path, monkeypatch, capsys) -> None:
    env = {"SUMP_DATA_DIR": str(tmp_path)}
    key = new_key()
    monkeypatch.setattr("sys.stdin", io.StringIO(line(key, "laptop") + "\n"))
    assert main(["set-owner", "--user", "alice"], env) == 0
    assert "alice owns this Sump (ssh-ed25519 SHA256:" in capsys.readouterr().out
    monkeypatch.setattr("sys.stdin", io.StringIO(line(new_key())))
    assert main(["set-owner", "--user", "bob"], env) == 1
    assert "already owns" in capsys.readouterr().err
    assert main(["list"], env) == 0
    assert capsys.readouterr().out.startswith("alice (owner) ssh-ed25519 SHA256:")


def test_the_add_key_command_lets_a_parent_sump_log_in(tmp_path, monkeypatch, capsys) -> None:
    """br-FED-000001-sJpO9KMY: a promoted Sump's parent is one of its users."""
    env = {"SUMP_DATA_DIR": str(tmp_path)}
    monkeypatch.setattr("sys.stdin", io.StringIO(line(new_key())))
    assert main(["set-owner", "--user", "alice"], env) == 0
    monkeypatch.setattr("sys.stdin", io.StringIO(line(new_key(), "parent") + "\n"))
    assert main(["add-key", "--user", "parent-sump"], env) == 0
    assert "parent-sump may log in (ssh-ed25519 SHA256:" in capsys.readouterr().out
    assert UserStore(tmp_path).owner() == "alice"
    assert len(UserStore(tmp_path).keys("parent-sump")) == 1
    monkeypatch.setattr("sys.stdin", io.StringIO("not a key"))
    assert main(["add-key", "--user", "parent-sump"], env) == 1


def test_TEST_000334_the_remove_user_command_removes_a_parent_not_the_owner(
    tmp_path, monkeypatch, capsys
) -> None:
    """TEST-000334-sJpO9KMY (FR-000334): `remove-user --user NAME` takes the
    user and every key of theirs away; run again it finds nothing to do and
    succeeds (FR-000337); the owner and a bad name are refused."""
    env = {"SUMP_DATA_DIR": str(tmp_path)}
    monkeypatch.setattr("sys.stdin", io.StringIO(line(new_key())))
    assert main(["set-owner", "--user", "alice"], env) == 0
    for _ in range(2):
        monkeypatch.setattr("sys.stdin", io.StringIO(line(new_key())))
        assert main(["add-key", "--user", "parent-0123456789ab"], env) == 0
    capsys.readouterr()
    assert main(["remove-user", "--user", "parent-0123456789ab"], env) == 0
    assert capsys.readouterr().out == "parent-0123456789ab removed\n"
    store = UserStore(tmp_path)
    assert store.users() == ["alice"] and store.keys("parent-0123456789ab") == []
    assert main(["remove-user", "--user", "parent-0123456789ab"], env) == 0
    assert capsys.readouterr().out == "parent-0123456789ab was not a user\n"
    assert main(["remove-user", "--user", "alice"], env) == 1
    assert "the owner cannot be removed" in capsys.readouterr().err
    assert store.owner() == "alice" and len(store.keys("alice")) == 1
    assert main(["remove-user", "--user", "../owner"], env) == 1
    assert (tmp_path / "owner").exists()


# -- the login and the owner routes ------------------------------------------


@pytest.fixture
def sump(tmp_path):
    """The app, its user store with alice as owner, and alice's key."""
    redis_client = fakeredis.aioredis.FakeRedis()
    app = create_app(
        redis_client=redis_client, env={"SUMP_DATA_DIR": str(tmp_path)}, start_ingest=False
    )
    key = new_key()
    app.state.users.set_owner("alice", line(key))
    return app, key, redis_client


async def post(app, path: str, json: dict, token: str | None = None) -> httpx.Response:
    headers = {"Authorization": f"Bearer {token}"} if token else {}
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://sump") as client:
        return await client.post(path, json=json, headers=headers)


async def send(app, method: str, path: str, token: str, json: dict | None = None):
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://sump") as client:
        return await client.request(
            method, path, json=json, headers={"Authorization": f"Bearer {token}"}
        )


async def log_in(app, user: str, key) -> httpx.Response:
    challenge = (await post(app, "/session/challenge", {"user": user})).json()
    assert challenge["namespace"] == LOGIN_NAMESPACE
    assert challenge["expires_in"] == CHALLENGE_SECONDS
    signature = sign(key, challenge["challenge"].encode(), LOGIN_NAMESPACE)
    body = {"user": user, "challenge": challenge["challenge"], "signature": signature}
    return await post(app, "/session/login", body)


async def test_login_issues_a_working_token(sump) -> None:
    app, key, _ = sump
    async with app.router.lifespan_context(app):
        response = await log_in(app, "alice", key)
        assert response.status_code == 200
        body = response.json()
        assert body["user"] == "alice" and body["owner"] is True
        plugins = await send(app, "GET", "/plugins", body["token"])
        assert plugins.status_code == 200


async def test_refusals_all_look_the_same(sump) -> None:
    app, key, _ = sump
    async with app.router.lifespan_context(app):
        stranger = new_key()
        c = (await post(app, "/session/challenge", {"user": "alice"})).json()["challenge"]
        wrong_key = await post(
            app,
            "/session/login",
            {
                "user": "alice",
                "challenge": c,
                "signature": sign(stranger, c.encode(), LOGIN_NAMESPACE),
            },
        )
        reused = await post(
            app,
            "/session/login",
            {"user": "alice", "challenge": c, "signature": sign(key, c.encode(), LOGIN_NAMESPACE)},
        )
        c2 = (await post(app, "/session/challenge", {"user": "bob"})).json()["challenge"]
        other_user = await post(
            app,
            "/session/login",
            {
                "user": "alice",
                "challenge": c2,
                "signature": sign(key, c2.encode(), LOGIN_NAMESPACE),
            },
        )
        unknown_user = await log_in(app, "carol", key)
        made_up = await post(
            app, "/session/login", {"user": "alice", "challenge": "x", "signature": "y"}
        )
    for response in (wrong_key, reused, other_user, unknown_user, made_up):
        assert response.status_code == 401
        assert response.json() == {"detail": "login refused"}


async def test_a_challenge_expires(sump) -> None:
    app, key, redis_client = sump
    async with app.router.lifespan_context(app):
        c = (await post(app, "/session/challenge", {"user": "alice"})).json()["challenge"]
        keys = await redis_client.keys("sump:challenge:*")
        assert 0 < await redis_client.ttl(keys[0]) <= CHALLENGE_SECONDS
        await redis_client.delete(*keys)  # as if 60 s had passed
        late = await post(
            app,
            "/session/login",
            {"user": "alice", "challenge": c, "signature": sign(key, c.encode(), LOGIN_NAMESPACE)},
        )
    assert late.status_code == 401


async def test_a_corrupt_key_store_answers_503_and_is_left_alone(sump, tmp_path) -> None:
    app, key, _ = sump
    path = tmp_path / "keys" / "alice.authorized_keys"
    path.write_text("ssh-ed25519 garbage!!\n")
    async with app.router.lifespan_context(app):
        response = await log_in(app, "alice", key)
    assert response.status_code == 503
    assert path.read_text() == "ssh-ed25519 garbage!!\n"


async def test_the_owner_manages_users_and_others_cannot(sump) -> None:
    app, key, _ = sump
    async with app.router.lifespan_context(app):
        owner = (await log_in(app, "alice", key)).json()["token"]
        bob_key = new_key()
        added = await send(
            app, "POST", "/users/bob/keys", owner, {"public_key": line(bob_key, "bob@desk")}
        )
        assert added.status_code == 201
        assert added.json()["fingerprint"] == public_key_of(bob_key).fingerprint
        bob = (await log_in(app, "bob", bob_key)).json()
        assert bob["owner"] is False
        for method, path, body in [
            ("GET", "/users", None),
            ("POST", "/users/bob/keys", {"public_key": line(new_key())}),
            ("DELETE", f"/users/alice/keys/{public_key_of(key).fingerprint}", None),
        ]:
            assert (await send(app, method, path, bob["token"], body)).status_code == 403
        listing = (await send(app, "GET", "/users", owner)).json()
        assert listing["owner"] == "alice"
        assert [u["user"] for u in listing["users"]] == ["alice", "bob"]
        fingerprint = public_key_of(bob_key).fingerprint
        removed = await send(app, "DELETE", f"/users/bob/keys/{fingerprint}", owner)
        assert removed.status_code == 204
        last = await send(
            app, "DELETE", f"/users/alice/keys/{public_key_of(key).fingerprint}", owner
        )
        assert last.status_code == 409
        bad = await send(app, "POST", "/users/bob/keys", owner, {"public_key": "nonsense"})
        assert bad.status_code == 422


async def test_a_bad_user_name_gets_no_challenge(sump) -> None:
    app, _, _ = sump
    async with app.router.lifespan_context(app):
        response = await post(app, "/session/challenge", {"user": "../etc"})
    assert response.status_code == 422


# -- a shared Sump's users: join order, leaving (br-SUMP-000013-sJpO9KMY) ------


def test_users_are_kept_in_the_order_they_joined(tmp_path) -> None:
    """FR-000369-sJpO9KMY: the order ownership passes in; users from before
    the `joined` file follow, the owner first."""
    store = UserStore(tmp_path)
    store.set_owner("zoe", line(new_key()))
    store.add_key("carol", line(new_key()))
    store.add_key("bob", line(new_key()))
    store.add_key("carol", line(new_key()))  # a second key: still joined second
    assert store.order() == ["zoe", "carol", "bob"]
    assert store.order(frozenset({"carol"})) == ["zoe", "bob"]
    (tmp_path / "joined").unlink()
    assert store.order() == ["zoe", "bob", "carol"]


def test_leaving_removes_the_users_keys_and_passes_ownership_on(tmp_path) -> None:
    """FR-000369-sJpO9KMY: a user leaves with every key; the owner's leaving
    makes the earliest other joiner the owner; the last user stays."""
    store = UserStore(tmp_path)
    store.set_owner("alice", line(new_key()))
    store.add_key("parent-0123456789ab", line(new_key()))
    store.add_key("bob", line(new_key()))
    store.add_key("carol", line(new_key()))
    assert store.leave("carol") is None
    assert store.keys("carol") == [] and store.owner() == "alice"
    ignore = frozenset({"parent-0123456789ab"})
    assert store.leave("alice", ignore) == "bob"
    assert store.owner() == "bob" and store.keys("alice") == []
    with pytest.raises(UserError, match="last user"):
        store.leave("bob", ignore)
    with pytest.raises(LookupError):
        store.leave("alice")
    assert store.order(ignore) == ["bob"]


def test_the_add_key_command_says_when_the_key_was_there(tmp_path, monkeypatch, capsys) -> None:
    """FR-000368-sJpO9KMY: joining again with the same key is told so."""
    env = {"SUMP_DATA_DIR": str(tmp_path)}
    key = line(new_key())
    for expected in ("bob may log in", "bob already had this key"):
        monkeypatch.setattr(sys, "stdin", io.StringIO(key))
        assert main(["add-key", "--user", "bob"], env) == 0
        assert capsys.readouterr().out.startswith(expected)


async def test_the_summary_says_whether_the_caller_is_alone(sump) -> None:
    """FR-000370-sJpO9KMY: only a Sump's only user removes it or changes its host."""
    app, key, _ = sump
    async with app.router.lifespan_context(app):
        alice = (await log_in(app, "alice", key)).json()["token"]
        alone = (await send(app, "GET", "/users/summary", alice)).json()
        assert alone == {
            "owner": "alice",
            "users": 1,
            "alone": True,
            "you": "alice",
            "private": False,
            "deployer": None,
            "kept": False,
        }
        bob_key = new_key()
        app.state.users.add_key("bob", line(bob_key))
        bob = (await log_in(app, "bob", bob_key)).json()["token"]
        for name, token in (("alice", alice), ("bob", bob)):
            shared = (await send(app, "GET", "/users/summary", token)).json()
            assert shared == {
                "owner": "alice",
                "users": 2,
                "alone": False,
                "you": name,
                "private": False,
                "deployer": None,
                "kept": False,
            }


async def test_a_user_leaves_with_their_streams_and_sessions(sump) -> None:
    """FR-000369-sJpO9KMY: leaving removes the streams the user made and their
    keys, ends their sessions, and leaves everyone else's alone."""
    from correlate_sump.streams import Followed, StreamDef

    app, key, _ = sump
    async with app.router.lifespan_context(app):
        bob_key = new_key()
        app.state.users.add_key("bob", line(bob_key))
        store = app.state.streams.store()
        store.add(StreamDef("ssh:bob@h1:22", "ssh", "bob", "h1"), created_by="bob")
        store.add(StreamDef("ssh:alice@h2:22", "ssh", "alice", "h2"), created_by="alice")
        store.set_followed("self", Followed(["web"], []), "bob")
        bob = (await log_in(app, "bob", bob_key)).json()["token"]
        left = await send(app, "DELETE", "/users/me", bob)
        assert left.status_code == 200, left.text
        assert left.json() == {"owner": "alice", "new_owner": None}
        assert [s.id for s in store.streams()] == ["ssh:alice@h2:22"]
        # Their set of "self" goes too (FR-000372-sJpO9KMY).
        assert store.followed("self", "bob").containers == []
        assert app.state.users.keys("bob") == []
        assert (await send(app, "GET", "/plugins", bob)).status_code == 401
        assert (await log_in(app, "bob", bob_key)).status_code == 401


async def test_the_owner_leaving_hands_the_sump_to_the_earliest_joiner(sump) -> None:
    """FR-000369-sJpO9KMY: the earliest joiner owns it; the last user cannot leave."""
    app, key, _ = sump
    async with app.router.lifespan_context(app):
        bob_key, carol_key = new_key(), new_key()
        app.state.users.add_key("bob", line(bob_key))
        app.state.users.add_key("carol", line(carol_key))
        alice = (await log_in(app, "alice", key)).json()["token"]
        left = await send(app, "DELETE", "/users/me", alice)
        assert left.json() == {"owner": "bob", "new_owner": "bob"}
        bob = (await log_in(app, "bob", bob_key)).json()
        assert bob["owner"] is True
        assert (await send(app, "DELETE", "/users/me", bob["token"])).status_code == 200
        carol = (await log_in(app, "carol", carol_key)).json()["token"]
        last = await send(app, "DELETE", "/users/me", carol)
        assert last.status_code == 409 and "last user" in last.json()["detail"]
        assert app.state.users.owner() == "carol"


async def test_a_user_whose_stream_has_a_sub_sump_does_not_leave_yet(sump) -> None:
    """FR-000369-sJpO9KMY: that sub-Sump is deleted or kept running first."""
    from correlate_sump.streams import StreamDef

    app, key, _ = sump
    async with app.router.lifespan_context(app):
        bob_key = new_key()
        app.state.users.add_key("bob", line(bob_key))
        store = app.state.streams.store()
        store.add(StreamDef("ssh:bob@h1:22", "ssh", "bob", "h1"), created_by="bob")
        store.set_secondary("ssh:bob@h1:22", {"host": "h1"})
        bob = (await log_in(app, "bob", bob_key)).json()["token"]
        refused = await send(app, "DELETE", "/users/me", bob)
        assert refused.status_code == 409 and "sub-Sump" in refused.json()["detail"]
        assert app.state.users.keys("bob") != [] and len(store.streams()) == 1


def test_only_user_refuses_while_others_use_the_sump(tmp_path, capsys) -> None:
    """FR-000370-sJpO9KMY: the host asks this before removing the Sump or
    changing its host; a sub-Sump's parent does not count."""
    env = {"SUMP_DATA_DIR": str(tmp_path)}
    store = UserStore(tmp_path)
    store.set_owner("alice", line(new_key()))
    assert main(["only-user", "--user", "alice"], env) == 0
    (tmp_path / "parent.json").write_text('{"parent_user": "parent-0123456789ab"}')
    store.add_key("parent-0123456789ab", line(new_key()))
    assert main(["only-user", "--user", "alice"], env) == 0
    store.add_key("bob", line(new_key()))
    assert main(["only-user", "--user", "alice"], env) == 3
    assert "1 other user(s)" in capsys.readouterr().err


# -- kept on its host (br-SUMP-000016-sJpO9KMY) ------------------------------


def test_TEST_000412_the_deployer_is_recorded_once_and_a_kept_sump_needs_one(tmp_path) -> None:
    """TEST-000412-sJpO9KMY: the deployer is never replaced (not passed on), a
    Sump with none cannot be kept, and kept is on or off."""
    store = UserStore(tmp_path)
    store.set_owner("alice", line(new_key()))
    assert (store.deployer(), store.kept()) == (None, False)
    with pytest.raises(UserError, match="no deployer"):
        store.set_kept(True)
    store.set_deployer("alice")
    store.set_deployer("alice")
    with pytest.raises(UserError, match="alice deployed this Sump"):
        store.set_deployer("bob")
    store.set_kept(True)
    assert (store.deployer(), store.kept()) == ("alice", True)
    store.set_kept(False)
    assert store.kept() is False


def test_TEST_000412_a_kept_sump_is_removed_by_its_deployer_alone(tmp_path, capsys) -> None:
    """TEST-000412-sJpO9KMY: `may-remove` exits 5 for anyone but the deployer of a
    kept Sump, 6 for the deployer without --remove-kept, 3 while others use
    it, 0 for the deployer once alone; the
    deployer does not leave it while it is kept, and keeps the record when
    ownership passes on."""
    env = {"SUMP_DATA_DIR": str(tmp_path)}
    store = UserStore(tmp_path)
    store.set_owner("alice", line(new_key()))
    assert main(["set-deployer", "--user", "alice", "--keep"], env) == 0
    assert "alice deployed this Sump; kept on its host" in capsys.readouterr().out
    store.add_key("bob", line(new_key()))
    assert main(["may-remove", "--user", "bob"], env) == 5
    assert "kept on its host by alice" in capsys.readouterr().err
    assert main(["may-remove", "--user", "alice"], env) == 6
    assert main(["may-remove", "--user", "alice", "--remove-kept"], env) == 3
    with pytest.raises(UserError, match="Don't Keep on Host first"):
        store.leave("alice")
    store.set_kept(False)
    assert store.leave("alice") == "bob"
    assert (store.owner(), store.deployer()) == ("bob", "alice")
    assert main(["may-remove", "--user", "bob"], env) == 0


async def test_TEST_000412_only_the_deployer_keeps_a_sump_over_http(sump) -> None:
    """TEST-000412-sJpO9KMY: the summary names the deployer and whether it is
    kept; only the deployer changes it (an owner with no deployer recorded
    becomes it); the deployer of a kept Sump cannot leave it, nothing removed."""
    from correlate_sump.streams import StreamDef

    app, key, _ = sump
    async with app.router.lifespan_context(app):
        bob_key = new_key()
        app.state.users.add_key("bob", line(bob_key))
        alice = (await log_in(app, "alice", key)).json()["token"]
        bob = (await log_in(app, "bob", bob_key)).json()["token"]
        refused = await send(app, "PUT", "/users/kept", bob, {"kept": True})
        assert refused.status_code == 403
        kept = await send(app, "PUT", "/users/kept", alice, {"kept": True})
        assert kept.json() == {"deployer": "alice", "kept": True}
        summary = (await send(app, "GET", "/users/summary", bob)).json()
        assert (summary["deployer"], summary["kept"]) == ("alice", True)
        assert (await send(app, "PUT", "/users/kept", bob, {"kept": False})).status_code == 403
        store = app.state.streams.store()
        store.add(StreamDef("ssh:alice@h2:22", "ssh", "alice", "h2"), created_by="alice")
        left = await send(app, "DELETE", "/users/me", alice)
        assert left.status_code == 409 and "Don't Keep on Host" in left.json()["detail"]
        assert [s.id for s in store.streams()] == ["ssh:alice@h2:22"]
        assert app.state.users.keys("alice") != []
        off = await send(app, "PUT", "/users/kept", alice, {"kept": False})
        assert off.json() == {"deployer": "alice", "kept": False}
        assert (await send(app, "DELETE", "/users/me", alice)).status_code == 200
