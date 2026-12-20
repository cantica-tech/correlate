/**
 * The app's root component: the shell, cttc's sidebar beside the main
 * content (REQ-000021-sJpO9KMY). The status bar and the menus come with
 * Items 23 and 24 of `docs/roadmap/correlate-app-rewrite.md`.
 */
import { Shell } from "./shell/Shell.js";
import { VaultGate } from "./shell/VaultDialog.js";

/**
 * The root: the shell, or the detached sidebar alone, behind the key vault's
 * passphrase where one is needed (BUG-000104-sJpO9KMY); the main window asks
 * for it as it starts.
 */
export function App({ detached = false }: { detached?: boolean }) {
  const bridge = window.correlate;
  if (!bridge) return <main />;
  return (
    <VaultGate bridge={bridge} askAtStart={!detached}>
      <Shell bridge={bridge} detached={detached} />
    </VaultGate>
  );
}
