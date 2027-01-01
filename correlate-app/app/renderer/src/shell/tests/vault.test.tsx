// @vitest-environment jsdom
/**
 * The key vault's passphrase in the window (BUG-000104-sJpO9KMY), rendered:
 * where safe storage cannot be used, Add Log Sump… first asks for a new
 * passphrase given twice; a locked vault is asked to unlock as the main
 * window starts, a wrong passphrase said in the dialog; Cancel leaves it
 * locked. Also the Add Log Sump wait message by image choice (BUG-000105-sJpO9KMY).
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ShellBridge, VaultBridge, VaultState } from "../bridge.js";
import { EMPTY_FORM, waitText } from "../NewSumpDialog.js";
import { useVaultGate, VaultGate } from "../VaultDialog.js";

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

/** Set the value of the input `selector` names, as a user would. */
function type(selector: string, value: string) {
  const input = $<HTMLInputElement>(selector);
  if (!input) throw new Error(`no ${selector}`);
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

/** Let the bridge's promises settle. */
const settle = () => act(async () => {});

/** A vault bridge over a state that create and unlock change. */
function vaultBridge(start: VaultState["state"], needsPassphrase = true) {
  const s: VaultState = { state: start, needsPassphrase, minLength: 8 };
  const vault: VaultBridge = {
    // As the main process: whether creating needs a passphrase is only said when asked.
    state: vi.fn(async (request?: { create?: boolean }) => ({
      ...s,
      needsPassphrase: s.state === "none" && !request?.create ? null : s.needsPassphrase,
    })),
    create: vi.fn(async ({ passphrase, confirmation }) => {
      if (passphrase !== confirmation) return { ok: false as const, message: "differ" };
      s.state = "unlocked";
      return { ok: true as const };
    }),
    unlock: vi.fn(async ({ passphrase }) => {
      if (passphrase !== "correct horse")
        return { ok: false as const, message: "The passphrase is wrong." };
      s.state = "unlocked";
      return { ok: true as const };
    }),
  };
  return { vault, bridge: { vault } as unknown as ShellBridge };
}

/** A button that asks the gate, recording each answer. */
function Asker({ answers }: { answers: boolean[] }) {
  const { ensure } = useVaultGate();
  return (
    <button id="ask" type="button" onClick={() => void ensure().then((ok) => answers.push(ok))}>
      ask
    </button>
  );
}

describe("BUG-000104-sJpO9KMY: the vault's passphrase dialog", () => {
  it("asks for a new passphrase twice before a first Sump, refusing a short one", async () => {
    const { vault, bridge } = vaultBridge("none");
    const answers: boolean[] = [];
    act(() =>
      root.render(
        <VaultGate bridge={bridge} askAtStart>
          <Asker answers={answers} />
        </VaultGate>,
      ),
    );
    await settle();
    expect($("#dlg-vault")?.hasAttribute("open")).toBe(false);
    act(() => $("#ask")?.click());
    await settle();
    expect($("#dlg-vault")?.hasAttribute("open")).toBe(true);
    expect($("#vault-confirmation")).not.toBeNull();
    type("#vault-passphrase", "short");
    type("#vault-confirmation", "short");
    act(() => $("#vault-ok")?.click());
    await settle();
    expect($("#vault-error")?.textContent).toMatch(/at least 8 characters/);
    expect(vault.create).not.toHaveBeenCalled();
    type("#vault-passphrase", "correct horse");
    type("#vault-confirmation", "correct horse");
    act(() => $("#vault-ok")?.click());
    await settle();
    expect(vault.create).toHaveBeenCalledWith({
      passphrase: "correct horse",
      confirmation: "correct horse",
    });
    expect(answers).toEqual([true]);
    expect($("#dlg-vault")?.hasAttribute("open")).toBe(false);
  });

  it("asks to unlock a locked vault as the main window starts, saying a wrong passphrase", async () => {
    const { vault, bridge } = vaultBridge("locked");
    act(() =>
      root.render(
        <VaultGate bridge={bridge} askAtStart>
          {null}
        </VaultGate>,
      ),
    );
    await settle();
    expect($("#dlg-vault")?.hasAttribute("open")).toBe(true);
    expect($("#vault-confirmation")).toBeNull();
    type("#vault-passphrase", "wrong one");
    act(() => $("#vault-ok")?.click());
    await settle();
    expect($("#vault-error")?.textContent).toBe("The passphrase is wrong.");
    expect($<HTMLInputElement>("#vault-passphrase")?.value).toBe("");
    type("#vault-passphrase", "correct horse");
    act(() => $("#vault-ok")?.click());
    await settle();
    expect(vault.unlock).toHaveBeenLastCalledWith({ passphrase: "correct horse" });
    expect($("#dlg-vault")?.hasAttribute("open")).toBe(false);
  });

  it("asks nothing where safe storage is used, or in the detached sidebar at start", async () => {
    const usable = vaultBridge("none", false);
    const answers: boolean[] = [];
    act(() =>
      root.render(
        <VaultGate bridge={usable.bridge}>
          <Asker answers={answers} />
        </VaultGate>,
      ),
    );
    act(() => $("#ask")?.click());
    await settle();
    expect(answers).toEqual([true]);
    expect($("#dlg-vault")?.hasAttribute("open")).toBe(false);

    const locked = vaultBridge("locked");
    act(() => root.render(<VaultGate bridge={locked.bridge}>{null}</VaultGate>));
    await settle();
    expect($("#dlg-vault")?.hasAttribute("open")).toBe(false);
  });

  it("answers false when cancelled, leaving the vault locked", async () => {
    const { vault, bridge } = vaultBridge("locked");
    const answers: boolean[] = [];
    act(() =>
      root.render(
        <VaultGate bridge={bridge}>
          <Asker answers={answers} />
        </VaultGate>,
      ),
    );
    act(() => $("#ask")?.click());
    await settle();
    act(() => $("#vault-cancel")?.click());
    await settle();
    expect(answers).toEqual([false]);
    expect(vault.unlock).not.toHaveBeenCalled();
    expect($("#dlg-vault")?.hasAttribute("open")).toBe(false);
  });
});

describe("BUG-000105-sJpO9KMY: the Add Log Sump wait message", () => {
  const form = { ...EMPTY_FORM, target: "ops@192.0.2.7" };
  it("says the host pulls the image, unless a local image file is copied", () => {
    expect(waitText(form)).toBe(
      "Installing the Sump on 192.0.2.7, please wait… The host pulls the Sump's image from its registry first.",
    );
    expect(waitText({ ...form, imageMode: "registry" })).toMatch(/pulls the Sump's image/);
    expect(waitText({ ...form, imageMode: "tarball" })).toBe(
      "Installing the Sump on 192.0.2.7, please wait… A local image file is copied over SSH first.",
    );
    expect(waitText(EMPTY_FORM)).toMatch(/^Installing the Sump on the host,/);
  });
});
