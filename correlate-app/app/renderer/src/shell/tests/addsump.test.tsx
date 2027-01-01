// @vitest-environment jsdom
/**
 * Add Log Sump… in three steps (REQ-000148-sJpO9KMY): TEST-000454
 * (FR-000450: the steps; nothing installed before the button that names the
 * host, and the Sump's own containers listed at the end), TEST-000455
 * (FR-000451: the command that lets the app in, and which part of a
 * connection failed) and TEST-000456 (FR-000452: this computer, only when
 * Docker answers).
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sumpHostChecks } from "../../streams/connect.js";
import type { ShellBridge } from "../bridge.js";
import { NewSumpDialog } from "../NewSumpDialog.js";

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
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const $ = <E extends HTMLElement = HTMLElement>(s: string) => host.querySelector<E>(s);
const click = (s: string) => act(async () => $(s)?.click());
const type = (s: string, text: string) =>
  act(async () => {
    const field = $<HTMLInputElement>(s);
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(field, text);
    field?.dispatchEvent(new Event("input", { bubbles: true }));
  });
const step = () => $("#gw-steps [aria-current=step]")?.textContent;
const next = () => $<HTMLButtonElement>("#gw-btn-connect");
const checks = () => [...host.querySelectorAll("#gw-checks li")].map((l) => l.textContent);

const KEY = "ssh-ed25519 AAAAC3Nz correlate-app";

/** The dialog over an app whose Docker answers when `docker`, and a Sump listing two containers. */
async function open({
  docker = true,
  provision = async (): Promise<unknown> => ({ ok: true, id: "s9", switched: true }),
  ports = async (): Promise<unknown> => ({ ok: true, sumpPort: 8766, fluentPort: 5141 }),
  targets = async (): Promise<unknown> => ({
    ok: true,
    value: {
      containers: [
        { id: "1", name: "web", image: "nginx" },
        { id: "2", name: "db", image: "postgres" },
      ],
      services: null,
      followed: { containers: [], services: [] },
    },
  }),
} = {}) {
  const sent: [string, string, unknown][] = [];
  const provisionRemote = vi.fn(provision);
  const provisionLocal = vi.fn(provision);
  const freePorts = vi.fn(ports);
  const join = vi.fn(async () => ({ ok: true, id: "s9", already: false }));
  const onClose = vi.fn();
  const onAdded = vi.fn();
  const bridge = {
    sump: {
      request: async (m: { method: string; path: string; body?: unknown }) => {
        if (m.method !== "GET") sent.push([m.method, m.path, m.body]);
        return m.path.endsWith("/targets") ? targets() : { ok: true, value: m.body };
      },
      plan: async () => ({ docker }),
      identityKey: async () => ({ ok: true, publicKey: KEY }),
      provisionRemote,
      provisionLocal,
      freePorts,
      join,
    },
    status: { add: vi.fn() },
  } as unknown as ShellBridge;
  await act(async () =>
    root.render(<NewSumpDialog bridge={bridge} open onClose={onClose} onAdded={onAdded} />),
  );
  return { provisionRemote, provisionLocal, freePorts, join, sent, onClose, onAdded };
}

describe("TEST-000454-sJpO9KMY: a Log Sump is added in three steps", () => {
  it("asks where, connects, installs by the button that names the host, then lists its containers", async () => {
    const h = await open();
    expect(step()).toBe("Where");
    expect(next()?.disabled).toBe(true);
    await type("#gw-target", "ops@web-1");
    await click("#gw-btn-connect");
    expect(step()).toBe("Connect");
    expect(next()?.textContent).toBe("Install on web-1");
    expect(h.provisionRemote).not.toHaveBeenCalled();
    await click("#gw-btn-connect");
    expect(h.provisionRemote).toHaveBeenCalledWith({
      sshTarget: "ops@web-1",
      sshPort: 22,
      name: "web-1",
      image: { kind: "default" },
      switchTo: true,
    });
    expect(h.onAdded).toHaveBeenCalledWith("s9");
    expect(step()).toBe("What to collect");
    expect(next()?.disabled).toBe(true);
    await click('#docker-targets input[value="web"]');
    await click("#gw-btn-connect");
    expect(h.sent).toEqual([
      ["PUT", "/streams/self/followed", { containers: ["web"], services: [] }],
    ]);
    expect(h.onClose).toHaveBeenCalledOnce();
  });

  it("leaves the containers for later with Not Now, collecting nothing", async () => {
    const h = await open();
    await type("#gw-target", "ops@web-1");
    await click("#gw-btn-connect");
    await click("#gw-btn-connect");
    expect($("#gw-btn-cancel")?.textContent).toBe("Not Now");
    await click("#gw-btn-cancel");
    expect(h.sent).toEqual([]);
    expect(h.onClose).toHaveBeenCalledOnce();
  });

  it("says why the containers are not listed, and lists them again", async () => {
    let up = false;
    await open({
      targets: async () =>
        up
          ? {
              ok: true,
              value: { containers: [], services: null, followed: { containers: [], services: [] } },
            }
          : { ok: false, error: { kind: "network", message: "the Sump did not answer" } },
    });
    await type("#gw-target", "ops@web-1");
    await click("#gw-btn-connect");
    await click("#gw-btn-connect");
    expect($("#gw-error")?.textContent).toBe("the Sump did not answer");
    up = true;
    await click("#gw-btn-list");
    expect($("#docker-targets")?.textContent).toBe("Nothing is running there.");
  });
});

