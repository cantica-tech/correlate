/**
 * The key vault's gate (`VaultDialog.tsx`), apart from its dialog so that a
 * floating dialog (`floating/floating.tsx`, REQ-000134-sJpO9KMY) can ask its
 * owner page.
 */
import { createContext } from "react";

/** What the gate gives: make sure the vault is open, asking for its passphrase if needed. */
export interface VaultGateApi {
  /** True once the vault is open (or opens without a passphrase); false if the user cancelled. */
  ensure: () => Promise<boolean>;
}

/**
 * Outside a gate (a component alone, in a test), nothing is asked. A floating
 * dialog asks its owner page (`floating/floating.tsx`).
 */
export const VaultGateContext = createContext<VaultGateApi>({ ensure: async () => true });
