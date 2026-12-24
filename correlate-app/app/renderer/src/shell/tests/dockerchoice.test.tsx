// @vitest-environment jsdom
/**
 * "Never use Docker on this computer" in the renderer (TEST-000379-sJpO9KMY,
 * FR-000378-sJpO9KMY): the Settings pane's switch shows and keeps the choice,
 * and the first start's question keeps the answer, or nothing when closed.
 * TEST-000385-sJpO9KMY (FR-000384-sJpO9KMY): the answer "Never Use Docker
 * Here", kept while no Sump is known, opens New Log Sump….
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ShellBridge } from "../bridge.js";
import { DockerQuestionDialog, offersNewSump } from "../DockerQuestionDialog.js";
import { PreferencesDialog } from "../PreferencesDialog.js";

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

describe("TEST-000379-sJpO9KMY: the choice in the renderer", () => {
  it("the Settings pane shows the kept choice and keeps a change", async () => {
    const setDocker = vi.fn(async (refused: boolean) => ({ ok: true, refused, ask: false }));
    const bridge = {
      preferences: {
        ownLog: async () => ({ enabled: false, dir: null, current: null }),
        setOwnLog: vi.fn(),
        hardReset: vi.fn(),
        docker: async () => ({ refused: false, ask: false }),
        setDocker,
      },
    } as unknown as ShellBridge;
    await act(async () =>
      root.render(
        <PreferencesDialog
          open
          onClose={() => {}}
          bridge={bridge}
          theme="system"
          onTheme={() => {}}
          statusBar
          onStatusBar={() => {}}
          live={null}
          onLive={() => {}}
          onShipLogs={() => {}}
          say={() => {}}
        />,
      ),
    );
    const toggle = $<HTMLInputElement>("#no-docker-toggle");
    expect(toggle?.checked).toBe(false);
    expect($("#fieldset-docker")?.textContent).toContain("Never use Docker on this computer");
    await act(async () => toggle?.click());
    expect(setDocker).toHaveBeenCalledWith(true);
    expect($<HTMLInputElement>("#no-docker-toggle")?.checked).toBe(true);
  });

  it("the first start's question keeps the answer given", async () => {
    const onAnswer = vi.fn();
    const onDismiss = vi.fn();
    await act(async () =>
      root.render(<DockerQuestionDialog open onAnswer={onAnswer} onDismiss={onDismiss} />),
    );
    expect($("#dlg-docker-question")?.textContent).toContain("Preferences > Settings");
    await act(async () => $<HTMLButtonElement>("#dq-never")?.click());
    expect(onAnswer).toHaveBeenCalledWith(true);
    await act(async () => $<HTMLButtonElement>("#dq-allow")?.click());
    expect(onAnswer).toHaveBeenLastCalledWith(false);
    expect(onDismiss).not.toHaveBeenCalled();
  });
});

describe("TEST-000385-sJpO9KMY: New Log Sump… after the first start's answer", () => {
  const kept = (refused: boolean, noSump: boolean | undefined, ok = true) => ({
    ok,
    refused,
    ask: false,
    noSump,
  });

  it("opens only after Never Use Docker Here, kept, with no Sump", () => {
    expect(offersNewSump(true, kept(true, true))).toBe(true);
  });

  it("does not open after the other answer, with a Sump, or when not kept", () => {
    expect(offersNewSump(false, kept(false, true))).toBe(false);
    expect(offersNewSump(true, kept(true, false))).toBe(false);
    expect(offersNewSump(true, kept(true, true, false))).toBe(false);
    expect(offersNewSump(true, kept(false, true))).toBe(false);
    expect(offersNewSump(true, undefined)).toBe(false);
    expect(offersNewSump(true, kept(true, undefined))).toBe(false); // an older main process
  });
});
