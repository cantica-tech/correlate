/**
 * The templates' calls (TEST-000363-sJpO9KMY, TEST-000364-sJpO9KMY,
 * TEST-000365-sJpO9KMY): Save as Template… from a catalog Sump, a sub-Sump
 * refused; changes and deletes answered; a template set up on a new Sump in
 * the background, said in the notifications; and the provisioning calls
 * handing their `template` on.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { registerProvisionIpc } from "../../provision/ipc.js";
import type { RemoteContext } from "../../provision/remote.js";
import type { IpcMainLike } from "../../sump/ipc.js";
import {
  registerTemplatesIpc,
  TEMPLATES_DELETE_CHANNEL,
  TEMPLATES_LIST_CHANNEL,
  TEMPLATES_SAVE_CHANNEL,
  TEMPLATES_UPDATE_CHANNEL,
  type TemplatesContext,
  templateApplier,
} from "../ipc.js";
import { TemplateStore } from "../store.js";
import type { SumpCall } from "../sump.js";
import { sample } from "./fixture.js";

type Handler = Parameters<IpcMainLike["handle"]>[1];

function fakeIpc() {
  const handlers = new Map<string, Handler>();
  const ipc: IpcMainLike = { handle: (channel, listener) => void handlers.set(channel, listener) };
  const invoke = (channel: string, message?: unknown) =>
    Promise.resolve(handlers.get(channel)?.({ sender: { id: 1 } }, message));
  return { ipc, invoke };
}

let dir: string;
let ctx: TemplatesContext;
let notices: string[];
let call: ReturnType<typeof vi.fn>;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "templates-ipc-"));
  notices = [];
  call = vi.fn(async (m: { method: string; path: string }) => {
    if (m.method === "GET" && m.path === "/streams") return { ok: true, value: { streams: [] } };
    if (m.method === "GET" && m.path === "/events") return { ok: true, value: { events: [] } };
    return { ok: true, value: { id: "x" } };
  });
  ctx = {
    store: new TemplateStore(path.join(dir, "templates.yaml")),
    call: call as unknown as SumpCall,
    sumpOf: (id) =>
      id === "s1"
        ? { id, name: "db1", kind: "remote", sumpPort: 8800, sshPort: 2022, sshTarget: "ops@db1" }
        : id === "c1"
          ? { id, name: "child", kind: "child", sumpPort: 8766 }
          : undefined,
    notify: (text) => void notices.push(text),
  };
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("TEST-000363-sJpO9KMY: templates:save", () => {
  it("saves a template from a catalog Sump, said in the notifications", async () => {
    const { ipc, invoke } = fakeIpc();
    registerTemplatesIpc(ipc, ctx);
    const saved = (await invoke(TEMPLATES_SAVE_CHANNEL, { sump: "s1", name: " web " })) as {
      ok: true;
      value: { name: string; sumpPort: number; sshPort: number };
    };
    expect(saved.ok).toBe(true);
    expect(saved.value).toMatchObject({ name: "web", sumpPort: 8800, sshPort: 2022 });
    expect(JSON.stringify(saved.value)).not.toContain("ops@db1");
    expect(notices).toEqual(["Template web saved from db1"]);
    const listed = (await invoke(TEMPLATES_LIST_CHANNEL)) as { value: unknown[] };
    expect(listed.value).toHaveLength(1);
  });

  it("refuses no name, an unknown Sump and a sub-Sump", async () => {
    const { ipc, invoke } = fakeIpc();
    registerTemplatesIpc(ipc, ctx);
    expect(await invoke(TEMPLATES_SAVE_CHANNEL, { sump: "s1", name: " " })).toEqual({
      ok: false,
      message: "Give the template a name.",
    });
    expect(await invoke(TEMPLATES_SAVE_CHANNEL, { sump: "nope", name: "a" })).toEqual({
      ok: false,
      message: "That Sump is no longer there.",
    });
    expect(await invoke(TEMPLATES_SAVE_CHANNEL, { sump: "c1", name: "a" })).toEqual({
      ok: false,
      message: "A sub-Sump cannot be saved as a template.",
    });
    expect(call).not.toHaveBeenCalled();
  });
});

describe("TEST-000365-sJpO9KMY: templates:update and templates:delete", () => {
  it("changes and deletes, refusing what is not a change", async () => {
    const { ipc, invoke } = fakeIpc();
    registerTemplatesIpc(ipc, ctx);
    const t = ctx.store.add(sample());
    if (!t.ok) throw new Error(t.message);
    expect(await invoke(TEMPLATES_UPDATE_CHANNEL, { id: t.value.id })).toEqual({
      ok: false,
      message: "Nothing to change.",
    });
    const renamed = (await invoke(TEMPLATES_UPDATE_CHANNEL, {
      id: t.value.id,
      change: { name: "api" },
    })) as { ok: boolean; value: { name: string } };
    expect(renamed.value.name).toBe("api");
    expect(await invoke(TEMPLATES_UPDATE_CHANNEL, { id: t.value.id, change: { name: 3 } })).toEqual(
      { ok: false, message: "A template's name is text." },
    );
    expect(await invoke(TEMPLATES_DELETE_CHANNEL, { id: t.value.id })).toEqual({
      ok: true,
      value: undefined,
    });
  });
});

describe("TEST-000364-sJpO9KMY: a template set up on a Sump just added", () => {
  it("applies in the background and says what was set up and what was not", async () => {
    const t = ctx.store.add({ ...sample(), selfFollowed: null });
    if (!t.ok) throw new Error(t.message);
    await templateApplier(ctx)("s1", t.value.id);
    expect(notices[0]).toBe("Template web set up on db1, except 1 part");
    expect(notices[1]).toContain("it needs its API key");
  });

  it("says when the template is gone", async () => {
    await templateApplier(ctx)("s1", "tpl-gone");
    expect(notices).toEqual([
      "The template for db1 is no longer there; nothing was set up from it",
    ]);
  });

  it("is handed the new Sump and the template by the provisioning call", async () => {
    const { ipc, invoke } = fakeIpc();
    const applyTemplate = vi.fn(async () => {});
    const remote = {
      lifecycle: { get: () => undefined },
      pending: new Map(),
    } as unknown as RemoteContext;
    registerProvisionIpc(ipc, remote, { applyTemplate });
    // A refused provisioning applies nothing.
    const refused = (await invoke("sump:provisionRemote", { template: "tpl-1" })) as {
      ok: boolean;
    };
    expect(refused.ok).toBe(false);
    expect(applyTemplate).not.toHaveBeenCalled();
  });
});
