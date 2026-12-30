"""A private Sump's access key (br-SUMP-000014-sJpO9KMY, REQ-000121-sJpO9KMY):
made at the install and shown once, kept as a hash, replaced by the owner
only; joining with it adds a new user's key, a wrong key is refused and
slowed (TEST-000377-sJpO9KMY, TEST-000378-sJpO9KMY)."""

import io
import logging
import os
import stat
import sys

import fakeredis.aioredis
import httpx
import pytest
from cryptography.hazmat.primitives.asymmetric import ed25519

from correlate_sump.access import AccessKeyStore, JoinThrottle
from correlate_sump.access import main as access_main
from correlate_sump.app import create_app
from correlate_sump.sshsig import LOGIN_NAMESPACE, public_key_of, sign
from correlate_sump.users import UserStore
from correlate_sump.users import main as users_main

POSIX = sys.platform != "win32"


def new_key():
    return ed25519.Ed25519PrivateKey.generate()


def line(key) -> str:
    return public_key_of(key).line()


# -- the store and the throttle ------------------------------------------------


def test_a_new_key_is_random_long_and_kept_only_as_a_hash(tmp_path) -> None:
    store = AccessKeyStore(tmp_path)
    assert not store.is_private() and not store.check("anything")
    key = store.new()
    assert len(key) >= 32 and store.is_private()
    kept = (tmp_path / "access_key").read_text()
    assert key not in kept and kept.startswith("sha256:")
    assert store.check(key) and not store.check(key + "x") and not store.check("")
    if POSIX:
        assert stat.S_IMODE(os.stat(tmp_path / "access_key").st_mode) & 0o077 == 0
    assert store.new() != key


def test_replacing_the_key_refuses_the_old_one(tmp_path) -> None:
    store = AccessKeyStore(tmp_path)
    old = store.new()
    new = store.new()
    assert store.check(new) and not store.check(old)


def test_the_new_command_prints_the_key_once(tmp_path, capsys) -> None:
    assert access_main(["new"], {"SUMP_DATA_DIR": str(tmp_path)}) == 0
    key = capsys.readouterr().out.strip()
    assert AccessKeyStore(tmp_path).check(key)


async def test_wrong_tries_wait_longer_each_time_and_start_over_when_quiet() -> None:
    now = [100.0]
    slept: list[float] = []

    async def sleep(seconds: float) -> None:
        slept.append(seconds)
        now[0] += seconds

    throttle = JoinThrottle(cap=4.0, quiet=60.0, clock=lambda: now[0], sleep=sleep)
    for _ in range(5):
        assert not await throttle.attempt(lambda: False)
    assert slept == [1.0, 2.0, 4.0, 4.0]
    assert await throttle.attempt(lambda: True)
    assert slept[-1] == 4.0
    now[0] += 61
    assert throttle.wait() == 0.0
    assert not await throttle.attempt(lambda: False)
    assert throttle.wait() == 1.0


def test_add_key_from_the_host_refuses_a_new_user_on_a_private_sump(
    tmp_path, monkeypatch, capsys
) -> None:
    """br-SUMP-000014-sJpO9KMY: not joined from its host; a user already in
    still adds a key there (Reconnect… from another machine)."""
    env = {"SUMP_DATA_DIR": str(tmp_path)}
    UserStore(tmp_path).set_owner("alice", line(new_key()))
    AccessKeyStore(tmp_path).new()
    monkeypatch.setattr("sys.stdin", io.StringIO(line(new_key())))
    assert users_main(["add-key", "--user", "bob"], env) == 4
    assert "private Log Sump" in capsys.readouterr().err
    assert UserStore(tmp_path).keys("bob") == []
    monkeypatch.setattr("sys.stdin", io.StringIO(line(new_key())))
    assert users_main(["add-key", "--user", "alice"], env) == 0
    assert len(UserStore(tmp_path).keys("alice")) == 2


# -- the routes ----------------------------------------------------------------


@pytest.fixture
def sump(tmp_path):
    """A private Sump owned by alice: the app, alice's key, the access key."""
    app = create_app(
        redis_client=fakeredis.aioredis.FakeRedis(),
        env={"SUMP_DATA_DIR": str(tmp_path)},
        start_ingest=False,
    )
    key = new_key()
    app.state.users.set_owner("alice", line(key))
    slept: list[float] = []

    async def sleep(seconds: float) -> None:
        slept.append(seconds)

    app.state.join_throttle.sleep = sleep
    return app, key, app.state.access.new(), slept


async def call(app, method: str, path: str, json: dict | None = None, token: str | None = None):
    headers = {"Authorization": f"Bearer {token}"} if token else {}
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://sump") as client:
        return await client.request(method, path, json=json, headers=headers)


