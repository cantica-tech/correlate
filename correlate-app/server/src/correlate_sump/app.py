"""The Sump's FastAPI app (REQ-000004-sJpO9KMY Requirement 4).

Serves `GET /health`, `GET /records` (br-RECORD-000003-sJpO9KMY),
`GET /records/since` (FR-000326: entries after an entry id, for a parent's
replication),
`GET /plugins` (br-PLUGIN-000003-sJpO9KMY) and `GET /federation/info`
(FR-000320: its version, clock and parent marker), runs the ingest adapter
Fluent Bit forwards records to (br-RECORD-000001-sJpO9KMY), and loads `sump.plugins`
entry points, letting them add routes; `SUMP_DISABLED_PLUGINS` and
`SUMP_DISABLE_PLUGIN_AUTOLOAD` turn plugins off (br-PLUGIN-000002-sJpO9KMY).
Every route but `GET /health` and the login needs a session token
(`SessionGuard`, br-CONN-000004-sJpO9KMY): a user logs in by signing a
challenge with an SSH key (`POST /session/challenge`, `POST /session/login`,
br-CONN-000007-sJpO9KMY), and `POST /session/logout` revokes the token. On
a sub-Sump, its parent's user may only read, follow and pause "self", and
log out (`federation.parent_may`, br-FED-000011, FR-000335), checked by the
same guard for every route. The owner manages users' keys under `/users`;
any user reads how many use the Sump (`GET /users/summary`) and leaves it
(`DELETE /users/me`, br-SUMP-000013-sJpO9KMY). A private Sump is joined
with its access key without a session (`POST /join`), and its owner replaces
that key (`POST /access-key`, br-SUMP-000014-sJpO9KMY). A user upgrading
the Sump says so first (`POST /upgrade/notice`, `{"to", "by"}`) and may take
it back (`DELETE /upgrade/notice`); while the notice stands and this Sump is
not yet at `to`, `GET /health` carries it as `upgrading`, so other users'
apps show the Sump paused (FEAT-000102-sJpO9KMY). The Sump
also listens on 127.0.0.1 only (br-SUMP-000009-sJpO9KMY).

Written fresh rather than ported: correlator's `app.py` also carried
federation, mesh, promotion, exports and a static-token auth. One fix over it:
correlator collected plugin routes when the app was built but discovered
plugins only at startup, so an installed plugin's routes never appeared; here
discovery comes first.
"""

from __future__ import annotations

import json
import logging
import os
import time
from collections.abc import AsyncGenerator, Callable, Mapping
from contextlib import asynccontextmanager
from datetime import UTC, datetime
from typing import Annotated, Any

import redis.asyncio as redis
from fastapi import Depends, FastAPI, HTTPException, Query, Request, Response
from fastapi.responses import PlainTextResponse
from pydantic import BaseModel, Field
from starlette.responses import JSONResponse
from starlette.types import ASGIApp, Receive, Scope, Send

from correlate_sump import __version__
from correlate_sump.access import AccessKeyStore, JoinThrottle
from correlate_sump.buckets import query_buckets
from correlate_sump.federation import (
    CURRENT_USER,
    PARENT_REFUSAL,
    Federated,
    FederatedRedis,
    parent_may,
    parent_user,
    read_parent,
)
from correlate_sump.identity import sump_identity
from correlate_sump.ingest import (
    DEFAULT_HOST,
    DEFAULT_PORT,
    JOIN_HOLD_S,
    IngestAdapter,
    maxlen_from_env,
    run_ingest_server,
)
from correlate_sump.logs import find_row, log_density, log_page, nearest_row
from correlate_sump.otel import SumpMetrics
from correlate_sump.plugins import PluginManager
from correlate_sump.records import (
    DEFAULT_LIMIT,
    MAX_LIMIT,
    QueryError,
    query_records,
    records_since,
)
from correlate_sump.runtime import PluginRuntime, health_interval_from_env
from correlate_sump.segment import segment
from correlate_sump.selflog import install as keep_recent_lines
from correlate_sump.selflog import own_log
from correlate_sump.sessions import (
    CHALLENGE_SECONDS,
    CorruptSessionStore,
    Session,
    SessionStore,
    session_limits_from_env,
)
from correlate_sump.span import data_range
from correlate_sump.sshsig import LOGIN_NAMESPACE, SignatureError, verify
from correlate_sump.stream_routes import add_stream_routes, request_user
from correlate_sump.streams import StreamRefused, StreamRegistry
from correlate_sump.users import (
    CorruptKeyStore,
    UserError,
    UserStore,
    check_user_name,
    data_dir_from_env,
)

