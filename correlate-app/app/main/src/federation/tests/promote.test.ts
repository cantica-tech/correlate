import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Catalog, type SumpEntry } from "../../catalog/catalog.js";
import { Lifecycle } from "../../catalog/lifecycle.js";
import type { Sump } from "../../sump/client.js";
import { SumpHttpError } from "../../sump/errors.js";
import { type Child, childName, joinChild, type PromoteDeps, promoteStream } from "../promote.js";

// FR-000324-sJpO9KMY (br-FED-000001 and br-FED-000004-sJpO9KMY as narrowed
// for sub-Sumps): Create Sub-Sump on This Host… sends the stream and the
// user's public key only, and the sub-Sump joins the catalog under its
// parent with no connection of the app's own.

let dir: string;
let catalog: Catalog;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "promote-test-"));
  catalog = Catalog.open(path.join(dir, "catalog.db"));
});
afterEach(() => {
  catalog.close();
  rmSync(dir, { recursive: true, force: true });
});

const CHILD: Child = {
  id: "ch-5e1a9c03b7d2",
  stream: "ssh:ops@web1:22",
  host: "web1",
  ssh_user: "ops",
  ssh_port: 22,
  sump_port: 8775,
  folder: "~/.correlate-sump-child-5e1a9c03b7d2",
  state: "active",
  error: null,
  version: "0.9.0",
};

function deps(overrides: Partial<PromoteDeps> = {}): PromoteDeps & {
  posted: unknown[];
  joined: unknown[];
} {
  const posted: unknown[] = [];
  const joined: unknown[] = [];
  return {
    posted,
    joined,
    sump: () => ({ name: "gw", baseUrl: "http://127.0.0.1:1" }) as Sump,
    publicKey: () => "ssh-ed25519 AAAA olivier@correlate-app",
    post: async (_sump, p, body) => {
      posted.push([p, body]);
      return { child: CHILD };
    },
    join: async (parentId, child) => {
      joined.push([parentId, child.id]);
      return { ok: true, id: "c-1", name: childName(child) };
    },
    ...overrides,
  };
}

describe("TEST-000324-sJpO9KMY: Create Sub-Sump on This Host… from the app", () => {
  it("TEST-000324-sJpO9KMY: sends only the stream and this user's public key to POST /children", async () => {
    const d = deps();
    const result = await promoteStream(d, "ssh:ops@web1:22");
    expect(d.posted).toEqual([
      [
        "/children",
        { stream: "ssh:ops@web1:22", owner_key: "ssh-ed25519 AAAA olivier@correlate-app" },
      ],
    ]);
    expect(d.joined).toEqual([["gw", "ch-5e1a9c03b7d2"]]);
    expect(result).toEqual({
      ok: true,
      child: CHILD,
      catalog: { ok: true, id: "c-1", name: "web1 (sub-Sump)" },
    });
  });

  it("TEST-000324-sJpO9KMY: refuses what cannot have a sub-Sump, and says the Sump's refusal", async () => {
    expect(await promoteStream(deps(), "self")).toMatchObject({ ok: false });
    expect(await promoteStream(deps({ sump: () => undefined }), "ssh:a@b:22")).toEqual({
      ok: false,
      message: "this window has no Sump",
    });
    const locked = deps({
      publicKey: () => {
        throw new Error("the key vault is locked");
      },
    });
    expect(await promoteStream(locked, "ssh:a@b:22")).toEqual({
      ok: false,
      message: "the key vault is locked",
    });
    expect(locked.posted).toEqual([]);
    const refused = deps({
      post: async () => {
        throw new SumpHttpError("gw", "POST", "/children", 409, {
          detail: "a sub-Sump cannot create a sub-Sump",
        });
      },
    });
    expect(await promoteStream(refused, "ssh:a@b:22")).toEqual({
      ok: false,
      message: "a sub-Sump cannot create a sub-Sump",
    });
    expect(refused.joined).toEqual([]);
  });
});

describe("TEST-000324-sJpO9KMY: the sub-Sump joins the catalog under its parent, with no SSH", () => {
  it("TEST-000324-sJpO9KMY: is recorded as kind child, active, and adopted under its parent", () => {
    const parent = catalog.recordConnect({ kind: "remote", sumpPort: 8765, sshTarget: "ops@gw" });
    const lifecycle = new Lifecycle(catalog, undefined, { info: () => {} });
    const adopted: [SumpEntry, string][] = [];
    const joined = joinChild(
      { catalog, lifecycle, adopt: (entry, parentId) => adopted.push([entry, parentId]) },
      parent.id,
      CHILD,
    );
    expect(joined).toMatchObject({ ok: true, name: "web1 (sub-Sump)" });
    const entry = catalog.get((joined as { id: string }).id);
    expect(entry).toMatchObject({
      kind: "child",
      parentId: parent.id,
      childId: "ch-5e1a9c03b7d2",
      host: "web1",
      sumpPort: 8775,
    });
    // No SSH of the app's own: no target, no key, no host key pinned.
    expect(entry?.sshTarget).toBeUndefined();
    expect(entry?.sshKeyId).toBeUndefined();
    expect(entry?.hostKey).toBeUndefined();
    expect(lifecycle.get(entry?.id as string)?.state).toBe("active");
    expect(adopted.map(([e, p]) => [e.id, p])).toEqual([[entry?.id, parent.id]]);
    // Created again (another window's report): the same entry.
    expect(joinChild({ catalog, lifecycle }, parent.id, CHILD)).toEqual(joined);
  });

  it("TEST-000324-sJpO9KMY: is not added without its parent in the catalog, and says why", () => {
    const lifecycle = new Lifecycle(catalog, undefined, { info: () => {} });
    expect(joinChild({ catalog, lifecycle }, "nope", CHILD)).toEqual({
      ok: false,
      message: "no parent Sump nope in the catalog",
    });
    expect(catalog.list()).toEqual([]);
  });

  it("TEST-000324-sJpO9KMY: a child still provisioning starts as provisioning", () => {
    const parent = catalog.recordConnect({ kind: "remote", sumpPort: 8765, sshTarget: "ops@gw" });
    const lifecycle = new Lifecycle(catalog, undefined, { info: () => {} });
    const joined = joinChild({ catalog, lifecycle }, parent.id, {
      ...CHILD,
      state: "provisioning",
    });
    expect(lifecycle.get((joined as { id: string }).id)?.state).toBe("provisioning");
  });
});
