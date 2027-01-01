/**
 * Every floating dialog as VS Code shows it (REQ-000138-sJpO9KMY): with
 * `?f=<name>`, the page that opens that dialog, which says in
 * `window.asked` how big a window it asks for; with `&view=dialog`, the page
 * in that window, the dialog filling it. `tests/parity/floating.test.ts`
 * holds the one to the other.
 */
import type { ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { EventFormDialog } from "../../../renderer/src/events/EventFormDialog.js";
import { EventListDialog } from "../../../renderer/src/events/EventListDialog.js";
import { ExportMetricsDialog } from "../../../renderer/src/exports/ExportMetricsDialog.js";
import { SnapshotDialog } from "../../../renderer/src/exports/SnapshotDialog.js";
import { keepInSight } from "../../../renderer/src/floating/fit.js";
import { AbandonDialog } from "../../../renderer/src/recording/Abandon.js";
import { RecoveryDialog } from "../../../renderer/src/recording/RecoveryDialog.js";
import type { PanelSumpView, ShellBridge } from "../../../renderer/src/shell/bridge.js";
import { DockerQuestionDialog } from "../../../renderer/src/shell/DockerQuestionDialog.js";
import type { FloatSize } from "../../../renderer/src/shell/host.js";
import { NewSumpDialog } from "../../../renderer/src/shell/NewSumpDialog.js";
import { PreferencesDialog } from "../../../renderer/src/shell/PreferencesDialog.js";
import { AccessKeyDialog } from "../../../renderer/src/shell/projects/AccessKeyDialog.js";
import { ReconnectDialog } from "../../../renderer/src/shell/projects/ReconnectDialog.js";
import { SetupWizard } from "../../../renderer/src/shell/SetupWizard.js";
import { UpdateDialog } from "../../../renderer/src/shell/UpdateDialog.js";
import { VaultDialog } from "../../../renderer/src/shell/VaultDialog.js";
import { AddSourceDialog } from "../../../renderer/src/streams/AddSourceDialog.js";
import { RemoveDialog } from "../../../renderer/src/streams/RemoveDialog.js";
import { StreamsDialog } from "../../../renderer/src/streams/StreamsDialog.js";
import { ARTIFACT_FIXTURE, EVENT_FIXTURE } from "../eventsFixture.js";
import { bridge, DIALOGS } from "./ours-dialogs.js";
import { REMOVE_STREAMS, TARGETS } from "./streams-data.js";

declare global {
  interface Window {
    /** The size of the window the page asked for. */
    asked?: FloatSize;
  }
}

/** A public key as the app and a Sump give theirs. */
const OWN_KEY =
  "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIParityKeyOfTheAppForTheNewSumpDialog correlate-app";

const none = () => {};
/** What the Sump answers, by path; an event's artifacts at any other. */
const ANSWERS: Record<string, unknown> = {
  "/streams": { streams: REMOVE_STREAMS },
  "/plugins/ssh/public-key": { public_key: OWN_KEY },
  "/streams/self/targets": TARGETS,
  "/events": { events: [EVENT_FIXTURE] },
  "/federation/info": { version: "0.1.2" },
};
const request = async ({ path }: { path: string }) => ({
  ok: true as const,
  value: ANSWERS[path] ?? { artifacts: [ARTIFACT_FIXTURE] },
});
const full = {
  ...bridge,
  sump: { ...bridge.sump, request, identityKey: async () => ({ ok: true, publicKey: OWN_KEY }) },
  store: { get: async () => ({ projects: [] }) },
} as unknown as ShellBridge;
const release = { version: "0.2.0", notes: "", url: "https://example.org", installer: null };
const from = (sump: object) => (
  <ReconnectDialog bridge={full} sump={sump as PanelSumpView} onClose={none} say={none} />
);

/** The dialogs of the parity check, and those it has elsewhere or not at all. */
const FLOATING: Record<string, () => ReactElement> = {
  ...DIALOGS,
  docker: () => <DockerQuestionDialog open onAnswer={none} onDismiss={none} />,
  "reconnect-unknown": () => from({ id: "s1", label: "lab", state: "needs-reconnect" }),
  "access-key": () => <AccessKeyDialog shown={{ label: "lab", key: OWN_KEY }} onClose={none} />,
  recovery: () => (
    <RecoveryDialog open sumpGone={false} onInterruption={none} onNow={none} onLater={none} />
  ),
  abandon: () => (
    <AbandonDialog
      asking={{ action: "Remove the data source", status: "recording" }}
      onCancel={none}
      onAbandon={none}
    />
  ),
  "vault-unlock": () => (
    <VaultDialog vault={bridge.vault} mode="unlock" minLength={8} onDone={none} onCancel={none} />
  ),
  "update-current": () => (
    <UpdateDialog
      update={{} as never}
      state={{ status: "current", appVersion: "0.1.20" }}
      open
      onClose={none}
    />
  ),
  "update-available": () => (
    <UpdateDialog
      update={{} as never}
      state={{ status: "available", appVersion: "0.1.20", release } as never}
      open
      onClose={none}
    />
  ),
  "remove-stream": () => <RemoveDialog bridge={full} open onClose={none} />,
  "new-stream": () => <AddSourceDialog bridge={full} open onClose={none} />,
  "edit-stream": () => <StreamsDialog bridge={full} open onClose={none} />,
  "export-metrics": () => <ExportMetricsDialog open onExport={async () => true} onClose={none} />,
  events: () => (
    <EventListDialog
      open
      request={request}
      version={0}
      say={none}
      onEdit={none}
      onDownload={none}
      onClose={none}
    />
  ),
  "event-form": () => (
    <EventFormDialog
      open
      editing={null}
      request={request}
      activeStream="self"
      say={none}
      onSaved={none}
      onStale={none}
      onClose={none}
    />
  ),
  snapshot: () => (
    <SnapshotDialog
      at={0}
      take={async () => ({
        t: 0,
        panoramaOn: false,
        panoramaUnit: "entries",
        panoramaValue: 5,
        generated_at: "",
        slices: [],
      })}
      save={none}
      onClose={none}
    />
  ),
  "new-sump": () => <NewSumpDialog bridge={full} open onClose={none} />,
  setup: () => <SetupWizard bridge={full} open onClose={none} />,
  preferences: () => (
    <PreferencesDialog
      open
      onClose={none}
      bridge={full}
      theme="system"
      onTheme={none}
      statusBar
      onStatusBar={none}
      live={null}
      onLive={none}
      onShipLogs={none}
      say={none}
    />
  ),
};

const params = new URLSearchParams(location.search);
const view = params.get("view") === "dialog" ? "dialog" : "main";
window.correlateHost = {
  view,
  post: (message) => {
    if (message.t === "float" && message.size) window.asked = message.size;
  },
  onMessage: () => none,
};
if (view === "dialog") {
  document.documentElement.classList.add("floating-page");
  keepInSight();
}
const draw = FLOATING[params.get("f") ?? ""];
const root = document.getElementById("root");
if (root && draw) createRoot(root).render(draw());
else document.title = JSON.stringify(Object.keys(FLOATING));
