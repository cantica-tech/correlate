import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { Auditor } from "../../catalog/audit.js";
import { Catalog } from "../../catalog/catalog.js";
import { Lifecycle } from "../../catalog/lifecycle.js";
import { SessionTokens } from "../../sump/tokens.js";
import {
  AUDIT_CHANNEL,
  CHOOSE_FILE_CHANNEL,
  FREE_PORTS_CHANNEL,
  IDENTITY_KEY_CHANNEL,
  JOIN_CHANNEL,
  LIST_CHANNEL,
  PLAN_CHANNEL,
  PROVISION_LOCAL_CHANNEL,
  PROVISION_REMOTE_CHANNEL,
  RENAME_CHANNEL,
  REPLACE_KEY_CHANNEL,
  registerProvisionIpc,
  SWITCH_CHANNEL,
  UNINSTALL_CHANNEL,
} from "../ipc.js";
import type { RemoteContext } from "../remote.js";

// REQ-000014-sJpO9KMY Requirement 6: the provisioning calls for the screens.

function setup(dockerUp: boolean, extra: Partial<RemoteContext> = {}) {
  const handlers = new Map<string, (event: unknown, message: unknown) => unknown>();
  const ctx: RemoteContext = {
    run: async () => ({
      code: dockerUp ? 0 : 1,
      stdout: dockerUp ? "29\n" : "",
      stderr: "",
      timedOut: false,
    }),
    lifecycle: new Lifecycle(undefined, undefined, { info: () => {} }),
    tokens: new SessionTokens(),
    vault: undefined,
    env: {},
    appVersion: "0.1.0",
    pending: new Map(),
    logger: { info: () => {}, warn: () => {} },
    ...extra,
  };
  registerProvisionIpc(
    { handle: (channel, handler) => void handlers.set(channel, handler as never) },
    ctx,
  );
  const call = (channel: string, message?: unknown) =>
    (handlers.get(channel) as (e: unknown, m: unknown) => unknown)({ sender: { id: 1 } }, message);
  return { handlers, call };
}

describe("REQ-000015-sJpO9KMY: managing Sumps over the bridge", () => {
  it("answers each manage call with a result, never an exception", async () => {
    const { call } = setup(true);
    expect(await call(LIST_CHANNEL)).toEqual([]);
    expect(await call(RENAME_CHANNEL, { id: "x", name: "y" })).toMatchObject({ ok: false });
    expect(await call(REPLACE_KEY_CHANNEL, { id: "x" })).toMatchObject({
      ok: false,
      step: "check",
    });
    expect(await call(SWITCH_CHANNEL, { id: "x" })).toMatchObject({ ok: false });
    expect(await call(UNINSTALL_CHANNEL, { id: "x" })).toMatchObject({ ok: false, step: "check" });
    expect(await call(AUDIT_CHANNEL)).toMatchObject({ ok: false, step: "check" });
  });
});

describe("TEST-000086-sJpO9KMY: sump:audit on the bridge", () => {
  it("TEST-000086-sJpO9KMY: runs the wired audit and returns each live Sump's result", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "ipc-audit-test-"));
    const catalog = Catalog.open(path.join(dir, "catalog.db"));
    try {
      // Remote Sumps with no forward, no SSH and no vault: the audit can say
      // nothing of them, deterministically, without the network.
      const a = catalog.recordConnect({ kind: "remote", sumpPort: 8765, sshTarget: "ops@a" });
      const b = catalog.recordConnect({ kind: "remote", sumpPort: 8765, sshTarget: "ops@b" });
      const gone = catalog.recordConnect({ kind: "remote", sumpPort: 8765, sshTarget: "ops@c" });
      catalog.retire(gone.id);
      const auditor = new Auditor({ catalog }, { timeoutMs: 1_000 });
      const { call } = setup(true, { catalog, audit: () => auditor.run() });
      const answer = (await call(AUDIT_CHANNEL)) as {
        ok: boolean;
        results: { id: string; existence: string; lastContactResult: string }[];
      };
      expect(answer.ok).toBe(true);
      expect(answer.results.map((r) => r.id).sort()).toEqual([a.id, b.id].sort());
      for (const result of answer.results) {
        expect(result).toMatchObject({ existence: "unknown", lastContactResult: "failed" });
        // Each finding is written back to the catalog.
        expect(catalog.get(result.id)?.lastContactResult).toBe("failed");
      }
    } finally {
      catalog.close();
      rmSync(dir, { recursive: true, force: true });
    }
    // Nothing here waits on the network, but a Windows runner once stalled
    // past the default 5 s on the catalog's new files (BUG-000107-sJpO9KMY).
  }, 20_000);
});

describe("REQ-000014-sJpO9KMY: provisioning over the bridge", () => {
  it("answers the three channels", () => {
    expect([...setup(true).handlers.keys()].sort()).toEqual(
      [
        PLAN_CHANNEL,
        PROVISION_LOCAL_CHANNEL,
        PROVISION_REMOTE_CHANNEL,
        LIST_CHANNEL,
        RENAME_CHANNEL,
        REPLACE_KEY_CHANNEL,
        SWITCH_CHANNEL,
        UNINSTALL_CHANNEL,
        AUDIT_CHANNEL,
        IDENTITY_KEY_CHANNEL,
        CHOOSE_FILE_CHANNEL,
        JOIN_CHANNEL,
        FREE_PORTS_CHANNEL,
      ].sort(),
    );
  });

  it("FR-000368-sJpO9KMY: joins this machine's Sump only on a valid port", async () => {
    for (const sumpPort of [0, 70000, "8765", 1.5]) {
      expect(await setup(true).call(JOIN_CHANNEL, { local: true, sumpPort })).toEqual({
        ok: false,
        step: "check",
        message: "The Sump port must be from 1 to 65535.",
      });
    }
  });

  it("refuses a bad image choice as a result, and chooses only keys and images", async () => {
    expect(
      await setup(true).call(PROVISION_REMOTE_CHANNEL, {
        sshTarget: "ops@box",
        image: { kind: "registry", ref: "x; reboot" },
      }),
    ).toMatchObject({ ok: false, step: "check" });
    expect(await setup(true).call(CHOOSE_FILE_CHANNEL, "anything")).toBeNull();
  });

  it("plans", async () => {
    expect(await setup(false).call(PLAN_CHANNEL)).toEqual({
      firstRun: true,
      docker: false,
      offers: ["remote"],
      notices: [expect.stringContaining("Docker socket")],
    });
  });

  it("refuses bad remote details as a result, not an exception", async () => {
    expect(
      await setup(true).call(PROVISION_REMOTE_CHANNEL, { sshTarget: "box; reboot" }),
    ).toMatchObject({
      ok: false,
      step: "check",
    });
  });

  it("reports a missing vault as the failed step", async () => {
    expect(await setup(true).call(PROVISION_LOCAL_CHANNEL, { switchTo: true })).toMatchObject({
      ok: false,
      step: "open the key vault",
    });
    expect(await setup(true).call(PROVISION_REMOTE_CHANNEL, { sshTarget: "box" })).toMatchObject({
      ok: false,
      step: "open the key vault",
    });
  });
});
