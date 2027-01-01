"""Users, their public keys and the owner (br-CONN-000007-sJpO9KMY,
REQ-000011-sJpO9KMY Requirement 2).

Under `SUMP_DATA_DIR` (a named Docker volume in the container, since Redis
there is not saved to disk):

- `keys/<user>.authorized_keys`: the user's public keys, one
  `authorized_keys` line each (no options);
- `owner`: the owner's user name;
- `joined`: the users' names in the order they joined, one per line
  (br-SUMP-000013-sJpO9KMY): when the owner leaves, the earliest joiner owns
  the Sump. Users from before it follow, the owner first.
- `deployer`: the user who installed the Sump, never passed on; `kept`,
  present while the Sump is kept on its host: then only its deployer removes
  it, once alone, and the deployer does not leave it
  (br-SUMP-000016-sJpO9KMY). A Sump from before has no deployer.

Files are written atomically and readable by the Sump's user only. A file
that cannot be read, or that holds a refused key type, makes the store
corrupt: `CorruptKeyStore` is raised and the file left as it is, never
rewritten (the lesson of cttc BUG-000011-uKKrzikI).

There is no route to claim a Sump: `python -m correlate_sump.users set-owner
--user NAME`, with the owner's public key on standard input, run inside the
container (by provisioning, in Phase 3), sets the owner. `add-key --user
NAME` gives a user a key the same way (a parent Sump on its sub-Sump), and
`remove-user --user NAME` takes a user and every key of theirs away (a parent
detaching its sub-Sump, FR-000334-sJpO9KMY); the owner cannot be removed.
`add-key` is also how a user joins a host's shared Sump, run inside its host
by the app (FR-000368-sJpO9KMY); a user leaves through `DELETE /users/me`
(`leave`, FR-000369-sJpO9KMY). A private Sump is joined with its access key
instead (`access.py`, br-SUMP-000014-sJpO9KMY): there `add-key` refuses a new
user.
"""

from __future__ import annotations

import argparse
import contextlib
import os
import re
import secrets
import sys
from collections.abc import Mapping
from pathlib import Path

from correlate_sump.sshsig import PublicKey, PublicKeyError, parse_public_key

#: Where users and keys live when `SUMP_DATA_DIR` is not set (outside the container).
DEFAULT_DATA_DIR = Path.home() / ".correlate-sump"

#: A user name: 1 to 64 of a-z, 0-9, ".", "_" and "-" (also safe as a file name).
USER_NAME = re.compile(r"^[a-z0-9._-]{1,64}$")


class CorruptKeyStore(Exception):
    """A keys or owner file that cannot be read; it is left as it is."""


class UserError(ValueError):
    """A change the store refuses: a bad name, a missing key, the owner's last key."""


def data_dir_from_env(env: Mapping[str, str]) -> Path:
    """`SUMP_DATA_DIR`, or `~/.correlate-sump`."""
    raw = env.get("SUMP_DATA_DIR", "").strip()
    return Path(raw) if raw else DEFAULT_DATA_DIR


def check_user_name(user: str) -> str:
    """`user`, if it is a valid user name; `UserError` otherwise."""
    if not USER_NAME.match(user) or user in {".", ".."}:
        raise UserError(f"user names are 1 to 64 of a-z, 0-9, '.', '_' and '-'; got {user!r}")
    return user


