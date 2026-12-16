// @vitest-environment jsdom
/**
 * Create Sub-Sump on This Host… (FR-000324-sJpO9KMY; br-FED-000001 and
 * br-FED-000004-sJpO9KMY as narrowed): a promoted stream says "via <host>
 * (sub-Sump)", only SSH streams without a sub-Sump are offered, the consent
 * dialog names what will happen, Cancel sends nothing, and Create sends the
 * stream only (the main process adds the public key).
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChildInfo, SecondaryInfo, ShellBridge } from "../../shell/bridge.js";
import { secondaryLabel, streamRows, streamWhere } from "../active.js";
import type { Stream } from "../api.js";
import { consentSteps, PromoteDialog, promotable, promoteText } from "../PromoteDialog.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
  this.setAttribute("open", "");
};
HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
  this.removeAttribute("open");
};

const secondary: SecondaryInfo = { host: "lab", id: "ch-5e1a9c03b7d2", state: "active" };
const self: Stream = { id: "self", kind: "self", label: "This Sump's host", following: 2 };
const lab: Stream = { id: "ssh:ops@lab:22", kind: "ssh", label: "ops@lab", following: 1 };
const promoted: Stream = { ...lab, secondary };
const child: ChildInfo = {
  id: "ch-5e1a9c03b7d2",
  stream: "ssh:ops@lab:22",
  host: "lab",
  ssh_user: "ops",
  ssh_port: 22,
  sump_port: 8775,
  state: "active",
  error: null,
  version: "0.9.0",
};

describe("TEST-000324-sJpO9KMY: a promoted stream shows its sub-Sump", () => {
  it("TEST-000324-sJpO9KMY: says it is collected via <host> (sub-Sump)", () => {
    expect(streamWhere(promoted)).toBe("ops@lab:22 via lab (sub-Sump)");
    expect(streamWhere(lab)).toBe("ops@lab:22");
    expect(secondaryLabel(promoted)).toBe("lab (sub-Sump)");
    expect(streamRows(promoted)).toContainEqual(["Collecting", "by lab (sub-Sump)"]);
    expect(streamRows(lab)).toContainEqual(["Collecting", "yes"]);
  });
});

describe("TEST-000324-sJpO9KMY: the consent dialog's words", () => {
  it("TEST-000324-sJpO9KMY: offers SSH streams without a sub-Sump", () => {
    expect(promotable([self, lab, { ...promoted, id: "ssh:ops@other:22" }])).toEqual([lab]);
  });

  it("TEST-000324-sJpO9KMY: names the parent, host and user, version, folder, ports, Docker socket and owner", () => {
    const steps = consentSteps("deploy@gateway", lab, "0.9.0").join("\n");
    expect(steps).toContain("deploy@gateway installs a sub-Sump on lab, over SSH as ops");
    expect(steps).toContain("version 0.9.0");
    expect(steps).toContain("~/.correlate-sump-child-…");
    expect(steps).toContain("127.0.0.1 (loopback) only");
    expect(steps).toContain("mounts lab's Docker socket");
    expect(steps).toContain("You will own it");
  });

  it("TEST-000324-sJpO9KMY: says the creation, and whether it shows under its parent", () => {
    expect(
      promoteText({ ok: true, child, catalog: { ok: true, id: "c-1", name: "lab (sub-Sump)" } }),
    ).toBe(
      "Created lab (sub-Sump): it collects ssh:ops@lab:22 from now on, and shows under its parent",
    );
    expect(promoteText({ ok: true, child, catalog: { ok: false, message: "no catalog" } })).toBe(
      "Created lab (sub-Sump): it collects ssh:ops@lab:22 from now on; it is not shown under its parent (no catalog)",
    );
    expect(promoteText({ ok: false, message: "a sub-Sump cannot create a sub-Sump" })).toBe(
      "No sub-Sump was created: a sub-Sump cannot create a sub-Sump",
    );
  });
});

describe("TEST-000324-sJpO9KMY: the consent dialog", () => {
  let host: HTMLDivElement;
  let root: Root;
  beforeEach(() => {
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  function bridge() {
    const request = vi.fn(async (m: { method: string; path: string }) =>
      m.path === "/streams"
        ? { ok: true as const, value: { streams: [self, lab, promoted] } }
        : m.path === "/federation/info"
          ? { ok: true as const, value: { version: "0.9.0", now: 0, parent: null } }
          : { ok: false as const, error: { kind: "network" as const, message: "no" } },
    );
    const promote = vi.fn(async () => ({
      ok: true as const,
      child,
      catalog: { ok: true as const, id: "c-1", name: "lab (sub-Sump)" },
    }));
    const b = {
      sump: {
        request,
        active: async () => ({ id: "gw", name: "deploy@gateway", kind: "remote" }),
      },
      stream: { active: async () => lab.id, setActive: vi.fn(), promote },
      status: { add: vi.fn(async () => {}) },
    } as unknown as ShellBridge;
    return { b, request, promote };
  }

  async function mount(b: ShellBridge, onClose = vi.fn()) {
    await act(async () => root.render(<PromoteDialog bridge={b} open onClose={onClose} />));
    await act(async () => {
      for (let i = 0; i < 5; i++) await Promise.resolve();
    });
    return onClose;
  }

  it("TEST-000324-sJpO9KMY: is labelled, lists what will happen, Cancel focused first", async () => {
    const { b } = bridge();
    await mount(b);
    const dialog = document.querySelector("#dlg-promote");
    expect(dialog?.getAttribute("aria-labelledby")).toBeTruthy();
    expect(dialog?.querySelector("h2")?.textContent).toBe("Create Sub-Sump on This Host");
    const consent = document.querySelector("#promote-consent")?.textContent ?? "";
    expect(consent).toContain("deploy@gateway installs a sub-Sump on lab, over SSH as ops");
    expect(consent).toContain("version 0.9.0");
    const buttons = [...(dialog?.querySelectorAll(".dlg-actions button") ?? [])];
    expect(buttons.map((x) => x.textContent)).toEqual(["Cancel", "Create Sub-Sump"]);
    expect(document.activeElement).toBe(buttons[0]);
  });

  it("TEST-000324-sJpO9KMY: Cancel sends nothing", async () => {
    const { b, request, promote } = bridge();
    const onClose = await mount(b);
    await act(async () =>
      document.querySelector<HTMLButtonElement>("#dlg-promote-cancel")?.click(),
    );
    expect(onClose).toHaveBeenCalled();
    expect(promote).not.toHaveBeenCalled();
    expect(request.mock.calls.every(([m]) => m.method === "GET")).toBe(true);
  });

  it("TEST-000324-sJpO9KMY: Create sends only the stream; the main process adds the public key", async () => {
    const { b, request, promote } = bridge();
    const onClose = await mount(b);
    await act(async () => document.querySelector<HTMLButtonElement>("#dlg-promote-ok")?.click());
    expect(promote).toHaveBeenCalledTimes(1);
    expect(promote).toHaveBeenCalledWith(lab.id);
    expect(request.mock.calls.every(([m]) => m.method === "GET")).toBe(true);
    expect(onClose).toHaveBeenCalled();
  });
});
