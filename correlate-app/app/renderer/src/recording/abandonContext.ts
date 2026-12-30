/**
 * The question asked before abandoning a recording (br-REC-000001-sJpO9KMY,
 * `Abandon.tsx`), apart from its dialog so that a floating dialog
 * (`floating/floating.tsx`, REQ-000134-sJpO9KMY) can ask its owner page.
 */
import { createContext } from "react";
import type { RecordingState } from "../shell/bridge.js";

/**
 * Ask before `action` ("Switching to Sump b", ...): true to go on (nothing
 * recording, or the user abandoned it), false to stop. `when` narrows it to
 * the recordings the action touches.
 */
export type ConfirmAbandon = (
  action: string,
  when?: (recording: RecordingState) => boolean,
) => Promise<boolean>;

/**
 * Without a Shell (a component alone), nothing is asked. A floating
 * dialog asks its owner page (`floating/floating.tsx`).
 */
export const AbandonContext = createContext<ConfirmAbandon>(async () => true);

/** Whether `action` must ask: a recording not idle, and touched (`when`). */
export function needsAsking(
  recording: RecordingState | null | undefined,
  when?: (recording: RecordingState) => boolean,
): recording is RecordingState {
  if (!recording || recording.status === "idle") return false;
  return when ? when(recording) : true;
}
