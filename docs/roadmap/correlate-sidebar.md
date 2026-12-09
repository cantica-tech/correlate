# Correlate: project-centric sidebar roadmap

**Status:** Proposed, 2026-12-09.

**Scope:** Replace the existing action-menu sidebar with project panels and
trees, and make the supporting project store, tabs, and recording menus work
with that model. This is a roadmap, not a claim that the changes are built.

**Baseline:** Public repository `cantica-tech/correlate`, `main` at
[`93cb790`](https://github.com/cantica-tech/correlate/commit/93cb790cbac92e070df87f3a214f5a193a624a9e).
Recheck the implementation and requirements against the target branch before
starting.

## 1. Outcome and constraints

Users manage multiple projects from the sidebar, navigate their log Sumps,
data streams, events, and metrics as trees, and work in project or metric tabs.
The project store persists their state across application restarts.

**Only one correlate-app instance may run at a time.** Use tabs and the store
for multiple projects. A detached sidebar is a window of that same instance,
not a second application instance. Enforce the single-instance rule at startup
and prevent a second process from opening or modifying the store.

Reuse existing UI icons and images wherever suitable, along with existing
dialogs and actions. Preserve left and right docking, detaching and bringing
back the sidebar, collapsing, resizing, and access to all existing actions.
Do not silently enable currently unavailable actions or discard existing
functionality: map each action to its new location and explicitly record any
intentional changes.

This work changes more than presentation: the store, project and Sump
ownership, session state, and File menu need to support multiple projects.
Changes outside those dependencies, such as a redesign of graphs or log
panels, are out of scope.

## 2. Existing behavior and compatibility

- The current [sidebar][sidebar] renders Sump, Projects, and Events sections.
  Its [section definitions][sections] identify actions, including actions still
  disabled. About and Quit are currently sidebar actions.
- [Sidebar host][host] persists dock side, last dock, width, collapse state,
  and expanded sections; it synchronizes detached and main windows.
- The [project model][project] is a versioned `.correlator` JSON file that
  references files by path, organizes them in virtual folders, and binds at
  most one Sump and stream. The [project store][store] has one project per
  window and an automatically saved `Default` project.
- The [project tree][tree] already supports folders, file navigation, context
  menus, and missing-file indications. Reuse its behavior where applicable.
- Existing sidebar tests explicitly assert cttc parity and section layout.
  This design intentionally replaces those assertions; review associated
  requirements and parity tests rather than silently breaking them.

The current default project conflicts with the new reserved name `default`.
Migration must preserve its contents without creating a new project with that
reserved name. Legacy projects can reference external metrics: never move or
delete those external source files without explicit authorization.

## 3. Target interaction

### Sidebar and project panels

Place a right-aligned icon toolbar at the top of the sidebar:

1. **Create a New Project**
2. **Load Project**
3. **Import Project**
4. **Export Project**
5. **Refresh**
6. **Preferences**

Use descriptive tooltips and accessible names. Each loaded project has a
panel containing an expandable tree:

```text
Project name
├── Log Sumps
│   └── username@host
│       ├── Data Streams
│       │   ├── container x
│       │   └── container y
│       └── Events
│           ├── event 1
│           └── event 2
└── Metrics
    ├── folder
    │   └── metric file
    └── metric file
```

Allow users to create and organize folders beneath Metrics as in a file
explorer, including create, rename, copy, move, and delete with appropriate
confirmation and collision handling. The folder structure on disk must reflect
the UI. Support a separately accessible orphaned-metrics area, also organized
as folders.

Project panels represent loaded projects; loading an existing project must not
silently create another stored project.

### Project toolbar actions

- **Create:** add a panel and enter a focused, modal inline edit on its project
  node. Commit only a valid, unique name; reject `default`. Cancel discards the
  pending project without modifying the store.
- **Load:** select a project from the project store and display its panel.
- **Import:** load a project from an exported ZIP containing a YAML definition
  and metric files. If its name collides, require a different valid, unique
  name using the same modal inline editing behavior. Cancel leaves the store
  unchanged. Place its metrics under the resulting project name.
- **Export:** export the active project as a ZIP containing its YAML definition
  and metric files in their folder structure, including event-generated
  metrics. Do not modify the stored project as a side effect.
- **Refresh:** synchronize the UI with entity state and files on disk; report
  failures and preserve unsaved changes rather than hiding either.
- **Preferences:** open the existing application preferences window.

Apply the same naming and uniqueness validation to creation, import, and
rename. Names must consist of valid UTF-8 characters; preserve Unicode support
while respecting filesystem safety. Make collision handling consistent with
the final cross-platform name comparison policy. On a rejected name, keep
editing and explain the error.

### Project context menu

On the project node, provide the following items in order:

```text
Save
Rename
Delete Project
──────────────
New Log Sump
──────────────
Import Metrics File
```

- **Save** persists that project to the store; changes are also saved when the
  app quits by default.
- **Rename** uses the same modal inline name validation and allows cancellation.
- **Delete Project** is a prominently marked destructive action with clear
  warnings and confirmation. Delete the project from the store while preserving
  its metric files in an orphaned folder named with the project name and
  deletion timestamp. Warn if recordings or other remote activities are active;
  if deletion proceeds, dispose of those activities. Avoid filename collisions
  and do not remove external source files without explicit consent.
- **New Log Sump** opens the existing New Sump window. After successful setup,
  add the Sump under the project as `username@host`.
- **Import Metrics File** imports an individual metric file from disk or the
  orphaned area. Individually imported metrics belong to the orphaned area;
  how a project opens or associates one without changing ownership is a
  decision in section 7.

### Log Sump context menu

On a `username@host` node, provide:

```text
Update
Delete Log Sump
──────────────
New Log Sump
──────────────
Capture Metrics
Take Snapshot
Import Metrics File
──────────────
Create Event
```

- **Update** opens the Sump properties dialog and updates the intended Sump.
- **Delete Log Sump** is a prominently marked destructive action. Confirm that
  it uninstalls the Sump from its remote host and removes it from the project.
  Warn about active recordings or other remote activities, and dispose of them
  if the user proceeds.
  Remove its node and icon only after uninstall succeeds. If uninstall fails,
  retain the Sump in the project and display the failure.
- **New Log Sump** uses the existing creation dialog and adds the result to
  the current project.
- **Capture Metrics** and **Take Snapshot** reuse the corresponding graph
  context-menu actions for the intended Sump and active view.
- **Import Metrics File** imports an individual file as above.
- **Create Event** starts event monitoring and displays the event beneath that
  Sump once created.

Data streams appear below their Sump by stream/container name. Event and
stream nodes must reflect actual state, including failures and disconnected
Sumps, rather than suggesting that a disconnected resource is active.

### Tabs and application menus

- Provide browser-like tabs for projects and metric files loaded from the
  project store. Exactly one open tab is active at a time; when no tabs exist,
  present an empty state and disable actions that require an active view.
- The active tab and its project are the sole context driving app behavior.
  Background activities remain bound to their original project and Sump;
  selecting another tab must not retarget an operation already in progress.
- Label each tab with its project or metric filename. A snapshot remains a
  file, not a separate tab or tree representation.
- Retain the existing live-view and metric-file contents: telemetry and log
  sections continue to behave as they do now.
- Route **File > Recording** actions to the currently active view. Enable or
  disable actions according to that view's capabilities and recording state.
  Switching tabs must not redirect an in-flight action to another project.
- Retain the other existing File, Edit, View, Window, and Help actions and
  shortcuts unless a change is explicitly approved.

## 4. Project store and reliability

The store comprises a YAML representation of project relationships
(`project → log Sumps → data streams → events`) and the metric folder
structure. On-disk metric folders and names reflect the UI:

| Platform | Store file | Metrics directory |
| --- | --- | --- |
| Windows | `<main drive>:\Users\<username>\.correlate\store.yaml` | `<main drive>:\Users\<username>\.correlate\metrics\` |
| Linux/macOS | `$HOME/.correlate/store.yaml` | `$HOME/.correlate/metrics/` |

Store generated metrics, including event-generated metrics, under the owning
project. Metrics of deleted projects and individually imported metric files
belong to the orphaned area. Project ZIP imports restore their metrics under
the imported project's name. Define how to map legacy external references to
this ownership model without changing or deleting their source files.

The implementation must define a versioned YAML schema and preserve project
contents and organization across shutdown and restart. Use stable IDs
internally so project renames do not break references; the on-disk project
folder must still track the displayed project name. Accept valid UTF-8 names
while validating reserved names, traversal, platform restrictions, and
collisions. Store Sump and credential references safely; do not export secrets
by default.

Persist changes safely, flush pending writes during normal shutdown, and show
save errors. Use atomic or recoverable writes for metadata and a recoverable
sequence for file moves and destructive operations. If the store is damaged,
preserve the original and report the problem rather than silently replacing it.
Resolve changes made outside the app and refresh conflicts explicitly; do not
overwrite unsaved work without warning.

For project deletion, first preserve managed metrics and their folder
relationships in the orphaned area, then commit project removal. If
preservation fails, leave the project recoverable and report the failure.
Handle orphan-name collisions without overwriting existing files.

Run a monitor that compares stored entities with remote state and files on disk.
Disable local items whose state is confirmed to be disconnected from the
remote state, indicate why, and allow revalidation. Avoid destructive
reconciliation or silent deletion; distinguish temporary unreachability from
confirmed discrepancies and surface errors.

## 4.1. Portable project archives

Export one project as a ZIP with its YAML definition of project, log Sumps,
data streams, and events, plus all its metric files, including those generated
by events, in the same nested folder structure. Import restores that
definition and those metrics under the accepted project name.

Validate the complete archive and all paths before applying changes. Refuse
invalid YAML, unsupported formats, path traversal, duplicate or unsafe paths,
and collisions without overwriting data. Make import recoverable if copying or
persistence fails. Archive path rules, handling of missing metrics, and safe
reconnection of imported Sumps need explicit decisions in section 7.

## 5. Delivery plan

Each phase ends with behavior reachable through the application and focused
tests. Review product requirements and any cttc parity constraints before
changing them; update the appropriate requirement records and tests deliberately.

### Phase 0: Decisions, inventory, and design

1. Map every existing sidebar action, project operation, and recording menu
   command to its new location, including About, Quit, data-stream management,
   event editing, cttc import, and currently disabled actions.
2. Resolve the open decisions in section 7. Specify tab selection, archive
   details, remote-state reconciliation, and safe deletion behavior.
3. Produce an interaction design for docked, collapsed, detached, and narrow
   layouts; define keyboard operation, focus, icons, menus, and error states.
4. Record the intended departure from cttc sidebar parity and define
   compatibility and rollback requirements.

**Exit:** approved interaction and data contracts, action mapping, and
measurable acceptance scenarios.

### Phase 1: Versioned multi-project store and migration

1. Implement a versioned YAML store at the specified platform path, with
   project IDs, names, exclusive Sump associations, streams, events, metrics,
   and folder organization.
2. Add create, list, load, save, rename, delete, refresh, and safe shutdown
   persistence. Enforce unique project names and the reserved `default` name.
3. Migrate the current default project and existing `.correlator` files
   without data loss. Preserve originals and provide a recovery or rollback
   path; resolve naming collisions interactively.
4. Add project-owned metrics and collision-safe orphan storage, including
   individually imported files; preserve existing external file sources.
5. Enforce one application instance; synchronize its detached sidebar window.
   Handle failed writes, interrupted moves, and unsupported store versions.

**Exit:** restart and migration tests preserve project data and referenced
files; failures remain visible and recoverable.

### Phase 2: Project panels and toolbar

1. Replace the menu sections with a project-panel tree and the six toolbar
   controls; retain existing docking, detached-window, collapse, and resize
   behavior.
2. Implement create, load, refresh, preferences, and modal inline naming with
   cancel and clear validation. Import and export may remain visibly disabled
   until their phase is complete.
3. Add project context actions for save, rename, and confirmed deletion; wire
   orphan preservation to the store.
4. Provide keyboard and screen-reader access to tree navigation, context
   menus, naming, controls, errors, and focus restoration.

**Exit:** users can create, load, rename, save, delete, and restore projects
through the running UI in docked and detached configurations.

### Phase 3: Sumps, streams, and events

1. Extend the project association model and IPC to target the selected project
   and Sump, rather than assuming one active Sump per window.
2. Populate Sump, data-stream, and event nodes from authoritative state.
3. Wire the requested Sump context actions to existing dialogs and services;
   preserve existing stream and event management actions.
4. Implement remote uninstall with confirmation, disposal of active remote
   activities, pending/error feedback, and removal only on success. A Sump
   belongs exclusively to its project and cannot be shared.
5. Implement the discrepancy monitor and refresh behavior. Disable confirmed
   mismatches with an explanation and support revalidation.

**Exit:** multiple projects and Sumps are independently operable; a failed
uninstall leaves the project entry intact.

### Phase 4: Metrics, orphaning, import, and export

1. Add filesystem-reflecting metric folders with file-explorer operations.
   Individually imported files enter the orphaned area; organize orphaned
   items without collisions.
2. Implement ZIP project import and export with a YAML project definition and
   metric hierarchy, including event-generated metrics. Validate structure and
   report missing files, unsupported versions, collisions, and failures.
3. Connect Capture Metrics, Take Snapshot, and Import Metrics File to the
   intended project and Sump without changing the existing graph behavior.
4. Verify project deletion disposes of active remote activities and preserves
   metrics, including nested folders and collision cases, without silently
   affecting external files.

**Exit:** import, export, metric organization, deletion, and recovery work
through the UI with no silent file loss.

### Phase 5: Project and metric tabs

1. Add project and metric tabs and synchronize selection with sidebar trees.
2. Retain the existing live and metric views, including time-correlation
   behavior, while isolating each tab's project and view context.
3. Route File > Recording actions and shortcuts to the active view and show
   correct enabled states. Handle tab switching during active recordings.
4. Define and implement safe tab closing, application shutdown, and restoration
   of open tabs according to the agreed policy.

**Exit:** switching tabs does not lose data, misroute actions, or break
telemetry/log correlation.

### Phase 6: Integration and release

1. Exercise end-to-end flows across create, load, import, rename, multi-Sump,
   metrics, recording, delete, refresh, shutdown, and restart.
2. Run focused renderer, main-process, IPC, store, and end-to-end tests, then
   the project's existing lint, type-check, and test commands.
3. Validate layout, icons, accessibility, detached-window synchronization, and
   platform-specific file behavior on supported operating systems.
4. Document migration, store backup and recovery, export/import limitations,
   operator-visible errors, and rollback.

**Exit:** acceptance criteria pass and known limitations have owners.

## 6. Acceptance scenarios

- Creating a project requires a valid unique name; `default` is refused.
  Cancel leaves no project or files behind.
- Importing a colliding project requires a new unique name; cancel and invalid
  input do not change the existing store.
- Two loaded projects show independent trees, Sumps, metrics, and tabs; the
  active tab and its project control the action target.
- A second app launch cannot start another instance or independently access
  the store; detaching the sidebar still works in the existing instance.
- The YAML store and on-disk metric hierarchy use the specified platform
  paths and match the UI's organization after rename and folder operations.
- Project exports contain a YAML definition and all project metric files,
  including event-generated files. Import restores them under the accepted
  project name and rejects unsafe archives without changing existing data.
- Save, normal quit, and restart preserve committed state. Failed writes are
  reported and do not silently discard prior good state.
- Deleting a project requires confirmation and leaves its metrics accessible
  under a collision-safe orphaned project/timestamp folder. A failed
  preservation leaves the project recoverable. Active remote activities are
  disclosed and disposed of when deletion proceeds.
- Deleting a Sump uninstalls remotely after confirmation; failed uninstall
  reports an error and retains the project node. Active remote activities are
  disclosed and disposed of when deletion proceeds.
- Each Sump belongs to exactly one project; an operation on it cannot affect
  another project's Sump.
- Nested metric folders and orphaned files survive restart and avoid
  overwriting similarly named files. Individually imported metrics are orphaned.
- Refresh synchronizes the UI with entity state and files. The monitor disables
  confirmed local/remote discrepancies and reports their state; it does not
  silently delete local data.
- Capture and snapshot act on the intended Sump; the active tab determines
  File > Recording behavior. Snapshots do not create tabs.
- Existing dock, detach, redock, resize, collapse, available actions, and
  telemetry/log interactions remain usable.
- Keyboard-only and assistive-technology users can reach and operate toolbar,
  panels, tree items, inline naming, and context menus.

## 7. Decisions to resolve before implementation

1. **Naming:** define case comparison, Unicode normalization, and cross-platform
   filesystem restrictions while accepting valid UTF-8. Decide how to rename
   legacy `Default` without data loss.
2. **Archive details:** define the ZIP layout, YAML version, missing-file
   policy, and safe reconnection or disabling of imported remote Sumps and
   events. Do not include secrets.
3. **Individual metric imports:** these belong to orphaned storage; decide how
   a project or Sump context opens or associates an orphan without silently
   changing that ownership, and whether the external source is copied.
4. **Project deletion:** decide whether deleting a project also uninstalls its
   exclusive remote Sumps, and specify confirmation and recovery behavior.
   Active remote activities must be warned about and disposed of on deletion.
5. **Tabs:** define what selecting a project or metric opens, duplicate-load
   behavior, and whether open tabs and panels are restored after restart.
6. **Other active operations:** define close, quit, and Sump-switch behavior
   while a recording or remote operation is running, and failure handling when
   disposal during deletion cannot complete.
7. **Monitoring:** define which discrepancies are conclusive, monitor cadence,
   disable scope, revalidation, and how transient network failure differs from
   confirmed divergence.
8. **Folder operations:** specify file-explorer operations, collision prompts,
   and safe recovery for project and orphaned metric folders.
9. **Uninstall recovery:** specify how to reconcile a remote uninstall that
   succeeds but whose local store update fails.

Until these decisions are approved, the roadmap does not authorize assuming
destructive behavior, silently migrating data, or breaking existing contracts.

## 8. Future direction: hierarchical log Sumps

In a future, separately planned capability, a log Sump may create a sub-log
Sump on a host it tracks, if authorized. The parent Sump gathers the sub-Sump's
data before forwarding it to the app. This is not part of the current delivery
phases. A future design must address authorization, hierarchy, lifecycle,
aggregation, failure handling, and security before implementation.

Sump templates may also be considered later to speed creation; templates do not
change the rule that each created Sump belongs to exactly one project.

[sidebar]: https://github.com/cantica-tech/correlate/blob/93cb790cbac92e070df87f3a214f5a193a624a9e/correlate-app/app/renderer/src/shell/Sidebar.tsx
[sections]: https://github.com/cantica-tech/correlate/blob/93cb790cbac92e070df87f3a214f5a193a624a9e/correlate-app/app/renderer/src/shell/sections.ts
[host]: https://github.com/cantica-tech/correlate/blob/93cb790cbac92e070df87f3a214f5a193a624a9e/correlate-app/app/main/src/sidebar.ts
[project]: https://github.com/cantica-tech/correlate/blob/93cb790cbac92e070df87f3a214f5a193a624a9e/correlate-app/app/main/src/projects/project.ts
[store]: https://github.com/cantica-tech/correlate/blob/93cb790cbac92e070df87f3a214f5a193a624a9e/correlate-app/app/main/src/projects/store.ts
[tree]: https://github.com/cantica-tech/correlate/blob/93cb790cbac92e070df87f3a214f5a193a624a9e/correlate-app/app/renderer/src/shell/ProjectTree.tsx
