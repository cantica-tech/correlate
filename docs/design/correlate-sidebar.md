# Correlate: project-centric sidebar, interaction and data design

**Status:** Approved for implementation, 2026-12-09. This closes Phase 0 of
the [correlate-sidebar roadmap](../roadmap/correlate-sidebar.md).

**Decisions:** ADR-000001 to ADR-000012 in correlate-app's criterion. Section
10 lists them. Where this document and a decision differ, the decision wins.

**Baseline:** `main` at `93cb790`. Section 9's inventory was taken from it on
2026-12-09.

## 1. Layouts

The sidebar keeps today's frame: left or right dock, collapse to a rail,
detach into its own window and bring back, and resize from 120 to 480 px. Its
look stays cttc's (ADR-000012). Only its content changes: a toolbar, then one
panel per loaded project, then the orphaned-metrics panel.

Docked (left shown; right mirrors it):

```text
┌───────────────────────────┬──────────────────────────────────────────────┐
│ ◂  ◧ ◨ ⧉     ＋ ⇩ ⤓ ⤒ ⟳ ⚙ │ [Payments ×] [checkout.recording ×] [+]      │
├───────────────────────────┤──────────────────────────────────────────────│
│ ▾ Payments            ⏺   │                                              │
│   ▾ Log Sumps             │   the active tab: live view of the Sump      │
│     ▾ deploy@docker-host  │   selected in Payments, or the analysis view │
│       ▾ Data Streams      │   of a metric file                           │
│           api             │                                              │
│           worker  ⚠       │                                              │
│       ▸ Events            │                                              │
│   ▾ Metrics               │                                              │
│     ▸ incidents           │                                              │
│       checkout.recording  │                                              │
│ ▸ Billing                 │                                              │
│ ▸ Orphaned metrics        │                                              │
└───────────────────────────┴──────────────────────────────────────────────┘
```

The toolbar sits right-aligned under the dock controls, in this order: New
Project (＋), Load Project (⇩), Import Project (⤓), Export Project (⤒), Refresh
(⟳), Preferences (⚙). The glyphs above are placeholders. Each button uses an
icon from cttc's set or the correlator set (ADR-000011), with a tooltip and an
accessible name that say what it does ("Create a new project", and so on).

Collapsed (the rail):

```text
┌────┐
│ ▸  │  expand
│ ＋ │  the six toolbar buttons, the same order
│ ⇩  │
│ ⤓  │
│ ⤒  │
│ ⟳  │
│ ⚙  │
│────│
│ P  │  one initial per loaded project; tooltip: the full name;
│ B  │  click: expand the sidebar on that project
└────┘
```

Detached: the same content in the sidebar's own window, with Bring Back in
place of the dock controls. It is a window of the one running instance. Both
windows show the same store, and a change in one appears in the other.

Narrow (120 to 180 px): labels end with an ellipsis and keep their full text
in a tooltip. The toolbar wraps onto a second row rather than hiding buttons,
and status marks (⏺, ⚠, ⊘) keep their place at the right end of each row.

## 2. Tree

```text
Project name
├── Log Sumps
│   └── username@host
│       ├── Data Streams
│       │   └── <stream or container name>
│       └── Events
│           └── <event name>
└── Metrics
    ├── <folder>
    │   └── <metric file>
    └── <metric file>
Orphaned metrics
├── <folder>, such as "Billing (deleted 2026-12-09 15-04)"
└── <metric file>
```

**Node states** are shown by a mark at the right of the row. The reason is in
the tooltip and in the status bar when the row is selected.

| State | Mark | Meaning | Actions |
| --- | --- | --- | --- |
| normal | none | as stored, confirmed | all |
| recording | ⏺ | a recording runs on this Sump (also shown on its project) | all; Delete warns |
| busy | spinner | an operation runs on this node: uninstall, import, move | only Cancel, where it applies |
| unreachable | ⚠ grey | the Sump does not answer (timeout, refused, forward down); not conclusive | all; actions that need the Sump fail with the reason |
| needs reconnect | ⚠ | an imported Sump, never connected on this machine | Reconnect…, Delete Log Sump |
| disabled | ⊘ | a confirmed mismatch: the Sump answers without this stream or event, answers as another Sump, or a file is absent from disk (ADR-000007) | Revalidate, Delete |
| missing (legacy) | ⊘ | an external file a legacy project referenced is gone | Locate…, Remove from project |
| uninstalling | spinner | marked before the remote uninstall (ADR-000009) | none until it ends |

