/**
 * The key vault's passphrase from the window (BUG-000104-sJpO9KMY,
 * br-VAULT-000004-sJpO9KMY): where safe storage cannot be used, `vault:create`
 * takes the passphrase given twice and `vault:unlock` opens the vault with it;
 * where it can, the vault is created without one.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { IpcEventLike } from "../../sump/ipc.js";
import type { SafeStorageLike } from "../cipher.js";
import { registerVaultIpc, VAULT_CHANNELS } from "../ipc.js";
import { MIN_PASSPHRASE_LENGTH, Vault } from "../vault.js";

const FAST = { N: 2 ** 10, r: 8, p: 1 };
const quiet = { info: () => {}, warn: () => {} };
const PASS = "correct horse";

type Handler = (event: IpcEventLike, message: unknown) => unknown;

/** The channels a vault registers, called as the window would. */
function channels(vault: Vault | undefined) {
  const handlers = new Map<string, Handler>();
  registerVaultIpc(
    {
      handle: (channel: string, h: Handler) => {
        handlers.set(channel, h);
      },
    },
    vault,
  );
  return (channel: string, message?: unknown) => handlers.get(channel)?.({}, message);
}

/** Electron's safeStorage stand-in, scrambling bytes reversibly. */
const safe: SafeStorageLike = {
  isEncryptionAvailable: () => true,
  encryptString: (s) => Buffer.from(s, "utf8").map((x) => x ^ 0x5a) as Buffer,
  decryptString: (b) => Buffer.from(b.map((x) => x ^ 0x5a)).toString("utf8"),
};

let dir: string;
beforeEach(() => {
  dir = path.join(mkdtempSync(path.join(tmpdir(), "vault-ipc-")), "vault");
});
afterEach(() => {
  rmSync(path.dirname(dir), { recursive: true, force: true });
});

const open = (storage?: SafeStorageLike) =>
  new Vault(dir, storage, { scrypt: FAST, logger: quiet });

describe("BUG-000104-sJpO9KMY: the vault's passphrase from the window", () => {
  it("says a passphrase is needed where safe storage cannot be used", () => {
    expect(channels(open())(VAULT_CHANNELS.state, { create: true })).toEqual({
      state: "none",
      needsPassphrase: true,
      minLength: MIN_PASSPHRASE_LENGTH,
    });
    expect(channels(open(safe))(VAULT_CHANNELS.state, { create: true })).toMatchObject({
      state: "none",
      needsPassphrase: false,
    });
  });

  it("asks safe storage nothing before a vault is created unless asked to", () => {
    let asked = 0;
    const counting: SafeStorageLike = {
      ...safe,
      isEncryptionAvailable: () => {
        asked++;
        return true;
      },
    };
    expect(channels(open(counting))(VAULT_CHANNELS.state)).toMatchObject({
      state: "none",
      needsPassphrase: null,
    });
    expect(asked).toBe(0);
  });

  it("creates the vault with the passphrase given twice, refusing a short or differing one", () => {
    const vault = open();
    const call = channels(vault);
    expect(call(VAULT_CHANNELS.create, { passphrase: "short", confirmation: "short" })).toEqual({
      ok: false,
      message: expect.stringMatching(/at least/),
    });
    expect(call(VAULT_CHANNELS.create, { passphrase: PASS, confirmation: `${PASS}!` })).toEqual({
      ok: false,
      message: expect.any(String),
    });
    expect(vault.state).toBe("none");
    expect(call(VAULT_CHANNELS.create, { passphrase: PASS, confirmation: PASS })).toEqual({
      ok: true,
    });
    expect(vault.state).toBe("unlocked");
  });

  it("creates it without a passphrase where safe storage can be used", () => {
    const vault = open(safe);
    expect(channels(vault)(VAULT_CHANNELS.create, {})).toEqual({ ok: true });
    expect(vault.state).toBe("unlocked");
  });

  it("unlocks it on the next run with its passphrase, and refuses a wrong one", () => {
    channels(open())(VAULT_CHANNELS.create, { passphrase: PASS, confirmation: PASS });
    const next = open();
    const call = channels(next);
    expect(call(VAULT_CHANNELS.state)).toMatchObject({ state: "locked", needsPassphrase: true });
    const wrong = call(VAULT_CHANNELS.unlock, { passphrase: "not the one" }) as {
      ok: boolean;
      message?: string;
    };
    expect(wrong.ok).toBe(false);
    expect(wrong.message).not.toContain("not the one");
    expect(next.state).toBe("locked");
    expect(call(VAULT_CHANNELS.unlock, { passphrase: PASS })).toEqual({ ok: true });
    expect(next.state).toBe("unlocked");
    expect(call(VAULT_CHANNELS.unlock, { passphrase: "anything" })).toEqual({ ok: true });
  });

  it("says when there is no vault to unlock, or none could be opened", () => {
    expect(channels(open())(VAULT_CHANNELS.unlock, { passphrase: PASS })).toEqual({
      ok: false,
      message: "No key vault exists yet.",
    });
    const none = channels(undefined);
    expect(none(VAULT_CHANNELS.state)).toMatchObject({ state: "none", needsPassphrase: false });
    expect(none(VAULT_CHANNELS.create, {})).toMatchObject({ ok: false });
  });
});
