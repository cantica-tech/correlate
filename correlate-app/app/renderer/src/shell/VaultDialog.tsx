/**
 * The key vault's passphrase (BUG-000104-sJpO9KMY, br-VAULT-000004-sJpO9KMY).
 *
 * Where Electron's safe storage cannot be used (no keychain, or Linux with no
 * keyring), the vault that holds the app's SSH identity is created with a
 * passphrase, at least `minLength` characters and given twice, and unlocked
 * with it on each run. `VaultDialog` asks for it; `VaultGate` puts it in front
 * of whatever needs the vault open (New Log Sump…, Reconnect…, Create
 * Sub-Sump…), through `useVaultGate().ensure()`, and asks to unlock a locked
 * vault when the main window starts, so the Sumps can be logged in to.
 */
import {
  createContext,
  type FormEvent,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import { Button, Dialog } from "../components/index.js";
import type { ShellBridge, VaultBridge } from "./bridge.js";

/** Create a vault, or unlock the one there; null: closed. */
export type VaultMode = "create" | "unlock" | null;

/** The dialog's props. */
export interface VaultDialogProps {
  vault: VaultBridge | undefined;
  mode: VaultMode;
  /** The shortest passphrase accepted. */
  minLength: number;
  /** The vault is open. */
  onDone: () => void;
  /** Closed without opening it. */
  onCancel: () => void;
}

/** The dialog: a new passphrase given twice, or the passphrase to unlock. */
export function VaultDialog({ vault, mode, minLength, onDone, onCancel }: VaultDialogProps) {
  const [passphrase, setPassphrase] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  // Each opening: empty fields; a passphrase is never kept.
  useEffect(() => {
    if (mode === null) return;
    setPassphrase("");
    setConfirmation("");
    setError("");
    setBusy(false);
  }, [mode]);

  const open = async (event?: FormEvent) => {
    event?.preventDefault();
    if (!vault || !mode) return;
    if (mode === "create") {
      if ([...passphrase].length < minLength)
        return setError(`The passphrase needs at least ${minLength} characters.`);
      if (passphrase !== confirmation) return setError("The two passphrases differ.");
    } else if (!passphrase) return setError("Type the vault's passphrase.");
    setBusy(true);
    const answer =
      mode === "create"
        ? await vault.create({ passphrase, confirmation })
        : await vault.unlock({ passphrase });
    setBusy(false);
    if (!answer.ok) {
      setPassphrase(mode === "unlock" ? "" : passphrase);
      return setError(answer.message);
    }
    onDone();
  };

  const creating = mode === "create";
  return (
    <Dialog
      id="dlg-vault"
      open={mode !== null}
      onClose={onCancel}
      title={creating ? "Set the Key Vault's Passphrase" : "Unlock the Key Vault"}
      actions={
        <>
          <Button id="vault-cancel" disabled={busy} onClick={onCancel}>
            Cancel
          </Button>
          <Button id="vault-ok" kind="primary" disabled={busy} onClick={() => void open()}>
            {creating ? "Create Vault" : "Unlock"}
          </Button>
        </>
      }
    >
      <p className="dlg-intro muted">
        {creating
          ? `This system's keychain cannot keep the app's keys, so the key vault is locked with a passphrase of yours: at least ${minLength} characters. It is asked once each time the app starts, and cannot be recovered if lost.`
          : "The key vault holds the app's SSH keys, to log in to your Sumps. Type its passphrase to unlock it until the app quits."}
      </p>
      <form onSubmit={(e) => void open(e)}>
        <label className="ctl block">
          Passphrase
          <input
            id="vault-passphrase"
            type="password"
            autoComplete={creating ? "new-password" : "current-password"}
            value={passphrase}
            disabled={busy}
            onChange={(e) => setPassphrase(e.currentTarget.value)}
          />
        </label>
        {creating ? (
          <label className="ctl block">
            Passphrase again
            <input
              id="vault-confirmation"
              type="password"
              autoComplete="new-password"
              value={confirmation}
              disabled={busy}
              onChange={(e) => setConfirmation(e.currentTarget.value)}
            />
          </label>
        ) : null}
      </form>
      <div id="vault-error" className="error" hidden={!error}>
        {error}
      </div>
    </Dialog>
  );
}

/** What the gate gives: make sure the vault is open, asking for its passphrase if needed. */
export interface VaultGateApi {
  /** True once the vault is open (or opens without a passphrase); false if the user cancelled. */
  ensure: () => Promise<boolean>;
}

/** Outside a gate (a component alone, in a test), nothing is asked. */
const VaultGateContext = createContext<VaultGateApi>({ ensure: async () => true });

/** The gate of the component's window. */
export function useVaultGate(): VaultGateApi {
  return useContext(VaultGateContext);
}

/** The props of `VaultGate`. */
export interface VaultGateProps {
  bridge: ShellBridge;
  /** Ask to unlock a locked vault as soon as the window starts (the main window). */
  askAtStart?: boolean;
  children: ReactNode;
}

/** Puts the vault's passphrase dialog in front of what needs the vault open. */
export function VaultGate({ bridge, askAtStart = false, children }: VaultGateProps) {
  const [mode, setMode] = useState<VaultMode>(null);
  const [minLength, setMinLength] = useState(8);
  const waiting = useRef<((open: boolean) => void)[]>([]);

  const settle = (open: boolean) => {
    setMode(null);
    for (const resolve of waiting.current.splice(0)) resolve(open);
  };

  const ensure = useCallback(async (): Promise<boolean> => {
    const vault = bridge.vault;
    if (!vault) return true; // An older main process: it says itself when the vault is locked.
    const s = await vault.state({ create: true });
    if (s.state === "unlocked" || !s.needsPassphrase) return true;
    setMinLength(s.minLength);
    setMode(s.state === "none" ? "create" : "unlock");
    return new Promise<boolean>((resolve) => waiting.current.push(resolve));
  }, [bridge]);

  // A vault locked with a passphrase: asked for at the start, so the Sumps log in.
  useEffect(() => {
    if (!askAtStart || !bridge.vault) return;
    void bridge.vault.state().then((s) => {
      if (s.state === "locked") void ensure();
    });
  }, [askAtStart, bridge, ensure]);

  return (
    <VaultGateContext.Provider value={{ ensure }}>
      {children}
      <VaultDialog
        vault={bridge.vault}
        mode={mode}
        minLength={minLength}
        onDone={() => settle(true)}
        onCancel={() => settle(false)}
      />
    </VaultGateContext.Provider>
  );
}
