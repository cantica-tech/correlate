"""The SSH plugin's sub-Sump routes, behind the Sump's session; the data
streams' routes are the core's (`correlate_sump.stream_routes`,
br-PLUGIN-000010-sJpO9KMY):

- `POST /children` (`stream`, `owner_key`): create a sub-Sump on an SSH
  stream's host (br-FED-000001 as amended, FR-000319, FR-000321, FR-000371);
  the stream's creator only, and never on a sub-Sump (br-FED-000006, FR-000320). Answers
  `{"child": Child}`.
- `POST /streams/{id}/promote` (`owner_key`): the same, kept as an alias for
  one release; answers `{"secondary": Child}`.
- `GET /children`, `GET /children/{id}`: the sub-Sumps whose stream the
  caller may see, with their state (FR-000321, br-FED-000004).
- `DELETE /children/{id}?mode=uninstall`: take one down on its host and
  collect its stream here again; its stream's creator only (FR-000322, br-FED-000008,
  br-SUMP-000004). Answers 204.
- `DELETE /children/{id}?mode=detach`: leave it running on its own, without
  this Sump's user or marker, and collect its stream here again; its
  stream's creator only (FR-000334, br-FED-000009, br-FED-000011). Answers 204.
- `POST /children/{id}/upgrade`: bring it to this Sump's version, its data
  kept; its stream's creator only (FR-000333, br-FED-000010). Answers `{"child": Child}`.
- `PUT /children/{id}/followed` (`containers`, `services`): what it follows
  on its host, set through this Sump; the stream's creator
  (FR-000336, br-STREAM-000008). Answers the child's `{containers, services}`.

For anyone else, a sub-Sump is as absent as its stream (404, FR-000371).

Lifecycle steps (upgrade, detach, uninstall) run one at a time per child:
409 while another runs or waits to be finished (FR-000337). A host failure
answers 502 with `{"step", "message", "container_remains"}`, the child kept.
- `GET /streams/{id}/secondary`: the secondary, and whether it answers the
  parent (br-FED-000002).
"""

from __future__ import annotations

import logging
from typing import TYPE_CHECKING, Any

from fastapi import HTTPException, Request, Response
from pydantic import BaseModel

from correlate_sump.stream_routes import FollowedSet, request_user, visible
from correlate_sump.streams import StreamError, check_names
from sump_plugin_ssh.children import SUB_SUMP_REFUSAL, stored_record
from sump_plugin_ssh.promote import LifecycleError, PromoteError
from sump_plugin_ssh.secondary import SecondaryError
from sump_plugin_ssh.streams import Followed

if TYPE_CHECKING:
    from sump_plugin_ssh.plugin import SumpPluginSSH

logger = logging.getLogger(__name__)

#: Who may create or change a sub-Sump: its stream's creator (br-FED-000001 as amended).
CREATOR_ONLY = "only who added this data stream can {what}"


class Promote(BaseModel):
    """The alias's body: the promoting user's public key."""

    #: The promoting user's public key (an OpenSSH line): the secondary's owner's.
    owner_key: str


class NewChild(BaseModel):
    """`POST /children`'s body (FR-000321)."""

    #: The SSH stream whose host gets the sub-Sump.
    stream: str
    #: The creating user's public key (an OpenSSH line): the sub-Sump's owner's.
    owner_key: str