describe("TEST-000455-sJpO9KMY: the connection is tested, and what failed is said", () => {
  it("gives the command that lets the app in, and tests without installing", async () => {
    const h = await open();
    await type("#gw-target", "ops@web-1");
    await click("#gw-btn-connect");
    expect($("#gw-command")?.textContent).toContain(`'${KEY}' >> ~/.ssh/authorized_keys`);
    await click("#gw-btn-test");
    expect(h.freePorts).toHaveBeenCalledWith({ sshTarget: "ops@web-1", sshPort: 22 });
    expect(checks()).toEqual(["✔ web-1 answers", "✔ Signed in as ops", "✔ Docker answers"]);
    expect(h.provisionRemote).not.toHaveBeenCalled();
  });

  it("says which part failed, in a test or an install, and forgets it with another host", async () => {
    await open({
      provision: async () => ({
        ok: false,
        step: "connect over SSH",
        message: "All configured authentication methods failed",
      }),
    });
    await type("#gw-target", "ops@web-1");
    await click("#gw-btn-connect");
    await click("#gw-btn-connect");
    expect(checks()).toEqual([
      "✔ web-1 answers",
      "✖ ops did not let this key in. Run the command above as ops.",
    ]);
    await click("#gw-btn-back");
    await type("#gw-target", "ops@web-2");
    await click("#gw-btn-connect");
    expect(checks()).toEqual([]);
    expect($("#gw-error")?.hidden).toBe(true);
  });

  it("tells an unreachable host, and a Docker that does not answer", () => {
    const text = (step: string, message: string) =>
      sumpHostChecks("ops@web-1", { step, message }).map((c) => `${c.ok} ${c.text}`);
    expect(text("connect over SSH", "connect ECONNREFUSED")).toEqual([
      "false web-1 could not be reached. Check its address, its port and its network.",
    ]);
    expect(text("find free ports", "permission denied")).toEqual([
      "true web-1 answers",
      "true Signed in as ops",
      "false Docker did not answer. ops must be able to run docker there.",
    ]);
    expect(text("find free ports", "no free port from 8766 to 8965")).toHaveLength(2);
    expect(text("start the Sump", "no Compose")).toEqual([]);
  });
});

describe("TEST-000456-sJpO9KMY: on this computer, only when Docker answers", () => {
  const here = () => $<HTMLInputElement>('input[name="gw-where"][value="local"]');

  it("is offered with the reason when it cannot be", async () => {
    await open({ docker: false });
    expect(here()?.disabled).toBe(true);
    expect(here()?.closest("label")?.textContent).toContain("Docker does not answer here");
  });

  it("installs here with no host to give, or joins the Sump that runs here", async () => {
    const h = await open({
      provision: async () => ({
        ok: false,
        step: "use this machine",
        message: "A Log Sump runs here",
        joinLocal: { sumpPort: 8765 },
      }),
    });
    await act(async () => here()?.click());
    expect($("#gw-target")).toBeNull();
    expect(next()?.textContent).toBe("Install on this computer");
    await click("#gw-btn-connect");
    expect(h.provisionLocal).toHaveBeenCalledWith({ switchTo: true });
    expect(h.provisionRemote).not.toHaveBeenCalled();
    await click("#gw-btn-join");
    expect(h.join).toHaveBeenCalledWith({ local: true, sumpPort: 8765, switchTo: true });
    expect(step()).toBe("What to collect");
  });
});
