// @vitest-environment jsdom
/**
 * Add Data Source… in three steps (REQ-000147-sJpO9KMY): TEST-000451
 * (FR-000446: the steps, and what the last one sends), TEST-000452
 * (FR-000447, FR-000448: the command, and which part of a connection failed)
 * and TEST-000453 (FR-000449: nothing is left behind unless it is added).
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ShellBridge, SumpRequester } from "../../shell/bridge.js";
import { AddSourceDialog, LOG_SUMP_USE } from "../AddSourceDialog.js";
import type { Stream } from "../api.js";
import { failedChecks, letInCommand, parseTarget } from "../connect.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
  this.setAttribute("open", "");
};
HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
  this.removeAttribute("open");
};

const KEY = "ssh-ed25519 AAAAC3Nz correlate-sump";
const DB: Stream = { id: "ssh:ops@db-1:22", kind: "ssh", label: "ops@db-1", host: "db-1" };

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
/** Type `text` in a field, as React hears it. */
const type = (s: string, text: string) =>
  act(async () => {
    const field = $<HTMLInputElement>(s);
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(field, text);
    field?.dispatchEvent(new Event("input", { bubbles: true }));
  });
const step = () => $("#as-steps [aria-current=step]")?.textContent;

/** A Sump that has `streams`; `add` answers `POST /streams`, `promote` Create Sub-Sump. */
function sump({
  streams = [] as Stream[],
  add = async (): Promise<unknown> => ({ ok: true, value: DB }),
  promote = vi.fn(
    async (): Promise<unknown> => ({
      ok: true,
      child: { host: "db-1", stream: DB.id },
      catalog: { ok: true },
    }),
  ),
} = {}) {
  const sent: [string, string, unknown][] = [];
  const request = async (m: { method: string; path: string; body?: unknown }) => {
    if (m.method !== "GET") sent.push([m.method, m.path, m.body]);
    if (m.path === "/streams" && m.method === "GET") return { ok: true, value: { streams } };
    if (m.path === "/streams") return add();
    if (m.path === "/plugins/ssh/public-key") return { ok: true, value: { public_key: KEY } };
    if (m.path === "/plugins/logsump/catalog")
      return { ok: true, value: { hosts: [{ id: "prod", host: "ssh://prod", enabled: true }] } };
    if (m.path.endsWith("/targets"))
      return {
        ok: true,
        value: {
          containers: [
            { id: "1", name: "orders-db", image: "postgres:17" },
            { id: "2", name: "redis", image: "redis:8" },
          ],
          services: null,
          followed: { containers: [], services: [] },
        },
      };
    return { ok: true, value: m.body };
  };
  const setActive = vi.fn();
  const said = vi.fn();
  const bridge = {
    sump: {
      request: request as unknown as SumpRequester,
      active: async () => ({ id: "s1", name: "web-1" }),
    },
    stream: { active: async () => "self", setActive, promote },
    status: { add: said },
  } as unknown as ShellBridge;
  return { bridge, sent, setActive, said, promote };
}

/** Open the dialog; `closed` counts its closings, which close it. */
async function open(bridge: ShellBridge) {
  const closed = vi.fn();
  const show = (shown: boolean) =>
    root.render(
      <AddSourceDialog
        bridge={bridge}
        open={shown}
        onClose={() => {
          closed();
          show(false);
        }}
      />,
    );
  await act(async () => show(true));
  return closed;
}
/** Fill the first step for a host over SSH and go to the second. */
async function toConnect(target = "ops@db-1") {
  await type("#as-target", target);
  await click("#as-next");
}

