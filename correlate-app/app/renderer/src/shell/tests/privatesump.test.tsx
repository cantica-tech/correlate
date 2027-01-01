// @vitest-environment jsdom
/**
 * Private Log Sumps in the Add Log Sump dialog (REQ-000121-sJpO9KMY): Private
 * fills the ports with the next free ones on the host, editable, and sends
 * them (TEST-000376-sJpO9KMY); the access key is shown once, with Copy, until
 * Done (TEST-000377-sJpO9KMY); joining one sends the port and the
 * access key, no image (TEST-000378-sJpO9KMY).
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ShellBridge } from "../bridge.js";
import { OWN_KEY_USE } from "../LetIn.js";
import {
  ACCESS_KEY_USE,
  EMPTY_FORM,
  KEY_SHOWN_ONCE,
  NewSumpDialog,
  provisionFor,
} from "../NewSumpDialog.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
  this.setAttribute("open", "");
};
HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
  this.removeAttribute("open");
};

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

const $ = <T extends Element = HTMLElement>(selector: string) =>
  document.querySelector(selector) as T | null;

/** Set an input's value as a user would. */
function type(input: HTMLInputElement | null, value: string) {
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  set?.call(input, value);
  input?.dispatchEvent(new Event("input", { bubbles: true }));
}

/** The dialog over a fake bridge, a host typed in. */
async function opened() {
  const provisionRemote = vi.fn(async () => ({
    ok: true as const,
    id: "s9",
    switched: true,
    accessKey: "k3y-shown-once",
  }));
  const freePorts = vi.fn(async () => ({ ok: true as const, sumpPort: 8767, fluentPort: 5142 }));
  const join = vi.fn(async () => ({ ok: true as const, id: "s7", already: false }));
  const add = vi.fn(async () => {});
  const request = vi.fn(async () => ({
    ok: true,
    value: {
      containers: [{ id: "1", name: "web", image: "nginx" }],
      services: null,
      followed: { containers: [], services: [] },
    },
  }));
  const onAdded = vi.fn();
  const onClose = vi.fn();
  const writeText = vi.fn(async () => {});
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
  const bridge = {
    sump: {
      request,
      provisionRemote,
      freePorts,
      join,
      identityKey: async () => ({ ok: true, publicKey: "k" }),
    },
    status: { add },
  } as unknown as ShellBridge;
  await act(async () =>
    root.render(<NewSumpDialog bridge={bridge} open onClose={onClose} onAdded={onAdded} />),
  );
  await act(async () => type($<HTMLInputElement>("#gw-target"), "ops@box"));
  return { provisionRemote, freePorts, join, add, onAdded, onClose, writeText };
}

const where = (k: string) => $<HTMLInputElement>(`input[name="gw-where"][value="${k}"]`);
const go = () => act(async () => $<HTMLButtonElement>("#gw-btn-connect")?.click());

describe("TEST-000376-sJpO9KMY: Add Log Sump… makes a private Sump on free ports", () => {
  it("offers shared by default; a private one gets the next free ports, which may be changed", async () => {
    const { freePorts, provisionRemote } = await opened();
    expect(where("remote")?.checked).toBe(true);
    await act(async () => $("#gw-private")?.click());
    await go();
    expect($<HTMLInputElement>("#gw-sump-port")?.value).toBe("");
    await act(async () => $("#gw-btn-test")?.click());
    expect(freePorts).toHaveBeenCalledWith({ sshTarget: "ops@box", sshPort: 22 });
    expect($<HTMLInputElement>("#gw-sump-port")?.value).toBe("8767");
    expect($<HTMLInputElement>("#gw-fluent-port")?.value).toBe("5142");
    await act(async () => type($<HTMLInputElement>("#gw-sump-port"), "8800"));
    await go();
    expect(freePorts).toHaveBeenCalledOnce();
    expect(provisionRemote).toHaveBeenCalledWith(
      expect.objectContaining({ private: true, sumpPort: 8800, fluentPort: 5142 }),
    );
  });

  it("finds the ports itself when they were left empty", async () => {
    const { provisionRemote } = await opened();
    await act(async () => $("#gw-private")?.click());
    await go();
    await go();
    expect(provisionRemote).toHaveBeenCalledWith(
      expect.objectContaining({ private: true, sumpPort: 8767, fluentPort: 5142 }),
    );
  });

  it("forgets a private Sump's ports when another choice is made", async () => {
    const { provisionRemote } = await opened();
    await act(async () => where("join")?.click());
    await act(async () => type($<HTMLInputElement>("#gw-sump-port"), "8766"));
    await act(async () => where("remote")?.click());
    await go();
    await go();
    expect(provisionRemote).toHaveBeenCalledOnce();
    expect(provisionRemote).not.toHaveBeenCalledWith(
      expect.objectContaining({ sumpPort: expect.anything() }),
    );
  });

  it("checks the ports before sending anything", () => {
    const form = { ...EMPTY_FORM, target: "ops@box", private: true };
    expect(provisionFor({ ...form, sumpPort: null, fluentPort: 5141 })).toBe(
      "The Sump port is a whole number from 1 to 65535.",
    );
    expect(provisionFor({ ...form, sumpPort: 8766, fluentPort: 8766 })).toBe(
      "The Sump port and the log input port must differ.",
    );
    expect(provisionFor({ ...EMPTY_FORM, target: "ops@box" })).not.toHaveProperty("private");
  });
});

