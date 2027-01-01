/**
 * What the app calls a Sump's own-host data stream ("self"): "<the Sump's
 * name> Sources" (REQ-000142-sJpO9KMY). The Sump itself calls it "This Sump's
 * host", since it does not know the name this app gives it, so the name is put
 * in here, where its answers pass, and follows a rename.
 */
import type { SumpReply } from "./ipc.js";

/** The ID of every Sump's own-host stream. */
export const SELF_STREAM = "self";

/** The own-host stream's name on a Sump called `sump`. */
export function selfStreamName(sump: string): string {
  return `${sump} Sources`;
}

/** An answer to `GET /streams` with its own-host stream named after `sump`; any other as it is. */
export function nameSelfStream(reply: SumpReply, sump: string | undefined): SumpReply {
  if (!reply.ok || !sump) return reply;
  const value = reply.value as { streams?: unknown } | null;
  if (!Array.isArray(value?.streams)) return reply;
  const streams = value.streams.map((s) =>
    s?.id === SELF_STREAM ? { ...s, label: selfStreamName(sump) } : s,
  );
  return { ok: true, value: { ...value, streams } };
}