describe("TEST-000451-sJpO9KMY: a host over SSH, in three steps", () => {
  it("asks where, connects, lists the containers, and collects those ticked", async () => {
    const { bridge, sent, setActive, said } = sump();
    const closed = await open(bridge);
    expect($("h2")?.textContent).toBe("Add a Data Source to web-1");
    expect(step()).toBe("Where");
    expect($<HTMLButtonElement>("#as-next")?.disabled).toBe(true);
    await toConnect();
    expect(step()).toBe("Connect");
    expect(sent).toEqual([]);
    await click("#as-next");
    expect(step()).toBe("What to collect");
    expect($<HTMLButtonElement>("#as-next")?.textContent).toBe("Add db-1");
    expect($<HTMLButtonElement>("#as-next")?.disabled).toBe(true);
    await type("#as-find", "POSTGRES");
    expect($('input[value="redis"]')).toBeNull();
    await click('input[value="orders-db"]');
    // What is ticked stays so while another search hides it.
    await type("#as-find", "redis");
    await click("#as-next");
    expect(sent).toEqual([
      ["POST", "/streams", { target: "ops@db-1", port: 22 }],
      [
        "PUT",
        `/streams/${encodeURIComponent(DB.id)}/followed`,
        { containers: ["orders-db"], services: [] },
      ],
    ]);
    expect(closed).toHaveBeenCalledTimes(1);
    expect(setActive).not.toHaveBeenCalled();
    expect(said).toHaveBeenCalledWith("Added ops@db-1: collecting 1 there");
  });

  it("with a sub-Sump, says what it installs, then creates it once the host is added", async () => {
    const { bridge, promote } = sump();
    const closed = await open(bridge);
    await toConnect();
    await click("#as-next");
    await click('input[value="redis"]');
    expect($("#as-consent")).toBeNull();
    await click('input[name="as-how"]:not(:checked)');
    expect($("#as-consent")?.textContent).toContain("web-1 installs a sub-Sump on db-1");
    await click("#as-next");
    expect(promote).toHaveBeenCalledWith(DB.id);
    expect(closed).toHaveBeenCalledTimes(1);
  });

  it("keeps the host, and says so, when its sub-Sump cannot be created", async () => {
    const { bridge, sent } = sump({
      promote: vi.fn(async () => ({ ok: false, message: "no room" })),
    });
    const closed = await open(bridge);
    await toConnect();
    await click("#as-next");
    await click('input[value="redis"]');
    await click('input[name="as-how"]:not(:checked)');
    await click("#as-next");
    expect($("#as-error")?.textContent).toBe(
      "db-1 is added, and collected directly over SSH. No sub-Sump was created: no room",
    );
    expect($("#as-next")).toBeNull();
    await click("#as-close");
    expect(closed).toHaveBeenCalledTimes(1);
    expect(sent.some(([method]) => method === "DELETE")).toBe(false);
  });

  it("from a log-sump server: says what it is, then asks its key and one of its hosts", async () => {
    const made = { ...DB, id: "logsump:prod", kind: "logsump", label: "prod" };
    const { bridge, sent } = sump({ add: async () => ({ ok: true, value: made }) });
    await open(bridge);
    expect(host.textContent).toContain(LOG_SUMP_USE);
    await click('input[value="logsump"]');
    await type("#as-url", "http://logs:8080");
    await click("#as-next");
    expect($<HTMLButtonElement>("#as-next")?.disabled).toBe(true);
    await type("#as-api-key", "k1");
    await click("#as-hosts");
    await click("#as-next");
    expect(step()).toBe("What to collect");
    expect($('input[name="as-how"]')).toBeNull();
    expect(sent[sent.length - 1]).toEqual([
      "POST",
      "/streams",
      { kind: "logsump", url: "http://logs:8080", api_key: "k1", docker_host: "prod" },
    ]);
  });
});