class UserStore:
    """The users' public keys and the owner, on disk."""

    def __init__(self, data_dir: Path) -> None:
        self.data_dir = data_dir
        self.keys_dir = data_dir / "keys"
        self.owner_file = data_dir / "owner"
        self.joined_file = data_dir / "joined"
        self.deployer_file = data_dir / "deployer"
        self.kept_file = data_dir / "kept"

    def owner(self) -> str | None:
        """The owner's user name, or `None` before one is set."""
        if not self.owner_file.exists():
            return None
        name = self._read(self.owner_file).strip()
        if not USER_NAME.match(name):
            raise CorruptKeyStore(f"{self.owner_file} does not hold a user name")
        return name

    def deployer(self) -> str | None:
        """The user who installed the Sump (br-SUMP-000016-sJpO9KMY), or `None`
        for a Sump from before it was recorded."""
        if not self.deployer_file.exists():
            return None
        name = self._read(self.deployer_file).strip()
        if not USER_NAME.match(name):
            raise CorruptKeyStore(f"{self.deployer_file} does not hold a user name")
        return name

    def set_deployer(self, user: str) -> None:
        """Record `user` as the Sump's deployer; a different one already
        recorded is never replaced (it is not passed on)."""
        check_user_name(user)
        current = self.deployer()
        if current is not None and current != user:
            raise UserError(f"{current} deployed this Sump")
        self._write(self.deployer_file, f"{user}\n")

    def kept(self) -> bool:
        """Whether the Sump is kept on its host until its deployer removes it."""
        return self.kept_file.exists()

    def set_kept(self, kept: bool) -> None:
        """Keep the Sump on its host, or not; kept needs a deployer."""
        if kept:
            if self.deployer() is None:
                raise UserError("a Sump with no deployer cannot be kept")
            self._write(self.kept_file, "kept\n")
        else:
            self.kept_file.unlink(missing_ok=True)

    def may_remove(
        self, user: str, ignore: frozenset[str] = frozenset(), remove_kept: bool = False
    ) -> tuple[int, str] | None:
        """Why `user` may not remove the Sump from its host, as `may-remove`'s
        exit and words, or `None` when they may. A kept Sump: 5 when they did
        not deploy it; 6 for its deployer unless `remove_kept` (their explicit
        Remove Log Sump…, br-SUMP-000016-sJpO9KMY): a Delete only takes it out
        of the project. Then 3 while others use it (br-SUMP-000013-sJpO9KMY)."""
        if self.kept():
            deployer = self.deployer()
            if deployer != user:
                return 5, f"this Sump is kept on its host by {deployer}: only they remove it"
            if not remove_kept:
                return 6, "you keep this Sump on its host: Remove Log Sump… uninstalls it"
        others = [u for u in self.order(ignore) if u != user]
        if others:
            return 3, f"{len(others)} other user(s) use this Sump"
        return None

    def users(self) -> list[str]:
        """Every user with at least one key, sorted."""
        if not self.keys_dir.exists():
            return []
        return sorted(p.name.removesuffix(".authorized_keys") for p in self._key_files())

    def order(self, ignore: frozenset[str] = frozenset()) -> list[str]:
        """Every user, in the order they joined (br-SUMP-000013-sJpO9KMY):
        as `joined` lists them, then users from before it, the owner first;
        those in `ignore` (a sub-Sump's parent) left out."""
        present = self.users()
        listed: list[str] = []
        if self.joined_file.exists():
            for name in self._read(self.joined_file).split():
                if name in present and name not in listed:
                    listed.append(name)
        owner = self.owner()
        rest = sorted(u for u in present if u not in listed)
        if owner in rest:
            rest.remove(owner)
            rest.insert(0, owner)
        return [u for u in [*listed, *rest] if u not in ignore]

    def has_key(self, user: str, line: str) -> bool:
        """Whether `user` already has this public key."""
        try:
            key = parse_public_key(line)
        except PublicKeyError as exc:
            raise UserError(str(exc)) from exc
        return any(k.blob == key.blob for k in self.keys(user))

    def keys(self, user: str) -> list[PublicKey]:
        """`user`'s public keys; none for an unknown or invalid name."""
        if not USER_NAME.match(user):
            return []
        path = self._keys_file(user)
        if not path.exists():
            return []
        keys = []
        for number, line in enumerate(self._read(path).splitlines(), start=1):
            if not line.strip() or line.lstrip().startswith("#"):
                continue
            try:
                keys.append(parse_public_key(line))
            except PublicKeyError as exc:
                raise CorruptKeyStore(f"{path}, line {number}: {exc}") from exc
        return keys

    def add_key(self, user: str, line: str) -> PublicKey:
        """Add a public key to `user` (a key already there is kept once)."""
        check_user_name(user)
        try:
            key = parse_public_key(line)
        except PublicKeyError as exc:
            raise UserError(str(exc)) from exc
        keys = self.keys(user)
        if all(k.blob != key.blob for k in keys):
            joined = [u for u in self.order() if u != user]
            self._write_keys(user, [*keys, key])
            if not keys:  # a new user: last to have joined
                self._write(self.joined_file, "".join(f"{u}\n" for u in [*joined, user]))
        return key

    def leave(self, user: str, ignore: frozenset[str] = frozenset()) -> str | None:
        """`user` leaves: every key of theirs removed (FR-000369-sJpO9KMY).
        When they own the Sump, the earliest joiner of the others owns it;
        that new owner, or `None`. The last user cannot leave (`UserError`):
        they remove the Sump instead; `ignore` (a sub-Sump's parent) does not
        count as a user. The deployer of a kept Sump cannot leave it either
        (br-SUMP-000016-sJpO9KMY): no one could remove it then. `LookupError`
        for one who is not a user."""
        check_user_name(user)
        if not self.keys(user):
            raise LookupError(f"{user} is not a user of this Sump")
        if self.kept() and user == self.deployer():
            raise UserError(
                "you keep this Sump on its host: choose Don't Keep on Host first, or remove it"
            )
        others = [u for u in self.order(ignore) if u != user]
        if not others:
            raise UserError("you are this Sump's last user: delete it instead of leaving it")
        new_owner = None
        if user == self.owner():
            new_owner = others[0]
            self._write(self.owner_file, f"{new_owner}\n")
        self._keys_file(user).unlink()
        return new_owner

    def remove_key(self, user: str, fingerprint: str) -> None:
        """Remove one of `user`'s keys; the owner's last key stays."""
        keys = self.keys(user)
        remaining = [k for k in keys if k.fingerprint != fingerprint]
        if len(remaining) == len(keys):
            raise LookupError(f"{user} has no key {fingerprint}")
        if not remaining and user == self.owner():
            raise UserError("the owner's last key cannot be removed")
        if remaining:
            self._write_keys(user, remaining)
        else:
            self._keys_file(user).unlink()

    def remove_user(self, user: str) -> bool:
        """Remove `user` and every key of theirs (FR-000334-sJpO9KMY: a parent
        detaching its sub-Sump removes its own user there); whether there
        was such a user. One that is not there is no error, so a detach run
        again finds its work done (FR-000337-sJpO9KMY). The owner is
        refused (`UserError`): a Sump always keeps its owner."""
        check_user_name(user)
        if user == self.owner():
            raise UserError("the owner cannot be removed")
        path = self._keys_file(user)
        if not path.exists():
            return False
        path.unlink()
        return True

    def set_owner(self, user: str, line: str, replace: bool = False) -> PublicKey:
        """Make `user` the owner, with this public key; a different owner is
        replaced only when `replace` is true."""
        check_user_name(user)
        current = self.owner()
        if current is not None and current != user and not replace:
            raise UserError(f"{current} already owns this Sump; pass --replace to change it")
        key = self.add_key(user, line)
        self._write(self.owner_file, f"{user}\n")
        return key

    def _keys_file(self, user: str) -> Path:
        return self.keys_dir / f"{user}.authorized_keys"

    def _key_files(self) -> list[Path]:
        return [p for p in self.keys_dir.iterdir() if p.name.endswith(".authorized_keys")]

    def _write_keys(self, user: str, keys: list[PublicKey]) -> None:
        self._write(self._keys_file(user), "".join(f"{k.line()}\n" for k in keys))

    @staticmethod
    def _read(path: Path) -> str:
        try:
            return path.read_text(encoding="utf-8")
        except (OSError, UnicodeDecodeError) as exc:
            raise CorruptKeyStore(f"{path} cannot be read: {exc}") from exc

    def _write(self, path: Path, text: str) -> None:
        write_private(path, text)


