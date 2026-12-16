"""The SSH plugin's sub-Sump routes, behind the Sump's session; the data
streams' routes are the core's (`correlate_sump.stream_routes`,
br-PLUGIN-000010-sJpO9KMY):

- `POST /children` (`stream`, `owner_key`): create a sub-Sump on an SSH
  stream's host (br-FED-000001, FR-000319, FR-000321); the Sump's owner
  only, and never on a sub-Sump (br-FED-000006, FR-000320). Answers
  `{"child": Child}`.
- `POST /streams/{id}/promote` (`owner_key`): the same, kept as an alias for
  one release; answers `{"secondary": Child}`.
- `GET /children`, `GET /children/{id}`: the sub-Sumps whose stream the
  caller may see, with their state (FR-000321, br-FED-000004).
- `DELETE /children/{id}?mode=uninstall`: take one down on its host and
  collect its stream here again; the owner only (FR-000322, br-FED-000008,
  br-SUMP-000004). `mode=detach` comes in a later phase (501).
- `GET /streams/{id}/secondary`: the secondary, and whether it answers the
  parent (br-FED-000002).
"""

from __future__ import annotations

import logging
from typing import TYPE_CHECKING, Any

from fastapi import HTTPException, Request, Response
from pydantic import BaseModel

from correlate_sump.stream_routes import request_user, visible
from sump_plugin_ssh.children import SUB_SUMP_REFUSAL, stored_record
from sump_plugin_ssh.promote import PromoteError, UninstallError

if TYPE_CHECKING:
    from sump_plugin_ssh.plugin import SumpPluginSSH

logger = logging.getLogger(__name__)

#: Who may create or delete a sub-Sump (Decision 5).
OWNER_ONLY = "only the Sump's owner can create a sub-Sump"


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
        if not user or user != plugin.sump_owner():
            raise HTTPException(status_code=403, detail=OWNER_ONLY)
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
        to FR-000321); this Sump's owner only, who owns the sub-Sump."""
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

    @app.delete("/children/{child_id}")
    async def delete_child(child_id: str, request: Request, mode: str | None = None) -> Response:
        """Uninstall a sub-Sump through this Sump (FR-000322, br-FED-000008,
        br-SUMP-000004); this Sump's owner only. On failure the child is
        kept and the answer says whether its container remains."""
        sid = found(child_id, request)
        user = request_user(request)
        if not user or user != plugin.sump_owner():
            raise HTTPException(
                status_code=403, detail="only the Sump's owner can delete a sub-Sump"
            )
        if mode is None:
            raise HTTPException(status_code=422, detail="mode is needed: uninstall or detach")
        if mode == "detach":
            raise HTTPException(
                status_code=501, detail="detaching a sub-Sump comes in a later phase"
            )
        if mode != "uninstall":
            raise HTTPException(status_code=400, detail=f"no mode {mode!r}: uninstall or detach")
        try:
            await plugin.uninstall_child(sid)
        except PromoteError as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc
        except UninstallError as exc:
            logger.warning("streams: %s's sub-Sump not uninstalled: %s", sid, exc)
            raise HTTPException(
                status_code=502,
                detail={
                    "step": exc.step,
                    "message": exc.message,
                    "container_remains": exc.container_remains,
                },
            ) from exc
        return Response(status_code=204)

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
