// @vitest-environment jsdom
/**
 * Add Log Sump… on a host whose shared Sump runs (FR-000368-sJpO9KMY,
 * TEST-000369-sJpO9KMY): the refusal offers Join; Join sends the form's SSH
 * details with the found Sump port, nothing about an image or template, and
 * says whether this machine was already a user.
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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
function type(input: HTMLInputElement, value: string) {
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  set?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

const offer = { sshTarget: "ops@box", sshPort: 22, sumpPort: 8770 };

/** The dialog over a bridge whose install finds the host's shared Sump running. */
async function opened(already: boolean | "fails") {
  const provisionRemote = vi.fn(async () => ({
    ok: false as const,
    step: "use this host",
    message: "box already has a shared Log Sump. Nothing was changed on the host.",
    join: offer,
  }));
  const join = vi.fn(async () =>
    already === "fails"
      ? { ok: false as const, step: "let this machine in", message: "permission denied" }
      : { ok: true as const, id: "s9", already },
  );
  const add = vi.fn(async () => {});
  const request = vi.fn(async () => ({ ok: false, error: { kind: "network", message: "no" } }));
  const onAdded = vi.fn();
  const onClose = vi.fn();
  const bridge = {
    sump: {
      request,
      provisionRemote,
      join,
      identityKey: async () => ({ ok: true, publicKey: "k" }),
    },
    status: { add },
  } as unknown as ShellBridge;
  await act(async () =>
    root.render(<NewSumpDialog bridge={bridge} open onClose={onClose} onAdded={onAdded} />),
  );
  await act(async () => type($<HTMLInputElement>("#gw-target") as HTMLInputElement, "ops@box"));
  await act(async () => $<HTMLButtonElement>("#gw-btn-connect")?.click());
  await act(async () => $<HTMLButtonElement>("#gw-btn-connect")?.click());
  return { join, add, onAdded, onClose };
}

describe("FR-000368-sJpO9KMY: joining the host's shared Sump from Add Log Sump…", () => {
  it("offers Join with the refusal, and joins with the found port, no image", async () => {
    const { join, add, onAdded, onClose } = await opened(false);
    expect($("#gw-error")?.textContent).toMatch(/already has a shared Log Sump/);
    expect($("#gw-btn-join")).not.toBeNull();
    await act(async () => $<HTMLButtonElement>("#gw-btn-join")?.click());
    expect(join).toHaveBeenCalledWith({
      sshTarget: "ops@box",
      sshPort: 22,
      sumpPort: 8770,
      name: "box",
      switchTo: true,
    });
    expect(add).toHaveBeenCalledWith(
      "You joined the Sump on box; it is in your project, and this window is on it",
    );
    expect(onAdded).toHaveBeenCalledWith("s9");
    // Its containers are next: closed by the user, never by the join.
    expect($("#gw-steps [aria-current=step]")?.textContent).toBe("What to collect");
    expect(onClose).not.toHaveBeenCalled();
  });

  it("says when this machine was already one of the Sump's users", async () => {
    const { add } = await opened(true);
    await act(async () => $<HTMLButtonElement>("#gw-btn-join")?.click());
    expect(add).toHaveBeenCalledWith(
      "You were already a user of the Sump on box; it is in your project, and this window is on it",
    );
  });

  it("keeps the dialog open with the step when joining fails", async () => {
    const { onClose } = await opened("fails");
    await act(async () => $<HTMLButtonElement>("#gw-btn-join")?.click());
    expect($("#gw-error")?.textContent).toBe("Could not let this machine in: permission denied");
    expect(onClose).not.toHaveBeenCalled();
  });
});