describe("TEST-000377-sJpO9KMY: the access key is shown once, with Copy, until Done", () => {
  it("shows the key after the install, and goes on only on Done", async () => {
    const { onAdded, onClose, writeText } = await opened();
    await act(async () => $("#gw-private")?.click());
    await go();
    await go();
    expect($("#gw-key-shown")?.getAttribute("role")).toBe("alert");
    expect($("#gw-key-shown")?.textContent).toContain(KEY_SHOWN_ONCE);
    expect($<HTMLInputElement>("#gw-access-key")?.value).toBe("k3y-shown-once");
    expect($("#gw-form")).toBeNull();
    expect(onAdded).toHaveBeenCalledWith("s9");
    expect(onClose).not.toHaveBeenCalled();
    await act(async () => $<HTMLButtonElement>("#gw-btn-copy-key")?.click());
    expect(writeText).toHaveBeenCalledWith("k3y-shown-once");
    expect($("#gw-btn-copy-key")?.textContent).toBe("Copied to clipboard");
    expect($("#gw-key-shown")?.textContent).toContain(ACCESS_KEY_USE);
    await act(async () => $<HTMLButtonElement>("#gw-btn-key-done")?.click());
    expect($("#gw-key-shown")).toBeNull();
    expect($("#docker-targets")?.textContent).toContain("web");
  });
});

describe("TEST-000439-sJpO9KMY: the app's own key says what it is, and is copied", () => {
  it("explains the key under it, and says it is copied", async () => {
    const { writeText } = await opened();
    await go();
    expect($("#gw-command")?.textContent).toBe("k");
    expect($("#gw-own-key-use")?.textContent).toBe(OWN_KEY_USE);
    await act(async () => $<HTMLButtonElement>("#gw-btn-copy-own-key")?.click());
    expect(writeText).toHaveBeenCalledWith("k");
    expect($("#gw-btn-copy-own-key")?.textContent).toBe("Copied to clipboard");
  });
});

describe("TEST-000378-sJpO9KMY: Add Log Sump… joins a private Sump with its access key", () => {
  it("asks for the port and the key, and joins with them, no image", async () => {
    const { join, add, onAdded } = await opened();
    await act(async () => where("join")?.click());
    await go();
    expect($("#gw-btn-connect")?.textContent).toBe("Join the Sump on box");
    await go();
    expect($("#gw-error")?.textContent).toBe("The Sump port is a whole number from 1 to 65535.");
    await act(async () => $("#gw-btn-back")?.click());
    await act(async () => type($<HTMLInputElement>("#gw-sump-port"), "8766"));
    await go();
    await go();
    expect($("#gw-error")?.textContent).toBe("Paste the Sump's access key.");
    await act(async () => $("#gw-btn-back")?.click());
    expect($<HTMLInputElement>("#gw-join-key")?.type).toBe("password");
    await act(async () => type($<HTMLInputElement>("#gw-join-key"), "  the-key "));
    await go();
    await go();
    expect(join).toHaveBeenCalledWith({
      sshTarget: "ops@box",
      sshPort: 22,
      sumpPort: 8766,
      name: "box",
      switchTo: true,
      accessKey: "the-key",
    });
    expect(add).toHaveBeenCalledWith(
      "You joined the private Sump on box; it is in your project, and this window is on it",
    );
    expect(onAdded).toHaveBeenCalledWith("s7");
  });
});
