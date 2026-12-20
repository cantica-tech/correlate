/**
 * The key vault's passphrase from the window (BUG-000104-sJpO9KMY,
 * br-VAULT-000004-sJpO9KMY): where Electron's safe storage cannot be used
 * (no keychain, or Linux's `basic_text` backend), the vault is created with a
 * passphrase the user gives, and unlocked with it on each run.
 *
 * - `vault:state`: `none`, `locked` or `unlocked`, and whether opening it
 *   needs a passphrase; whether creating one would is asked of safe storage
 *   only with `{ create: true }`, as that touches the system's keychain
 *   (which blocks on macOS when `HOME` has none), so not at start;
 * - `vault:create`: create it, with a passphrase (at least
 *   `MIN_PASSPHRASE_LENGTH` characters, given twice) when safe storage cannot
 *   be used, without one otherwise; refused when one exists;
 * - `vault:unlock`: unlock a passphrase vault for this run; a wrong
 *   passphrase is refused.
 *
 * Each answers `{ ok: true }` or `{ ok: false, message }`, in the user's
 * words; a passphrase is never logged or sent back.
 */
import type { IpcMainLike } from "../sump/ipc.js";
import { VaultError } from "./errors.js";
import { MIN_PASSPHRASE_LENGTH, type Vault } from "./vault.js";

/** The channels; the preload script holds the same names. */
export const VAULT_CHANNELS = {
  state: "vault:state",
  create: "vault:create",
  unlock: "vault:unlock",
} as const;

/** What `vault:state` answers. */
export interface VaultStateAnswer {
  /** `none` when the app has no vault (it runs without one when it could not be opened). */
  state: "none" | "locked" | "unlocked";
  /**
   * Whether creating or unlocking it needs the user's passphrase; null when
   * none exists and `{ create: true }` was not asked.
   */
  needsPassphrase: boolean | null;
  /** The shortest passphrase accepted. */
  minLength: number;
}

/** What `vault:create` and `vault:unlock` answer. */
export type VaultAnswer = { ok: true } | { ok: false; message: string };

/** A message's text field, or undefined. */
function text(message: unknown, key: string): string | undefined {
  const value = (message as Record<string, unknown> | null)?.[key];
  return typeof value === "string" ? value : undefined;
}

/** Run `act`, its refusal said in the user's words. */
function answer(act: () => void): VaultAnswer {
  try {
    act();
    return { ok: true };
  } catch (error) {
    if (error instanceof VaultError) return { ok: false, message: error.message };
    return { ok: false, message: `The key vault refused: ${(error as Error).message}` };
  }
}

/** Register the vault's channels; `vault` undefined: the app runs without one. */
export function registerVaultIpc(ipcMain: IpcMainLike, vault: Vault | undefined): void {
  ipcMain.handle(VAULT_CHANNELS.state, (_event: unknown, message: unknown): VaultStateAnswer => {
    const state = vault?.state ?? "none";
    const create = (message as { create?: unknown } | null)?.create === true;
    let needsPassphrase: boolean | null = false;
    if (vault && (state !== "none" || create)) needsPassphrase = vault.needsPassphrase();
    else if (vault) needsPassphrase = null;
    return { state, needsPassphrase, minLength: MIN_PASSPHRASE_LENGTH };
  });
  ipcMain.handle(VAULT_CHANNELS.create, (_event: unknown, message: unknown): VaultAnswer => {
    if (!vault) return { ok: false, message: "The key vault could not be opened on this run." };
    return answer(() =>
      vault.needsPassphrase()
        ? vault.create(text(message, "passphrase"), text(message, "confirmation"))
        : vault.create(),
    );
  });
  ipcMain.handle(VAULT_CHANNELS.unlock, (_event: unknown, message: unknown): VaultAnswer => {
    if (!vault) return { ok: false, message: "The key vault could not be opened on this run." };
    if (vault.state === "unlocked") return { ok: true };
    if (vault.state === "none") return { ok: false, message: "No key vault exists yet." };
    return answer(() => vault.unlock(text(message, "passphrase") ?? ""));
  });
}
