/**
 * The stream host's own telemetry in the app (REQ-000032-sJpO9KMY): its
 * records' name, the block's title, and when the block shows. Pure.
 */
import type { Stream } from "../streams/api.js";

/** The host's records within a stream: `<stream>/__host__` (the Sump's `HOST_NAME`). */
export const HOST_NAME = "__host__";

/**
 * cttc's `hostTelemetryLabel`: "Host telemetry — <host>" for the window's
 * active stream (br-STREAM-000001-sJpO9KMY, cttc bug 13). A Sump's own-host
 * stream is titled with the machine the Sump runs on, `sumpHost` (its SSH
 * target's host, or "localhost" for the local Sump, BUG-000110-sJpO9KMY);
 * "localhost" only when that is not known yet.
 */
export function hostTitle(stream: Stream, sumpHost?: string | null): string {
  if (stream.kind === "self") return `Host telemetry — ${sumpHost || "localhost"}`;
  return `Host telemetry — ${stream.host || stream.label}`;
}

/** The Sump reads a stream's host while the stream collects: it follows something and is not paused. */
export function hostCollected(stream: Stream | null): boolean {
  if (!stream || stream.paused) return false;
  const followed = stream.followed;
  return (followed?.containers.length ?? 0) + (followed?.services.length ?? 0) > 0;
}