async def log_in(app, user: str, key) -> str:
    challenge = (await call(app, "POST", "/session/challenge", {"user": user})).json()
    signature = sign(key, challenge["challenge"].encode(), LOGIN_NAMESPACE)
    body = {"user": user, "challenge": challenge["challenge"], "signature": signature}
    answer = await call(app, "POST", "/session/login", body)
    assert answer.status_code == 200, answer.text
    return answer.json()["token"]


async def test_TEST_000378_joining_with_the_key_adds_a_new_user(sump, caplog) -> None:
    app, _, access_key, _ = sump
    bob = new_key()
    caplog.set_level(logging.INFO)
    async with app.router.lifespan_context(app):
        joined = await call(
            app,
            "POST",
            "/join",
            {"user": "bob", "public_key": line(bob), "access_key": access_key},
        )
        assert joined.status_code == 201, joined.text
        assert joined.json() == {"user": "bob", "owner": "alice"}
        token = await log_in(app, "bob", bob)
        summary = (await call(app, "GET", "/users/summary", token=token)).json()
        assert summary == {
            "owner": "alice",
            "users": 2,
            "alone": False,
            "you": "bob",
            "private": True,
            "deployer": None,
            "kept": False,
        }
    assert "bob joined with the access key" in caplog.text
    assert access_key not in caplog.text


async def test_TEST_000378_a_wrong_key_is_refused_slowed_and_changes_nothing(sump) -> None:
    app, _, access_key, slept = sump
    async with app.router.lifespan_context(app):
        for _ in range(3):
            wrong = await call(
                app,
                "POST",
                "/join",
                {"user": "eve", "public_key": line(new_key()), "access_key": "guess"},
            )
            assert wrong.status_code == 403 and wrong.json()["detail"] == "wrong access key"
        assert slept == [1.0, 2.0]
        assert app.state.users.keys("eve") == []
        # The right key still works after, once its wait is over.
        right = await call(
            app,
            "POST",
            "/join",
            {"user": "bob", "public_key": line(new_key()), "access_key": access_key},
        )
        assert right.status_code == 201
        assert slept == [1.0, 2.0, 4.0]


async def test_the_key_never_lets_anyone_into_a_taken_name(sump) -> None:
    app, _, access_key, _ = sump
    async with app.router.lifespan_context(app):
        taken = await call(
            app,
            "POST",
            "/join",
            {"user": "alice", "public_key": line(new_key()), "access_key": access_key},
        )
        assert taken.status_code == 409
        assert len(app.state.users.keys("alice")) == 1


async def test_a_shared_sump_is_not_joined_with_a_key(tmp_path) -> None:
    app = create_app(
        redis_client=fakeredis.aioredis.FakeRedis(),
        env={"SUMP_DATA_DIR": str(tmp_path)},
        start_ingest=False,
    )
    key = new_key()
    app.state.users.set_owner("alice", line(key))
    async with app.router.lifespan_context(app):
        answer = await call(
            app,
            "POST",
            "/join",
            {"user": "bob", "public_key": line(new_key()), "access_key": "x"},
        )
        assert answer.status_code == 404
        token = await log_in(app, "alice", key)
        assert (await call(app, "POST", "/access-key", token=token)).status_code == 404


async def test_TEST_000377_the_owner_alone_replaces_the_key(sump) -> None:
    app, alice_key, old, _ = sump
    bob = new_key()
    async with app.router.lifespan_context(app):
        await call(
            app, "POST", "/join", {"user": "bob", "public_key": line(bob), "access_key": old}
        )
        bob_token = await log_in(app, "bob", bob)
        refused = await call(app, "POST", "/access-key", token=bob_token)
        assert refused.status_code == 403
        alice = await log_in(app, "alice", alice_key)
        replaced = await call(app, "POST", "/access-key", token=alice)
        assert replaced.status_code == 200
        new = replaced.json()["access_key"]
        assert new != old
        with_old = await call(
            app,
            "POST",
            "/join",
            {"user": "carol", "public_key": line(new_key()), "access_key": old},
        )
        assert with_old.status_code == 403
        with_new = await call(
            app,
            "POST",
            "/join",
            {"user": "carol", "public_key": line(new_key()), "access_key": new},
        )
        assert with_new.status_code == 201
        # bob, already in, stays.
        assert (await call(app, "GET", "/users/summary", token=bob_token)).status_code == 200
        # The key cannot be read back.
        for path in ("/access-key", "/users/summary"):
            answer = await call(app, "GET", path, token=alice)
            assert new not in answer.text
