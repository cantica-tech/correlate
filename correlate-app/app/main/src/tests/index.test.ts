import { generateKeyPairSync } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Catalog } from "../catalog/catalog.js";
import { configuredSumps, openVault, startForwards, vaultSafeStorage } from "../index.js";
import type { Forwards, ForwardTarget } from "../sump/forward.js";
import { Vault } from "../vault/vault.js";

// REQ-000008-sJpO9KMY Requirement 5: the app opens its vault in user data.

const touched: string[] = [];
const noSafeStorage = {
  isEncryptionAvailable: () => {
    touched.push("isEncryptionAvailable");
    return false;
  },
  encryptString: () => Buffer.alloc(0),
  decryptString: () => "",
};
let userData: string;

afterEach(() => {
  rmSync(userData, { recursive: true, force: true });
  touched.length = 0;
});

describe("br-VAULT-000001-sJpO9KMY: the app's vault", () => {
  it("opens in user data without touching safe storage or the disk", () => {
    userData = mkdtempSync(path.join(tmpdir(), "user-data-"));
    const vault = openVault(userData, noSafeStorage);
    expect(vault?.dir).toBe(path.join(userData, "vault"));
    expect(vault?.state).toBe("none");
    expect(touched).toEqual([]);
    expect(existsSync(path.join(userData, "vault"))).toBe(false);
  });

  it("reports a corrupt vault and leaves the app without one", () => {
    userData = mkdtempSync(path.join(tmpdir(), "user-data-"));
    mkdirSync(path.join(userData, "vault"));
    writeFileSync(path.join(userData, "vault", "vault.json"), "garbage");
    const warnings: string[] = [];
    const vault = openVault(userData, noSafeStorage, {
      info: () => {},
      warn: (m) => warnings.push(m),
    });
    expect(vault).toBeUndefined();
    expect(warnings[0]).toContain("unreadable");
  });

  it("BUG-000108-sJpO9KMY: with CORRELATE_SAFE_STORAGE=off, a passphrase vault that never asks the keychain", () => {
    expect(vaultSafeStorage(noSafeStorage, { CORRELATE_SAFE_STORAGE: "off" })).toBeUndefined();
    expect(vaultSafeStorage(noSafeStorage, {})).toBe(noSafeStorage);
    expect(vaultSafeStorage(noSafeStorage, { CORRELATE_SAFE_STORAGE: "on" })).toBe(noSafeStorage);
    userData = mkdtempSync(path.join(tmpdir(), "user-data-"));
    const vault = openVault(
      userData,
      vaultSafeStorage(noSafeStorage, { CORRELATE_SAFE_STORAGE: "off" }),
    );
    expect(vault?.needsPassphrase()).toBe(true);
    expect(touched).toEqual([]);
  });
});

describe("TEST-000079-sJpO9KMY: forwards for every live remote Sump", () => {
  it("TEST-000079-sJpO9KMY: starts one for each live remote Sump in the catalog, skipping one without its key", () => {
    userData = mkdtempSync(path.join(tmpdir(), "user-data-"));
    const catalog = Catalog.open(path.join(userData, "catalog.db"));
    try {
      const vault = new Vault(path.join(userData, "vault"), undefined, {
        scrypt: { N: 2 ** 10, r: 8, p: 1 },
        logger: { info: () => {}, warn: () => {} },
      });
      vault.create("a passphrase", "a passphrase");
      const pem = () =>
        generateKeyPairSync("ed25519").privateKey.export({
          type: "pkcs8",
          format: "pem",
        }) as string;
      vault.put("identity", pem());
      vault.put("key-b", pem());
      catalog.recordConnect({ kind: "local", sumpPort: 8765 });
      const a = catalog.recordConnect({ kind: "remote", sumpPort: 8765, sshTarget: "ops@a" });
      const b = catalog.recordConnect({
        kind: "remote",
        sumpPort: 9000,
        sshTarget: "b",
        sshPort: 2222,
        sshKeyId: "key-b",
      });
      const noKey = catalog.recordConnect({
        kind: "remote",
        sumpPort: 8765,
        sshTarget: "ops@c",
        sshKeyId: "missing",
      });
      const retired = catalog.recordConnect({ kind: "remote", sumpPort: 8765, sshTarget: "d" });
      catalog.retire(retired.id);
      const ensured: ForwardTarget[] = [];
      const forwards = {
        ensure: (t: ForwardTarget) => void ensured.push(t),
      } as unknown as Forwards;
      const warnings: string[] = [];
      const started = startForwards(forwards, catalog, vault, { warn: (m) => warnings.push(m) });
      expect(started.sort()).toEqual([a.id, b.id].sort());
      expect(ensured.map((t) => [t.id, t.sumpPort, t.ssh.host, t.ssh.port]).sort()).toEqual(
        [
          [a.id, 8765, "a", 22],
          [b.id, 9000, "b", 2222],
        ].sort(),
      );
      expect(ensured.find((t) => t.id === a.id)?.ssh.username).toBe("ops");
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toContain(noKey.id);
      // No vault (or no catalog): nothing starts, and nothing throws.
      expect(startForwards(forwards, catalog, undefined, { warn: () => {} })).toEqual([]);
      expect(startForwards(forwards, undefined, vault)).toEqual([]);
    } finally {
      catalog.close();
    }
  });
});

describe("TEST-000323-sJpO9KMY: a sub-Sump has no forward, and is reached only through its parent", () => {
  it("TEST-000323-sJpO9KMY: starts no forward for a sub-Sump, and the resolver never gives one", () => {
    userData = mkdtempSync(path.join(tmpdir(), "user-data-"));
    const catalog = Catalog.open(path.join(userData, "catalog.db"));
    try {
      const vault = new Vault(path.join(userData, "vault"), undefined, {
        scrypt: { N: 2 ** 10, r: 8, p: 1 },
        logger: { info: () => {}, warn: () => {} },
      });
      vault.create("a passphrase", "a passphrase");
      vault.put(
        "identity",
        generateKeyPairSync("ed25519").privateKey.export({
          type: "pkcs8",
          format: "pem",
        }) as string,
      );
      const parent = catalog.recordConnect({ kind: "remote", sumpPort: 8765, sshTarget: "ops@gw" });
      const child = catalog.recordChild({
        parentId: parent.id,
        childId: "ch-5e1a9c03b7d2",
        host: "web1",
        sumpPort: 8775,
      });
      const ensured: ForwardTarget[] = [];
      const forwards = {
        ensure: (t: ForwardTarget) => void ensured.push(t),
        urlOf: () => "http://127.0.0.1:1",
      } as unknown as Forwards;
      expect(startForwards(forwards, catalog, vault)).toEqual([parent.id]);
      expect(ensured.map((t) => t.id)).toEqual([parent.id]);
      const resolve = configuredSumps({}, undefined, catalog, forwards);
      expect(resolve(parent.id)?.baseUrl).toBe("http://127.0.0.1:1");
      expect(resolve(child.id)).toBeUndefined();
    } finally {
      catalog.close();
    }
  });
});
