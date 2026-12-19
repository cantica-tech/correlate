"""The Sump's lasting identity (br-PROJ-000008-sJpO9KMY, FR-000367-sJpO9KMY).

A Sump keeps a random identity, `sump-` and 32 hex digits, in the file
`sump-id` of `SUMP_DATA_DIR` (the Docker volume in the container), made the
first time it is asked. `/health` reports it as `id`, so the app can tell
when an address it knows answers as another Sump (a reinstall, or another
machine on the same address).

A file that holds anything but an identity is left as it is and no identity is
reported; one that cannot be written leaves the Sump without an identity too.
The app does not check a Sump that reports none.
"""

from __future__ import annotations

import contextlib
import os
import re
import secrets
from pathlib import Path

#: The file, under the data directory, that holds the identity.
IDENTITY_FILE = "sump-id"

#: What an identity looks like.
IDENTITY = re.compile(r"^sump-[0-9a-f]{32}$")


def new_identity() -> str:
    """A fresh random identity."""
    return "sump-" + secrets.token_hex(16)


def read_identity(data_dir: Path) -> str | None:
    """The identity kept in `data_dir`, or None if there is none or it is not one."""
    try:
        text = (data_dir / IDENTITY_FILE).read_text(encoding="ascii").strip()
    except (OSError, UnicodeDecodeError):
        return None
    return text if IDENTITY.match(text) else None


def sump_identity(data_dir: Path) -> str | None:
    """The Sump's identity, made and kept in `data_dir` if it has none yet.

    The file is written to a temporary name and linked into place, so a
    reader never sees half an identity and two Sumps starting on one volume
    keep the same one. None when the file holds something else (left as it
    is) or cannot be written.
    """
    path = data_dir / IDENTITY_FILE
    if path.exists():
        return read_identity(data_dir)
    identity = new_identity()
    temporary = data_dir / f".{IDENTITY_FILE}.{secrets.token_hex(4)}"
    try:
        data_dir.mkdir(parents=True, exist_ok=True)
        temporary.write_text(identity + "\n", encoding="ascii")
        os.chmod(temporary, 0o600)
        with contextlib.suppress(FileExistsError):  # another one made it first
            os.link(temporary, path)
    except OSError:
        return None
    finally:
        with contextlib.suppress(OSError):
            temporary.unlink()
    return read_identity(data_dir)
