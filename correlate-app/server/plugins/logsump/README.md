# correlate-sump-plugin-logsump

The Sump's log-sump plugin (REQ-000057-sJpO9KMY): each Docker host of a
log-sump server (v0.4.2, `GET /catalog`, `GET /records` behind `X-API-Key`)
is a data stream, `logsump:<docker host>@<server>`. Its records are polled
every 5 s and translated to the Sump's own; its URL and API key are kept
owner-only in the Sump's data folder and never returned.

The relay reads a time window overlapping the last one by 30 s and drops the
records it already has, so each arrives once. The window runs to log-sump's
own now, and where it ends is kept on log-sump's clock, read from its
answer's `Date` header: log-sump windows by its Redis arrival ids, which are
on that clock, so a log-sump whose clock is apart from the Sump's loses
nothing at a window's edge. A stream starts when it is added, on log-sump's
clock too. Only a log-sump that sends no `Date` is read on the Sump's clock,
where clocks more than 30 s apart could lose records at a window's edge.