def write_private(path: Path, text: str) -> None:
    """Write `text` to `path` atomically, readable by the Sump's user only
    (br-VAULT-000006)."""
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    with contextlib.suppress(OSError):
        os.chmod(path.parent, 0o700)
    temporary = path.with_name(f"{path.name}.{secrets.token_hex(6)}.tmp")
    try:
        fd = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            handle.write(text)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(temporary, path)
    finally:
        temporary.unlink(missing_ok=True)


def main(argv: list[str] | None = None, env: Mapping[str, str] | None = None) -> int:
    """`set-owner --user NAME [--replace]` or `add-key --user NAME` (public
    key on standard input), `remove-user --user NAME` (FR-000334-sJpO9KMY),
    `only-user --user NAME` (exit 3 while others use the Sump,
    FR-000370-sJpO9KMY), `set-deployer --user NAME [--keep]` and
    `may-remove --user NAME [--remove-kept]` (exit 3 while others use it, 5
    when it is kept by another, 6 when NAME keeps it, br-SUMP-000016-sJpO9KMY),
    or `list`. On a private Sump, `add-key` refuses a
    new user (exit 4): they join with its access key (br-SUMP-000014)."""
    parser = argparse.ArgumentParser(prog="python -m correlate_sump.users")
    sub = parser.add_subparsers(dest="command", required=True)
    owner = sub.add_parser("set-owner", help="make NAME the owner, with the key on stdin")
    owner.add_argument("--user", required=True)
    owner.add_argument("--replace", action="store_true", help="replace a different owner")
    sub.add_parser("list", help="list users and their key fingerprints")
    # A secondary Sump's parent, as a user (br-FED-000001-sJpO9KMY, REQ-000052).
    add = sub.add_parser("add-key", help="give NAME the key on stdin")
    add.add_argument("--user", required=True)
    # A sub-Sump's parent, removed when it detaches it (FR-000334-sJpO9KMY).
    remove = sub.add_parser("remove-user", help="remove NAME and every key of theirs")
    remove.add_argument("--user", required=True)
    # Run from the host before the Sump is removed or its host changed: the
    # Sump refuses while others use it (br-SUMP-000013-sJpO9KMY, FR-000370).
    only = sub.add_parser("only-user", help="exit 3 unless NAME is the Sump's only user")
    only.add_argument("--user", required=True)
    # Recorded by provisioning (br-SUMP-000016-sJpO9KMY): the deployer, and
    # whether the Sump is kept on its host from the start.
    deployer = sub.add_parser("set-deployer", help="record NAME as the Sump's deployer")
    deployer.add_argument("--user", required=True)
    deployer.add_argument("--keep", action="store_true", help="keep it on its host")
    # Run from the host before the Sump is removed: exit 3 while others use
    # it, 5 when it is kept and NAME did not deploy it, 6 when NAME keeps it
    # and did not pass --remove-kept (br-SUMP-000016).
    remove_check = sub.add_parser("may-remove", help="exit 3 or 5 unless NAME may remove it")
    remove_check.add_argument("--user", required=True)
    remove_check.add_argument(
        "--remove-kept", action="store_true", help="the deployer removes a kept Sump"
    )
    args = parser.parse_args(argv)
    store = UserStore(data_dir_from_env(os.environ if env is None else env))
    try:
        if args.command == "set-owner":
            key = store.set_owner(args.user, sys.stdin.read().strip(), replace=args.replace)
            print(f"{args.user} owns this Sump ({key.type} {key.fingerprint})")
        elif args.command == "add-key":
            line = sys.stdin.read().strip()
            # A private Sump is joined with its access key only
            # (br-SUMP-000014-sJpO9KMY); a user already in may add a key.
            if (store.data_dir / "access_key").exists() and not store.keys(args.user):
                print(
                    "error: this is a private Log Sump: join it with its access key "
                    "(Add Log Sump…)",
                    file=sys.stderr,
                )
                return 4
            had = store.has_key(args.user, line)
            key = store.add_key(args.user, line)
            # The app reads "already" to tell a user they were in (FR-000368-sJpO9KMY).
            state = "already had this key" if had else "may log in"
            print(f"{args.user} {state} ({key.type} {key.fingerprint})")
        elif args.command == "only-user":
            # Imported here: federation imports this module.
            from correlate_sump.federation import parent_user

            parent = parent_user(store.data_dir)
            others = [
                u for u in store.order(frozenset({parent} if parent else ())) if u != args.user
            ]
            if others:
                print(f"error: {len(others)} other user(s) use this Sump", file=sys.stderr)
                return 3
            print(f"{args.user} is this Sump's only user")
        elif args.command == "set-deployer":
            store.set_deployer(args.user)
            if args.keep:
                store.set_kept(True)
            kept = "; kept on its host" if args.keep else ""
            print(f"{args.user} deployed this Sump{kept}")
        elif args.command == "may-remove":
            from correlate_sump.federation import parent_user

            parent = parent_user(store.data_dir)
            refused = store.may_remove(
                args.user, frozenset({parent} if parent else ()), args.remove_kept
            )
            if refused is not None:
                print(f"error: {refused[1]}", file=sys.stderr)
                return refused[0]
            print(f"{args.user} may remove this Sump")
        elif args.command == "remove-user":
            removed = store.remove_user(args.user)
            print(f"{args.user} removed" if removed else f"{args.user} was not a user")
        else:
            owner_name = store.owner()
            for user in store.users():
                mark = " (owner)" if user == owner_name else ""
                for key in store.keys(user):
                    print(f"{user}{mark} {key.type} {key.fingerprint} {key.comment}".rstrip())
    except (UserError, CorruptKeyStore) as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