logger = logging.getLogger(__name__)

#: Where Redis is, inside the Sump's container by default.
DEFAULT_REDIS_URL = "redis://127.0.0.1:6379/0"

#: Values of `SUMP_DISABLE_PLUGIN_AUTOLOAD` that turn autoloading off.
TRUE_VALUES = frozenset({"1", "true", "yes", "on"})


def plugin_settings(env: Mapping[str, str]) -> tuple[list[str], bool]:
    """The plugins to turn off (`SUMP_DISABLED_PLUGINS`, comma-separated) and
    whether to load none (`SUMP_DISABLE_PLUGIN_AUTOLOAD`)."""
    disabled = [name.strip() for name in env.get("SUMP_DISABLED_PLUGINS", "").split(",")]
    autoload_off = env.get("SUMP_DISABLE_PLUGIN_AUTOLOAD", "").strip().lower() in TRUE_VALUES
    return [name for name in disabled if name], autoload_off


#: Requests answered without a session token: the Sump's status, and the login.
OPEN_ROUTES = frozenset(
    {
        ("GET", "/health"),
        ("HEAD", "/health"),
        ("POST", "/session/challenge"),
        ("POST", "/session/login"),
        # Joining a private Sump with its access key (FR-000377-sJpO9KMY).
        ("POST", "/join"),
    }
)

#: The one answer to every failed login, whatever the reason (logged instead).
LOGIN_REFUSED = HTTPException(status_code=401, detail="login refused")


class ChallengeRequest(BaseModel):
    """Who wants to log in."""

    user: str


class LoginRequest(BaseModel):
    """A challenge and its `SSHSIG` signature."""

    user: str
    challenge: str
    signature: str


class KeyRequest(BaseModel):
    """A public key, as an `authorized_keys` line."""

    public_key: str


class KeptRequest(BaseModel):
    """Keep the Sump on its host until its deployer removes it, or not
    (br-SUMP-000016-sJpO9KMY)."""

    kept: bool


class JoinRequest(BaseModel):
    """Who joins a private Sump, with which key, and its access key."""

    user: str
    public_key: str
    access_key: str


#: The Redis key of a standing upgrade notice (FEAT-000102-sJpO9KMY).
UPGRADE_KEY = "sump:upgrading"

#: How long an upgrade notice stands, in seconds, should the upgrade never
#: finish nor be taken back (FEAT-000102-sJpO9KMY).
UPGRADE_NOTICE_SECONDS = 1200


class UpgradeNotice(BaseModel):
    """An upgrade about to start (FEAT-000102-sJpO9KMY): the version the Sump
    goes to (`1.2.3`, a pre-release suffix allowed) and who upgrades it."""

    to: str = Field(min_length=1, pattern=r"^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$")
    by: str = Field(min_length=1)


async def read_upgrade_notice(redis_client: Any) -> dict[str, Any] | None:
    """The standing upgrade notice (`to`, `by`, `since`), or None when there is
    none or it cannot be read (FEAT-000102-sJpO9KMY)."""
    raw = await redis_client.get(UPGRADE_KEY)
    if raw is None:
        return None
    try:
        notice = json.loads(raw)
    except (json.JSONDecodeError, UnicodeDecodeError):
        return None
    return notice if isinstance(notice, dict) else None


async def clear_finished_upgrade(redis_client: Any) -> dict[str, Any] | None:
    """The standing upgrade notice while this Sump is not yet at its `to`;
    one whose `to` is this Sump's version is done, so deleted, and None
    answered (FEAT-000102-sJpO9KMY)."""
    notice = await read_upgrade_notice(redis_client)
    if notice is not None and notice.get("to") == __version__:
        await redis_client.delete(UPGRADE_KEY)
        logger.info("upgrade to %s done", __version__)
        return None
    return notice


def bearer_token(scope: Scope) -> str | None:
    """The token of the request's `Authorization: Bearer` header, if any."""
    for name, value in scope.get("headers", []):
        if name == b"authorization":
            scheme, _, token = value.decode("latin-1").partition(" ")
            if scheme.lower() == "bearer" and token.strip():
                return token.strip()
    return None