def add_promote_routes(app: Any, plugin: SumpPluginSSH) -> None:
    """Add the sub-Sump routes to the Sump's app."""

    async def create(stream_id: str, owner_key: str, request: Request) -> dict[str, Any]:
        """Create the stream's sub-Sump and answer it as a `Child`."""
        if plugin.is_sub_sump():
            raise HTTPException(status_code=409, detail=SUB_SUMP_REFUSAL)
        user = request_user(request)
        visible(plugin.registry(), stream_id, user)
        if not user or not plugin.may_change(stream_id, user):
            raise HTTPException(
                status_code=403, detail=CREATOR_ONLY.format(what="create a sub-Sump")
            )
        try:
            await plugin.promote_stream(stream_id, user, owner_key)
        except PromoteError as exc:
            if exc.step == "depth":
                raise HTTPException(status_code=409, detail=exc.message) from exc
            status = 409 if exc.step == "check" else 502
            raise HTTPException(status_code=status, detail=str(exc)) from exc
        child = await plugin.child(stream_id)
        if child is None:  # forgotten meanwhile: said as a failure, not hidden
            raise HTTPException(status_code=502, detail="the sub-Sump was not kept")
        return child

    @app.post("/children")
    async def create_child(body: NewChild, request: Request) -> dict[str, Any]:
        """Create a sub-Sump on an SSH stream's host (br-FED-000001, FR-000319
        to FR-000321); the stream's creator only, who owns the sub-Sump."""
        return {"child": await create(body.stream, body.owner_key, request)}

    @app.post("/streams/{stream_id}/promote")
    async def promote_stream(stream_id: str, body: Promote, request: Request) -> dict[str, Any]:
        """`POST /children`'s alias, kept for one release (REQ-000052-sJpO9KMY)."""
        return {"secondary": await create(stream_id, body.owner_key, request)}

    @app.get("/children")
    async def list_children(request: Request) -> dict[str, Any]:
        """The sub-Sumps whose stream the caller may see, each with its state
        (FR-000321, br-FED-000004, br-STREAM-000007)."""
        return {"children": await plugin.children(request_user(request))}

    def found(child_id: str, request: Request) -> str:
        sid = plugin.child_stream(child_id, request_user(request))
        if sid is None:
            raise HTTPException(status_code=404, detail=f"no sub-Sump {child_id}")
        return sid

    @app.get("/children/{child_id}")
    async def get_child(child_id: str, request: Request) -> dict[str, Any]:
        """One sub-Sump (FR-000321); 404 if unknown or its stream is hidden."""
        child = await plugin.child(found(child_id, request))
        if child is None:
            raise HTTPException(status_code=404, detail=f"no sub-Sump {child_id}")
        return child

    def creator_only(sid: str, request: Request, what: str) -> str:
        """The caller, if they made the child's stream (br-FED-000001 as
        amended, FR-000371); 403 otherwise."""
        user = request_user(request)
        if not user or not plugin.may_change(sid, user):
            raise HTTPException(status_code=403, detail=CREATOR_ONLY.format(what=what))
        return user

    def failed(exc: LifecycleError) -> HTTPException:
        """A step that failed on the host: 502 with the step, why, and
        whether the child's container is still there (FR-000322, FR-000333)."""
        return HTTPException(
            status_code=502,
            detail={
                "step": exc.step,
                "message": exc.message,
                "container_remains": exc.container_remains,
            },
        )

    @app.delete("/children/{child_id}")
    async def delete_child(child_id: str, request: Request, mode: str | None = None) -> Response:
        """Uninstall (`mode=uninstall`, FR-000322, br-FED-000008,
        br-SUMP-000004) or detach (`mode=detach`, FR-000334, br-FED-000009)
        a sub-Sump through this Sump; its stream's creator only; 204 once done.
        409 while another step runs on it (FR-000337). On failure the child
        is kept and the answer says the step and whether its container
        remains."""
        sid = found(child_id, request)
        user = creator_only(sid, request, "delete a sub-Sump")
        if mode is None:
            raise HTTPException(status_code=422, detail="mode is needed: uninstall or detach")
        if mode not in ("uninstall", "detach"):
            raise HTTPException(status_code=400, detail=f"no mode {mode!r}: uninstall or detach")
        step = plugin.uninstall_child if mode == "uninstall" else plugin.detach_child
        try:
            await step(sid, user)
        except PromoteError as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc
        except LifecycleError as exc:
            raise failed(exc) from exc
        return Response(status_code=204)

    @app.post("/children/{child_id}/upgrade")
    async def upgrade_child(child_id: str, request: Request) -> dict[str, Any]:
        """Bring a sub-Sump to this Sump's version, its data volume kept
        (FR-000333, br-FED-000010, br-FED-000008); its stream's creator only.
        Answers `{"child": Child}` once it is healthy and of this Sump's
        major and minor version; 409 while another step runs on it or when
        this Sump cannot tell its own image; 502 with the step and whether
        its container remains."""
        sid = found(child_id, request)
        user = creator_only(sid, request, "update a sub-Sump")
        try:
            await plugin.upgrade_child(sid, user)
        except PromoteError as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc
        except LifecycleError as exc:
            raise failed(exc) from exc
        child = await plugin.child(sid)
        if child is None:  # forgotten meanwhile: said as a failure, not hidden
            raise HTTPException(status_code=502, detail="the sub-Sump was not kept")
        return {"child": child}

    @app.put("/children/{child_id}/followed")
    async def set_child_followed(
        child_id: str, body: FollowedSet, request: Request
    ) -> dict[str, Any]:
        """What a sub-Sump follows on its host (FR-000336, br-FED-000011):
        the stream's creator (br-STREAM-000008), the
        names checked as `PUT /streams/{id}/followed` checks them (422)
        before anything is sent; then set on the child's "self" through this
        Sump. Answers the child's `{containers, services}`; 502 when it
        cannot be reached or refuses; 409 while a step runs on it."""
        sid = found(child_id, request)
        creator_only(sid, request, "change it")
        try:
            wanted = Followed(
                check_names(body.containers, "containers"), check_names(body.services, "services")
            )
        except StreamError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc
        try:
            return await plugin.set_child_followed(sid, wanted)
        except PromoteError as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc
        except SecondaryError as exc:
            raise HTTPException(status_code=502, detail=str(exc)) from exc

    @app.get("/streams/{stream_id}/secondary")
    async def secondary_status(stream_id: str, request: Request) -> dict[str, Any]:
        """A promoted stream's secondary, and whether it answers the parent
        now through its forward (br-FED-000002, REQ-000052-sJpO9KMY)."""
        visible(plugin.registry(), stream_id, request_user(request))
        secondary = plugin.store().secondary(stream_id)
        client = plugin.secondary_client(stream_id)
        if secondary is None or client is None:
            raise HTTPException(status_code=404, detail=f"{stream_id} is not promoted")
        return {"secondary": stored_record(stream_id, secondary), **(await client.check())}
