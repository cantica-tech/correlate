# Logs

This guide is for people who use correlate, the desktop app or the VS Code
extension. It explains the log panels under the charts.

## The panels

Each container shown in the [charts](charts.md) has a log panel, side by side
in the legend's order. A panel shows the entries of the charts' time range:
zoom or move the charts, and the panels follow.

- The number at the top counts entries. An entry of several lines, such as a
  stack trace, counts once.
- Drag a panel by its head to move it. The legend changes with it.
- **✕** hides the container from the charts and the panels. Click it in the
  legend to show it again. Collection goes on.

## Find the entry behind a spike

1. Click the spike on a chart. Every panel scrolls to that moment, and the
   entries within 5 seconds of it are highlighted.
1. Read across the panels to see what the other containers did then.
1. Click an entry to go the other way: the charts center on its time and the
   other panels scroll to it.

The number of seconds is the **Time window** in [Preferences](preferences.md).

## Entries of several lines

Such an entry shows its first line, then `... ˇ`. Click that to open it, and
**^** to close it. **Open All Records** and **Close All Records**, on the
panel's menu, act on the whole panel.

## The panel's menu

The **☰** menu has:

- **Search**: see below.
- **Sort up** puts the oldest entries first and **Sort down** the newest,
  which is how panels start. Both apply to every panel.
- **Export** saves the container's entries in the charts' time range to a
  `.log` file. It asks where first.

## Search

**Search** looks through the panel's entries. Capital and small letters are
the same.

- **Enter**, **↓** or ▼ goes to the next match. **Shift+Enter**, **↑** or ▲
  goes to the previous one. **Escape** or ✕ closes the search.
- The charts and the other panels go to each match's time.
- A match inside a closed entry opens it.

Search covers the charts' time range only. If it finds nothing, zoom out or
move the charts and search again.

## How far back the logs go

A Sump keeps the newest 100,000 log entries of each container, unless it was
set up otherwise, and drops the oldest. To keep a range for good,
[capture it](charts.md#capture-a-range) or record.
