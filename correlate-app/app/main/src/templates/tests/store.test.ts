/**
 * The templates file (TEST-000363-sJpO9KMY, TEST-000365-sJpO9KMY;
 * FEAT-000096-sJpO9KMY): `templates.yaml`, versioned on its own, written
 * whole; a damaged or newer file left as it was; names unique; changes
 * checked whole before they are saved.
 */
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parse } from "yaml";
import { TEMPLATES_FILE, TemplateStore } from "../store.js";
import { sample } from "./fixture.js";

let dir: string;
let file: string;
let store: TemplateStore;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "templates-"));
  file = path.join(dir, TEMPLATES_FILE);
  store = new TemplateStore(file, () => new Date("2026-12-19T10:00:00Z"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const value = <T>(r: { ok: true; value: T } | { ok: false; message: string }): T => {
  if (!r.ok) throw new Error(r.message);
  return r.value;
};

describe("TEST-000363-sJpO9KMY: templates.yaml", () => {
  it("lists nothing when there is no file, and writes none", () => {
    expect(value(store.list())).toEqual([]);
    expect(readdirSync(dir)).toEqual([]);
  });

  it("saves a template whole, with its own version, an id and its time", () => {
    const saved = value(store.add(sample()));
    expect(saved.id).toMatch(/^tpl-[0-9a-f]{12}$/);
    expect(saved.createdAt).toBe("2026-12-19T10:00:00.000Z");
    const doc = parse(readFileSync(file, "utf8"));
    expect(doc.version).toBe(1);
    expect(doc.templates).toEqual([saved]);
    expect(readdirSync(dir)).toEqual([TEMPLATES_FILE]);
    expect(value(store.list())).toEqual([saved]);
  });

  it("still reads a template saved with Private on its streams (REQ-000120-sJpO9KMY)", () => {
    const saved = value(store.add(sample()));
    const old = { ...saved, streams: saved.streams.map((s) => ({ ...s, private: true })) };
    writeFileSync(file, `${JSON.stringify({ version: 1, templates: [old] })}\n`);
    expect(value(store.list()).map((t) => t.name)).toEqual([saved.name]);
  });

  it("lists by name", () => {
    value(store.add(sample("web")));
    value(store.add(sample("api")));
    expect(value(store.list()).map((t) => t.name)).toEqual(["api", "web"]);
  });

  it("refuses a name already used, case ignored, and a template holding a key", () => {
    value(store.add(sample("Web")));
    expect(store.add(sample("web"))).toEqual({
      ok: false,
      message: "There is already a template named web.",
    });
    const keyed = sample("keyed");
    (keyed.streams[1] as unknown as Record<string, unknown>).apiKey = "secret";
    expect(store.add(keyed)).toEqual({ ok: false, message: "a template never holds a key" });
    expect(value(store.list())).toHaveLength(1);
  });

  it("leaves a damaged file as it was, says why, and saves nothing over it", () => {
    writeFileSync(file, "version: 1\ntemplates: [{name: 3}]\n");
    const list = store.list();
    expect(list.ok).toBe(false);
    expect(!list.ok && list.message).toContain("is damaged");
    expect(store.add(sample()).ok).toBe(false);
    expect(readFileSync(file, "utf8")).toBe("version: 1\ntemplates: [{name: 3}]\n");
  });

  it("leaves a newer file as it was", () => {
    writeFileSync(file, "version: 2\ntemplates: []\n");
    const list = store.list();
    expect(!list.ok && list.message).toContain("newer correlate-app");
    expect(store.add(sample()).ok).toBe(false);
    expect(readFileSync(file, "utf8")).toBe("version: 2\ntemplates: []\n");
  });
});

describe("TEST-000365-sJpO9KMY: changing and deleting templates", () => {
  it("renames, changes the image and ports, and removes a stream and an event", () => {
    const t = value(store.add(sample()));
    const changed = value(
      store.update(t.id, {
        name: "web 2",
        image: { kind: "registry", ref: "ghcr.io/x/sump:1" },
        sumpPort: 9000,
        sshPort: 2200,
        streams: t.streams.slice(0, 1),
        events: [],
      }),
    );
    expect(changed).toMatchObject({
      id: t.id,
      createdAt: t.createdAt,
      name: "web 2",
      image: { kind: "registry", ref: "ghcr.io/x/sump:1" },
      sumpPort: 9000,
      sshPort: 2200,
      events: [],
    });
    expect(changed.streams).toHaveLength(1);
    expect(store.get(t.id)).toEqual(changed);
  });

  it("refuses a name already used or a port out of range, saving nothing", () => {
    value(store.add(sample("api")));
    const t = value(store.add(sample("web")));
    const before = readFileSync(file, "utf8");
    expect(store.update(t.id, { name: "API" })).toEqual({
      ok: false,
      message: "There is already a template named API.",
    });
    expect(store.update(t.id, { sumpPort: 70000 })).toEqual({
      ok: false,
      message: "the Sump port must be 1-65535",
    });
    expect(store.update(t.id, { image: { kind: "registry", ref: "" } }).ok).toBe(false);
    expect(readFileSync(file, "utf8")).toBe(before);
  });

  it("keeps its id and creation time whatever is sent", () => {
    const t = value(store.add(sample()));
    const sent = { id: "tpl-other", createdAt: "x", name: "renamed" } as never;
    const changed = value(store.update(t.id, sent));
    expect(changed.id).toBe(t.id);
    expect(changed.createdAt).toBe(t.createdAt);
  });

  it("deletes a template, and says when one is no longer there", () => {
    const t = value(store.add(sample()));
    expect(store.remove(t.id)).toEqual({ ok: true, value: undefined });
    expect(value(store.list())).toEqual([]);
    expect(store.remove(t.id)).toEqual({ ok: false, message: "That template is no longer there." });
    expect(store.update(t.id, { name: "x" }).ok).toBe(false);
  });
});
