/**
 * The icons of the trees' and tabs' node types (FEAT-000091-sJpO9KMY, as the
 * user chose them on 2026-12-15 from the app's cttc and correlator icons).
 */
import type { IconName } from "../../icons/Icon.js";

/** A metric file's icon, by its kind: a track's (`.track`, `.cttc-metric`), else a recording's. */
export function fileIcon(name: string): IconName {
  return /\.(track|cttc-metric)$/i.test(name) ? "track" : "recordind";
}
