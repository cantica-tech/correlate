/**
 * Our side of the dialogs' parity check (br-STYLE-000001-sJpO9KMY): with
 * `?d=<name>`, that one dialog of `DIALOG_CASES`, open on fixed data and a
 * bridge answering it; cttc's side is the same words in cttc's dialog
 * markup (`cttcDialogs.ts`).
 */
import type { ReactElement } from "react";
import { createRoot } from "react-dom/client";
import "../../../renderer/src/theme/tokens.css";
import "../../../renderer/src/theme/cttc.generated.css";
import "../../../renderer/src/shell/shell.css";
import type {
  PanelSumpView,
  ShellBridge,
  SumpTemplate,
} from "../../../renderer/src/shell/bridge.js";
import { DelayDialog } from "../../../renderer/src/shell/DelayDialog.js";
import { EditSumpDialog } from "../../../renderer/src/shell/projects/EditSumpDialog.js";
import {
  ConfirmDeleteDialog,
  DeleteEntryDialog,
  DeleteStepsDialog,
  ExportMissingDialog,
  KeepBothDialog,
  MoveToDialog,
  StoreConflictDialog,
  UninstallSumpDialog,
  UseSumpDialog,
} from "../../../renderer/src/shell/projects/ProjectDialogs.js";
import { ReconnectDialog } from "../../../renderer/src/shell/projects/ReconnectDialog.js";
import { SaveTemplateDialog } from "../../../renderer/src/shell/projects/SaveTemplateDialog.js";
import { TemplatesDialog } from "../../../renderer/src/shell/TemplatesDialog.js";
import { VaultDialog } from "../../../renderer/src/shell/VaultDialog.js";
import { PromoteDialog } from "../../../renderer/src/streams/PromoteDialog.js";
import type { DialogCase } from "./dialogs-cases.js";

const none = () => {};

const TEMPLATE: SumpTemplate = {
  id: "tpl-1",
  name: "web",
  createdAt: "2026-12-19T10:00:00Z",
  image: { kind: "default" },
  sumpPort: 8765,
  sshPort: 22,
  selfFollowed: null,
  streams: [
    {
      kind: "ssh",
      target: "ops@db1",
      port: 22,
      followed: { containers: ["pg"], services: [] },
    },
  ],
  events: [{ name: "cpu high", stream: "self" }],
};

export const bridge = {
  sump: {
    request: async ({ path }: { path: string }) =>
      path === "/streams"
        ? {
            ok: true,
            value: {
              streams: [{ id: "ssh:ops@db1:22", kind: "ssh", label: "ops@db1", host: "db1" }],
            },
          }
        : path === "/federation/info"
          ? { ok: true, value: { version: "0.1.2" } }
          : { ok: false, error: { kind: "http", message: "404", status: 404 } },
    active: async () => ({ id: "s1", name: "lab", kind: "remote" }),
  },
  stream: { active: async () => "ssh:ops@db1:22" },
  store: { reconnectSump: async () => ({ ok: true }) },
  status: { add: async () => ({ ok: true }) },
  templates: {
    list: async () => ({ ok: true, value: [TEMPLATE] }),
  },
} as unknown as ShellBridge;

const IMPORTED = {
  id: "s1",
  label: "lab",
  state: "needs-reconnect",
  remote: { target: "ops@lab.example.org", sshPort: 22 },
} as unknown as PanelSumpView;

/** Each dialog, as the parity check draws it. */
export const DIALOGS: Record<DialogCase, () => ReactElement> = {
  "confirm-delete": () => (
    <ConfirmDeleteDialog
      asked={{
        title: "Delete Log Sump lab?",
        steps: [
          "A recording on lab is stopped and saved first.",
          "lab is uninstalled from its host.",
          "lab leaves Payments.",
        ],
        button: "Delete lab",
        children: [{ id: "c1", label: "edge-1", parent: "lab" }],
      }}
      choices={{}}
      onChoose={none}
      onCancel={none}
      onConfirm={none}
    />
  ),
  "delete-steps": () => (
    <DeleteStepsDialog
      failed={{
        name: "Payments",
        icon: "project",
        steps: [
          { what: "Stop the recording", ok: true },
          { what: "Uninstall lab", ok: false, message: "lab did not answer" },
        ],
        note: "Payments and lab stay as they were.",
      }}
      onClose={none}
    />
  ),
  "export-missing": () => (
    <ExportMissingDialog
      missing={{ name: "Payments", missing: ["trip.recording", "old/run.cttc-record"] }}
      onCancel={none}
      onExport={none}
    />
  ),
  "store-conflict": () => (
    <StoreConflictDialog name="Payments" onCancel={none} onDisk={none} onMine={none} />
  ),
  "keep-both": () => (
    <KeepBothDialog names={["run.recording"]} icon="recordind" onCancel={none} onKeepBoth={none} />
  ),
  "move-to": () => (
    <MoveToDialog
      choosing={{
        title: "Move run.recording to",
        icon: "recordind",
        choices: [
          { row: "a", label: "Payments" },
          { row: "b", label: "Payments / old" },
          { row: "c", label: "Atlas" },
        ],
      }}
      choice="b"
      onChoice={none}
      onCancel={none}
      onMove={none}
    />
  ),
  "delete-entry": () => (
    <DeleteEntryDialog
      deleting={{ name: "run.recording", icon: "recordind", open: true }}
      onCancel={none}
      onDelete={none}
    />
  ),
  uninstall: () => <UninstallSumpDialog name="lab" onCancel={none} onUninstall={none} />,
  "use-sump": () => <UseSumpDialog name="lab" onCancel={none} onUse={none} />,
  "track-delay": () => (
    <DelayDialog delaying={{ name: "web", secs: 2 }} onSet={none} onClose={none} />
  ),
  reconnect: () => <ReconnectDialog bridge={bridge} sump={IMPORTED} onClose={none} say={none} />,
  edit: () => (
    <EditSumpDialog
      bridge={bridge}
      sump={{
        id: "s1",
        name: "lab",
        kind: "remote",
        sshTarget: "ops@lab.example.org",
      }}
      onClose={none}
      say={none}
    />
  ),
  promote: () => <PromoteDialog bridge={bridge} open onClose={none} />,
  "save-template": () => (
    <SaveTemplateDialog
      bridge={bridge}
      sump={{ id: "s1", label: "lab" }}
      onClose={none}
      say={none}
    />
  ),
  templates: () => <TemplatesDialog bridge={bridge} open onClose={none} say={none} />,
  vault: () => (
    <VaultDialog vault={bridge.vault} mode="create" minLength={8} onDone={none} onCancel={none} />
  ),
};

const name = new URLSearchParams(location.search).get("d") as DialogCase | null;
const root = document.getElementById("root");
const draw = name ? DIALOGS[name] : undefined;
if (root && draw) createRoot(root).render(draw());
