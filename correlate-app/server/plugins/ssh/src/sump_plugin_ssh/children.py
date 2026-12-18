"""A parent's sub-Sumps as its API shows them (FR-000321, br-FED-000004):
the `Child` record of `GET /children`, made from what `streams.json` keeps
of a promoted stream's secondary and the state the parent finds it in.

Phase 3 adds the lifecycle steps' states (FR-000333, FR-000334, FR-000337):
`upgrading`, `detaching` and `uninstalling` while one runs, or is recorded
and waits for the parent's start to finish it; a step that failed says why
in `error`.

Phase 2 adds what replication knows (FR-000327 to FR-000330): the child's
clock offset, last contact, how far each source is replicated, its gaps,
the records dropped, and whether its version may be replicated; a child of
another major or minor version is `version-mismatch` (br-FED-000010).

A secondary stored before per-parent places (no `folder`, `project`, ...)
reads with the place every secondary had then: `~/.correlate-sump-secondary`,
project `correlate-sump-secondary`, log input on 5150, cut at its promotion.
"""

from __future__ import annotations

import hashlib
from typing import Any

from sump_plugin_ssh.promote import SECONDARY_DIR, SECONDARY_FLUENT_PORT, SECONDARY_PROJECT

#: A child's states (FR-000321): the parent's in-flight work, else its last check.
PROVISIONING = "provisioning"
ACTIVE = "active"
UNREACHABLE = "unreachable"
UNINSTALLING = "uninstalling"
#: Being brought to the parent's version (FR-000333), or left on its own (FR-000334).
UPGRADING = "upgrading"
DETACHING = "detaching"
#: The lifecycle steps (FR-000337): one at a time per child, each recorded
#: in its stored entry (`step`) while it runs, and run again at the
#: parent's next start when the parent stopped in the middle.
STEPS = (UPGRADING, DETACHING, UNINSTALLING)
#: Answers, but of another major or minor version: not replicated (FR-000330).
VERSION_MISMATCH = "version-mismatch"

#: What a sub-Sump answers when asked to make one (br-FED-000006, FR-000320).
SUB_SUMP_REFUSAL = "a sub-Sump cannot create a sub-Sump"


def child_id(stream_id: str) -> str:
    """A child's ID: "ch-" and the first 12 hex characters of the SHA-256 of
    its stream's ID, so the same stream always names the same child."""
    return "ch-" + hashlib.sha256(stream_id.encode()).hexdigest()[:12]


def stored_record(stream_id: str, stored: dict[str, Any]) -> dict[str, Any]:
    """A stored secondary with every field a child has, the defaults of a
    secondary made before per-parent places filled in."""
    promoted = stored.get("promoted_at")
    cut = stored.get("cut") or promoted
    return {
        **stored,
        "id": stored.get("id") or child_id(stream_id),
        "folder": stored.get("folder") or SECONDARY_DIR,
        "project": stored.get("project") or SECONDARY_PROJECT,
        "fluent_port": stored.get("fluent_port") or SECONDARY_FLUENT_PORT,
        "cut": cut,
        "created_at": stored.get("created_at") or promoted,
    }


def child_view(
    stream_id: str,
    record: dict[str, Any],
    *,
    state: str,
    error: str | None = None,
    version: str | None = None,
    version_ok: bool | None = None,
    replication: dict[str, Any] | None = None,
    port_refused: bool = False,
) -> dict[str, Any]:
    """The `Child` JSON of `GET /children` (FR-000321, design section 9.1),
    with replication's fields (FR-000327 to FR-000330): `clock_offset_ms`
    and `last_contact_at` (epoch ms) null until the child answered,
    `replicated_until` (`self/<name>:<kind>` to the last stored record's
    time, ms), `gaps` (`{source, kind, from, to}`, ms), `dropped` (a count)
    and `version_ok` (null while the version is unknown). `port_refused` is
    true only when the parent's SSH host answered and the child's port
    refused its forward: the app's audit reads it as "absent" once the child
    was confirmed (br-SUMP-000005, design section 7)."""
    known = replication or {}
    return {
        "id": record.get("id") or child_id(stream_id),
        "stream": stream_id,
        "host": record.get("host"),
        "ssh_user": record.get("ssh_user"),
        "ssh_port": record.get("ssh_port"),
        "sump_port": record.get("sump_port"),
        "fluent_port": record.get("fluent_port"),
        "folder": record.get("folder"),
        "project": record.get("project"),
        "owner": record.get("owner"),
        "parent_user": record.get("parent_user"),
        "created_at": record.get("created_at"),
        "cut": record.get("cut"),
        "state": state,
        "error": error,
        "version": version,
        "version_ok": version_ok,
        "clock_offset_ms": known.get("clock_offset_ms"),
        "last_contact_at": known.get("last_contact_at"),
        "replicated_until": dict(known.get("replicated_until") or {}),
        "gaps": list(known.get("gaps") or []),
        "dropped": int(known.get("dropped") or 0),
        "port_refused": port_refused,
    }
