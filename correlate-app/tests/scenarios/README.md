# Live scenarios

End-to-end runs of correlate-app (this repo's dev build) against a real test
host (`SCN_HOST`) and a Multipass VM on it. Each scenario does what a user
does: it creates a project, installs a Log Sump over SSH, follows a
[loggingalot](#loggingalot) container along one path, and uninstalls the
Sump. It then compares what the Sump kept with what Docker kept, line by
line.

Every scenario installs its Sump in the VM, never on the host: the host may
run a Sump of the user's own (`~/.correlate-sump`), which the suite must not
touch. Before and after each scenario the runner reads the host's Sump
containers and folders, and fails the scenario if they changed.

These are not CI tests. They need the test host, and they drive the real app.

## What is compared

For a watch window, the runner takes:

- every line the source container wrote, from `docker logs --timestamps`
  on the host or in the VM;
- every log record the Sump kept of the followed source
  (`GET /records?source=<stream id>/<container>`), through the app's own
  bridge.

A scenario passes when:

- no line of the window is missing;
- no record is kept twice;
- there are enough lines to judge (`min`).

Lines near the window's edges are left out (`edgeS`, and `lagS` for a relay's
delay). A relay that wraps the line (Filebeat's JSON) is matched with
`contains`; the others must be equal. A step that stops following checks that
no record arrives afterwards.

## The scenarios

`node run.mjs --list` prints them. The groups:

| Group | Sump | Path of loggingalot's lines |
| --- | --- | --- |
| A | the VM | the VM's Docker; A01 and A10 the host's, over SSH |
| B | the VM | the VM: SSH from inside it, or a relay |
| C | the VM | a log-sump server, on the host or in the VM |
| D | the VM | the VM's Docker and Filebeat; the host's Docker and log-sump |
| N | the VM | the VM's Docker, from an app on a computer without Docker |
| L | the VM | the Sump's own container log, followed by the app over SSH |
| U | the VM | the VM's Docker, around Upgrade… |

| Id | Scenario |
| --- | --- |
| A01 | The host's own `loggingalot` (run 12 again), over SSH; the dot |
| A02 | A loggingalot of the suite's own (a record every 1 to 3 s) |
| A03 | Three instances followed at once |
| A04 | A burst: some 20 records a second for 30 s |
| A05 | Only exceptions: every traceback line |
| A06 | The followed container restarts mid-watch |
| A07 | The followed container is removed and made again under its name |
| A08 | Unfollow one of two |
| A09 | Close the data stream, then follow again |
| A10 | The host's own Filebeat prints loggingalot as JSON; over SSH |
| A11 | Filebeat relays the lines unchanged (skipped: D02 runs it in the VM) |
| A12 | An SSH stream from the Sump to its own host; then remove it |
| A13 | The Sump's key is removed from an SSH stream's host: no sshd flood |
| A14 | Install with an image the host cannot get: it fails, nothing left |
| A15 | Install where another user's Sump runs: refused, nothing changed |
| B01 | A Sump in the VM: an SSH stream to the VM itself; then remove it |
| B02 | Filebeat in the VM relays loggingalot; the VM's Sump follows it |
| B03 | A Sump in the VM, two SSH streams: the VM's and the host's |
| B04 | The VM's loggingalot logs by syslog to a Filebeat in the VM |
| B05 | Filebeat in the VM writes to a folder shared with the host |
| B06 | Filebeat in the VM ships to the host's Logstash (Beats), read over SSH |
| B07 | A Sump in the VM makes a sub-Sump on the host from its SSH stream |
| C01 | log-sump on the host watches the host; the VM's Sump reads it |
| C02 | log-sump inside the VM; the VM's Sump reads it; remove the stream |
| C03 | log-sump inside the VM; the VM's Sump reads it at the VM's address |
| D01 | A Sump in the VM follows its own host's loggingalot |
| D02 | A Sump in the VM follows the VM's Filebeat relay |
| D03 | A Sump in the VM follows the host's loggingalot over SSH |
| D04 | A Sump in the VM reads the VM's own log-sump |
| D05 | Install in the VM without Docker Compose: a plain error, nothing left |
| N01 | No Docker here: install from a `.tar.gz` over SSH, follow, uninstall |
| N02 | No Docker here, a default image the host cannot pull: a plain error |
| N03 | No Docker here: an SSH stream to the Sump's host; follow, remove it |
| N04 | Docker here, refused at the first start: install from `.tar.gz`, follow |
| N05 | Docker here, refused: an image the host cannot pull is not copied |
| N06 | Refused at the first start: a project named, then New Log Sump… |
| L01 | The Sump's own log over SSH: every line once, on after a restart |
| L02 | No Docker here: a `.tar.gz` Sump, its own log followed over SSH |
| U01 | Upgrade… an older Sump: the app's image, records and following kept |
| U02 | Upgrade… from an image file: a wrong one refused, the right loaded |
| P01 | A traceback collapsed, opened and closed by its mark; ANSI drawn |
| P02 | Open All Records: every traceback in full, new ones too; Close All |
| W01 | Setup Wizard: a project, its Sump and a followed container; a script |
| E01 | Any exception: 1 min around it, the lines before and after |
| E02 | A ZeroDivisionError only: 1 min around it; a KeyError does not fire |
| E03 | A second exception while pending extends the recording |
| E04 | A snapshot of the minute before an exception, kept 2 days |
| E05 | A recording of the minute after an exception |
| E06 | Once at a given minute: a recording of that minute |
| E07 | Every minute (cron): a snapshot each; disabled, it fires no more |
| E08 | CPU over 40 %: fires once while busy, again after it fell back |
| E09 | Match all: a ZeroDivisionError fires only while the CPU is busy |
| E10 | An event fires on its own containers only; its snapshot holds them |
| E11 | A Sump restart while an around recording runs: it still completes |
| K01 | A kept Sump: Delete only detaches it; Remove from Host… removes it |

### Events (group E)

Group E checks the Sump's events (REQ-000131-sJpO9KMY) with this tree's
Sump (the `.tar.gz` built from `server/`), in the VM. Its containers run
loggingalot's `steady` mode: one line a second, and an exception or a busy
CPU only when asked (`vm-raise`, `vm-hog`). Each scenario makes its event
in New Event…, waits for the firing on the Sump, downloads its artifact
with Edit Events…' Download…, and compares the `.recording`'s lines with
the ones Docker kept in its window: none missing, none twice, none
outside.

### No Docker on this computer (group N)

Group N runs the app as on a computer that has no Docker and cannot get
it. All it has is SSH to the host and a gzipped `docker save` file of the
Sump's image. The app is started with:

- a PATH that leaves out every folder holding a `docker` (Docker Desktop's
  `/usr/local/bin` link, `~/.docker/bin` and so on);
- `DOCKER_HOST` pointing at a socket that does not exist.

Each scenario first checks this from inside the app:

- its Add Sump plan says there is no Docker and offers a remote Sump only
  (no local Sump, no Skip);
- no folder of its PATH holds a `docker`;
- its main process cannot run `docker`.

N04 to N06 run with Docker installed here, but refused: the first start's
question is answered "Never Use Docker Here" (REQ-000122). A `docker` placed
first on the app's PATH notes every run and then runs the real one; the
scenario fails if the app ran `docker` even once, uninstall included. Every
other scenario answers the question "Use Docker When Installed".

After that answer, with no Sump known, the app asks a new project's name and
then opens New Log Sump… in it (REQ-000125). N06 names the project and fills
the dialog in; N04 and N05 cancel the name and go on as before.

The image file is `--image-gz FILE`. When left out, the suite makes it
before the app starts: `docker build` of `server/`, then
`docker save | gzip`, into `build/scn-correlate-sump-nodocker.tar.gz`. It is
made again only when the image changed. The image is removed from the VM
before and after each scenario, so each install loads it from the file.

### Limits on the test host

- **One Filebeat on the host.** The host runs its own `filebeat`, which
  prints every container named like loggingalot as pretty JSON. The suite
  never starts another there (`fixtures.sh` refuses to), nor a second one in
  the VM. A10 follows the host's `filebeat` against its own `loggingalot`,
  over SSH from the VM's Sump. B04 runs its own Filebeat in the VM; A11
  would be D02 again, and is skipped.
- **SSH into the VM only from inside it.** A stream reading the VM's
  containers belongs to a Sump in the VM (B01 to B03), or to log-sump in the
  VM (C02, C03, D04). B07's sub-Sump goes the other way: the VM's Sump makes
  it on the host. Uninstalling the VM's Sump removes it; if B07 stops before
  then, its cleanup does (`fixtures.sh rm-scn-subsumps`), taking only
  sub-Sumps of the suite's own `scn-correlate-sump` images, never one of a
  published image. The app still installs a Sump in the VM through the
  tunnel, and the fixtures reach the VM with `multipass exec`.

### Not possible as such

- **Filebeat into log-sump.** log-sump (v0.4.2) collects with its own
  listener and takes records only on an internal Fluentd TCP input in its
  own format. Filebeat has no plain TCP output, and log-sump has no Beats
  input.
- **Filebeat into the Sump directly.** The Sump takes records only from its
  own collectors (its internal Fluent Bit port is not exposed). Filebeat is
  followed as a container instead (A10, A11, B02, D02), or through a relay
  the Sump follows (B04 to B06).
- **The app straight to the VM.** The VM is on Multipass's NAT behind the
  host. The D scenarios reach it through an SSH tunnel, `127.0.0.1:2222` →
  the host → the VM's port 22.

## loggingalot

The host's `~/sources/loggingalot` is built as `scn-loggingalot`. Its source
is never changed; `fixtures.sh` runs it in one of these modes, which set the
module's own constants:

| Mode | Records |
| --- | --- |
| `normal` | as shipped: one every 1 to 55 s |
| `quick` | one every 1 to 3 s |
| `burst` | one every 20 to 80 ms |
| `exceptions` | only exceptions with tracebacks, one every 0.5 to 2 s |
| `ansi` | not loggingalot: 2 lines a second, ANSI colours and codes |
| `steady` | one a second; an exception or a busy CPU on request |

## Running

From this folder, with no correlate-app window open:

The test host is given in the environment:

- `SCN_HOST`: its name or address; required;
- `SCN_USER`: who logs in there, by default your user name here;
- `SCN_KEY`: the private key to log in with, by default `~/.ssh/id_rsa`.

```sh
node run.mjs --setup        # copy host/ to the host; build images; start scn-vm
node run.mjs A01 A02        # some scenarios, or groups: node run.mjs A C
node run.mjs                # all of them
node run.mjs --teardown     # remove the suite's containers and keys
node run.mjs --purge        # that, plus scn-vm, the images and the build folder
node run.mjs --image-file /path/sump.tar A06   # a Sump built here
node run.mjs --vscode build/correlate-X.vsix   # the same, in VS Code
```

With `--vscode VSIX`, each scenario runs in VS Code with that extension
installed in a folder of its own, instead of the desktop app. VS Code starts
with throwaway data, settings and project store, so it never touches the
user's own VS Code or `~/.correlate`. Dialogs are found in their floating
windows. Every other option works the same way.

The dialog's Server image can be set for every scenario's Sump:

- `--image REF`: a registry reference, which the host pulls (a failed pull
  stops the install; only the default image falls back to a copy).
- `--image-file TAR`: a `docker save` file, which the app copies to the host.
  This tries a Sump built from the working tree before it is released:
  `docker build -t scn-correlate-sump:dev server/`, then
  `docker save -o sump.tar scn-correlate-sump:dev`.

While it runs, the runner keeps both machines awake: `caffeinate` on this
computer, and an idle inhibitor (`systemd-inhibit --what=idle`) on the host,
a laptop that suspends when idle. Both end with the run. A closed lid may
still put the host to sleep.

Output goes to `runs/<time>/` (ignored by git): one folder per scenario with
its `log.txt` and screenshots, and `summary.md` for the whole run.

`--setup` builds two images on the host, `scn-loggingalot` and
`scn-log-sump:0.4.2`. log-sump is cloned at its `v0.4.2` tag. It also
launches `scn-vm`: Ubuntu 24.04 with Docker and its Compose plugin (a Sump
install runs `docker compose`), 2 CPUs, 4 GB, 20 GB disk.

### Conditions some scenarios need

- **C01** runs only where Docker works under `sudo` without a password on
  the host: log-sump v0.4.2 runs `sudo docker` on every host it watches
  (its rule br-CONN-004). Otherwise it is skipped, saying why. The other
  log-sumps watch the VM, where `ubuntu` has passwordless sudo.
- **A10** needs the host's own `filebeat` running.
- **U02** needs the image file of the release of the app under test (the
  version in `app/package.json`, since the app takes only its own version's
  image) in `build/`, for example for 0.1.16:
  `gh release download v0.1.16 -p 'correlate-sump-0.1.16-linux-amd64.tar' -D build`
  (a draft release's file downloads as well), and
  `build/scn-correlate-sump-old.tar.gz`, which a U01 run makes.
- **A01** follows the host's own `loggingalot`. Since the host's suspend and
  reboot, a plain `docker logs` of that container stops at the suspend,
  while a follow shows its new lines. A01 therefore takes its reference
  from a follow (`docker logs -f`) running through the watch.

## What the suite leaves on the host

- **Containers** are named `scn-…` and labeled `correlate-scenarios=1`. A
  scenario removes its own containers when it ends; `--teardown` removes any
  that are left.
- **SSH keys.** A scenario that needs a key (a Sump's SSH stream, log-sump)
  adds it to `~/.ssh/authorized_keys` with the comment `correlate-scenarios`.
  `--teardown` removes those lines and nothing else.
- **Images and the VM.** `scn-vm` and the labeled images stay until
  `--purge`. Pulled images (Filebeat, Logstash, busybox) stay as well.
- **Untouched:** the host's own `loggingalot` and `filebeat` containers. A01
  and A10 only follow them.

After each scenario, the runner checks that the host's Sump containers and
folders are as they were, and that no Sump is left in the VM; either stops
the suite. To remove
one by hand, use the app's own uninstall commands (see `docs/` for the
Sump's layout).

## Files

- `run.mjs`: the runner.
- `scenarios.mjs`: the scenarios.
- `lib/app.mjs`: driving the app.
- `lib/remote.mjs`: the host, its fixtures and the tunnel.
- `lib/check.mjs`: the line-by-line comparison.
- `host/fixtures.sh`: the fixtures, run on the host (`fixtures.sh help`).
- `host/filebeat/`, `host/logstash/`: relay configurations.
- `host/vm/cloud-init.yaml`: the VM.
