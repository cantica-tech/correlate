# Data streams

This guide is for people who use correlate, the desktop app or the VS Code
extension. It explains data streams: where a Log Sump gets its logs and
telemetry from.

## What a data stream is

A data stream is one Docker host that a Sump collects from, and the containers
and Swarm services you follow there. A Sump can have several:

- its own host;
- other hosts, over SSH;
- a Docker host read by a log-sump server.

The Sump collects all of them, even while correlate is closed. A tab shows one
at a time, the active stream. The streams you add are yours: the Sump's other
users do not see them.

## Add a host over SSH

1. Choose **New Data Stream…** on the Sump's menu in the sidebar.
1. Type the **SSH target**, as `user@host`, and the port if it is not 22. The
   user must be able to use Docker there.
1. **Copy** the Sump's key and add it as a line to that user's
   `~/.ssh/authorized_keys` on the host. The Sump connects with this key, not
   with yours.
1. Press **Fetch Sources**. The containers and services running there are
   listed.
1. Tick the ones to follow, then press **Follow Selected**.

## Add a host from a log-sump

1. In **New Data Stream…**, choose **New, from a log-sump…** as the data
   stream.
1. Type the log-sump's URL and API key, then press **Fetch Hosts**. The Sump
   keeps the key and never shows it again.
1. Choose the Docker host, press **Fetch Sources**, tick what to follow, then
   press **Follow Selected**.

## Change what is followed

**Edit Followed Containers…**, on the stream's menu in the sidebar, opens the
same list. **Follow Selected** makes the stream follow exactly what is ticked;
what you untick stops being collected. Click a group's title to tick all of it
or none.

A followed container that is gone shows 🚫 and "no longer available". Pressing
**Follow Selected** drops it from the list.

## Switch streams

Double-click a stream in the sidebar, or choose **Use Data Stream** on its
menu. The data stream button in the status bar lists them all: click it, then
click a stream. Switching changes what you see, not what is collected.

## Pause, resume or remove

- **Pause Data Stream**, on the stream's menu, stops collecting and keeps what
  the stream follows. **Resume Data Stream** starts it again.
- **Close Data Streams**, on the status bar button's right-click menu, pauses
  the active stream in the same way.
- **Remove Data Stream…** stops collecting and forgets the connection, what
  was followed and the host's key. The records already collected stay.

Changing or removing the stream you are recording asks first, since it
abandons the recording.

## Create a sub-Sump on the host

**Create Sub-Sump on This Host…**, on the menu of a stream over SSH, installs
a second Sump on that host to do the collecting. Your Sump then reads from it
and shows the same stream, with its history. The dialog lists what it installs
and what access that gives, and does nothing until you press **Create
Sub-Sump**.

## If something goes wrong

- **Fetch Sources fails**: the message says why. Check that the Sump's key is
  in `~/.ssh/authorized_keys`, that the user and port are right, and that this
  user can run `docker ps` on the host.
- **A host stops answering**: the Sump tries again by itself, waiting longer
  each time, up to 5 minutes. There is nothing to press.
- **"This Sump has no log-sump plugin"**: the Sump cannot read a log-sump.
  Use SSH for that host.
