# Events

This guide is for people who use correlate, the desktop app or the VS Code
extension. It explains events: a Sump that watches for something, and saves
the telemetry and logs when it happens.

## What an event does

An event has a trigger, such as "CPU above 80%", and an action, such as "save
the last 5 minutes". The Sump does the watching, so an event works while
correlate is closed. Your events are yours; only the Sump's owner can also see
and delete them.

## Create an event

1. Choose **New Event…** on the Sump's menu in the sidebar.
1. Give it a **Name** and choose its **Data source**.
1. Tick the containers to watch. With none ticked, it watches every container
   the data source collects, those you add later too. Tick **host** to watch the
   host.
1. Choose the **Trigger** and the **Action**, described below.
1. Press **Create event**.

## Triggers

- **When conditions are met**: one or more conditions, described below.
- **Once, at a time**: at the date and time you pick.
- **On a schedule (cron)**: five fields, for the minute, hour, day, month and
  weekday. `0 2 * * *` is every day at 02:00.

Times are in the time zone shown beside the field. A time missed because the
Sump was not running is reported as missed, and is not made up for later.

A condition is one of two kinds:

- **Metric threshold** compares **CPU %**, **MEM %** or **NET B/s** with a
  number. NET is in bytes a second here and in kB a second on the charts:
  500 kB/s on a chart is 500000 here.
- **Log regular expression** looks for a pattern in every new log line, such
  as `ERROR|FATAL`. Lines from before you created the event do not count.

With several conditions, choose whether **any** or **all** must be met.

## When it fires again

An event fires once when its conditions become met, not for as long as they
stay met. A CPU that stays above 80% for an hour fires once. When it drops and
rises again, the event fires again. **Reset**, in Edit Events, makes it ready
again without waiting for the drop.

## Actions

- **Take a snapshot** saves the minutes before the event.
- **Start a recording** saves the minutes after it.
- **Record around it** saves both, up to 60 minutes on each side.

If the event fires again during a recording, the recording goes on for longer
rather than starting a second one, up to 4 hours in all.

## See and keep what it saved

The status bar says when an event fires. **Edit Events…**, on the menu of the
Sump's Events in the sidebar, lists every event with what it saved.

- **Download…** puts a file into the project's Metrics, where it opens like
  any [metric file](charts.md#opened-metric-files). It is ready once the file
  says complete. A failed one says why.
- The Sump deletes a saved file after 24 hours. **Keep…** keeps it for 30 days
  instead. To have an event always keep its files for longer, tick **Keep
  longer than the default retention window** in the event and give a number
  of days, at most 30.

A downloaded file is yours, and is not deleted.

## Change, stop or delete an event

- **Update** in Edit Events, or a double click on the event in the sidebar,
  opens it again.
- **Disable** and **Enable** stop it and start it again. In the sidebar, they
  are **Turn Off Event** and **Turn On Event**.
- **Erase**, or **Delete Event…** in the sidebar, deletes it. Erase does not
  ask first.

If the event was changed somewhere else while you were editing it, your change
is refused and the current version opens, so you can make it again.
