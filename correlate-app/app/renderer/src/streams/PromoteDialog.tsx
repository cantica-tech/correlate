/**
 * Create Sub-Sump on This Host… (FR-000324-sJpO9KMY; br-FED-000001 and
 * br-FED-000004-sJpO9KMY as narrowed for sub-Sumps; design
 * `docs/design/hierarchical-sumps.md` section 4.1): a consent dialog. It
 * names the parent (the window's Sump), the host and SSH user, the image's
 * version (the parent's), the folder and loopback ports it will use on the
 * host, that the sub-Sump mounts the host's Docker socket, and that the user
 * will own it. Cancel sends nothing; Create sends the stream, and the main
 * process adds only the user's public key (br-VAULT-000001). The sub-Sump
 * then shows under its parent, in the parent's project.
 */
import { useEffect, useState } from "react";
import { Button, Dialog } from "../components/index.js";
import { floating } from "../floating/floating.js";
import type { PromoteResult, ShellBridge } from "../shell/bridge.js";
import { useVaultGate } from "../shell/VaultDialog.js";
import { listStreams, type Stream } from "./api.js";

/** The dialog's props. */
export interface PromoteDialogProps {
  bridge: ShellBridge;
  open: boolean;
  onClose: () => void;
  /** Called after a sub-Sump is created, for the pill to read the streams again. */
  onPromoted?: () => void;
}

/** What a creation's answer says, for people. */
export function promoteText(result: PromoteResult): string {
  if (!result.ok) return `No sub-Sump was created: ${result.message}`;
  const name = `${result.child.host} (sub-Sump)`;
  return result.catalog.ok
    ? `Created ${name}: it collects ${result.child.stream} from now on, and shows under its parent`
    : `Created ${name}: it collects ${result.child.stream} from now on; it is not shown under its parent (${result.catalog.message})`;
}

/** The streams that can have a sub-Sump: over SSH, without one yet. */
export function promotable(streams: Stream[]): Stream[] {
  return streams.filter((s) => s.kind === "ssh" && !s.secondary);
}

/** An SSH stream's host and user, from its ID (`ssh:<user>@<host>:<port>`). */
export function streamHost(stream: Stream): { host: string; user: string } {
  const where = stream.id.replace(/^ssh:/, "").replace(/:\d+$/, "");
  const at = where.lastIndexOf("@");
  return {
    host: stream.host || (at === -1 ? where : where.slice(at + 1)),
    user: at === -1 ? "" : where.slice(0, at),
  };
}

/** What the user consents to, in order (design section 4.1). */
export function consentSteps(parent: string, stream: Stream, version: string | null): string[] {
  const { host, user } = streamHost(stream);
  return [
    `${parent} installs a sub-Sump on ${host}, over SSH as ${user || "its SSH user"}, with the access it already has to collect ${stream.label}.`,
    `It runs the Sump image ${version ? `version ${version}` : "of the same version"}, as ${parent} does.`,
    `On ${host} it uses the folder ~/.correlate-sump-child-… and ports on 127.0.0.1 (loopback) only.`,
    `It mounts ${host}'s Docker socket, which gives it full control of Docker there.`,
    "You will own it: only your public key is sent; no private key leaves this machine.",
    `It collects ${stream.label} from now on; ${parent} keeps showing it, its history included.`,
  ];
}

/** The consent dialog of Create Sub-Sump on This Host…. */
function PromoteDialogShown({ bridge, open, onClose, onPromoted }: PromoteDialogProps) {
  const [streams, setStreams] = useState<Stream[]>([]);
  const [chosen, setChosen] = useState("");
  const [parent, setParent] = useState("this Sump");
  const [version, setVersion] = useState<string | null>(null);
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const { ensure } = useVaultGate();

  useEffect(() => {
    if (!open) return;
    setStatus("");
    void (async () => {
      const r = await listStreams(bridge.sump.request);
      if (!r.ok) return setStatus(r.message);
      const offered = promotable(r.value);
      setStreams(offered);
      const active = (await bridge.stream?.active()) ?? null;
      setChosen(offered.find((s) => s.id === active)?.id ?? offered[0]?.id ?? "");
      if (offered.length === 0)
        setStatus("No data stream over SSH without a sub-Sump: there is no host to create one on");
      const sump = await bridge.sump.active?.();
      if (sump?.name) setParent(sump.name);
      // The sub-Sump runs the parent's own image (br-BUILD-000007, Decision 8).
      const info = await bridge.sump.request({ method: "GET", path: "/federation/info" });
      const v = info.ok ? (info.value as { version?: unknown } | null)?.version : null;
      setVersion(typeof v === "string" && v ? v : null);
    })();
  }, [open, bridge]);

  const create = async () => {
    if (!chosen || !bridge.stream?.promote) return;
    if (!(await ensure()))
      return setStatus("The key vault is locked: unlock it to create a sub-Sump.");
    const stream = streams.find((s) => s.id === chosen);
    const host = stream ? streamHost(stream).host : chosen;
    setBusy(true);
    setStatus(`Creating a sub-Sump on ${host}…`);
    const result = await bridge.stream.promote(chosen);
    setBusy(false);
    const text = promoteText(result);
    setStatus(text);
    void bridge.status.add(text);
    if (result.ok) {
      onPromoted?.();
      onClose();
    }
  };

  const stream = streams.find((s) => s.id === chosen);
  return (
    <Dialog
      id="dlg-promote"
      open={open}
      onClose={busy ? () => {} : onClose}
      title="Create Sub-Sump on This Host"
      actions={
        <>
          <Button id="dlg-promote-cancel" autoFocus disabled={busy} onClick={onClose}>
            Cancel
          </Button>
          <Button
            id="dlg-promote-ok"
            kind="primary"
            title="Create the sub-Sump on the stream's host, as listed above"
            disabled={busy || !chosen}
            onClick={() => void create()}
          >
            Create Sub-Sump
          </Button>
        </>
      }
    >
      <label className="ctl block">
        Data stream
        <select
          id="promote-stream"
          value={chosen}
          disabled={busy}
          onChange={(e) => setChosen(e.currentTarget.value)}
        >
          {streams.map((s) => (
            <option key={s.id} value={s.id}>
              {s.label}
            </option>
          ))}
        </select>
      </label>
      {stream ? (
        <ul id="promote-consent" className="dlg-intro" aria-label="What creating it does">
          {consentSteps(parent, stream, version).map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      ) : null}
      <div id="promote-status" className="muted" role="status">
        {status}
      </div>
    </Dialog>
  );
}

/** PromoteDialog, in a window of its own in VS Code (REQ-000134-sJpO9KMY). */
export const PromoteDialog = floating("PromoteDialog", PromoteDialogShown, {
  open: (p) => p.open,
  dismiss: (p) => p.onClose(),
  size: { width: 620, height: 320 },
});
