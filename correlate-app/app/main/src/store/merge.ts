/**
 * The VS Code extension's own projects, brought into the store it now shares
 * with the desktop app (REQ-000137-sJpO9KMY): before, the extension kept its
 * own `store.yaml` and `metrics/` in its folder. Each of its projects comes in
 * once, under a free name, with its metrics copied; a Sump already in a
 * project of the shared store stays there and is left out of the copy. The
 * old store is then renamed `store.yaml.merged-<time>`, so this runs once,
 * also when a project could not come in (it is still in that file); its
 * metrics folder is left where it was, untouched.
 */

import { randomBytes } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync } from "node:fs";
import path from "node:path";
import { freeName } from "./names.js";
import { newId, parseStore, type StoreProject } from "./schema.js";
import { METRICS_DIR, type ProjectStore, STORE_FILE } from "./store.js";

/** What the merge did, for the status bar. */
export interface MergeReport {
  /** Each project brought in: its old name and the one it has now. */
  merged: { from: string; to: string }[];
  /** Sumps left out, already in a project of the shared store. */
  leftOut: string[];
  /** Why the merge did not happen (left for the next start), if it did not. */
  failed?: string;
}

/** The time as a file name's part. */
const stamp = (at: Date) => at.toISOString().replace(/[:.]/g, "-");

/**
 * Bring the projects of the store in `ownDir` into `store` (writable, and in
 * another folder), once. Nothing to do: an empty report.
 */
export function mergeOwnStore(store: ProjectStore, ownDir: string, now = new Date()): MergeReport {
  const report: MergeReport = { merged: [], leftOut: [] };
  const file = path.join(ownDir, STORE_FILE);
  if (store.mode !== "writable" || !existsSync(file)) return report;
  if (path.resolve(path.dirname(store.file)) === path.resolve(ownDir)) return report;
  let projects: StoreProject[];
  try {
    projects = parseStore(readFileSync(file, "utf8")).projects;
  } catch (error) {
    return { ...report, failed: `${file} could not be read: ${(error as Error).message}` };
  }
  const root = store.metrics.root;
  mkdirSync(root, { recursive: true });
  for (const p of projects) {
    const name = freeName(p.name, store.names());
    const staged = path.join(root, `.partial-import-${randomBytes(4).toString("hex")}`);
    const from = path.join(ownDir, METRICS_DIR, p.name);
    try {
      if (existsSync(from)) cpSync(from, staged, { recursive: true });
      else mkdirSync(staged);
      const sumps = p.sumps.filter((s) => {
        if (!store.ownerOfSump(s.id)) return true;
        report.leftOut.push(s.label);
        return false;
      });
      // A sub-Sump whose parent was left out goes with it.
      const kept = new Set(sumps.map((s) => s.id));
      store.adoptProject(
        {
          sumps: sumps.filter((s) => s.parent === undefined || kept.has(s.parent)),
          metrics: p.metrics.map((m) => ({ ...m, id: newId("met") })),
          external: p.external,
        },
        name,
        staged,
      );
      report.merged.push({ from: p.name, to: name });
    } catch (error) {
      rmSync(staged, { recursive: true, force: true });
      // Set aside all the same, so that what came in never comes in twice;
      // what did not is still in that file.
      const aside = `${file}.merged-${stamp(now)}`;
      renameSync(file, aside);
      return {
        ...report,
        failed: `${p.name} could not be brought in (${(error as Error).message}); it is still in ${aside}`,
      };
    }
  }
  renameSync(file, `${file}.merged-${stamp(now)}`);
  return report;
}

/** The status bar's lines for a merge. */
export function mergeLines(report: MergeReport): string[] {
  const lines = report.merged.map((m) =>
    m.from === m.to
      ? `The project ${m.from} of the VS Code extension is now with the desktop app's projects.`
      : `The project ${m.from} of the VS Code extension is now with the desktop app's projects, as ${m.to}.`,
  );
  if (report.leftOut.length > 0)
    lines.push(
      `Already in a project of the desktop app, left there: ${report.leftOut.join(", ")}.`,
    );
  if (report.failed)
    lines.push(`Bringing in the VS Code extension's projects stopped: ${report.failed}`);
  return lines;
}
