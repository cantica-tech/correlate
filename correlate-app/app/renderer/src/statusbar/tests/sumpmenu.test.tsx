// @vitest-environment jsdom
/**
 * The Sump pill's menu (correlate-sidebar Phase 3, REQ-000070-sJpO9KMY): New
 * Sump…, Sump Settings… and Uninstall Log Sump… work once the shell runs them, the
 * last two on this window's Sump and disabled without one; without the shell
 * they stay disabled, saying they are not available yet.
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ShellBridge } from "../../shell/bridge.js";
import { StatusBar, type StatusBarProps } from "../StatusBar.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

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

const bridge = (active: { id: string; name: string } | null) =>
  ({
    status: {
      visible: async () => true,
      history: async () => [],
      onVisibility: () => () => {},
      onNotice: () => () => {},
      add: async () => ({ ok: true }),
      clear: async () => ({ ok: true }),
    },
    sump: {
      active: async () => active,
      states: async () => [],
      onState: () => () => {},
      list: async () => [],
    },
  }) as unknown as ShellBridge;

async function openMenu(
  props: Partial<StatusBarProps>,
  active: { id: string; name: string } | null,
) {
  await act(async () => root.render(<StatusBar bridge={bridge(active)} {...props} />));
  const pill = host.querySelector<HTMLButtonElement>("#server-status-btn");
  await act(async () => {
    pill?.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, clientX: 5, clientY: 5 }));
  });
  const entries = [...document.querySelectorAll<HTMLButtonElement>('#ctxmenu [role="menuitem"]')];
  return (label: string) => entries.find((e) => e.textContent === label);
}

describe("REQ-000070-sJpO9KMY: the Sump pill's menu", () => {
  it("runs New, Edit and Uninstall on this window's Sump", async () => {
    const ran: [string, string | undefined][] = [];
    const entry = await openMenu(
      { onSumpAction: (name, sump) => void ran.push([name, sump?.id]) },
      { id: "s1", name: "Lab" },
    );
    for (const label of ["Add Log Sump…", "Sump Settings…", "Uninstall Log Sump…"]) {
      expect(entry(label)?.disabled).toBe(false);
    }
    await act(async () => entry("Uninstall Log Sump…")?.click());
    expect(ran).toEqual([["uninstall-sump", "s1"]]);
  });

  it("disables Edit and Uninstall with no Sump in the window, New still works", async () => {
    const entry = await openMenu({ onSumpAction: () => {} }, null);
    expect(entry("Add Log Sump…")?.disabled).toBe(false);
    expect(entry("Sump Settings…")?.disabled).toBe(true);
    expect(entry("Uninstall Log Sump…")?.title).toBe("Remove a Sump (no Sump in this window)");
  });

  it("keeps them disabled, not available yet, without the shell", async () => {
    const entry = await openMenu({}, { id: "s1", name: "Lab" });
    expect(entry("Add Log Sump…")?.disabled).toBe(true);
    expect(entry("Add Log Sump…")?.title).toBe("Provision a Sump (Not available yet)");
  });
});

describe("Phase 5: the status bar in a tab (REQ-000077, REQ-000079-sJpO9KMY)", () => {
  it("in a file's tab, the switcher does not open and says the file's project", async () => {
    const said: string[] = [];
    const b = bridge({ id: "s1", name: "Lab" });
    b.status.add = async (text: string) => {
      said.push(text);
      return { ok: true };
    };
    const why = "run.recording is in Payments: the Sump switcher acts in a project's tab";
    await act(async () => root.render(<StatusBar bridge={b} sumpLocked={why} />));
    const pill = host.querySelector<HTMLButtonElement>("#server-status-btn");
    expect(pill?.getAttribute("aria-label")).toBe(why);
    await act(async () => pill?.click());
    expect(host.querySelector("#gateway-dropdown")).toBeNull();
    expect(said).toEqual([why]);
  });

  it("the recording's text goes to its tab when the shell can", async () => {
    let went = 0;
    await act(async () =>
      root.render(
        <StatusBar bridge={bridge(null)} recording="recording" onRecording={() => void went++} />,
      ),
    );
    const link = host.querySelector<HTMLButtonElement>("button#status-bar-recording-text");
    expect(link?.title).toBe("Go to the recording's tab");
    await act(async () => link?.click());
    expect(went).toBe(1);
  });
});

describe("REQ-000086-sJpO9KMY: adding the window's Sump to the shown project", () => {
  it("offers Add to <project> in the pill's menu, and on the switcher's current entry", async () => {
    let added = 0;
    const adopt = { label: "Add to Payments", disabled: null, run: () => void added++ };
    const entry = await openMenu({ onSumpAction: () => {}, adopt }, { id: "s1", name: "Lab" });
    expect(entry("Add to Payments")?.disabled).toBe(false);
    await act(async () => entry("Add to Payments")?.click());
    expect(added).toBe(1);
  });

  it("is disabled saying why when it cannot be done", async () => {
    const why = "Lab is already in Billing";
    const entry = await openMenu(
      { onSumpAction: () => {}, adopt: { label: "Add to Payments", disabled: why, run: () => {} } },
      { id: "s1", name: "Lab" },
    );
    expect(entry("Add to Payments")?.disabled).toBe(true);
    expect(entry("Add to Payments")?.title).toBe(why);
  });
});

describe("REQ-000086-sJpO9KMY: the switcher's current entry", () => {
  it("says it can be added to the shown project, and adds it when chosen", async () => {
    let added = 0;
    const b = bridge({ id: "s1", name: "Lab" });
    b.sump.list = async () => [
      { id: "s1", name: "Lab", kind: "local", current: true, state: "active" } as never,
    ];
    await act(async () =>
      root.render(
        <StatusBar
          bridge={b}
          adopt={{ label: "Add to Payments", disabled: null, run: () => void added++ }}
        />,
      ),
    );
    await act(async () => host.querySelector<HTMLButtonElement>("#server-status-btn")?.click());
    const current = host.querySelector<HTMLButtonElement>(
      '#gateway-dropdown [aria-current="true"]',
    );
    expect(current?.textContent).toContain("Lab · add to Payments");
    await act(async () => current?.click());
    expect(added).toBe(1);
  });
});

describe("BUG-000109-sJpO9KMY: the pill follows the window's Sump", () => {
  it("turns from the start-up Sump's state to the new Sump's when the window moves", async () => {
    let tell: ((sump: { id: string; name: string; kind: string } | null) => void) | undefined;
    const moving = {
      ...bridge({ id: "local", name: "local" }),
      sump: {
        active: async () => ({ id: "local", name: "local" }),
        states: async () => [
          { id: "local", state: "unreachable", since: "", reason: "first seen" },
          { id: "s1", state: "active", since: "", reason: "answered /health" },
        ],
        onState: () => () => {},
        onActive: (listener: typeof tell) => {
          tell = listener;
          return () => {};
        },
        list: async () => [],
      },
    } as unknown as ShellBridge;
    await act(async () => root.render(<StatusBar bridge={moving} />));
    const pill = () => host.querySelector("#server-status")?.getAttribute("data-state");
    expect(pill()).toBe("down");
    await act(async () => tell?.({ id: "s1", name: "192.168.1.138", kind: "remote" }));
    expect(pill()).toBe("up");
    await act(async () => tell?.(null));
    expect(pill()).toBe("checking");
  });
});
