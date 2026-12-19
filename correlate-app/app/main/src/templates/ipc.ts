/**
 * The templates' calls (FEAT-000096-sJpO9KMY): `templates:list`,
 * `templates:save` (Save as Template…, REQ-000113-sJpO9KMY),
 * `templates:update` and `templates:delete` (Sump Templates…,
 * REQ-000115-sJpO9KMY). Each answers `{ ok, value }` or `{ ok: false,
 * message }` and never throws. `templateApplier` sets a template up on a
 * Sump just added (REQ-000114-sJpO9KMY), in the background, its outcome in
 * the notification feed.
 */
import type { IpcMainLike } from "../sump/ipc.js";
import type { TemplateChange, TemplateStore } from "./store.js";
import { appliedNotices, applyTemplate, captureTemplate, type SumpCall } from "./sump.js";

export const TEMPLATES_LIST_CHANNEL = "templates:list";
export const TEMPLATES_SAVE_CHANNEL = "templates:save";
export const TEMPLATES_UPDATE_CHANNEL = "templates:update";
export const TEMPLATES_DELETE_CHANNEL = "templates:delete";

/** A Sump as the catalog has it: what Save as Template… reads. */
export interface TemplateSumpEntry {
  id: string;
  name: string;
  kind: string;
  sumpPort: number;
  sshPort?: number;
  sshTarget?: string;
}

/** What the templates' calls need. */
export interface TemplatesContext {
  store: TemplateStore;
  /** A call to a Sump through its session. */
  call?: SumpCall;
  /** A Sump in the catalog, by id. */
  sumpOf(id: string): TemplateSumpEntry | undefined;
  /** Adds a line to the notification feed. */
  notify(text: string): void;
}

/** Register the templates' calls. */
export function registerTemplatesIpc(ipcMain: IpcMainLike, ctx: TemplatesContext): void {
  ipcMain.handle(TEMPLATES_LIST_CHANNEL, () => ctx.store.list());
  ipcMain.handle(TEMPLATES_SAVE_CHANNEL, async (_event, message) => {
    const m = (message ?? {}) as { sump?: unknown; name?: unknown };
    const name = typeof m.name === "string" ? m.name.trim() : "";
    if (!name) return { ok: false, message: "Give the template a name." };
    const sump = ctx.sumpOf(String(m.sump ?? ""));
    if (!sump) return { ok: false, message: "That Sump is no longer there." };
    if (sump.kind === "child") {
      return { ok: false, message: "A sub-Sump cannot be saved as a template." };
    }
    if (!ctx.call) return { ok: false, message: "Sumps cannot be called here." };
    try {
      const captured = await captureTemplate(ctx.call, sump, name);
      if (!captured.ok) {
        return { ok: false, message: `${sump.name} could not be read. ${captured.message}` };
      }
      const saved = ctx.store.add(captured.value);
      if (saved.ok) ctx.notify(`Template ${saved.value.name} saved from ${sump.name}`);
      return saved;
    } catch (error) {
      return { ok: false, message: (error as Error).message };
    }
  });
  ipcMain.handle(TEMPLATES_UPDATE_CHANNEL, (_event, message) => {
    const m = (message ?? {}) as { id?: unknown; change?: unknown };
    if (typeof m.change !== "object" || m.change === null) {
      return { ok: false, message: "Nothing to change." };
    }
    try {
      return ctx.store.update(String(m.id ?? ""), m.change as TemplateChange);
    } catch (error) {
      return { ok: false, message: (error as Error).message };
    }
  });
  ipcMain.handle(TEMPLATES_DELETE_CHANNEL, (_event, message) => {
    const m = (message ?? {}) as { id?: unknown };
    try {
      return ctx.store.remove(String(m.id ?? ""));
    } catch (error) {
      return { ok: false, message: (error as Error).message };
    }
  });
}

/**
 * The function that sets template `templateId` up on Sump `sumpId`, just
 * added (decisions 4 and 5): it answers at once and works in the
 * background; what was set up and each part that was not go to the
 * notification feed. The Sump is kept whatever happens.
 */
export function templateApplier(ctx: TemplatesContext) {
  return (sumpId: string, templateId: string): Promise<void> => {
    const template = ctx.store.get(templateId);
    const label = ctx.sumpOf(sumpId)?.name ?? sumpId;
    if (!template) {
      ctx.notify(`The template for ${label} is no longer there; nothing was set up from it`);
      return Promise.resolve();
    }
    if (!ctx.call) {
      ctx.notify(`Template ${template.name} could not be set up on ${label}`);
      return Promise.resolve();
    }
    return applyTemplate(ctx.call, sumpId, template)
      .then((done) => {
        for (const text of appliedNotices(template.name, label, done)) ctx.notify(text);
      })
      .catch((error: unknown) => {
        ctx.notify(
          `Template ${template.name} could not be set up on ${label}: ${(error as Error).message}`,
        );
      });
  };
}
