/**
 * Our side of the Add Log Sump dialog's parity check (REQ-000058-sJpO9KMY): our
 * NewSumpDialog, open, nothing filled in, on a bridge giving the app's key.
 */
import { createRoot } from "react-dom/client";
import "../../../renderer/src/theme/tokens.css";
import "../../../renderer/src/theme/cttc.generated.css";
import type { ShellBridge } from "../../../renderer/src/shell/bridge.js";
import { NewSumpDialog } from "../../../renderer/src/shell/NewSumpDialog.js";
import { OWN_KEY } from "../cttcNewSump.js";

const bridge = {
  sump: { identityKey: async () => ({ ok: true, publicKey: OWN_KEY }) },
  status: { add: async () => ({ ok: true }) },
} as unknown as ShellBridge;

const root = document.getElementById("root");
if (root) createRoot(root).render(<NewSumpDialog bridge={bridge} open onClose={() => {}} />);