class SessionGuard:
    """Refuses every request but `OPEN_ROUTES` without a valid session token
    (br-CONN-000004-sJpO9KMY): 401 when missing or not valid, 503 when the
    session store is corrupt (the record is left as it is). The session goes
    to the request's state for the route. Plain ASGI, so streams are untouched.

    On a sub-Sump, a request of its parent's user (`parent_user`, read from
    `parent.json` at each request) that `parent_may` does not list is
    refused 403 here, before any route, a plugin's included (br-FED-000011,
    FR-000335).
    """

    def __init__(
        self,
        app: ASGIApp,
        sessions: SessionStore,
        parent_user: Callable[[], str | None] | None = None,
    ) -> None:
        self.app = app
        self.sessions = sessions
        #: This Sump's parent's user, when it is a sub-Sump (FR-000335).
        self.parent_user = parent_user

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http" or (scope["method"], scope["path"]) in OPEN_ROUTES:
            await self.app(scope, receive, send)
            return
        token = bearer_token(scope)
        session = None
        if token is not None:
            try:
                session = await self.sessions.check(token)
            except CorruptSessionStore as exc:
                logger.error("request refused: corrupt session store: %s", exc)
                response = JSONResponse({"detail": "the session store is corrupt"}, 503)
                await response(scope, receive, send)
                return
        if session is None:
            logger.info(
                "request refused: %s token for %s %s",
                "missing" if token is None else "invalid",
                scope["method"],
                scope["path"],
            )
            response = JSONResponse(
                {"detail": "a valid session token is needed"},
                401,
                headers={"WWW-Authenticate": "Bearer"},
            )
            await response(scope, receive, send)
            return
        if (
            self.parent_user is not None
            and session.user == self.parent_user()
            and not parent_may(scope["method"], scope["path"])
        ):
            logger.info(
                "request refused: %s is this Sump's parent: %s %s",
                session.user,
                scope["method"],
                scope["path"],
            )
            response = JSONResponse({"detail": PARENT_REFUSAL}, 403)
            await response(scope, receive, send)
            return
        scope.setdefault("state", {})["session"] = session
        # The record queries hide by this user (br-STREAM-000007-sJpO9KMY).
        reset = CURRENT_USER.set(session.user)
        try:
            await self.app(scope, receive, send)
        finally:
            CURRENT_USER.reset(reset)


