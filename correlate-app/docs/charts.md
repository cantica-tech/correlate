# Charts and the timeline

This guide is for people who use correlate, the desktop app or the VS Code
extension. It explains the charts of a project's tab: how to read them, move
through time, and save what they show.

## What the charts show

**Telemetry** has three charts on one timeline: **CPU %**, **MEM %** and
**NET** (received and sent together, in kB/s). Each followed container has a
line in its own color. The charts show the active data source only, and are
read every 5 seconds.

- CPU % goes above 100 when a container uses more than one core.
- The [log panels](logs.md) under the charts show the same time range.
- No lines? "No data source" means you have none yet. "Nothing collected"
  means the host has no container picked. See [Data sources](streams.md).

**Host telemetry** shows the host's own CPU, memory and network under the
containers', when the data source collects them. ▾ folds it.

## The legend

- **Click** a container to hide it or show it again, in the charts and in the
  log panels. Collection goes on.
- **Drag** a container to change the order, or press Alt+← and Alt+→.
- **Right-click** it for **Delay…**, which shifts its data in an opened metric
  file; see [Opened metric files](#opened-metric-files).

## Live, and back in time

A project's tab opens live: the last 10 minutes or so, moving every second. A
dotted line marks now. While the view is live, the cursor follows now too.

- **Click** a chart to put the cursor there. The log panels scroll to that
  moment and highlight the entries around it.
- **Drag** across a chart to zoom to that range.
- **Double-click** to center the charts on that moment. Live tracking pauses,
  then resumes by itself after 10 seconds; the status bar counts down.
  [Preferences](preferences.md) changes the delay.
- The bar under the charts is the whole timeline. Drag its thumb, or click
  beside it, to move. With the thumb selected, ← and → move it too.
- Zooming, or moving with the bar, stops live tracking until you click
  **now**, which also goes back to the 10-minute range.

## Log entries

**Log entries**, under the charts, is folded at first. It has a thin lane for
each container, with a mark where there are log entries, stronger where there
are more. Use it to find a burst of errors, then click it: the lanes answer to
the mouse as the charts do.

## Snapshots

A snapshot is the values at one moment, and the log entries around it.

1. Right-click a chart at that moment and choose **Take snapshot at this
   time**.
1. Clear **Include nearby log entries** to leave the logs out. Turn on
   **panorama** for more: a number of **entries** adds that many log entries
   on each side, and a number of **seconds** adds two more snapshots, that
   long before and after.
1. Choose **Raw** for a table or **JSON**, then **Save as TXT…** or **Save as
   JSON…**.

## Capture a range

A capture saves a range you can already see as a metric file.

- Hold **Shift**, **Ctrl** or **⌘** and drag across a chart.
- Or right-click a chart, choose **Capture metrics**, then drag. **Escape**
  cancels.

The file goes into the project's Metrics and opens in its own tab. It holds
the shown containers only, and the host when its charts are open.

To save what happens from now on, record instead: ⏺ starts or resumes, ⏸
pauses, ⏹ stops and saves. The charts mark the recorded ranges with a band.
See [Recording](projects.md#recording).

## Opened metric files

A metric file opens in a tab with the same charts, lanes and log panels. The
view stays inside the file's time range, and there is no now.

- **Back to live tracking** opens the project's live tab.
- The export button beside it, or **File > Export Metrics…**, writes the
  whole file as text or JSON: its stats, its logs or both. The stats are a
  **Summary** (first, last, lowest, highest and average for each container)
  or the **Full time series**.
- **Delay…**, on a container in the legend, lines up files from computers
  whose clocks differ. It is a number of seconds: positive moves the data
  later, negative earlier. It is kept in the project, so the file must be in
  one.
