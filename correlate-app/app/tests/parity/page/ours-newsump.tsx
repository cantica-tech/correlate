/**
 * Our side of the Add Log Sump dialog's parity check (REQ-000058-sJpO9KMY): our
 * NewSumpDialog, open, nothing filled in, on a computer whose Docker answers.
 */
import { createRoot } from "react-dom/client";
import "../../../renderer/src/theme/tokens.css";
import "../../../renderer/src/theme/cttc.generated.css";
import type { ShellBridge } from "../../../renderer/src/shell/bridge.js";
import { NewSumpDialog } from "../../../renderer/src/shell/NewSumpDialog.js";

const bridge = {
  sump: {
    identityKey: async () => ({ ok: true, publicKey: "ssh-ed25519 AAAA correlate-app" }),
    plan: async () => ({ docker: true }),
  },
  status: { add: async () => ({ ok: true }) },
} as unknown as ShellBridge;

const root = document.getElementById("root");
if (root) createRoot(root).render(<NewSumpDialog bridge={bridge} open onClose={() => {}} />);
