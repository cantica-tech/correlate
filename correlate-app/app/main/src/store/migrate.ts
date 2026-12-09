/**
 * Migration of `.correlator` projects into the store (br-PROJ-000003-sJpO9KMY;
 * FEAT-000067-sJpO9KMY's decisions): `default.correlator`, as "Default
 * project" and only if it holds anything, and the Recent list's files.
 *
 * Nothing it reads is ever written, moved or deleted: a project's files stay
 * where they are, as external references, shown in real folders made under
 * the project's metrics folder from its virtual ones. Each source's content
 * hash is recorded; a source unchanged since is skipped, and a changed one is
 * migrated again into the same project (its ID and name kept), so the store
 * follows the old UI until the new one makes the store the only editor.
 * A name already taken gets a free one ("Payments (2)"), said in the report;
 * a bound Sump another project already has is left out, said too.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { type Project, parseProject } from "../projects/project.js";
import { freeName } from "./names.js";
import { newId, type StoreExternal, type StoreProject } from "./schema.js";
import type { ProjectStore } from "./store.js";

/** The name a non-empty `default.correlator` gets (`default` is reserved). */
export const DEFAULT_PROJECT_NAME = "Default project";

/** A file to migrate. */
export interface MigrationSource {
  file: string;
  isDefault: boolean;
}

/** What a migration did, for the user. */
export interface MigrationReport {
  migrated: { source: string; name: string; again: boolean }[];
  renamed: { source: string; wanted: string; name: string }[];
  unbound: { source: string; sump: string; owner: string }[];
  failed: { source: string; reason: string }[];
}

/** Options of a migration. */
export interface MigrateOptions {
  /** A Sump's label (`user@host`) from the catalog, or undefined if it is not there. */
  labelOf?: (sumpId: string) => string | undefined;
  now?: () => Date;
  read?: (file: string) => Buffer;
}

/** Whether a project holds anything worth migrating. */
function isEmpty(project: Project): boolean {
  return project.items.length === 0 && project.folders.length === 0 && project.sump === null;
}

/**
 * Each virtual folder's path as real folder names, `/`-separated: each name
 * made safe and free among its siblings, as the store's names must be.
 */
function folderPaths(project: Project): Map<string, string> {
  const out = new Map<string, string>();
  const used = new Map<string, string[]>();
  const resolve = (id: string, seen: Set<string>): string => {
    const known = out.get(id);
    if (known !== undefined) return known;
    const folder = project.folders.find((f) => f.id === id);
    if (!folder || seen.has(id)) return "";
    seen.add(id);
    const parent = folder.parent ? resolve(folder.parent, seen) : "";
    const siblings = used.get(parent) ?? [];
    const name = freeName(folder.name, siblings, "Folder");
    siblings.push(name);
    used.set(parent, siblings);
    const full = parent ? `${parent}/${name}` : name;
    out.set(id, full);
    return full;
  };
  for (const f of project.folders) resolve(f.id, new Set());
  return out;
}

/** Migrate `sources` into `store`; never throws for one source, reported instead. */
export function migrate(
  store: ProjectStore,
  sources: readonly MigrationSource[],
  options: MigrateOptions = {},
): MigrationReport {
  const report: MigrationReport = { migrated: [], renamed: [], unbound: [], failed: [] };
  const now = options.now ?? (() => new Date());
  const read = options.read ?? ((file: string) => readFileSync(file));
  const seen = new Set<string>();
  for (const source of sources) {
    const file = path.resolve(source.file);
    if (seen.has(file)) continue;
    seen.add(file);
    let bytes: Buffer;
    try {
      bytes = read(file);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
      report.failed.push({ source: file, reason: (error as Error).message });
      continue;
    }
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    const record = store.migrations().find((m) => m.source === file);
    if (record?.sha256 === sha256) continue;
    let legacy: Project;
    try {
      legacy = parseProject(bytes.toString("utf8"), file);
    } catch (error) {
      report.failed.push({ source: file, reason: (error as Error).message });
      continue;
    }
    const previous = record ? store.get(record.project) : undefined;
    if (!previous && source.isDefault && isEmpty(legacy)) continue;
    const wanted = source.isDefault ? DEFAULT_PROJECT_NAME : legacy.name;
    const name = previous?.name ?? freeName(wanted, store.names());
    if (!previous && name !== wanted) report.renamed.push({ source: file, wanted, name });
    const folders = folderPaths(legacy);
    const external: StoreExternal[] = legacy.items.map((item) => ({
      id: newId("ext"),
      path: item.path,
      folder: item.folder ? (folders.get(item.folder) ?? "") : "",
      tracks: legacy.tracks[item.id] ?? {},
    }));
    const project: StoreProject = {
      id: previous?.id ?? newId("prj"),
      name,
      created: previous?.created ?? now().toISOString(),
      sumps: [],
      selectedSump: null,
      metrics: previous?.metrics ?? [],
      external,
    };
    if (legacy.sump) {
      const owner = store.ownerOfSump(legacy.sump.id, project.id);
      if (owner) {
        report.unbound.push({ source: file, sump: legacy.sump.id, owner: owner.name });
      } else {
        const stream = legacy.sump.stream;
        project.sumps = [
          {
            id: legacy.sump.id,
            label: options.labelOf?.(legacy.sump.id) ?? legacy.sump.id,
            state: "active",
            streams: [{ id: stream, name: stream }],
            events: [],
          },
        ];
        project.selectedSump = legacy.sump.id;
      }
    }
    try {
      store.metrics.ensure(project.name);
      for (const folder of folders.values()) store.metrics.ensure(project.name, folder);
      store.applyMigration(project, {
        source: file,
        sha256,
        project: project.id,
        at: now().toISOString(),
      });
      report.migrated.push({ source: file, name: project.name, again: Boolean(previous) });
    } catch (error) {
      report.failed.push({ source: file, reason: (error as Error).message });
    }
  }
  return report;
}

/** The report as lines for the status bar; none when nothing happened. */
export function reportLines(report: MigrationReport): string[] {
  const lines: string[] = [];
  for (const m of report.migrated)
    lines.push(
      m.again
        ? `The project ${m.name} was updated in the project store from ${m.source}.`
        : `The project ${m.name} was added to the project store from ${m.source}; the file is unchanged.`,
    );
  for (const r of report.renamed)
    lines.push(`A project named ${r.wanted} already existed: ${r.source} came in as ${r.name}.`);
  for (const u of report.unbound)
    lines.push(`${u.source}'s Sump belongs to ${u.owner}: it was not added to this project.`);
  for (const f of report.failed) lines.push(`${f.source} could not be migrated: ${f.reason}`);
  return lines;
}
