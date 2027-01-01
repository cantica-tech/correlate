# Data sources

This guide is for people who use correlate, the desktop app or the VS Code
extension. It explains data sources: where a Log Sump gets its logs and
telemetry from.

## What a data source is

A data source is one Docker host that a Sump collects from, and the containers
and Swarm services collected there. A Sump can have several:

- its own host, listed as the Sump's name followed by "Sources": "web-1
  Sources" for a Sump named web-1. Renaming the Sump renames it;
- other hosts, over SSH;
- a Docker host read by a log-sump server.

The Sump collects all of them, even while correlate is closed. A tab shows one
at a time, the active one. The data sources you add are yours: the Sump's
other users do not see them.

## In the sidebar

Each Sump has **Data Sources** under it, with a row per host. Under a host are
the containers and services collected there, and only those: **Choose
Containers…** on the host's menu lists the others. A host's row also says when
it is paused, has no containers, or is collected **via sub-Sump**.

Right-click a container for its own menu:

- **Show Logs** opens its logs, and shows its panel again if you hid it. A
  double click does the same.
- **New Event on This…** starts an event that watches this container alone.
- **Copy Name** copies its name.
- **Stop Collecting** takes it off the host's list. Its records stay, and
  **Choose Containers…** brings it back.

A Swarm service has **Copy Name** and **Stop Collecting** only.

## Add a data source

Choose **Add Data Source…** on the menu of the Sump, or of its **Data
Sources**, in the sidebar. It asks three things, and checks each before the
next. **Cancel** leaves nothing behind, until you press the last button.

1. **Where the containers are**: on another Docker host, given as `user@host`
   and its SSH port, or on a log-sump server (see below).
1. **Connecting to it**: copy the command shown and run it once on the host, as
   that user. It adds the Sump's public key to `~/.ssh/authorized_keys`; the
   Sump connects with its own key, not with yours. **Test Connection** says
   which part fails, if one does: the address, the key or Docker. That user
   must be able to use Docker there.
1. **What to collect**: tick the containers and services. **Find a container**
   shortens a long list; what you ticked stays ticked. Then choose how.
   **Directly over SSH** installs nothing on the host. **With a sub-Sump**
   installs a second Sump there, which keeps collecting while the two are
   disconnected; the form lists what it installs first.

The new host opens in the sidebar. Your tab keeps showing what it showed:
choose **Show in Tab** on the host's menu to see it.

### From a log-sump server

log-sump is a separate server program that collects logs and telemetry from
Docker hosts. Despite the name, it is not one of correlate's Log Sumps, and
this form does not connect to those. To see what another Log Sump collects,
add that Sump to your project with **Add Log Sump…**. If you do not run a
log-sump server, choose the other answer.

1. Choose **On a log-sump server** and type its URL: the machine its server
   runs on and its port, 8080 unless its configuration changes it, such as
   `http://logs-1:8080`. The Sump opens this address from its own container, so
   `localhost` does not work, even for a log-sump on the Sump's host.
1. Type an API key given by whoever runs that server, press **List Its Hosts**
   and choose the Docker host. The Sump keeps the key and never shows it again.
1. Tick what to collect, as above.

## Change what is collected

**Choose Containers…**, on the host's menu in the sidebar, opens the same
list. **Collect Selected** collects exactly what is ticked; what you untick
stops being collected. Click a group's title to tick all of it or none.

A collected container that is gone shows 🚫 and "no longer available". Pressing
**Collect Selected** drops it from the list.

## Switch to another host

Double-click a host in the sidebar, or choose **Show in Tab** on its menu. The
project's tab then shows that host's charts and logs, live, in place of the
one it showed before. The data source button in the status bar
lists them all: click it, then click a host. Switching changes what you see,
not what is collected.

## Pause, resume or remove

- **Pause Collecting**, on the host's menu, stops collecting and keeps its
  chosen containers. **Resume Collecting** starts it again.
- **Pause Collecting**, on the status bar button's right-click menu too, pauses
  the host shown now.
- **Remove Data Source…** stops collecting and forgets the connection, what
  was collected and the host's key. The records already collected stay. The
  Sump's own host cannot be removed: pause it instead.

Changing or removing the data source you are recording asks first, since it
abandons the recording.

## Add a sub-Sump to a host

**Add Sub-Sump…**, on the menu of a host over SSH, installs a second Sump on
that host to do the collecting. It goes on collecting while the two are
disconnected. Your Sump then reads from it and shows the same host, with its
history. The dialog lists what it installs
and what access that gives, and does nothing until you press **Create
Sub-Sump**.

The host's row then says **via sub-Sump**, with the sub-Sump's problems if it
has any, and its menu gains the sub-Sump's items:

- **Upgrade Sub-Sump…**, only while it needs it.
- **Sub-Sump Settings…** renames it.
- **Remove Sub-Sump…** asks whether to leave it running on its own, as an
  ordinary Log Sump, or to uninstall it. Once uninstalled, your Sump collects
  that host itself again.

## If something goes wrong

- **Test Connection or Fetch Sources fails**: the message says why. Check that
  the Sump's key is in `~/.ssh/authorized_keys`, that the user and port are
  right, and that this user can run `docker ps` on the host.
- **A host stops answering**: the Sump tries again by itself, waiting longer
  each time, up to 5 minutes. There is nothing to press.
- **"This Sump has no log-sump plugin"**: the Sump cannot read a log-sump.
  Add that host over SSH instead.
- **A host with no containers that you did not add**: correlate stopped while
  Add Data Source… was open. Remove it with **Remove Data Source…**.
