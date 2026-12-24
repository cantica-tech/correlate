"""A private Sump's access key (br-SUMP-000014-sJpO9KMY, REQ-000121-sJpO9KMY).

A private Sump is joined only with its access key: a random secret of 192
bits, made at the install by `python -m correlate_sump.access new` run inside
the container, which prints it once for the app to show its owner. Only its
SHA-256 hash is kept, in `access_key` under `SUMP_DATA_DIR`, readable by the
Sump's user only; a random key that long needs no slow hash. A Sump without
that file is a shared one: it is joined from its host (`users add-key`), never
with a key.

The owner replaces the key with `POST /access-key`: joins with the old one are
refused from then on, and users already in stay. A wrong key is answered
slower each time (`JoinThrottle`), so guessing is pointless as well as hopeless.
The key itself is never logged.
"""

from __future__ import annotations

import argparse
import asyncio
import hashlib
import hmac
import os
import secrets
import sys
import time
from collections.abc import Awaitable, Callable, Mapping
from pathlib import Path

from correlate_sump.users import data_dir_from_env, write_private

#: The hash's prefix in `access_key`: the scheme, so another could follow.
SCHEME = "sha256:"
#: The key's random bytes: 192 bits, above the 128 the requirement asks.
KEY_BYTES = 24


class AccessKeyStore:
    """The access key's hash, on disk."""

    def __init__(self, data_dir: Path) -> None:
        self.file = data_dir / "access_key"

    def is_private(self) -> bool:
        """Whether this Sump has an access key: it is a private Sump."""
        return self.file.exists()

    def new(self) -> str:
        """Make a new key, keep its hash in place of any old one, and answer
        the key: the only time it exists in clear."""
        key = secrets.token_urlsafe(KEY_BYTES)
        write_private(self.file, f"{SCHEME}{_digest(key)}\n")
        return key

    def check(self, key: str) -> bool:
        """Whether `key` is this Sump's access key; false without one."""
        if not self.is_private():
            return False
        kept = self.file.read_text(encoding="utf-8").strip()
        if not kept.startswith(SCHEME):
            return False
        return hmac.compare_digest(kept.removeprefix(SCHEME), _digest(key))


def _digest(key: str) -> str:
    return hashlib.sha256(key.encode("utf-8")).hexdigest()


class JoinThrottle:
    """Slows wrong access keys (FR-000377-sJpO9KMY): tries run one at a time,
    and after each wrong one the next waits twice as long, from 1 s up to
    `cap` seconds; `quiet` seconds without a wrong try start over."""

    def __init__(
        self,
        cap: float = 30.0,
        quiet: float = 15 * 60.0,
        clock: Callable[[], float] = time.monotonic,
        sleep: Callable[[float], Awaitable[None]] = asyncio.sleep,
    ) -> None:
        self.cap = cap
        self.quiet = quiet
        self.clock = clock
        self.sleep = sleep
        self.failures = 0
        self.last_failure = 0.0
        self._lock = asyncio.Lock()

    def wait(self) -> float:
        """How long the next try waits, in seconds."""
        if not self.failures or self.clock() - self.last_failure > self.quiet:
            return 0.0
        return min(2.0 ** (self.failures - 1), self.cap)

    async def attempt(self, check: Callable[[], bool]) -> bool:
        """Run `check` after the wait; a false answer lengthens the next wait."""
        async with self._lock:
            delay = self.wait()
            if delay:
                await self.sleep(delay)
            if self.clock() - self.last_failure > self.quiet:
                self.failures = 0
            ok = check()
            if not ok:
                self.failures += 1
                self.last_failure = self.clock()
            return ok


def main(argv: list[str] | None = None, env: Mapping[str, str] | None = None) -> int:
    """`new`: make this Sump private, or replace its key, and print the key."""
    parser = argparse.ArgumentParser(prog="python -m correlate_sump.access")
    sub = parser.add_subparsers(dest="command", required=True)
    sub.add_parser("new", help="make a new access key and print it, once")
    parser.parse_args(argv)
    store = AccessKeyStore(data_dir_from_env(os.environ if env is None else env))
    print(store.new())
    return 0


if __name__ == "__main__":
    sys.exit(main())
