/**
 * The templates file (FEAT-000096-sJpO9KMY decision 3, REQ-000113-sJpO9KMY):
 * `templates.yaml` in the app's data folder (`~/.correlate`), for every
 * project on this machine and in none of them, so a project export carries
 * none. It has a version of its own, so the store's stays as it is, and is
 * written whole or not at all. A damaged file, or one of a newer version, is
 * left exactly as it was: it lists nothing, says why, and nothing is saved
 * over it.
 */
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { parse, stringify } from "yaml";
import { writeAtomic } from "../atomic.js";
import { imageProblem, NAME_MAX, type SumpTemplate, templateProblem } from "./template.js";

/** The templates file version this app writes and reads. */
export const TEMPLATES_VERSION = 1;

/** The file's name in the app's data folder. */
export const TEMPLATES_FILE = "templates.yaml";

/** What a call changing templates answers: done, or why not, in the user's words. */
export type TemplateResult<T = undefined> = { ok: true; value: T } | { ok: false; message: string };

/** The fields Sump Templates… may change (REQ-000115-sJpO9KMY). */
export type TemplateChange = Partial<
  Pick<SumpTemplate, "name" | "image" | "sumpPort" | "sshPort" | "streams" | "events">
>;

/** What reading the file found. */
type Read = { ok: true; templates: SumpTemplate[] } | { ok: false; problem: string };

/** The templates, kept in one file. */
export class TemplateStore {
  constructor(
    private readonly file: string,
    private readonly now: () => Date = () => new Date(),
  ) {}

  /** Read the file: no file is no templates; anything else that is not a valid file is a problem. */
  private read(): Read {
    if (!existsSync(this.file)) return { ok: true, templates: [] };
    let doc: unknown;
    try {
      doc = parse(readFileSync(this.file, "utf8"));
    } catch (error) {
      return { ok: false, problem: `${this.file} cannot be read: ${(error as Error).message}` };
    }
    if (typeof doc !== "object" || doc === null || Array.isArray(doc)) {
      return { ok: false, problem: `${this.file} is not a templates file` };
    }
    const d = doc as { version?: unknown; templates?: unknown };
    if (typeof d.version === "number" && d.version > TEMPLATES_VERSION) {
      return {
        ok: false,
        problem: `${this.file} was written by a newer correlate-app (version ${d.version}); it is left as it is`,
      };
    }
    if (d.version !== TEMPLATES_VERSION) {
      return { ok: false, problem: `${this.file} has no templates version this app reads` };
    }
    if (!Array.isArray(d.templates)) {
      return { ok: false, problem: `${this.file} has no list of templates` };
    }
    for (const t of d.templates) {
      const problem = templateProblem(t);
      if (problem) return { ok: false, problem: `${this.file} is damaged: ${problem}` };
    }
    return { ok: true, templates: d.templates as SumpTemplate[] };
  }

  /** Write every template, whole or not at all. */
  private write(templates: SumpTemplate[]): void {
    writeAtomic(this.file, stringify({ version: TEMPLATES_VERSION, templates }));
  }

  /** Every template, by name; or why the file cannot be read. */
  list(): TemplateResult<SumpTemplate[]> {
    const read = this.read();
    if (!read.ok) return { ok: false, message: read.problem };
    const sorted = [...read.templates].sort((a, b) => a.name.localeCompare(b.name));
    return { ok: true, value: sorted };
  }

  /** Change the templates with `change`, which answers the result; written only when it is ok. */
  private changing<T>(change: (templates: SumpTemplate[]) => TemplateResult<T>): TemplateResult<T> {
    const read = this.read();
    if (!read.ok) return { ok: false, message: read.problem };
    const result = change(read.templates);
    if (!result.ok) return result;
    try {
      this.write(read.templates);
    } catch (error) {
      return {
        ok: false,
        message: `The templates could not be saved: ${(error as Error).message}`,
      };
    }
    return result;
  }

  /**
   * Save `template` (its id and creation time made here) under its name;
   * a name already used, case ignored, is refused.
   */
  add(template: Omit<SumpTemplate, "id" | "createdAt">): TemplateResult<SumpTemplate> {
    return this.changing((templates) => {
      const made: SumpTemplate = {
        ...template,
        name: template.name.trim(),
        id: `tpl-${randomBytes(6).toString("hex")}`,
        createdAt: this.now().toISOString(),
      };
      const refused = nameRefused(templates, made.name) ?? templateProblem(made);
      if (refused) return { ok: false, message: refused };
      templates.push(made);
      return { ok: true, value: made };
    });
  }

  /** Change template `id`'s fields; the result is checked whole before anything is saved. */
  update(id: string, change: TemplateChange): TemplateResult<SumpTemplate> {
    return this.changing((templates) => {
      const at = templates.findIndex((t) => t.id === id);
      if (at === -1) return { ok: false, message: "That template is no longer there." };
      const current = templates[at] as SumpTemplate;
      if (change.name !== undefined && typeof change.name !== "string") {
        return { ok: false, message: "A template's name is text." };
      }
      const changed: SumpTemplate = {
        ...current,
        ...pick(change),
        id,
        createdAt: current.createdAt,
      };
      changed.name = changed.name.trim();
      if (change.image !== undefined) {
        const image = imageProblem(change.image);
        if (image) return { ok: false, message: image };
      }
      const refused =
        nameRefused(
          templates.filter((t) => t.id !== id),
          changed.name,
        ) ?? templateProblem(changed);
      if (refused) return { ok: false, message: refused };
      templates[at] = changed;
      return { ok: true, value: changed };
    });
  }

  /** Delete template `id`; no Sump made from it changes. */
  remove(id: string): TemplateResult {
    return this.changing((templates) => {
      const at = templates.findIndex((t) => t.id === id);
      if (at === -1) return { ok: false, message: "That template is no longer there." };
      templates.splice(at, 1);
      return { ok: true, value: undefined };
    });
  }

  /** Template `id`, or undefined. */
  get(id: string): SumpTemplate | undefined {
    const read = this.read();
    return read.ok ? read.templates.find((t) => t.id === id) : undefined;
  }
}

/** Only the fields Sump Templates… may change, whatever else was sent. */
function pick(change: TemplateChange): TemplateChange {
  const kept: TemplateChange = {};
  for (const key of ["name", "image", "sumpPort", "sshPort", "streams", "events"] as const) {
    if (change[key] !== undefined) (kept as Record<string, unknown>)[key] = change[key];
  }
  return kept;
}

/** Why `name` cannot be a template's name among `others`, or undefined. */
function nameRefused(others: SumpTemplate[], name: string): string | undefined {
  if (!name || name.length > NAME_MAX) return `A template's name is 1 to ${NAME_MAX} characters.`;
  const lowered = name.toLowerCase();
  if (others.some((t) => t.name.toLowerCase() === lowered)) {
    return `There is already a template named ${name}.`;
  }
  return undefined;
}
