// @vitest-environment jsdom
/**
 * Edit… on a Sump or a sub-Sump (TEST-000387 and TEST-000393-sJpO9KMY,
 * FR-000386 and FR-000392-sJpO9KMY): the dialog is titled "Edit", saves with
 * "Save", renames in the project (what the tree shows) and in the catalog,
 * and offers a new SSH key for a remote Sump only.
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ShellBridge } from "../bridge.js";
import { type EditedSump, EditSumpDialog } from "../projects/EditSumpDialog.js";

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

/** Type into an input as a user does. */
async function type(input: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function setup(sump: EditedSump, relabelOk = true) {
  const relabelSump = vi.fn(async () =>
    relabelOk ? { ok: true, view: {} } : { ok: false, message: "That Sump is not in a project." },
  );
  const rename = vi.fn(async () => ({ ok: true }));
  const bridge = {
    store: { relabelSump },
    sump: { rename, replaceKey: vi.fn() },
  } as unknown as ShellBridge;
  const said: string[] = [];
  const onClose = vi.fn();
  return { bridge, relabelSump, rename, said, onClose, sump };
}

describe("TEST-000387-sJpO9KMY, TEST-000393-sJpO9KMY: Edit… on a Sump or a sub-Sump", () => {
  it("is titled Sump Settings and saves with Save; a remote Sump also offers a new key", async () => {
    const s = setup({ id: "s1", name: "deploy@host", kind: "remote", sshTarget: "deploy@host" });
    await act(async () =>
      root.render(
        <EditSumpDialog
          bridge={s.bridge}
          sump={s.sump}
          onClose={s.onClose}
          say={(t) => s.said.push(t)}
        />,
      ),
    );
    expect($("#dlg-edit-sump h2")?.textContent).toBe("Sump Settings: deploy@host");
    expect($("#us-key")).not.toBeNull();
    const buttons = [...($("#dlg-edit-sump")?.querySelectorAll("button:not(.dlg-help)") ?? [])].map(
      (b) => b.textContent,
    );
    expect(buttons).toEqual(["Cancel", "Save"]);
  });

  it("TEST-000450-sJpO9KMY: what is done on its host says what it does, and waits while a change is not saved", async () => {
    const s = setup({ id: "s1", name: "deploy@host", kind: "remote" });
    const onSelect = vi.fn();
    const settings = [
      { id: "upgrade", button: "Upgrade…", about: "Up to date", disabled: true, onSelect },
      { id: "keep", button: "Keep on Host", about: "Keeps it there", disabled: false, onSelect },
    ];
    await act(async () =>
      root.render(
        <EditSumpDialog
          bridge={s.bridge}
          sump={s.sump}
          settings={settings}
          onClose={s.onClose}
          say={(t) => s.said.push(t)}
        />,
      ),
    );
    const keep = $<HTMLButtonElement>("#us-keep");
    expect($<HTMLButtonElement>("#us-upgrade")?.disabled).toBe(true);
    expect($(`#${keep?.getAttribute("aria-describedby")}`)?.textContent).toBe("Keeps it there");
    await act(async () => keep?.click());
    expect(onSelect).toHaveBeenCalledTimes(1);
    await type($<HTMLInputElement>("#us-name") as HTMLInputElement, "box");
    expect(keep?.disabled).toBe(true);
    expect(keep?.title).toBe("Save your changes first");
  });

  it("renames a sub-Sump in its project and the catalog, offering no key", async () => {
    const s = setup({ id: "web1", name: "web1 (sub-Sump)", kind: "child" });
    await act(async () =>
      root.render(
        <EditSumpDialog
          bridge={s.bridge}
          sump={s.sump}
          onClose={s.onClose}
          say={(t) => s.said.push(t)}
        />,
      ),
    );
    expect($("#us-key")).toBeNull();
    await type($<HTMLInputElement>("#us-name") as HTMLInputElement, "web frontends");
    await act(async () => $<HTMLFormElement>("#dlg-edit-sump form")?.requestSubmit());
    expect(s.relabelSump).toHaveBeenCalledWith("web1", "web frontends");
    expect(s.rename).toHaveBeenCalledWith({ id: "web1", name: "web frontends" });
    expect(s.said).toEqual(["Renamed the sub-Sump to web frontends."]);
    expect(s.onClose).toHaveBeenCalled();
  });

  it("says why a rename the project refuses was not made, closing nothing", async () => {
    const s = setup({ id: "web1", name: "web1 (sub-Sump)", kind: "child" }, false);
    await act(async () =>
      root.render(
        <EditSumpDialog
          bridge={s.bridge}
          sump={s.sump}
          onClose={s.onClose}
          say={(t) => s.said.push(t)}
        />,
      ),
    );
    await type($<HTMLInputElement>("#us-name") as HTMLInputElement, "x");
    await act(async () => $<HTMLFormElement>("#dlg-edit-sump form")?.requestSubmit());
    expect($("#us-error")?.textContent).toBe("Not renamed: That Sump is not in a project.");
    expect(s.rename).not.toHaveBeenCalled();
    expect(s.onClose).not.toHaveBeenCalled();
  });
});
