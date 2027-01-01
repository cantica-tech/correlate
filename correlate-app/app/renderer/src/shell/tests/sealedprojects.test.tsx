// @vitest-environment jsdom
/**
 * TEST-000458 to TEST-000462-sJpO9KMY: the dialogs of an encrypted project
 * file: Export Project…, its key asked for at the import, its Log Sumps
 * connected with the keys they came with, and Exported Keys….
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PanelSumpView, ShellBridge, StoreAnswer } from "../bridge.js";
import { ExportedKeysDialog } from "../projects/ExportedKeysDialog.js";
import { ExportProjectDialog } from "../projects/ExportProjectDialog.js";
import { ConnectImportedDialog, ImportKeyDialog } from "../projects/ImportedDialogs.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
  this.setAttribute("open", "");
};
HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
  this.removeAttribute("open");
};

let host: HTMLDivElement;
let root: Root;
const say = vi.fn();
const onClose = vi.fn();

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  say.mockClear();
  onClose.mockClear();
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const $ = <T extends HTMLElement = HTMLElement>(selector: string) =>
  document.querySelector<T>(selector);
const click = async (selector: string) => {
  await act(async () => $(selector)?.click());
  await act(async () => {});
};
const type = (input: HTMLInputElement | null, value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value);
    input?.dispatchEvent(new Event("input", { bubbles: true }));
  });
const withStore = (store: object) => ({ store }) as unknown as ShellBridge;
const view = { projects: [], panels: [], selected: null };

describe("TEST-000458, TEST-000459-sJpO9KMY: Export Project…", () => {
  const project = { id: "p1", name: "Payments" };
  const show = (exportSealed: unknown, onZip = vi.fn(), shown: typeof project | null = project) =>
    act(async () =>
      root.render(
        <ExportProjectDialog
          bridge={withStore({ exportSealed })}
          project={shown}
          onZip={onZip}
          onClose={onClose}
          say={say}
        />,
      ),
    );

  it("exports without metric files unless chosen, then shows the key until Done", async () => {
    const exportSealed = vi.fn(async () => ({
      ok: true,
      view,
      message: "Exported Payments.",
      sealed: { file: "Payments.correlate-project", key: "CPK1-AAAA", notes: ["a note"] },
    }));
    await show(exportSealed);
    expect($<HTMLInputElement>("#ep-metrics")?.checked).toBe(false);
    await click("#ep-export");
    expect(exportSealed).toHaveBeenCalledWith("p1", { metrics: false });
    expect($<HTMLInputElement>("#ep-key")?.value).toBe("CPK1-AAAA");
    expect($("#dlg-export-project")?.textContent).toContain("a note");
    expect(say.mock.calls.flat().join()).not.toContain("CPK1");
    // Escape does not take the key away.
    const pressed = new Event("cancel", { cancelable: true });
    $("#dlg-export-project")?.dispatchEvent(pressed);
    expect(pressed.defaultPrevented).toBe(true);
    $("#dlg-export-project")?.removeAttribute("open");
    $("#dlg-export-project")?.dispatchEvent(new Event("close"));
    expect($<HTMLDialogElement>("#dlg-export-project")?.open).toBe(true);
    expect(onClose).not.toHaveBeenCalled();
    await click("#ep-done");
    expect(onClose).toHaveBeenCalledOnce();
    await show(exportSealed, vi.fn(), null);
    await show(exportSealed);
    // Opened again, the key is gone.
    expect($("#ep-key")).toBeNull();
  });

  it("names what it cannot include, and goes on without it only when told", async () => {
    const exportSealed = vi.fn(
      async (_id: string, _options: object): Promise<StoreAnswer> =>
        ({
          ok: false,
          view,
          unreached: [{ id: "s1", label: "ops@box", reason: "no answer" }],
          missing: ["gone.recording"],
        }) as unknown as StoreAnswer,
    );
    await show(exportSealed);
    await click("#ep-metrics");
    await click("#ep-export");
    expect($("#dlg-export-project")?.textContent).toContain("ops@box: no answer");
    expect($("#dlg-export-project")?.textContent).toContain("gone.recording");
    expect(exportSealed).toHaveBeenCalledOnce();
    await click("#ep-export");
    expect(exportSealed).toHaveBeenLastCalledWith("p1", {
      metrics: true,
      goOn: true,
      without: ["s1"],
    });
  });

  it("says why it failed, and hands the archive without keys over", async () => {
    const onZip = vi.fn();
    await show(async () => ({ ok: false, view, message: "disk full" }), onZip);
    await click("#ep-export");
    expect($("#ep-error")?.textContent).toBe("disk full");
    await act(async () =>
      document.querySelectorAll<HTMLInputElement>('input[name="export-as"]')[1]?.click(),
    );
    await click("#ep-export");
    expect(onZip).toHaveBeenCalledWith("p1");
  });
});

describe("TEST-000460-sJpO9KMY: the key of an encrypted file", () => {
  it("is asked for, never sent empty, and a refusal keeps what was typed", async () => {
    const onKey = vi.fn(async () => {});
    const show = (reason?: string) =>
      act(async () =>
        root.render(
          <ImportKeyDialog
            asked={{ file: "/d/Payments.correlate-project", ...(reason ? { reason } : {}) }}
            onKey={onKey}
            onCancel={onClose}
          />,
        ),
      );
    await show();
    expect($("#dlg-import-key")?.textContent).toContain("Payments.correlate-project");
    await click("#ik-open");
    expect(onKey).not.toHaveBeenCalled();
    expect($("#ik-error")?.hidden).toBe(false);
    await type($<HTMLInputElement>("#ik-key"), "CPK1-BBBB");
    await click("#ik-open");
    expect(onKey).toHaveBeenCalledWith("CPK1-BBBB");
    await show("That key does not open this file.");
    expect($("#ik-error")?.textContent).toBe("That key does not open this file.");
    expect($<HTMLInputElement>("#ik-key")?.value).toBe("CPK1-BBBB");
  });
});

describe("TEST-000461-sJpO9KMY: connecting the imported Log Sumps", () => {
  const sump = (id: string, isPrivate: boolean) =>
    ({
      id,
      label: `ops@${id}`,
      remote: { target: `ops@${id}`, sshPort: 22, sumpPort: 8765 },
      imported: { private: isPrivate, servers: ["https://logs"] },
    }) as unknown as PanelSumpView;
  const show = (reconnectSump: unknown, sumps: PanelSumpView[], onOtherKey = vi.fn()) =>
    act(async () =>
      root.render(
        <ConnectImportedDialog
          bridge={withStore({ reconnectSump })}
          sumps={sumps}
          onClose={onClose}
          onOtherKey={onOtherKey}
          say={say}
        />,
      ),
    );

  it("connects each in turn, and tries only the failed ones again", async () => {
    let fail = true;
    const reconnect = vi.fn(async (id: string, _options: object) =>
      id === "b" && fail ? { ok: false, message: "no answer" } : { ok: true, message: `${id} in` },
    );
    await show(reconnect, [sump("a", true), sump("b", false)]);
    const [access, api] = document.querySelectorAll<HTMLInputElement>('input[type="password"]');
    await type(access ?? null, "ak");
    await type(api ?? null, "api");
    await click("#ci-connect");
    expect(reconnect.mock.calls).toEqual([
      ["a", { imported: true, accessKey: "ak", apiKeys: { "https://logs": "api" } }],
      ["b", { imported: true, apiKeys: { "https://logs": "api" } }],
    ]);
    expect($("#dlg-connect-imported")?.textContent).toContain("no answer");
    fail = false;
    await click("#ci-connect");
    expect(reconnect).toHaveBeenCalledTimes(3);
    await click("#ci-done");
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("asks a lone private Sump's access key first; another key can be used", async () => {
    const reconnect = vi.fn();
    const onOtherKey = vi.fn();
    const only = sump("a", true);
    await show(reconnect, [only], onOtherKey);
    await click("#ci-connect");
    expect(reconnect).not.toHaveBeenCalled();
    expect($("#ci-error")?.textContent).toContain("give its access key");
    await click("#ci-other");
    expect(onOtherKey).toHaveBeenCalledWith(only);
  });
});

describe("TEST-000462-sJpO9KMY: Exported Keys…", () => {
  it("lists the host's keys and revokes one, never the one in use", async () => {
    let keys = [
      { id: "k1", made: "2027-01-01", project: "Payments", own: false },
      { id: "k2", made: "2027-01-02", project: "Billing", own: true },
    ];
    const revokeKey = vi.fn(async (_sump: string, id: string) => {
      keys = keys.filter((k) => k.id !== id);
      return { ok: true };
    });
    const sump = { id: "s1", label: "ops@box" };
    const bridge = withStore({ exportedKeys: async () => ({ ok: true, keys }), revokeKey });
    await act(async () =>
      root.render(<ExportedKeysDialog bridge={bridge} sump={sump} onClose={onClose} say={say} />),
    );
    await act(async () => {});
    const revoke = () =>
      [...document.querySelectorAll<HTMLButtonElement>("#dlg-exported-keys button")].filter(
        (b) => b.textContent === "Revoke",
      );
    expect(revoke().map((b) => b.disabled)).toEqual([false, true]);
    await act(async () => revoke()[0]?.click());
    await act(async () => {});
    expect(revokeKey).toHaveBeenCalledWith("s1", "k1");
    expect(revoke()).toHaveLength(1);
    expect(say.mock.calls.flat().join()).toContain("is revoked");
  });

  it("says why the host was not read", async () => {
    const bridge = withStore({ exportedKeys: async () => ({ ok: false, message: "no answer" }) });
    await act(async () =>
      root.render(
        <ExportedKeysDialog
          bridge={bridge}
          sump={{ id: "s1", label: "b" }}
          onClose={onClose}
          say={say}
        />,
      ),
    );
    await act(async () => {});
    expect($("#ek-error")?.textContent).toBe("no answer");
  });
});