Selecting a row never deletes or moves anything. A double click, or Enter,
opens the row (section 4).

## 3. Menus

Every menu item names its target. Destructive items are red, sit last in their
group, and always confirm. Disabled items stay visible, with the reason in
their tooltip.

**Project node.**

```text
Save
Rename                      F2
Delete Project…             Delete        (red)
──────────────
New Log Sump…
──────────────
Import Metrics File…
```

**Sump node** (`username@host`).

```text
Update…
Delete Log Sump…                          (red)
──────────────
New Log Sump…
──────────────
Capture Metrics
Take Snapshot…
Import Metrics File…
──────────────
Create Event…
```

These menus have no counterpart in the roadmap, so they keep the actions that
exist today (ADR-000010):

- **Log Sumps node:** New Log Sump…
- **Data Streams node:** New Data Stream…, Edit Data Streams…
- **Stream node:** Close Data Stream, Remove Data Stream… (red), Promote to a
  Secondary Sump…
- **Events node:** Create Event…, Edit Events… (the event list dialog)
- **Event node:** Edit Event…, Delete Event… (red)
- **Metrics node and folders:** New Folder…, Import Metrics File…, Rename,
  Move to…, Duplicate, Delete… (red)
- **Metric file:** Open, Rename, Move to…, Duplicate, Delete… (red)
- **Orphaned metric file:** Open, Move to Project…, Rename, Duplicate,
  Delete… (red)
- **Disabled node:** Revalidate, then that node's delete action

**Delete confirmations** list what will happen, in the order it happens. For a
project: the recordings and remote work that will stop, the Sumps that will be
uninstalled, the folder its metrics will be kept in. For a Sump: the stop and
the uninstall. The confirm button repeats the action ("Delete Payments"), and
Cancel has the focus.

## 4. Inline naming

New Project, Import Project on a name collision, Rename and New Folder edit
the name in place, in the row:

- The editor is modal: until Enter or Escape, the rest of the sidebar ignores
  input, and focus stays in the editor.
- Enter commits a valid name. An invalid one keeps the editor open with the
  reason under it, such as "A project named payments already exists" or
  "default is reserved". The rules are ADR-000001's.
- Escape cancels:
  - for New Project, the pending panel disappears and nothing is written;
  - for an import, nothing is imported;
  - for Rename, the old name stays.
- Focus then returns to the row, or for a cancelled New Project, to the New
  Project button.

## 5. Tabs

Tabs sit above the view, in the order they were opened, with × to close (for
the pointer; section 14):

- **Opening.** Opening a project node (Enter or double click) opens its tab,
  which shows the live view of the Sump selected in its tree. Opening a metric
  file opens its tab in the analysis view. An item already open gets its tab
  focused instead of a second tab (ADR-000005).
- **The active tab.** Exactly one tab is active, and it is the only context
  for the File menu, Capture, Snapshot and the status bar. Selecting a tab
  selects its row in the tree, and the reverse.
