# Correlate: hierarchical log Sumps

**Status:** Decided. The user took the eight decisions of section 12 on
2026-12-16, each as recommended, and accepted the six new rules of section 8
as proposed (`br-FED-000006` to `br-FED-000011`) and the changes to
`br-FED-000001`, `br-FED-000002`, `br-FED-000004`, `br-STREAM-000008` and
the SUMP and PROJ rules of section 8. Nothing here is built yet. It
answers `RM-000091-sJpO9KMY` ([correlate-sidebar
roadmap](../roadmap/correlate-sidebar.md), section 8) and
`FEAT-000095-sJpO9KMY`.

**Baseline:** `main` at `f8dacb2`, read on 2026-12-16. Paths are relative to
`correlate-app/`.

**Scope:** a log Sump creating a sub-log Sump ("sub-Sump") on a host it
tracks, and gathering that sub-Sump's data before it reaches the app. Sump
templates (`RM-000092`) are out of scope.

## 1. Where we start

Most of the mechanism already exists, under another name: **promotion to a
secondary Sump** (`REQ-000052-sJpO9KMY`, rules `br-FED-000001` to
`br-FED-000004`, all ⚠️ partial: never run against a real host). This design
grows it into a hierarchy rather than starting over.

What exists today:

- **A tracked host** (`server/plugins/ssh/src/sump_plugin_ssh/kind.py`,
  `transport.py`, `identity.py`). A data stream of kind `ssh`: a Docker host
  the Sump reaches over SSH with its own Ed25519 key (`SUMP_DATA_DIR/ssh/`),
  whose public key the user put in the host's `authorized_keys`
  (`GET /plugins/ssh/public-key`). The host key is pinned at first use.
- **Promotion** (`sump_plugin_ssh/promote.py`, `routes.py`:
  `POST /streams/{id}/promote`, owner only). The parent, over its own SSH
  access, pulls its own image on the host, writes
  `~/.correlate-sump-secondary/docker-compose.yml` (loopback ports 8775 and
  5150), starts it, makes the promoting user its owner and adds itself as
  user `parent-<container>`. Any failure takes everything down. The stream's
  followed set moves to the secondary's `self`.
- **The parent's link** (`sump_plugin_ssh/secondary.py`). `Forward`: a
  loopback listener on the parent, relaying over an SSH `direct-tcpip`
  channel to the secondary's `127.0.0.1:8775`. `SecondaryClient`: logs in by
  signing a challenge with the parent's key; its token is kept in memory.
- **Aggregation** (`src/correlate_sump/federation.py`, `plugin.py`
  `federated_source`). Pull on query: every record query on the parent reads
  the stream's own entries before the promotion time ("the cut") and fetches
  the secondary's `self/<name>` records from the cut on, renamed
  `<stream id>/<name>`, cached 2 s, up to 200 pages of 1,000.
