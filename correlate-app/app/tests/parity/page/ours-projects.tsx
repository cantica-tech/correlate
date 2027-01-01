/**
 * The redesign's own pictures (correlate-sidebar Phase 6, REQ-000083-sJpO9KMY;
 * design section 12): the project panels and their trees, the toolbar, the
 * tab strip, and the view with no tab. cttc has none of these, so they are
 * compared with reference images of their own (`tests/parity/reference/`).
 * `?case=tabs` shows two projects and three tabs; `?case=empty`, no tab.
 */
import { createRoot } from "react-dom/client";
import "../../../renderer/src/theme/tokens.css";
import "../../../renderer/src/theme/cttc.generated.css";
import type { ShellBridge, TabView, WorkspaceView } from "../../../renderer/src/shell/bridge.js";
import { ProjectsArea } from "../../../renderer/src/shell/projects/ProjectsArea.js";
import { Sidebar } from "../../../renderer/src/shell/Sidebar.js";
import { EmptyView, TabStrip } from "../../../renderer/src/shell/TabStrip.js";

const empty = new URLSearchParams(window.location.search).get("case") === "empty";

const sump = (id: string, label: string, recording = false) => ({
  id,
  label,
  state: "active" as const,
  selected: true,
  live: "active",
  problem: null,
  recording,
  stale: false,
  streams: [
    {
      id: "self",
      name: `${label} Sources`,
      collected: { kind: "self", containers: ["nginx"], services: [], paused: false },
    },
    {
      id: "ssh:ops@web1:22",
      name: "ops@web1",
      via: "via web1 (sub-Sump)",
      collected: { kind: "ssh", containers: ["api"], services: ["jobs"], paused: false },
    },
    { id: "api", name: "api", disabled: "deploy@ops no longer has this data stream" },
  ],
  events: [{ id: "slow", name: "slow requests" }],
});
const tabs: TabView[] = empty
  ? []
  : [
      {
        key: "p:pay",
        kind: "project",
        label: "Payments",
        title: "Payments",
        project: "pay",
        path: null,
        stream: "self",
      },
      {
        key: "m:pay:incidents/checkout.recording",
        kind: "metric",
        label: "checkout.recording",
        title: "/metrics/Payments/incidents/checkout.recording",
        project: "pay",
        path: "/metrics/Payments/incidents/checkout.recording",
        stream: null,
      },
      {
        key: "p:ops",
        kind: "project",
        label: "Operations",
        title: "Operations",
        project: "ops",
        path: null,
        stream: null,
      },
    ];
const view: WorkspaceView = {
  mode: "writable",
  why: null,
  projects: [
    { id: "ops", name: "Operations" },
    { id: "pay", name: "Payments" },
  ],
  panels: [
    {
      id: "pay",
      name: "Payments",
      dirty: false,
      sumps: [sump("s1", "deploy@pay")],
      metrics: [
        {
          kind: "folder",
          path: "incidents",
          name: "incidents",
          children: [
            { kind: "file", id: "m:pay:incidents/checkout.recording", name: "checkout.recording" },
          ],
        },
        { kind: "file", id: "m:pay:baseline.recording", name: "baseline.recording" },
      ],
    },
    {
      id: "ops",
      name: "Operations",
      dirty: true,
      sumps: [sump("s2", "deploy@ops", true)],
      metrics: [
        {
          kind: "file",
          id: "m:ops:gone.recording",
          name: "gone.recording",
          missing: "the file is gone",
        },
      ],
    },
  ],
  selected: "pay",
  orphans: [{ kind: "file", id: "o:loose.recording", name: "loose.recording" }],
  tabs,
  activeTab: empty ? null : "p:pay",
};
const bridge = {
  store: {
    get: async () => view,
    onChanged: () => () => {},
    onShown: () => () => {},
  },
  sidebar: { onAsk: () => () => {} },
} as unknown as ShellBridge;
const noop = () => {};

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <div id="stage">
      <div id="app-body" data-dock="left">
        <Sidebar
          layout={{ dock: "left", lastDock: "left", width: 240, collapsed: false }}
          detached={false}
          onChange={noop}
          projects={
            <ProjectsArea
              bridge={bridge}
              collapsed={false}
              onExpand={noop}
              say={noop}
              onPreferences={noop}
              onNewSump={noop}
            />
          }
        />
        <div id="action-bar-splitter" />
        <div id="main-content">
          <TabStrip
            tabs={tabs}
            active={view.activeTab ?? null}
            dirty={new Set(["ops"])}
            recording="p:ops"
            onActivate={noop}
            onClose={noop}
          />
          {empty ? <EmptyView /> : <div className="tab-note" id="tab-view" role="tabpanel" />}
        </div>
      </div>
    </div>,
  );