- **No tabs.** The view shows an empty state ("Open a project or a metric
  file"), and actions that need a view are disabled, each saying why.
- **Recordings.** A recording continues when its tab is switched away or
  closed (ADR-000006). Its tab and project show ⏺.
- **Restart.** Open panels, tabs and the active tab come back after a restart.
  Recordings do not resume through this; crash recovery handles them as today.
- **Background tabs.** Only the active tab polls its Sump and draws. A
  background tab keeps its view state (time window, cursor, hidden series).

## 6. Application menu and shortcuts

**File:** New Project, Load Project… (Ctrl+O), Import Project…, Save Project
(Ctrl+S), Export Project… (Ctrl+Shift+S), then:

- Import Metrics File…
- Start or Resume Recording, Pause Recording, Stop Recording…
- Export Metrics…, Ship Logs…
- Restart, Quit (Ctrl+Q)

The project items act on the active tab's project. The recording items act on
the active tab's own recording, and are enabled by its view: live, with a
Sump, and the recording's state. Stop Recording saves into the project's
Metrics folder without a save dialog (ADR-000010).

**Edit, View, Window and Help** are unchanged, except for two things. Help
gains nothing, since About is already there. Ctrl+W closes the active tab, and
the window only when no tab is left.

**Shortcuts:**

| Keys | Action |
| --- | --- |
| Ctrl+O | Load Project… |
| Ctrl+S | Save the active tab's project |
| Ctrl+Shift+S | Export the active tab's project… |
| Ctrl+Tab, Ctrl+Shift+Tab | next and previous tab |
| Ctrl+W | close the active tab |

On macOS, Ctrl is ⌘, except Ctrl+Tab and Ctrl+Shift+Tab (section 14). The
existing shortcuts keep their keys.

## 7. Keyboard and assistive technology

- **Tree.** The tree follows the WAI-ARIA tree pattern (`role="tree"`,
  `treeitem`, `aria-expanded`, `aria-level`, `aria-selected`):
  - Up and Down move between visible rows; Right expands or moves to the
    first child, Left collapses or moves to the parent.
  - Home and End go to the first and last row.
  - Enter opens; F2 renames.
  - Delete runs the row's delete action, with its confirmation.
  - Shift+F10 or the menu key opens the row's menu.
  - Typing a letter moves to the next row starting with it.
- **States.** A row's state is part of its accessible name, such as "worker,
  disabled: the Sump no longer has this stream".
- **Toolbar and menus.** The toolbar is a `toolbar`: Tab enters it, and arrows
  move within it. Menus are `menu` and `menuitem`: arrows move, Enter runs,
  Escape closes and returns focus to the row.
- **Errors.** Errors are announced through a polite live region (the status
  bar) and remain in its history.
- **Focus.** After a dialog, a menu or inline naming, focus returns to the
  element that opened it. After a deletion, it goes to the next row, or else
  the previous one.

## 8. Errors and feedback

Nothing fails silently. Each failure says what failed, why, and what is
unchanged:

| Situation | Shown | State after |
| --- | --- | --- |
| store write fails | status bar error, with the path and the reason; the project keeps a "not saved" mark | the last good store stays on disk; the change is kept in memory and retried on Save |
| store damaged or of an unknown version at start | a dialog: the file was kept as `store.yaml.damaged-<time>`, or "made by a newer correlate-app" | the app starts without that store, never overwriting it |
| a change made outside the app (store or files) | Refresh, or the monitor, shows the difference; with unsaved changes, a dialog: keep mine, take the disk's, or cancel | nothing overwritten without that choice |
| Sump uninstall fails | the node returns to normal, with the error | the Sump stays in the project (ADR-000009) |
| project deletion fails part-way | a dialog listing each step and its result | the project stays; Sumps already uninstalled are shown as such |
| import refused | the archive's first problem, such as "metrics/../x: a path leaves the archive" | nothing written |
| a file operation is interrupted | at the next start: "finished moving 3 files" or "put back 3 files" | `pending-ops.json` replayed (ADR-000008) |
| second launch | the running window comes forward, and files passed to the launch are handed to it | one instance |

## 9. Action map

Where each action reachable at `93cb790` goes (ADR-000010). "Kept" means the
same place and behavior.

| Today | Where | Goes to | Change |
| --- | --- | --- | --- |
| New Sump… | sidebar Sump | project and Sump menus: New Log Sump…; the new Sump is added to that project as `user@host` | moved |
| Edit Sump… (disabled) | sidebar Sump | Sump menu: Update… | enabled when built (Phase 3) |
| Uninstall Sump… (disabled) | sidebar Sump | Sump menu: Delete Log Sump… | enabled when built (Phase 3) |
| New Data Stream…, Edit Data Streams… | sidebar Sump | Data Streams node menu | moved |
| Close Data Streams, Remove Data Stream… | sidebar Sump | stream node menu | moved |
| New Project… | sidebar Projects, File | toolbar New Project, File > New Project | becomes inline naming in the store |
| Open Project… | sidebar Projects, File (Ctrl+O shown, unbound) | toolbar Load Project, File > Load Project… (Ctrl+O bound) | loads from the store |
| Add Files… | sidebar Projects, File, project row | Import Metrics File… (copy into orphaned) plus Move to Project… | replaced (ADR-000003) |
| Import cttc Files… | sidebar Projects, File | Import Metrics File… (cttc formats accepted) | merged |
| Save Project (Ctrl+S shown, unbound) | File, project row | project menu Save, File > Save Project (Ctrl+S bound) | acts on a store project |
| Save Project As… (Ctrl+Shift+S shown, unbound) | File, project row | Export Project… (Ctrl+Shift+S bound) | replaced |
| Recent projects | project row | none: every project is in the store | removed |
| Rename… (project) | project row | project menu Rename (inline, F2) | kept |
| New Folder…, Rename…, Move to…, Remove Folder | project tree folders | Metrics folder menu | folders become real folders on disk (ADR-000008) |
| Move to…, Remove from Project | project tree files | metric file menu: Move to…, Delete… (to the trash) | Remove from Project applies only to legacy external files |
| Bind to This Sump, Unbind from Its Sump | project row | none: a Sump belongs to its project | removed |
| Create Event… | sidebar Events | Sump and Events node menus | moved |
| Edit Events… | sidebar Events | Events node menu; event node Edit…, Delete… | moved |
| Preferences | sidebar | toolbar Preferences | moved |
| About correlate-app | sidebar | Help > About, macOS app menu | removed from sidebar |
| Quit | sidebar | File > Quit (Ctrl+Q), macOS app menu | removed from sidebar |
| Start, Pause, Stop Recording | File, chart transport | the same, on the active tab's view; enabled by its state | Stop saves into the project's Metrics |
| Capture metrics | chart time menu | the same, plus the Sump menu's Capture Metrics; saves into the project's Metrics | no save dialog |
| Take snapshot at this time | chart time menu | the same, plus the Sump menu's Take Snapshot…; a file saved where the user picks, not in the tree | kept |
| Export Metrics…, Ship Logs…, Restart | File | kept | kept |
| Delay… | legend (analysis) | kept | kept |
| Sump pill switcher and menu (New, Edit, Uninstall disabled) | status bar | kept; acts on the active tab's project; items enabled when they work | switcher lists that project's Sumps |
| Stream pill switcher and menu, Promote… | status bar | kept; Promote… also on the stream node | added location |
| Log panel menu (Search, Sort, Export) | log panel | kept | kept |
| Edit, View, Window, Help items | menu bar | kept; Ctrl+W closes a tab first | Ctrl+W changes |
| Field context menu (Cut, Copy, Paste, Select All) | every window | kept | kept |

## 10. Decisions

| ADR | Decision |
| --- | --- |
| ADR-000001 | names: NFC, unique ignoring case, filesystem-safe, `default` reserved; legacy Default becomes "Default project" |
| ADR-000002 | archive: ZIP of `project.yaml` and `metrics/`, no secrets, validated before applied, imported Sumps need reconnecting |
| ADR-000003 | an individually imported metric file is copied into the orphaned area; Move to Project… is explicit |
| ADR-000004 | deleting a project stops its work, uninstalls its Sumps, keeps its metrics and `project.yaml`, or stays if any step fails |
| ADR-000005 | tabs: one per item, focused if open, restored after restart, only the active one polls |
| ADR-000006 | recordings and remote work stay bound to their project across tab changes |
| ADR-000007 | monitoring disables only confirmed discrepancies, never deletes |
| ADR-000008 | folder operations: trash, keep both, logged and recoverable |
| ADR-000009 | uninstall is marked before it runs and finished after a crash |
| ADR-000010 | the action map of section 9 |
| ADR-000011 | rail, icons and keyboard conventions |
| ADR-000012 | the frame keeps cttc's parity; rollback by untouched originals |

## 11. Data contracts

### 11.1 Locations

| What | Windows | macOS, Linux |
| --- | --- | --- |
| store | `%USERPROFILE%\.correlate\store.yaml` | `~/.correlate/store.yaml` |
| project metrics | `%USERPROFILE%\.correlate\metrics\<project folder>\` | `~/.correlate/metrics/<project folder>/` |
| orphaned metrics | `%USERPROFILE%\.correlate\metrics\.orphaned\` | `~/.correlate/metrics/.orphaned/` |
| pending file operations | `%USERPROFILE%\.correlate\pending-ops.json` | `~/.correlate/pending-ops.json` |

A project's folder is its name (ADR-000001). `.orphaned` cannot collide with a
project, because names never start with a dot. Settings, the catalog, the
vault and recordings in progress stay where they are today.

### 11.2 `store.yaml`, version 1

```yaml
schema: correlate-store
version: 1
projects:
  - id: prj-01JF8Q4C2N            # stable: renames never change it
    name: Payments                # also its folder under metrics/
    created: 2026-12-09T15:04:00Z
    sumps:
      - id: sump-3c1f            # the catalog's Sump ID; keys stay in the vault
        label: deploy@docker-host
        state: active            # active | uninstalling | needs-reconnect
        streams:
          - {id: str-api, name: api}
        events:
          - {id: evt-7, name: high latency}
    selectedSump: sump-3c1f
    metrics:                      # per-file data; the folders are the disk's
      - {id: met-91, path: incidents/checkout.recording, tracks: {}}
    external:                     # legacy references, never moved (ADR-000012)
      - {id: ext-2, path: /Users/me/old/run.recording, folder: incidents}
session:
  panels: [prj-01JF8Q4C2N]
  tabs:
    - {kind: project, id: prj-01JF8Q4C2N}
    - {kind: metric, id: met-91}
  active: 0
```

- **Writes.** The store is written atomically: to a temporary file, flushed,
  then renamed. A store of another `schema` or a higher `version` is refused
  and left untouched (section 8).
- **Ownership.** A Sump ID appears in exactly one project.
- **Secrets.** No secret is ever in the store.

### 11.3 Archive (ADR-000002)

```text
payments.zip
├── project.yaml        schema: correlate-project, version: 1; the project
│                       entry above without IDs of this machine, the Sumps
│                       as descriptors, the missing files listed
└── metrics/
    ├── incidents/checkout.recording
    └── …
```

### 11.4 Migration (Phase 1)

- **Default project.** `default.correlator`, if it holds anything, becomes
  the project "Default project".
- **Other projects.** Each `.correlator` file is brought in by Import Project,
  with its references kept as `external`.
- **Originals.** No original file is changed, moved or deleted
  (ADR-000012).
- **Repeating.** Migration runs once. It records what it did in the store, and
  a second run changes nothing.

## 12. Tests and rules to change

These change in Phase 2, deliberately, with the reasons recorded
(ADR-000012):

- `renderer/src/shell/tests/sidebar.test.tsx` and
  `main/src/tests/sidebar-sections.test.ts`. Today they hold the sidebar's
  sections and entries; they will hold the toolbar, the panels and the tree.
- `tests/parity/`. The cases `open`, `rail`, `right` and `detached` keep the
  frame pixel-matched to cttc. The panels and tree inside get their own
  reference images, recorded as a difference for a new concept under
  `br-STYLE-000001`. The menu bar's parity stops reading `sections.ts`.
- `br-SUMP-000010` ("several Sumps, one active per window") becomes one
  selected Sump per project tab.
- New rules for the store, names, deletion, archives and monitoring are
  proposed for the user's acceptance before Phase 1's requirements.

## 13. Acceptance scenarios

Each scenario is checked by an automated test, or, where noted, in the running
app on each supported system.

1. **Names.**
   - Creating "Payments" then "payments" refuses the second, and the editor
     stays open with the reason.
   - `default`, `DEFAULT`, `a/b`, ` x`, `x.`, `CON` and a 101-character name
     are refused.
   - Escape leaves no project, folder or store change.
2. **Import collision.** Importing an archive whose project is named
   "Payments", when "Payments" exists, asks for another name. Cancel and
   invalid input leave `store.yaml` and `metrics/` byte for byte unchanged.
3. **Unsafe archives.** An archive with `../x`, an absolute path, a link, two
   paths differing only by case, or no `project.yaml` is refused, and nothing
   is written.
4. **Export.**
   - An exported project's ZIP holds `project.yaml` and every metric file,
     event-generated ones included, in the same folders.
   - It holds no key or token: no PEM block, no `token` field.
5. **Export, then import elsewhere.** Exporting and importing on another
   machine gives the same tree. Its Sumps show "needs reconnect".
6. **Store layout.** After a rename and a folder move, the project's folder
   under `metrics/` and its subfolders match the tree.
7. **Restart.**
   - Save, quit and restart give the same panels, trees, tabs and active tab.
   - A store write made to fail (read-only file) shows an error, and the
     previous `store.yaml` is unchanged.
8. **Project deletion.**
   - Deleting a project with one Sump and a running recording: the
     confirmation lists both; the recording is stopped and saved, the Sump
     uninstalled, and the metrics appear under `.orphaned/<name> (deleted …)`
     with `project.yaml`.
   - With the uninstall made to fail, the project and its Sump remain, with
     the error.
9. **Sump deletion.**
   - Deleting a Sump uninstalls it and then removes its node.
   - A failed uninstall keeps the node, with the error.
   - Stopping the app between the uninstall and the store write, then
     restarting, finishes the removal.
10. **Sumps stay in their project.** Two projects, each with its own Sump: a
    capture or recording started in one tab writes only into that project. Its
    Sump cannot be selected in the other project.
11. **Orphans.**
    - A metric file imported individually lands in `.orphaned/`, and its
      source file is unchanged.
    - Move to Project… moves it.
    - A collision offers Keep both and never overwrites.
12. **Monitoring.**
    - A stream removed on the Sump is shown disabled with the reason, and
      comes back after Revalidate when restored.
    - With the Sump unreachable, nothing is disabled, only marked unreachable.
13. **Tabs and recording.**
    - With a recording in project A, switching to B's tab leaves it running.
      File > Stop Recording is then disabled for B and stops A's only from A's
      tab.
    - A snapshot creates no tab and no row.
14. **Single instance.** A second launch brings the running window forward and
    starts no second process. The detached sidebar still docks and detaches.
15. **Existing interactions.** Dock left and right, detach, bring back,
    resize, collapse, the charts, the logs and their correlation work as
    before. The unchanged parity cases pass.
16. **Keyboard only.** In the running app, without a pointer: create, rename,
    open, delete and export a project; open a metric file; use each context
    menu.

## 14. Changes while building

What was built differs from the sections above in these points, each decided
by the user on the date given.

- **Reconnect… is deferred** (2026-12-15, `FEAT-000080-sJpO9KMY` revision):
  no flow connects this app to a Sump it did not install. An imported Sump
  shows "needs reconnecting", Reconnect… is listed disabled, and Delete Log
  Sump only takes it out of its project. The work is `RM-000093-sJpO9KMY`,
  built on 2026-12-16 (`FEAT-000093-sJpO9KMY`): Reconnect… lets this
  machine in over SSH with the Sump's own `add-key`, the owner staying.
- **Switching never abandons a recording** (2026-12-15, `FEAT-000085-sJpO9KMY`
  revision; `br-REC-000001` narrowed): a recording is bound to the Sump and
  stream it started on, so switching tabs, Sumps or streams asks nothing.
  Editing or removing its own Sump or stream still asks.
- **Ctrl+Tab is Ctrl on macOS too** (2026-12-15, `FEAT-000083-sJpO9KMY`):
  ⌘Tab belongs to the system.
- **Create and Load open the project's tab** (2026-12-15, Phase 5), as
  opening a file does.
- **The log panels' sort order stays the app's** (2026-12-15, Phase 5); their
  search and scroll are kept per tab.
- **The tab's × is for the pointer** (2026-12-15, `FEAT-000083-sJpO9KMY`
  revision): hidden from assistive technology; Delete or Ctrl+W closes a tab
  from the keyboard, as each tab's description says.
- **Accessibility of the cttc-styled parts** (2026-12-15,
  `RM-000094-sJpO9KMY`): the scan's findings in parts drawn as cttc draws them
  wait on a decision about how far to depart from cttc's look.