- **The app** (`app/main/src/federation/promote.ts`,
  `renderer/src/streams/PromoteDialog.tsx`, the stream node's "Promote to a
  Secondary Sump…"). Sends the user's public key as `owner_key`, then tries a
  first connect of its own to the secondary (`joinCatalog`). With the app's
  key on the host, the secondary joins the catalog as an ordinary remote
  Sump named `<host> (secondary)`, in no project.

What `RM-000091` asks for and is missing or wrong today:

1. **No hierarchy in the app.** The secondary is a free Sump in the catalog,
   in no project; nothing ties it to its parent or the parent's project
   (`br-PROJ-000004`).
1. **Uninstalling a secondary from the app targets the wrong Sump.**
   `uninstallSump` (`app/main/src/provision/manage.ts`) and `reconnectRemote`
   (`provision/reconnect.ts`) always use `REMOTE_DIR` (`~/.correlate-sump`)
   and project `correlate-sump`. On a host that also runs an ordinary Sump
   (allowed: `hostWithLiveSump` compares the port, 8765 against 8775),
   deleting the secondary runs `docker compose down -v --rmi all` on the
   ordinary Sump and deletes its folder. This is a defect today, independent
   of this design; Phase 1 fixes it first.
1. **No lifecycle for children.** No un-promote, no uninstall by the parent,
   nothing done to the secondary when the parent is uninstalled (it keeps
   running with a `parent-…` user whose key no longer exists), no upgrade.
1. **One secondary per host.** The folder, compose project and port are
   constants, so two parents cannot each have a child on the same host.
1. **Events on the parent go blind.** The events engine reads Redis directly
   (`plugins/events/src/sump_plugin_events/engine.py`, `watched_sources`),
   not through `FederatedRedis`; after promotion an event on that stream sees
   no new data and never fires (`br-EVENT-000004`).
1. **Pull on query does not scale.** Each query refetches everything since
   the cut, so a chart's cost grows with the secondary's age, up to 200,000
   records per source and kind.
1. **Rules disagree.** `br-STREAM-000008` lets a stream's creator promote it;
   the route allows only the Sump's owner. Promotion's user-name check
   (`promote.py` `_USER`) allows capitals that `users.py` refuses.

## 2. What a sub-Sump is

**Definition.** A sub-Sump is a whole Sump (same image, same code) that a
parent Sump provisioned on a host the parent tracks, and that the parent
reads as a user of its own. It collects that host's containers and host
figures as its `self` stream. The parent serves the sub-Sump's data under its
own stream, so the app needs no connection of its own to the sub-Sump.

**"A host it tracks"** means a data stream of kind `ssh` on the parent: a
host the parent already reaches over SSH with its own key and whose Docker it
already drives. It never means `self` (the parent's own host), a log-sump
stream (no SSH access), or a host the parent has not been given access to.

**Terms.** The UI says "sub-Sump" (the roadmap's word); code and API keep
"secondary" where renaming gains nothing, and new routes say `children`. The
stream menu's "Promote to a Secondary Sump…" becomes "Create Sub-Sump on
This Host…".

**The user's view.** The sub-Sump appears under its parent, in the parent's
project:

```text
Payments
├── Log Sumps
│   └── deploy@gateway                         ⏺
│       ├── Data Streams
│       │   ├── self
│       │   ├── ops@web1    via web1 (sub-Sump)
│       │   └── ops@web2
│       ├── Events
│       └── Sub-Sumps
│           └── web1 (sub-Sump)                ⚠ grey
└── Metrics
```

- **Data.** The promoted stream stays the parent's stream (`ops@web1`) and is
  opened, charted, recorded and captured as today; "via web1" says who
  collects it.
- **The sub-Sump node** has no children of its own. Its tooltip and the
  status bar give its state as the parent reports it (section 6), its
  version, its clock offset, and any gap in its data.
- **States** reuse the sidebar's marks (sidebar design, section 2): none for
  active; ⚠ grey for unreachable ("web1 does not answer gateway since 14:02;
  data up to 14:01"); a spinner while provisioning, upgrading or
  uninstalling; and "unknown" (grey, no mark of its own) while the parent
  itself does not answer.
- **Menus.**
    - Parent's Sump node gains New Sub-Sump…, enabled when the parent has an
      `ssh` stream with no sub-Sump and the user is the parent's owner.
    - Stream node: Create Sub-Sump on This Host….
    - Sub-Sump node: Update… (to the parent's version), Detach…, then Delete
      Sub-Sump… (red, last).
- **Delete Log Sump…** on the parent lists its sub-Sumps in the confirmation
  (section 4.4).

## 3. Hierarchy

- **Depth.** One level is proposed (Decision 1): a sub-Sump never creates a
  sub-Sump. The sub-Sump learns it is one from a marker the parent writes
  into its data folder at provisioning (`SUMP_DATA_DIR/parent.json`: the
  parent's user name and Sump id), and refuses `POST /children` while the
  marker is there. The data contracts keep a `parent` field rather than a
  nested list, so more depth stays possible later.
- **Who creates.** The parent's owner only, as the route does today
  (Decision 5), and only from the app, after a consent dialog (section 4.1).
- **The app's link.** The app talks to the parent only (Decision 2). It
  reaches the sub-Sump's data, status and management through the parent's
  API. A direct connection is not needed and not made by default; it remains
  possible through the existing Reconnect… (`provision/reconnect.ts`), which
  is the recovery path when the parent is gone (section 6).
- **Project.** A sub-Sump belongs to its parent's project, implicitly: it
  cannot be added to, selected in or moved to another project. It moves with
  its parent, is exported with it, and leaves with it. This keeps
  `br-PROJ-000004` (one project per Sump) with one addition: a child is in
  the same project as its parent.
- **Selection.** The tab's selected Sump (`br-SUMP-000010`) is the parent; a
  sub-Sump is never selected, since its data is the parent's stream.

## 4. Authorization and lifecycle

### 4.1 Consent and credentials

The parent already holds what it needs: its own SSH key on the host, which
already gives it the host's Docker socket (root-equivalent on that host). The
user gave that access when adding the `ssh` stream. Creating a sub-Sump adds
no credential and no privilege on the host; it adds a long-running container.
So consent is per creation, not per key (Decision 6):

- The app's dialog names the parent, the host and SSH user, the image and
  version, the folder and loopback ports it will use, that the sub-Sump will
  mount the host's Docker socket, and that the user will own it.
- Confirming sends `POST /children` with the stream and the user's **public**
  key only (`owner_key`, as today). No private key leaves the vault
  (`br-VAULT-000001`) or the parent's data folder.
- The parent re-checks the caller is its owner, the stream is `ssh`, has no
  child, and the parent itself has no `parent.json`.

**Identities on the sub-Sump:**

- **Owner:** the user who created it (the app's identity key), with every
  right an owner has (`br-CONN-000007`).
- **`parent-<id>`:** the parent's SSH key, in a new, narrow role (Decision
  4): read every stream, change `self`'s followed set and pause; nothing
  else (no users, no events, no removal).

**Revocation.**

- Detach… (section 4.4) removes `parent-<id>` from the sub-Sump.
- Removing the parent's public key from the host's `authorized_keys` cuts its
  SSH and Docker access; the sub-Sump then shows unreachable, and keeps
  running on its own (`br-FED-000003`).
- The owner can always remove `parent-<id>` directly, after a Reconnect….

### 4.2 Creation

Creation is promotion, with four changes to `promote.py`:

1. **Its own folder and project per parent:**
   `~/.correlate-sump-child-<parent id>` and compose project
   `correlate-sump-child-<parent id>`, where `<parent id>` is 12 lowercase
   hex characters from the parent's key fingerprint.
1. **A free loopback port** on the host, from 8775 upwards, checked with a
   bind test on the host before writing the compose file. The fluent port is
   chosen the same way.
1. **Checked like the app's.** The compose file is checked by the same rule
   as the app's `checkComposeLoopback` (no interface but 127.0.0.1, no host
   networking) before it is written, in Python, with its own test.
1. **The marker.** `parent.json` is written beside `streams.json` before the
   restart.

The image is the parent's own (`SUMP_IMAGE` or its container's image), so the
child runs the parent's version (`br-BUILD-000007`, Decision 8). If the host
cannot pull it, creation fails with that reason; streaming the image over SSH
from the parent, as `remote.ts` does from the app, is left for later.

### 4.3 States

The app's lifecycle (`app/main/src/catalog/lifecycle.ts`, `br-SUMP-000011`)
is reused unchanged: provisioning, active, unreachable, retired, and the same
transitions. Only the source of a sub-Sump's state differs. The app does not
probe it: its state comes from the parent's `GET /children`, read by the same
probe that reads the parent (`catalog/probe.ts`), every 5 s while a tab is on
the parent and every 30 s otherwise.

| Parent reports | App state | Shown |
| --- | --- | --- |
| `provisioning` | provisioning | spinner |
| `active` | active | normal |
| `unreachable` | unreachable | ⚠ grey, the parent's reason |
| child not listed | retired, after a delete | removed |
| nothing: no answer | unchanged | grey, "unknown" |

`unreachable` means the parent's forward or login failed. A child the parent
no longer lists is retired only after a delete that succeeded (section 6).

Upgrading and uninstalling are shown as busy (spinner) on the node, as the
store's `uninstalling` mark is today (`br-SUMP-000004`, ADR-000009).

### 4.4 Upgrade, detach, uninstall

- **Upgrade.** `POST /children/{id}/upgrade`: the parent pulls its own image
  on the host, rewrites the compose file with it, and recreates the
  container, keeping the data volume. A child older than its parent shows "needs
  updating" on its node. The parent refuses to replicate from a child of a
  different major or minor version (section 5), so data stops rather than
  being misread.
- **Detach.** `DELETE /children/{id}?mode=detach`: the parent removes
  `parent-<id>` from the child, deletes `parent.json`, stops replicating, and
  resumes collecting the stream itself from now on. The child keeps running
  as a standalone Sump, owned by the user. The app removes it from the
  project and offers Reconnect… to add it as an ordinary Sump. A child
  created before Phase 3 has no `users remove-user`: the parent then removes
  its own user's keys file directly, refusing the owner, so it needs no
  update first (`FR-000345-sJpO9KMY`).
- **Delete Sub-Sump.** `DELETE /children/{id}?mode=uninstall`: the parent
  runs `down -v --rmi local` in the child's own folder and project, removes
  the folder, then resumes collecting the stream itself. The app marks the
  node `uninstalling` before the call and removes it after, as
  `br-SUMP-000004` does for any Sump. A failure says whether the child's
  container is still there.
- **Deleting the parent** (Delete Log Sump…, or Delete Project…) handles its
  children first (Decision 7). The proposal: the confirmation lists each
  sub-Sump, each with "uninstall it too" chosen and "keep it running on its
  own" offered. The parent then deletes or detaches each, in turn. The parent
  is uninstalled only if every child succeeded; otherwise it stays, with the
  steps done and failed shown, as Delete Project… already does
  (`store/uninstall.ts`).
- **The parent is lost** (its host gone, never coming back). The user removes
  it from the project (Delete Log Sump on an unreachable Sump only takes it
  out, as for an imported one). Its children are not reachable through it any
  more, so the app lists them as "orphaned sub-Sumps" with Reconnect… (the
  user is their owner) and Remove from Project.
- **Any Sump that does not answer** is only taken out, whichever delete
  reaches it (`FR-000344-sJpO9KMY`): Delete Project… takes an unreachable
  Sump out of the project, and an unreachable parent's sub-Sumps leave with
  the project, still running on their hosts. A sub-Sump that does not
  answer, under a parent that does, is taken out instead of offered the
  choice; its parent is then uninstalled. The confirmation names each Sump
  taken out, and one that answers by the time the step runs is refused.

## 5. Aggregation

### 5.1 Pull, replicated (proposed)

The parent pulls continuously and stores what it pulls (Decision 3):

- **The task.** One background task per child on the parent (a
  `register_background_task` of the SSH plugin, supervised and restarted,
  `br-PLUGIN-000006`, `br-PLUGIN-000007`). It reads the child's records
  through `Forward` and `SecondaryClient`, as today, and ingests them into the
  parent's own Redis through `manager.ingest_adapter.ingest`, each validated
  (`br-RECORD-000001`).
- **Exactly once.** A new child route, `GET /records/since`, returns a
  source's entries after a given Redis entry id, with their ids, oldest
  first, at most 1,000. The parent keeps one watermark per source in
  `SUMP_DATA_DIR/children/<id>.json` (owner-only), advanced only after the
  batch is ingested. No time-window overlap is needed, unlike log-sump's
  30-second overlap (`br-STREAM-000011`).
- **What is pulled.** The child's `self/<container>` and `self/__host__`, log
  and metric. The parent discovers the child's sources from its
  `GET /streams/self/targets` and from the sources it already has. The
  child's other streams, if the owner adds any directly, are not pulled.
- **Cadence.** Every 2 s while the link is up (the live view polls the parent
  at about that rate), with backoff from 1 s doubling to 5 minutes after a
  failure, reset after a minute up (the same schedule as `br-SUMP-000008`).

Why not keep pull on query: it fixes none of items 5 and 6 in section 1, and
makes every chart's latency depend on the child's link. Why not push from the
child: the child would need a way into the parent, which today has no route
in from its hosts; a reverse tunnel would open one, against
`br-SUMP-000009`'s direction of trust.

### 5.2 Naming

The child's `self/<name>` becomes `<stream id>/<name>` on the parent, as
`federated_source` already renames it, so every parent route, the app and
recordings see one stream under one name. With depth 1 no other prefix is
needed. Names from the child are checked against the parent's source-name
rule before they become Redis keys; a record that fails is dropped and
counted, never used.

### 5.3 The cut

At creation, the parent stops its own collection of the stream (as today) and
records the cut. Replication starts at the child's first entry, which is
after the cut. The parent's history before the cut stays where it is, so the
joined stream needs no `FederatedRedis` once a child is replicated. Existing
secondaries are moved over by a one-time backfill from the cut, after which
`federated_source` returns `None` for them.

### 5.4 Time

- **Event time.** Records keep the child's event time (`br-RECORD-000002`);
  the parent never rewrites `ts`.
- **Clock offset.** The parent measures the child's clock offset at each login
  (the child's `now` from `GET /federation/info`, against the parent's clock,
  corrected by half the round trip) and reports it in `GET /children`. An
  offset over 2 s is shown on the sub-Sump node, because a skewed child's data
  appears shifted in the live view and in correlations.

### 5.5 Buffering, retention, gaps

- **The child is the buffer.** While the link is down it keeps collecting
  (`br-FED-000003`) into its own Redis, bounded by its `SUMP_RECORD_MAXLEN`
  (100,000 per stream by default, `br-RECORD-000004`): about 27 hours at one
  record a second.
- **Catching up.** When the link is back, the parent catches up from its
  watermarks, oldest first, in pages, without starving live pulls (one live
  page between catch-up pages).
- **Gaps.** If the child trimmed past a watermark, the parent records a gap
  (source, from, to) and reports it in `GET /children`. The app shows "web1:
  records lost between 03:10 and 04:55" on the sub-Sump node. Nothing is
  invented to fill it. A trim of the watermark entry itself, and nothing
  after it, is no gap (`FR-000346-sJpO9KMY`): the parent keeps each
  watermark entry's position among every entry the child's stream ever had,
  and records a gap only when more entries were trimmed than that.
- **Parent retention.** The parent's copy is bounded by the parent's own
  `SUMP_RECORD_MAXLEN`, like any of its streams.

### 5.6 Events and recordings

- **Events on the parent** see the child's data once it is replicated, since
  it is in the parent's Redis under the stream's name. This fixes item 5 in
  section 1 with no change to the events plugin. An event fires on the parent
  only when the data has reached it, so a link outage delays a firing. After
  an outage, a log condition still fires on the lines that arrive in the
  catch-up, since they are appended after its stored position
  (`br-EVENT-000004`); the firing is flagged "late by N s". A metric condition
  reads only samples at most 15 s old, so it does not fire on a catch-up.
- **Events on the child** stay the child's: made, fired and stored there,
  visible only through a direct connection. They are not shown under the
  parent.
- **Recordings and captures** in the app are made from the parent, as today,
  and need no change (`br-REC-000002`, `br-PROJ-000009`).

## 6. Failure handling

- **Child unreachable** (SSH or forward down, login refused, container
  stopped). The parent marks it `unreachable` with the reason, backs off and
  keeps its watermarks. The app shows the sub-Sump ⚠ grey with the reason,
  and the stream "via web1: no data since 14:01". The child keeps
  collecting; the parent catches up later.
- **Errors on some sources.** The parent ingests the rest and reports the
  failing sources; the node's tooltip lists them. The data is partial, and
  said to be.
- **Child trimmed past a watermark.** The parent records a gap; the app shows
  "records lost between …". The gap stays a gap.
- **Child of another version.** The parent stops replicating and reports
  `version-mismatch`; the app shows "needs updating" and Update…. The child
  keeps collecting.
- **Parent down.** The app shows the parent ⚠ and its sub-Sumps unknown. The
  child keeps collecting; the parent catches up when back.
- **App and parent partitioned, parent and child fine.** The parent keeps
  replicating; the app shows the parent ⚠. Nothing is lost.
- **Parent and child partitioned, the app reaching both.** As "child
  unreachable"; Reconnect… is offered for a user who wants the child's data
  now. Nothing is lost within the child's retention.
- **Parent stopped during a child's upgrade or uninstall.** At its next
  start, the parent reads the child's state on the host and finishes or
  reports the step, as the app's `recoverUninstalls` does; the node keeps
  its busy mark until then.
- **Parent lost for good.** The app lists orphaned sub-Sumps with
  Reconnect…; each child keeps its own history.

Monitoring follows `br-PROJ-000008`: nothing is deleted from the store
because a child does not answer. A child the parent no longer lists, while
the parent answers and no delete was made, is a confirmed mismatch and is
shown disabled with Revalidate.

## 7. Security

- **Transport.** Parent to child only through the parent's SSH `direct-tcpip`
  forward to the child's loopback port (`secondary.py`, as `br-SUMP-000009`
  requires of the app). The child publishes only on 127.0.0.1, checked before
  its compose file is written (section 4.2). No new listener on any network
  interface, on any host.
- **Host keys.** The parent pins each host's key at first use
  (`SUMP_DATA_DIR/ssh/known_hosts`) and refuses a change. `GET /children`
  reports the fingerprint, so the user can compare it with the one the app
  pinned, if any.
- **Keys stay where they are.**
    - The app's private key never leaves its vault: only the public key goes to
      the parent.
    - The parent's private key never leaves its data folder: its public key
      goes to the child's users.
    - The child makes its own key pair and never uses it for the parent.
- **Least privilege.** On the child, the parent is a narrow user (Decision
  4), not the owner. On the host, the parent has nothing beyond what
  collecting already needed. That is still Docker, which is root on that host:
  the dialog says so, and a parent's compromise reaches every host it tracks,
  with or without children.
- **Peer data never executed** (`br-SUMP-000006`).
    - Host, user, port, image and folder names reach the host only as checked
      values in scripts built from constants (`promote.py`'s pattern: `_USER`,
      `_IMAGE`, base64 for keys and files). The user-name check is aligned with
      `users.py`.
    - Records, names, versions and errors from a child are data: validated,
      length-bounded, never interpolated into a command, a path or a Redis
      pattern.
- **Tokens.** The parent's session token on the child lives in the parent's
  memory only (`SecondaryClient`), and expires as every token does
  (`br-CONN-000004`).
- **Audit** (`br-SUMP-000005`). The catalog audit covers sub-Sumps through
  the parent:
    - the parent's `GET /children/{id}` answering `active` means existing;
    - the parent reporting the child's port refused, through SSH to a host that
      answers, means absent if it was confirmed before, else unknown;
    - anything else, the parent not answering included, means unknown.

  The audit still adds nothing and changes no state.
- **Logs.** Each creation, upgrade, detach and uninstall is written to the
  parent's own log with the user, host and outcome, and is visible through
  Ship Logs (`br-DIAG-000002`).

## 8. Rules

Proposed only; the user decides each.

**Kept as they are:** `br-SUMP-000003`, `br-SUMP-000006`, `br-SUMP-000007`,
`br-SUMP-000008`, `br-SUMP-000009`, `br-VAULT-000001` to `br-VAULT-000007`,
`br-CONN-000004`, `br-CONN-000005`, `br-CONN-000007` (the parent is a user
like any other), `br-CONN-000008`, `br-CONN-000009`, `br-RECORD-000001`,
`br-RECORD-000002`, `br-RECORD-000004`, `br-STREAM-000007` (a private stream
of the parent stays private, its replicated data included),
`br-PROJ-000002`, `br-PROJ-000007`, `br-PROJ-000009`.

**Narrowed or extended** (all applied on 2026-12-16):

- `br-SUMP-000001`: a sub-Sump is recorded in the catalog after its parent
  first reports it active, not after a connect of the app's own.
- `br-SUMP-000002`: a host with a live sub-Sump of the same parent refuses a
  second one; New Sump… on that host is still allowed (another folder and
  port).
- `br-SUMP-000004`: uninstall acts in the Sump's own folder and compose
  project, whichever they are; a parent's uninstall handles its children
  first.
- `br-SUMP-000005`: a sub-Sump is audited through its parent (section 7).
- `br-SUMP-000010`: a sub-Sump is never a tab's selected Sump.
- `br-SUMP-000011`: a sub-Sump's state comes from its parent's report, not
  from a probe of the app's.
- `br-STREAM-000008`: made consistent with the route, only the owner
  creating a sub-Sump; or the route widened to the creator (Decision 5).
- `br-PROJ-000004`: a sub-Sump is in its parent's project, and moves,
  exports and leaves with it.
- `br-PROJ-000005`: deleting a project handles each parent's children
  before the parent.
- `br-PROJ-000008`: a sub-Sump is monitored through its parent.
- `br-FED-000001`: creation needs the user's consent in the app and the
  parent's owner; the child gets its own folder, project and free ports.
- `br-FED-000002`: "answers from the secondary after the cut" becomes
  "replicates the child's records into its own store, once each".
- `br-FED-000004`: the sub-Sump is shown under its parent, in the parent's
  project, with its state, version, offset and gaps.

**New (accepted by the user as proposed, 2026-12-16; `br-FED-000005` was
already reserved, so they start at `br-FED-000006`):**

- `br-FED-000006` **A sub-Sump never creates a sub-Sump.** (If Decision 1 is
  one level.)
- `br-FED-000007` **A child's records reach its parent once each, or a gap is
  said.** Records are pulled after a stored entry id, ingested, then the
  watermark advances; a trimmed range is reported as a gap, never filled.
- `br-FED-000008` **A parent acts on a child only in that child's folder and
  compose project.**
- `br-FED-000009` **Removing a parent never leaves a child silently.** Each
  child is uninstalled or detached first, by the user's choice in the
  confirmation; if one fails, the parent stays.
- `br-FED-000010` **A parent reads only a child of its own version.** It
  stops replicating from a child of another major or minor version, and says
  so.
- `br-FED-000011` **The parent's rights on a child are read, and `self`'s
  followed set and pause.** (If Decision 4 chooses the narrow role.)

## 9. Data contracts

### 9.1 Parent API (SSH plugin, behind the session)

- `POST /children`, owner: `{stream, owner_key}`; answers the child.
  Replaces `POST /streams/{id}/promote`, kept as an alias for one release.
- `GET /children`, any user who may see the stream: `{children: [Child]}`.
- `GET /children/{id}`, the same: `Child`.
- `POST /children/{id}/upgrade`, owner: `Child`, once recreated and healthy.
- `DELETE /children/{id}?mode=uninstall|detach`, owner: 204, once done.
- `PUT /children/{id}/followed`, the stream's creator or owner:
  `{containers, services}`, passed to the child's `self` (Decision 4).

```json
{
  "id": "ch-5e1a9c03b7d2",
  "stream": "ssh:ops@web1:22",
  "host": "web1", "ssh_user": "ops", "ssh_port": 22,
  "sump_port": 8775, "folder": "~/.correlate-sump-child-5e1a9c03b7d2",
  "owner": "alice", "parent_user": "parent-5e1a9c03b7d2",
  "created_at": 1765900000000, "cut": 1765900000000,
  "state": "active",
  "error": null,
  "version": "0.9.0", "version_ok": true,
  "host_key": "SHA256:…",
  "clock_offset_ms": 140,
  "last_contact_at": 1765903600000,
  "replicated_until": {"self/api:metric": 1765903598000},
  "gaps": [
    {"source": "self/api", "kind": "log",
     "from": 1765850000000, "to": 1765856000000}
  ],
  "port_refused": false
}
```

`state` is one of `provisioning`, `active`, `unreachable`,
`version-mismatch`, `upgrading`, `uninstalling`, `detaching`.

`port_refused` is true only while the child is `unreachable` because its
port refused the parent's forward, the SSH host having answered; the app's
audit reads it as "absent" once the child was confirmed (section 7).

`GET /streams` keeps a promoted stream's `secondary` field (the app's "via"),
now `{id, host, state}`.

### 9.2 Child API additions

- `GET /federation/info`, any user: `{version, now, parent}`, `parent`
  from `parent.json` or null.
- `GET /records/since?source=&kind=&after=<entry id>&limit=`, any user who
  may see the source: `{records: [{id, record}], first_id, added, length,
  last_id}`; `first_id` lets the parent detect a trim, and `added` (every
  entry the stream ever had), `length` (those held) and `last_id` (its
  newest), read in one transaction with the page, tell how far it went.

`POST /children` on a Sump with `parent.json` answers 409 "a sub-Sump cannot
create a sub-Sump".

### 9.3 Parent data folder

- `streams.json`: unchanged, except that a stream's `secondary` gains `id`,
  `folder`, `fluent_port` and `cut`.
- `children/<id>.json`: watermarks per source and kind, gaps, the last
  measured offset; owner-only, written atomically.

### 9.4 `store.yaml`, version 2

```yaml
schema: correlate-store
version: 2
projects:
    - id: prj-01JF8Q4C2N
      name: Payments
      sumps:
      - id: sump-3c1f
        label: deploy@gateway
        state: active
        streams: [{id: "ssh:ops@web1:22", name: ops@web1}]
        events: []
      - id: sump-9a07          # the catalog's ID of the sub-Sump
        label: web1 (sub-Sump)
        parent: sump-3c1f      # new: same project; a parent has no parent
        child: ch-5e1a9c03b7d2 # new: the parent's ID for it
        state: active          # also uninstalling, needs-reconnect, orphaned
        streams: []
        events: []
```

- **Checks.** `parseStore` refuses a `parent` not in the same project, a
  parent that has a parent, and a selected Sump that has a parent.
- **Versioning.** Version 2, because a version-1 reader would treat a child as
  an ordinary Sump and try to reach it directly; the store's rule refuses a
  higher version rather than misread it (`br-PROJ-000002`). Migration from 1
  adds nothing; secondaries already in the catalog are linked at the first
  `GET /children` that names them, if they are in no project; one already in
  another project is left there and the conflict said.
- **Archives.** `project.yaml` carries the child as a descriptor with its
  parent's descriptor index, no key, as today (`br-PROJ-000007`); an imported
  child is `needs-reconnect` until its parent is reconnected and lists it.

### 9.5 Catalog

`SumpEntry` (`app/main/src/catalog/catalog.ts`) gains `kind: "child"` with
`parentId`, `childId`, `host` and `sumpPort`, and no `sshTarget` or
`sshKeyId` (the app holds no key for it). `entryProblem` requires `parentId`
for a child. The forwards (`sump/forward.ts`) skip children. `uninstallSump`
for a child calls the parent's `DELETE /children/{id}`. For a remote Sump it
uses the folder and project the entry records, defaulting to today's.

## 10. Plan

Each phase ends usable in the running app (the rewrite roadmap's rule).

1. **Phase 0: decisions.** Section 12 decided; rules of section 8 accepted or
   changed; requirements written.
1. **Phase 1: safe and visible (the smallest useful slice).**
    - Fix the wrong-folder uninstall: record the folder and project on each
      catalog entry; a secondary's uninstall and reconnect use its own.
    - A per-parent folder, project and free port for new children.
    - `GET /children` and `parent.json`, with depth 1 enforced.
    - Store version 2 and the tree's Sub-Sumps group with states from the
      parent.
    - Delete Sub-Sump through the parent.
    - Data still by pull on query.
1. **Phase 2: replication.** `GET /records/since`, the per-child task,
   watermarks, gaps, the clock offset, backfill of existing secondaries,
   `FederatedRedis` retired for replicated children. Events on the parent see
   children's data.
1. **Phase 3: lifecycle.** Detach, upgrade and version checks, a parent's
   delete handling its children, project delete, export and import with
   children, orphaned sub-Sumps.
1. **Later, only if Decision 1 allows:** more than one level.

**Tests.**

- **Server.**
    - `test_promote.py`: folder, project and port per parent; the compose
      loopback check; rollback.
    - New `test_children.py`: routes, rights, depth refusal, detach,
      uninstall, upgrade with a fake shell.
    - `test_replication.py`: two Sumps in one process, the child's Redis
      trimmed mid-outage (a gap), a restart of the parent mid-batch (no
      duplicate, nothing missed), a version mismatch.
    - The events plugin firing on replicated data.
- **App.**
    - `catalog.test.ts`: the child kind.
    - `schema.test.ts`, `store.test.ts`: version 2, parent checks, migration.
    - `manage.test.ts`: the uninstall folder.
    - `uninstall.test.ts`: a parent's delete with children.
    - `monitor.test.ts`, `projects.test.tsx`: tree, states, menus,
      confirmation.
- **Real hosts** (smoke on Linux CI): an `sshd` container with Docker as the
  tracked host, a real parent creating a real child, then the scenarios
  below that need a network.

## 11. Acceptance scenarios

1. **Create.** From a parent with an `ssh` stream to `web1`, Create Sub-Sump
   on This Host… shows the consent dialog. Confirming runs a child in
   `~/.correlate-sump-child-<id>` on a loopback port. It appears under the
   parent in the same project, and the stream shows "via web1".
1. **Nothing left on failure.** With the image unpullable on `web1`, creation
   fails naming the step. Nothing runs on `web1` and no folder is left, and
   the parent still collects the stream.
1. **Wrong-folder defect.** On a host running an ordinary Sump and a child,
   deleting the child leaves the ordinary Sump running with its data.
1. **Once each.** The parent restarted mid-replication shows every record of
   the child once, in event time.
1. **Outage.** Cut the parent's SSH to `web1` for 10 minutes. The sub-Sump
   shows unreachable with the reason. After restoring it, the stream has no
   hole, and a log event on the parent whose line arrived during the outage
   fires, flagged late.
1. **Gap.** With the child's `SUMP_RECORD_MAXLEN` small and an outage longer
   than it holds, the node says which records were lost and when.
1. **Parent down.** The child keeps collecting. When the parent is back, it
   catches up.
1. **Depth.** `POST /children` on a child answers 409; the menu item is
   absent on a sub-Sump.
1. **Delete the parent.** The confirmation lists the child. Choosing "keep it"
   leaves it running and owned by the user, without the parent user, and
   removed from the project. Choosing "uninstall" removes it, then the
   parent. A child uninstall made to fail keeps the parent, with the steps
   shown.
1. **Version.** A child left on an older version stops replicating and shows
    "needs updating". Update… brings it to the parent's version, its data
    kept.
1. **No secrets moved.** No private key appears in any request body, the
    store, an archive or the parent's or child's logs.
1. **Loopback only.** On `web1`, `ss -ltn` shows the child's ports bound to
    127.0.0.1 only.

## 12. Decisions

Taken by the user on 2026-12-16:

1. Depth: one level (A).
1. The app reaches a sub-Sump through its parent only; directly only by
   Reconnect…, as recovery (A).
1. Data flow: continuous pull, replicated into the parent's store (B).
1. The parent's rights on a child: the narrow parent role (B).
1. Who creates: the parent's owner only (A).
1. Credentials: the parent's own SSH key, with consent per creation (A).
1. Deleting a parent: ask per child, uninstall by default (A).
1. Versions: a child runs its parent's version (A).

The defect of section 1 (an uninstall acting on the ordinary Sump's folder)
is fixed first, on its own, as a bug.

The options as they were put:

1. **Depth.**
    - A. One level: a sub-Sump never creates one. Simple naming, simple
      failure story, one SSH hop. Cannot reach hosts only reachable from a
      sub-host.
    - B. Unlimited. Reaches nested networks; every rule, name and failure
      becomes recursive, and a middle Sump's outage hides a whole subtree.
    - C. A fixed maximum (say 2), enforced as in A.

   *Recommended: A*, keeping the `parent` field so B or C can come later.
1. **Does the app talk to a sub-Sump directly?**
    - A. Never by default: through the parent only. Direct access only by
      Reconnect…, as recovery. One connection per tree; works when the app
      cannot reach the sub-host. Management goes through the parent's API.
    - B. Always, as `joinCatalog` tries today. The app sees it even when the
      parent is down, but needs its key on every sub-host, and has two paths
      to the same data.
    - C. Both, the parent preferred and direct used when the parent fails.
      Most resilient; most states to show and test.

   *Recommended: A.*
1. **How data flows.**
    - A. Pull on query (today). No duplicate storage; events on the parent are
      blind; each query's cost grows with the child's age; nothing works while
      the link is down.
    - B. Continuous pull, replicated into the parent's store, the child
      buffering during outages. Events work, queries are local, gaps are
      measurable; storage is duplicated and data reaches the parent a few
      seconds late.
    - C. The child pushes to the parent. Lowest latency; needs a way into the
      parent from its hosts, against the SSH-only direction of trust.

   *Recommended: B.*
1. **What the parent may do on the child.**
    - A. Read only (today). Safest; changing what the child follows then needs
      a direct connection, so the user loses control through the parent.
    - B. A narrow `parent` role: read, plus `self`'s followed set and pause.
      The parent's tree is fully usable; a new role in `users.py`.
    - C. The parent owns the child, the user added as a user. Simplest
      management; the user is no longer owner of a Sump on their own host.

   *Recommended: B.*
1. **Who may create a sub-Sump.**
    - A. The parent's owner only (today's route). Fixes the text of
      `br-STREAM-000008`.
    - B. The stream's creator or the owner (`br-STREAM-000008` as written).
      The route widens, and a non-owner's sub-Sump would be owned by that
      user, not the parent's owner.

   *Recommended: A.*
1. **The credentials used to create it.**
    - A. The parent's own SSH key, already on the host for collecting, with
      the user's consent per creation. No new key anywhere.
    - B. A key from the app's vault, handed to the parent for provisioning
      only. Separates collecting from installing; breaks "keys never leave
      the vault" (`br-VAULT-000001`).
    - C. The app provisions the sub-Sump itself (`remote.ts`, its own key),
      then attaches it to the parent. No new power for the parent; needs the
      app's key on every sub-host, which this design avoids.

   *Recommended: A.*
1. **When the parent is deleted.**
    - A. Ask per child in the confirmation, "uninstall too" chosen by default,
      "keep running on its own" offered. The parent goes only if every child
      step succeeded.
    - B. Always uninstall the children. Simplest; loses a child's history the
      user may want.
    - C. Refuse until each child is deleted or detached by hand. Safest; most
      clicks.

   *Recommended: A.*
1. **Versions.**
    - A. A child runs its parent's version: created from the parent's image,
      upgraded on request, and not replicated while it differs in major or
      minor. One version to reason about (`br-BUILD-000007`).
    - B. Independent versions, with a compatibility check on the routes used.
      Children can stay put; a compatibility matrix to maintain and test.

   *Recommended: A.*