describe("TEST-000452-sJpO9KMY: connecting to the host", () => {
  it("gives one command, and never one made from what is not a key", async () => {
    expect(letInCommand(KEY)).toBe(
      `mkdir -p -m 700 ~/.ssh && printf '\\n%s\\n' '${KEY}' >> ~/.ssh/authorized_keys && chmod 600 ~/.ssh/authorized_keys`,
    );
    for (const bad of [
      "",
      "AAAA",
      `${KEY}'; rm -rf ~; '`,
      `${KEY}\nssh-rsa BBBB x`,
      `${KEY} $(id)`,
    ])
      expect(letInCommand(bad), bad).toBeNull();
    const { bridge } = sump();
    await open(bridge);
    await toConnect();
    expect($("#as-command")?.textContent).toBe(letInCommand(KEY));
  });

  it("reads user@host", () => {
    expect(parseTarget(" ops@db-1 ")).toEqual({ user: "ops", host: "db-1" });
    for (const bad of ["db-1", "ops@", "@db-1", "a@b@c", "ops@db 1"])
      expect(parseTarget(bad)).toBeNull();
  });

  it.each([
    ["Docker on ops@db-1: ssh connect failed: Authentication failed.", ["✔", "✖"]],
    ["Docker on ops@db-1: ssh connect failed: [Errno 113] No route to host", ["✖"]],
    ["no answer from ops@db-1 in 20 s", ["✖"]],
    ["Docker on ops@db-1: bash: docker: command not found", ["✔", "✔", "✖"]],
    ["Docker on ops@db-1: ssh connect failed: the host key of db-1:22 changed", ["✔", "✖"]],
    ["the Sump did not answer", []],
  ])("says which part failed: %s", (message, marks) => {
    expect(failedChecks("ops@db-1", message).map((c) => (c.ok ? "✔" : "✖"))).toEqual(marks);
  });

  it("Test Connection shows each part, and the Sump's own words when one fails", async () => {
    const message = "Docker on ops@db-1: ssh connect failed: Authentication failed.";
    let refused = true;
    const { bridge } = sump({
      add: async () =>
        refused
          ? {
              ok: false,
              error: { kind: "http", status: 502, message, detail: { detail: message } },
            }
          : { ok: true, value: DB },
    });
    await open(bridge);
    await toConnect();
    await click("#as-test");
    expect(step()).toBe("Connect");
    expect($("#as-checks")?.textContent).toMatch(/^✔ db-1 answers✖ ops did not let/);
    expect($("#as-error")?.textContent).toBe(message);
    refused = false;
    await click("#as-test");
    expect($("#as-checks")?.textContent).toBe(
      "✔ Signed in as ops✔ Docker answers, 2 containers running",
    );
    expect($("#as-error")?.hidden).toBe(true);
  });
});

describe("TEST-000453-sJpO9KMY: nothing is left behind unless it is added", () => {
  const gone = ["DELETE", `/streams/${encodeURIComponent(DB.id)}`, undefined];

  it("Cancel takes out the host it reached", async () => {
    const { bridge, sent } = sump();
    await open(bridge);
    await toConnect();
    await click("#as-next");
    await click("#as-cancel");
    expect(sent[sent.length - 1]).toEqual(gone);
  });

  it("so does giving another host instead; going back alone does not", async () => {
    const { bridge, sent } = sump();
    await open(bridge);
    await toConnect();
    await click("#as-next");
    await click("#as-back");
    await click("#as-next");
    expect(sent).toHaveLength(1);
    await click("#as-back");
    await click("#as-back");
    await type("#as-target", "ops@db-2");
    expect(sent[sent.length - 1]).toEqual(gone);
  });

  it("and an answer that comes once the dialog is closed", async () => {
    let answer = (_: unknown) => {};
    const { bridge, sent } = sump({
      add: () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    });
    await open(bridge);
    await toConnect();
    await click("#as-test");
    await click("#as-cancel");
    expect(sent).toHaveLength(1);
    await act(async () => answer({ ok: true, value: DB }));
    expect(sent[sent.length - 1]).toEqual(gone);
  });

  it("leaves a host the Sump had already as it is", async () => {
    const { bridge, sent } = sump({ streams: [DB] });
    await open(bridge);
    await toConnect();
    await click("#as-next");
    expect($("#as-error")?.textContent).toBe(
      "ops@db-1 is a data source already: use Choose Containers… on its menu.",
    );
    expect(step()).toBe("Connect");
    await click("#as-cancel");
    expect(sent.some(([method]) => method === "DELETE")).toBe(false);
  });
});