def create_app(
    redis_client: redis.Redis | None = None,
    plugin_manager: PluginManager | None = None,
    env: Mapping[str, str] | None = None,
    start_ingest: bool = True,
) -> FastAPI:
    """Build the Sump app.

    Settings come from `env` (default: the process environment): `REDIS_URL`,
    `SUMP_RECORD_MAXLEN`, `SUMP_INGEST_HOST`/`SUMP_INGEST_PORT` for the ingest
    adapter, `SUMP_PLUGIN_HEALTH_INTERVAL` for plugin health checks, and
    `SUMP_DISABLED_PLUGINS`/`SUMP_DISABLE_PLUGIN_AUTOLOAD` when no
    `plugin_manager` is given, `SUMP_SESSION_IDLE_SECONDS` and
    `SUMP_SESSION_MAX_SECONDS` for session tokens, and `SUMP_DATA_DIR` for
    users and their keys.

    An invalid interval (br-PLUGIN-000008-sJpO9KMY), `SUMP_RECORD_MAXLEN`
    (br-RECORD-000004-sJpO9KMY) or session limit raises `ValueError` here, so
    the Sump refuses to start. Tests pass their own Redis client and
    `start_ingest=False`.
    """
    env = os.environ if env is None else env
    maxlen = maxlen_from_env(env)
    health_interval = health_interval_from_env(env)
    idle_seconds, max_seconds = session_limits_from_env(env)
    redis_client = redis_client or redis.Redis.from_url(env.get("REDIS_URL", DEFAULT_REDIS_URL))
    if plugin_manager is None:
        disabled, autoload_off = plugin_settings(env)
        plugin_manager = PluginManager(disabled=disabled, disable_autoload=autoload_off)
    # A traceback's lines are one record (br-RECORD-000005-sJpO9KMY).
    adapter = IngestAdapter(redis_client, maxlen=maxlen, metrics=SumpMetrics(), hold=JOIN_HOLD_S)
    plugin_manager.ingest_adapter = adapter
    users = UserStore(data_dir_from_env(env))
    access = AccessKeyStore(data_dir_from_env(env))
    throttle = JoinThrottle()

    def _parent_user() -> str | None:
        # On a sub-Sump, its parent's narrow user (br-FED-000011, FR-000335).
        return parent_user(data_dir_from_env(env))

    # Every plugin's data streams, kept and ruled by the core (br-PLUGIN-000010).
    streams = StreamRegistry(data_dir_from_env(env) / "streams.json", users.owner, _parent_user)
    plugin_manager.streams = streams
    ingest_host = env.get("SUMP_INGEST_HOST", DEFAULT_HOST)
    ingest_port = int(env.get("SUMP_INGEST_PORT", DEFAULT_PORT))

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncGenerator[None]:
        # Discover plugins first, then let each add its routes; a clash with a
        # core route or another plugin's stops startup (br-PLUGIN-000004).
        try:
            # An upgrade to this version is done (FEAT-000102-sJpO9KMY).
            await clear_finished_upgrade(redis_client)
        except Exception as exc:  # noqa: BLE001 -- never stops the Sump starting
            logger.warning("upgrade notice unread at startup: %s", exc)
        loaded = await plugin_manager.discover()
        plugin_manager.contribute_routes(app)
        logger.info("plugins loaded: %s", ", ".join(loaded) or "none")
        # Each background task in its own supervisor, plus the health loop
        # (br-PLUGIN-000006 to 000008); stopped before ingestion stops.
        runtime = PluginRuntime(plugin_manager, interval=health_interval)
        plugin_manager.runtime = runtime
        runtime.start()
        try:
            if not start_ingest:
                yield
                return
            server = await run_ingest_server(adapter, host=ingest_host, port=ingest_port)
            async with server:
                try:
                    yield
                finally:
                    await runtime.stop()
            server.close()
            await server.wait_closed()
        finally:
            await runtime.stop()
            # What is held for further lines is stored before the Sump stops.
            await adapter.flush()

    sessions = SessionStore(redis_client, idle_seconds, max_seconds)
    # The Sump's own recent lines, for Ship Logs when Docker cannot be read.
    recent_lines = keep_recent_lines()
    app = FastAPI(title="correlate-sump", version=__version__, lifespan=lifespan)
    app.state.plugin_manager = plugin_manager
    app.state.adapter = adapter
    app.state.sessions = sessions
    app.state.users = users
    #: The access key and how wrong ones are slowed (FR-000376, FR-000377-sJpO9KMY).
    app.state.access = access
    app.state.join_throttle = throttle
    app.state.streams = streams
    app.add_middleware(SessionGuard, sessions=sessions, parent_user=_parent_user)
    add_stream_routes(app, streams)

    identity: list[str] = []  # the Sump's identity, once known

    @app.get("/health")
    async def health() -> dict[str, Any]:
        """The Sump's version, whether Redis answers, its identity (`id`,
        br-PROJ-000008-sJpO9KMY) when it has one, and the standing upgrade
        notice (`upgrading`: `to`, `by`, `since`) while this Sump is not yet
        at its `to` (FEAT-000102-sJpO9KMY)."""
        try:
            redis_up = bool(await redis_client.ping())
        except Exception:  # any failure to reach Redis means "down", not an error page
            redis_up = False
        answer: dict[str, Any] = {"status": "ok", "version": __version__, "redis": redis_up}
        if redis_up:
            try:
                notice = await clear_finished_upgrade(redis_client)
            except Exception as exc:  # noqa: BLE001 -- the notice never breaks /health
                logger.warning("upgrade notice unread: %s", exc)
                notice = None
            if notice is not None:
                answer["upgrading"] = {k: notice.get(k) for k in ("to", "by", "since")}
        if not identity and (made := sump_identity(data_dir_from_env(env))):
            identity.append(made)
        if identity:
            answer["id"] = identity[0]
        return answer

    @app.post("/upgrade/notice")
    async def upgrade_notice(body: UpgradeNotice) -> dict[str, bool]:
        """Say the Sump is about to be upgraded to `to` by `by`
        (FEAT-000102-sJpO9KMY): `GET /health` carries it for
        `UPGRADE_NOTICE_SECONDS` at most, so other users' apps pause."""
        notice = {"to": body.to, "by": body.by, "since": datetime.now(UTC).isoformat()}
        await redis_client.set(UPGRADE_KEY, json.dumps(notice), ex=UPGRADE_NOTICE_SECONDS)
        logger.info("upgrade to %s announced by %s", body.to, body.by)
        return {"ok": True}

    @app.delete("/upgrade/notice")
    async def withdraw_upgrade_notice() -> dict[str, bool]:
        """Take the upgrade notice back (FEAT-000102-sJpO9KMY): the upgrade
        failed or was given up."""
        await redis_client.delete(UPGRADE_KEY)
        logger.info("upgrade notice withdrawn")
        return {"ok": True}

    @app.post("/session/challenge")
    async def challenge(body: ChallengeRequest) -> dict[str, Any]:
        """A single-use challenge to sign (br-CONN-000007); given to any name,
        so it says nothing about which users exist."""
        try:
            check_user_name(body.user)
        except UserError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc
        return {
            "challenge": await sessions.new_challenge(body.user),
            "namespace": LOGIN_NAMESPACE,
            "expires_in": CHALLENGE_SECONDS,
        }

    @app.post("/session/login")
    async def login(body: LoginRequest) -> dict[str, Any]:
        """A session token for a challenge signed with one of the user's keys."""
        issued_to = await sessions.take_challenge(body.challenge)
        if issued_to is None or issued_to != body.user:
            logger.info("login refused for %s: unknown, used or expired challenge", body.user)
            raise LOGIN_REFUSED
        try:
            keys = users.keys(body.user)
        except CorruptKeyStore as exc:
            logger.error("login refused for %s: corrupt key store: %s", body.user, exc)
            raise HTTPException(status_code=503, detail="the key store is corrupt") from exc
        try:
            key = verify(body.signature, body.challenge.encode(), LOGIN_NAMESPACE, keys)
        except SignatureError as exc:
            logger.info("login refused for %s: %s", body.user, exc)
            raise LOGIN_REFUSED from exc
        token = await sessions.issue(body.user)
        logger.info("login: %s with %s", body.user, key.fingerprint)
        return {"token": token, "user": body.user, "owner": body.user == _owner()}

    def _owner() -> str | None:
        try:
            return users.owner()
        except CorruptKeyStore as exc:
            logger.error("corrupt key store: %s", exc)
            raise HTTPException(status_code=503, detail="the key store is corrupt") from exc

    def owner_only(request: Request) -> Session:
        """The caller's session, if the caller owns this Sump; 403 otherwise."""
        session: Session = request.state.session
        if session.user != _owner():
            raise HTTPException(status_code=403, detail="only the Sump's owner can do this")
        return session

    def _key_info(key) -> dict[str, str]:
        return {"type": key.type, "fingerprint": key.fingerprint, "comment": key.comment}

    @app.get("/logs/sump")
    async def sump_log(owner: Session = Depends(owner_only)) -> PlainTextResponse:
        """The Sump's own log, for Ship Logs; its owner only (br-DIAG-000002, REQ-000049)."""
        return PlainTextResponse(await own_log(recent_lines))

    @app.get("/users")
    async def list_users(owner: Session = Depends(owner_only)) -> dict[str, Any]:
        """Every user and their keys' fingerprints (owner only)."""
        try:
            return {
                "owner": users.owner(),
                "users": [
                    {"user": u, "keys": [_key_info(k) for k in users.keys(u)]}
                    for u in users.users()
                ],
            }
        except CorruptKeyStore as exc:
            raise HTTPException(status_code=503, detail="the key store is corrupt") from exc

    @app.post("/users/{user}/keys", status_code=201)
    async def add_user_key(
        user: str, body: KeyRequest, owner: Session = Depends(owner_only)
    ) -> dict[str, str]:
        """Authorize a public key for `user` (owner only)."""
        try:
            key = users.add_key(user, body.public_key)
        except UserError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc
        except CorruptKeyStore as exc:
            raise HTTPException(status_code=503, detail="the key store is corrupt") from exc
        logger.info("%s authorized %s for %s", owner.user, key.fingerprint, user)
        return _key_info(key)

    @app.delete("/users/{user}/keys/{fingerprint:path}", status_code=204)
    async def remove_user_key(
        user: str, fingerprint: str, owner: Session = Depends(owner_only)
    ) -> Response:
        """Remove one of `user`'s keys (owner only); the owner's last key stays."""
        try:
            users.remove_key(user, fingerprint)
        except LookupError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except UserError as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc
        except CorruptKeyStore as exc:
            raise HTTPException(status_code=503, detail="the key store is corrupt") from exc
        logger.info("%s removed %s from %s", owner.user, fingerprint, user)
        return Response(status_code=204)

    def _not_users() -> frozenset[str]:
        # A sub-Sump's parent is a user there, but not one who shares it.
        parent = _parent_user()
        return frozenset({parent}) if parent else frozenset()

    @app.get("/users/summary")
    async def users_summary(request: Request) -> dict[str, Any]:
        """Who owns the Sump, how many use it, and whether the caller is its
        only user: only they may remove it or change its host
        (br-SUMP-000013-sJpO9KMY, FR-000370-sJpO9KMY)."""
        session: Session = request.state.session
        try:
            order = users.order(_not_users())
            owner = users.owner()
            deployer = users.deployer()
            kept = users.kept()
        except CorruptKeyStore as exc:
            raise HTTPException(status_code=503, detail="the key store is corrupt") from exc
        return {
            "owner": owner,
            "users": len(order),
            "alone": order == [session.user],
            # Who asks: the app shows the owner's own entries by it.
            "you": session.user,
            # A private Sump, behind an access key (br-SUMP-000014-sJpO9KMY).
            "private": access.is_private(),
            # Who installed it, and whether it is kept on its host until they
            # remove it (br-SUMP-000016-sJpO9KMY).
            "deployer": deployer,
            "kept": kept,
        }

    @app.put("/users/kept")
    async def set_kept(body: KeptRequest, request: Request) -> dict[str, Any]:
        """Keep the Sump on its host, or not: its deployer only
        (br-SUMP-000016-sJpO9KMY). A Sump from before deployers were recorded
        is its owner's to keep, who then becomes its deployer."""
        session: Session = request.state.session
        try:
            deployer = users.deployer()
            if deployer is None and session.user == users.owner():
                users.set_deployer(session.user)
                deployer = session.user
            if session.user != deployer:
                raise HTTPException(
                    status_code=403, detail="only the user who deployed this Sump can do this"
                )
            users.set_kept(body.kept)
        except UserError as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc
        except CorruptKeyStore as exc:
            raise HTTPException(status_code=503, detail="the key store is corrupt") from exc
        logger.info(
            "%s %s the Sump on its host", session.user, "keeps" if body.kept else "no longer keeps"
        )
        return {"deployer": deployer, "kept": body.kept}

    @app.post("/join", status_code=201)
    async def join(body: JoinRequest) -> dict[str, Any]:
        """Join a private Sump with its access key (FR-000377-sJpO9KMY): the
        caller's public key is added for a new user. A Sump without a key is
        not joined this way (404); a wrong key is refused (403) and the next
        try waits longer; a user name already there is refused (409), so a
        key never lets anyone into another user's name."""
        if not access.is_private():
            raise HTTPException(
                status_code=404, detail="this Sump is not joined with an access key"
            )
        try:
            check_user_name(body.user)
        except UserError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc
        if not await throttle.attempt(lambda: access.check(body.access_key)):
            logger.info("join refused for %s: wrong access key", body.user)
            raise HTTPException(status_code=403, detail="wrong access key")
        try:
            if users.keys(body.user):
                raise HTTPException(
                    status_code=409,
                    detail=f"the user name {body.user} is taken on this Sump; choose another",
                )
            key = users.add_key(body.user, body.public_key)
        except UserError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc
        except CorruptKeyStore as exc:
            raise HTTPException(status_code=503, detail="the key store is corrupt") from exc
        logger.info("%s joined with the access key (%s)", body.user, key.fingerprint)
        return {"user": body.user, "owner": _owner()}

    @app.post("/access-key")
    async def replace_access_key(owner: Session = Depends(owner_only)) -> dict[str, str]:
        """A new access key for this private Sump (FR-000376-sJpO9KMY), its
        owner only, answered this once: the old one joins no one from now on,
        and users already in stay. 404 on a shared Sump."""
        if not access.is_private():
            raise HTTPException(status_code=404, detail="this Sump has no access key")
        key = access.new()
        logger.info("%s replaced the access key", owner.user)
        return {"access_key": key}

    @app.delete("/users/me")
    async def leave(request: Request) -> dict[str, Any]:
        """The caller leaves the Sump (FR-000369-sJpO9KMY): the streams they
        made are removed, then their keys, and their sessions end; when they
        owned it, the earliest joiner owns it. The last user is refused (409:
        they delete the Sump instead), and so is one with a stream that has a
        sub-Sump (409: that sub-Sump is removed or kept running first)."""
        session: Session = request.state.session
        user = session.user
        ignore = _not_users()
        if user in ignore:
            raise HTTPException(status_code=403, detail="a parent Sump does not leave its sub-Sump")
        try:
            if not [u for u in users.order(ignore) if u != user]:
                raise HTTPException(
                    status_code=409,
                    detail="you are this Sump's last user: delete it instead of leaving it",
                )
            # Before anything of theirs goes (br-SUMP-000016-sJpO9KMY).
            if users.kept() and users.deployer() == user:
                raise HTTPException(
                    status_code=409,
                    detail="you keep this Sump on its host: choose Don't Keep on Host first, "
                    "or remove it",
                )
        except CorruptKeyStore as exc:
            raise HTTPException(status_code=503, detail="the key store is corrupt") from exc
        store = streams.store()
        mine = [s for s in store.streams() if store.creator(s.id) == user]
        with_child = [s.label for s in mine if store.secondary(s.id) is not None]
        if with_child:
            raise HTTPException(
                status_code=409,
                detail=f"your data source {with_child[0]} has a sub-Sump: delete it or keep it "
                "running on its own first",
            )
        for stream in mine:
            try:
                streams.remove(stream)
            except StreamRefused as exc:
                logger.warning("%s leaving: %s not removed: %s", user, stream.id, exc.detail)
        # Their followed set of "self" too (FR-000369, FR-000372-sJpO9KMY).
        streams.forget_user(user)
        try:
            new_owner = users.leave(user, ignore)
        except (LookupError, UserError) as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc
        await sessions.revoke_user(user)
        logger.info(
            "%s left this Sump (%d stream(s) removed)%s",
            user,
            len(mine),
            f"; {new_owner} owns it now" if new_owner else "",
        )
        return {"owner": users.owner(), "new_owner": new_owner}

    @app.post("/session/logout", status_code=204)
    async def logout(request: Request) -> Response:
        """Revoke the caller's session token (br-CONN-000004-sJpO9KMY)."""
        token = bearer_token(request.scope)
        if token is not None:
            await sessions.revoke(token)
        return Response(status_code=204)

    @app.get("/plugins")
    async def plugins() -> dict[str, Any]:
        """Every discovered plugin, what became of it (br-PLUGIN-000003) and its
        runtime state, and the data sources of sleeping plugins (br-PLUGIN-000009)."""
        runtime = plugin_manager.runtime
        return {
            "plugins": plugin_manager.report(),
            "unavailable_data_sources": runtime.unavailable_data_sources() if runtime else [],
        }

    @app.get("/federation/info")
    async def federation_info() -> dict[str, Any]:
        """This Sump's version, its clock (epoch ms), and its parent marker,
        or null when it is no sub-Sump (FR-000320, br-FED-000006); any user."""
        return {
            "version": __version__,
            "now": int(time.time() * 1000),
            "parent": read_parent(data_dir_from_env(env)),
        }

    def _federated(source: str) -> Federated | None:
        try:
            return plugin_manager.hook.federated_source(source=source)
        except Exception:  # a plugin's failure must not fail the query
            logger.exception("federation: federated_source(%s) failed", source)
            return None

    def _hidden(source: str, user: str | None) -> bool:
        try:
            # A stream's source by the core's rules, else whatever a plugin says.
            ruled = streams.source_hidden(source, user)
            if ruled is not None:
                return ruled
            return bool(plugin_manager.hook.source_hidden(source=source, user=user))
        except Exception:  # a plugin's failure hides nothing it did not say
            logger.exception("access: source_hidden(%s) failed", source)
            return False

    #: The query routes' Redis: promoted streams joined at their cut
    #: (br-FED-000002), and sources hidden from the caller left out (br-STREAM-000007).
    queries = FederatedRedis(redis_client, _federated, _hidden)

    @app.get("/records")
    async def records(
        source: str,
        kind: str = "both",
        start: Annotated[datetime | None, Query(alias="from")] = None,
        end: Annotated[datetime | None, Query(alias="to")] = None,
        container_id: str | None = None,
        level: str | None = None,
        q: str | None = None,
        log_cursor: str | None = None,
        metric_cursor: str | None = None,
        limit: int = DEFAULT_LIMIT,
    ) -> dict[str, Any]:
        """`source`'s records between `from` and `to` (br-RECORD-000003-sJpO9KMY)."""
        try:
            return await query_records(
                queries,
                source,
                kind=kind,
                start=start,
                end=end,
                container_id=container_id,
                level=level,
                q=q,
                log_cursor=log_cursor,
                metric_cursor=metric_cursor,
                limit=limit,
            )
        except QueryError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc

    @app.get("/records/since")
    async def records_after(
        request: Request,
        source: str,
        kind: str,
        after: str | None = None,
        limit: int = MAX_LIMIT,
    ) -> dict[str, Any]:
        """`source`'s `kind` entries after the entry id `after`, oldest first,
        with their ids, and the oldest id still held (FR-000326,
        br-FED-000007): what a parent replicates. 404 for a source hidden
        from the caller (br-STREAM-000007), 422 for a bad kind, id or limit."""
        if _hidden(source, request_user(request)):
            raise HTTPException(status_code=404, detail=f"no source {source}")
        try:
            return await records_since(redis_client, source, kind, after, limit)
        except QueryError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc

    @app.get("/records/buckets")
    async def record_buckets(
        source: str,
        start: Annotated[datetime, Query(alias="from")],
        end: Annotated[datetime, Query(alias="to")],
        field: Annotated[list[str], Query()],
        buckets: int = 500,
        over: str | None = None,
        mode: str = "max",
    ) -> dict[str, Any]:
        """`source`'s metric values as at most `buckets` maxima, for a chart
        (REQ-000028-sJpO9KMY): `field`s summed, as a percentage of `over`, or
        a counter's rate in `rate` mode."""
        try:
            # `field` repeated, or comma-separated (the app's bridge sends one value).
            fields = [name for item in field for name in item.split(",") if name]
            return await query_buckets(
                queries,
                source,
                fields=fields,
                start=start,
                end=end,
                buckets=buckets,
                over=over,
                mode=mode,
            )
        except QueryError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc

    @app.get("/records/logs")
    async def record_logs(
        source: str,
        start: Annotated[datetime, Query(alias="from")],
        end: Annotated[datetime, Query(alias="to")],
        offset: int = 0,
        limit: int = 200,
        order: str = "newest",
        by: str = "line",
    ) -> dict[str, Any]:
        """`source`'s log rows by index, newest or oldest first, their total
        (REQ-000029-sJpO9KMY) and how many records they are, for a log
        panel's pages; a line each, or a record each `by=record`
        (REQ-000124-sJpO9KMY)."""
        try:
            return await log_page(
                queries,
                source,
                start=start,
                end=end,
                offset=offset,
                limit=limit,
                order=order,
                by=by,
            )
        except QueryError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc

    @app.get("/records/logs/find")
    async def record_logs_find(
        source: str,
        start: Annotated[datetime, Query(alias="from")],
        end: Annotated[datetime, Query(alias="to")],
        q: str,
        from_index: int = -1,
        direction: str = "next",
        order: str = "newest",
        by: str = "line",
    ) -> dict[str, Any]:
        """The next or previous row whose text contains `q` (REQ-000029-sJpO9KMY)."""
        try:
            return await find_row(
                queries,
                source,
                start=start,
                end=end,
                q=q,
                from_index=from_index,
                direction=direction,
                order=order,
                by=by,
            )
        except QueryError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc

    @app.get("/records/logs/at")
    async def record_logs_at(
        source: str,
        start: Annotated[datetime, Query(alias="from")],
        end: Annotated[datetime, Query(alias="to")],
        t: datetime,
        order: str = "newest",
        by: str = "line",
    ) -> dict[str, Any]:
        """The index of `source`'s row nearest `t` (REQ-000030-sJpO9KMY)."""
        try:
            return await nearest_row(queries, source, start=start, end=end, t=t, order=order, by=by)
        except QueryError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc

    @app.get("/records/range")
    async def record_range(sources: str) -> dict[str, Any]:
        """The earliest and latest record of `sources`, comma-separated
        (REQ-000031-sJpO9KMY), for the live view's navigator."""
        try:
            return await data_range(queries, [s for s in sources.split(",") if s])
        except QueryError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc

    @app.get("/records/segment")
    async def record_segment(
        sources: str,
        start: Annotated[datetime, Query(alias="from")],
        end: Annotated[datetime, Query(alias="to")],
        host: str | None = None,
    ) -> dict[str, Any]:
        """A recording's segment of `sources` (comma-separated) and `host` over
        a range, in the recording format's shapes (REQ-000037-sJpO9KMY)."""
        try:
            names = [s for s in sources.split(",") if s]
            return await segment(queries, names, host=host or None, start=start, end=end)
        except QueryError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc

    @app.get("/records/density")
    async def record_density(
        source: str,
        start: Annotated[datetime, Query(alias="from")],
        end: Annotated[datetime, Query(alias="to")],
        buckets: int = 500,
    ) -> dict[str, Any]:
        """How many log rows of `source` fall in each bucket (REQ-000029-sJpO9KMY)."""
        try:
            return await log_density(queries, source, start=start, end=end, buckets=buckets)
        except QueryError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc

    return app
