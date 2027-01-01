// @vitest-environment jsdom
/**
 * TEST-000446-sJpO9KMY (FR-000441-sJpO9KMY): a dialog's question mark says
 * what it is for, and opens its guide where the data shows, the dialog aside
 * as it was until the guide is closed.
 */
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Button, Dialog } from "../../components/index.js";
import { HelpProvider } from "../HelpProvider.js";
import { HelpView } from "../HelpView.js";
import { TOPICS } from "../topics.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) {
  this.setAttribute("open", "");
};
HTMLDialogElement.prototype.close = function (this: HTMLDialogElement) {
  this.removeAttribute("open");
  this.dispatchEvent(new Event("close"));
};
globalThis.CSS ??= { escape: (s: string) => s } as unknown as typeof CSS;

let host: HTMLDivElement;
let root: Root;
const action = vi.fn(async () => ({ ok: true }));
const closed = vi.fn();

/** A page with a menu beside the main area, and the Remove dialog with a field in it. */
function Page({ detached = false }: { detached?: boolean }) {
  const [open, setOpen] = useState(true);
  const [text, setText] = useState("");
  return (
    <HelpProvider bridge={{ sidebar: { action } } as never} detached={detached}>
      <div id="side">menu</div>
      <div id="main">
        <HelpView />
        <p>data</p>
      </div>
      <Dialog
        id="dlg-remove-daemon"
        open={open}
        icon="host"
        title="Remove Data Source"
        onClose={() => {
          closed();
          setOpen(false);
        }}
        actions={<Button onClick={() => setOpen(false)}>Done</Button>}
      >
        <input id="typed" value={text} onChange={(e) => setText(e.currentTarget.value)} />
      </Dialog>
    </HelpProvider>
  );
}

const $ = <T extends HTMLElement>(s: string) => document.querySelector<T>(s);
const dialog = () => $<HTMLDialogElement>("#dlg-remove-daemon");
const click = (s: string) => act(async () => $(s)?.click());
const type = (s: string, value: string) =>
  act(async () => {
    const input = $<HTMLInputElement>(s);
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value);
    input?.dispatchEvent(new Event("input", { bubbles: true }));
  });

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  action.mockClear();
  closed.mockClear();
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

describe("TEST-000446-sJpO9KMY: a dialog's question mark", () => {
  it("says what the dialog is for while pointed at or focused", async () => {
    await act(async () => root.render(<Page />));
    const mark = $(".dlg-help");
    expect(mark?.getAttribute("aria-label")).toBe("Help");
    // Beside the title, which alone names the dialog.
    expect(mark?.previousElementSibling?.textContent).toBe("Remove Data Source");
    expect(dialog()?.getAttribute("aria-labelledby")).toBe(mark?.previousElementSibling?.id);
    for (const [on, off] of [
      ["mouseover", "mouseout"],
      ["focusin", "focusout"],
    ] as const) {
      expect($('[role="tooltip"]')).toBeNull();
      await act(async () => mark?.dispatchEvent(new MouseEvent(on, { bubbles: true })));
      const tip = $('[role="tooltip"]');
      expect(tip?.textContent).toContain(TOPICS["dlg-remove-daemon"]?.summary);
      expect(tip?.textContent?.endsWith(" Click for more information")).toBe(true);
      expect(mark?.getAttribute("aria-describedby")).toBe(tip?.id);
      await act(async () => mark?.dispatchEvent(new MouseEvent(off, { bubbles: true })));
    }
  });

  it("opens the dialog's section in the main area; the dialog comes back as it was", async () => {
    await act(async () => root.render(<Page />));
    await type("#typed", "half done");
    await click(".dlg-help");
    expect($("#main > #help-view")).not.toBeNull();
    expect(document.activeElement?.id).toBe("pause-resume-or-remove");
    // Aside, not closed: its owner is told nothing, and the rest waits.
    expect(dialog()?.open).toBe(false);
    expect(closed).not.toHaveBeenCalled();
    expect($("#side")?.inert).toBe(true);
    expect($("#help-view")?.inert).toBeFalsy();
    expect($("#help-close")?.textContent).toBe("← Back to Remove Data Source");
    await click("#help-close");
    expect($("#help-view")).toBeNull();
    expect(dialog()?.open).toBe(true);
    expect($<HTMLInputElement>("#typed")?.value).toBe("half done");
    expect(document.activeElement).toBe($(".dlg-help"));
    expect($("#side")?.inert).toBe(false);
    // Closing it itself still tells its owner.
    await act(async () => dialog()?.close());
    expect(closed).toHaveBeenCalledTimes(1);
  });

  it("searches every guide and follows their links; Escape clears the search, then goes back", async () => {
    await act(async () => root.render(<Page />));
    await click(".dlg-help");
    await type("#help-search", "sub-sump host");
    const first = $(".help-found button");
    expect(first?.textContent).toContain("Add a sub-Sump to a host");
    await act(async () => first?.click());
    expect(document.activeElement?.id).toBe("add-a-sub-sump-to-a-host");
    // A link from a guide to another.
    await act(async () =>
      [...document.querySelectorAll<HTMLElement>("#help-view nav button")][0]?.click(),
    );
    await click('#help-view article a[href="logs.md"]');
    expect($("#help-view article h1")?.textContent).toBe("Logs");
    const pressEscape = () =>
      act(async () =>
        $("#help-search")?.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
        ),
      );
    await type("#help-search", "zzz");
    expect($(".help-found")?.textContent).toContain("Nothing found");
    await pressEscape();
    expect($("#help-view article")).not.toBeNull();
    await pressEscape();
    expect(dialog()?.open).toBe(true);
  });

  it("asks the main window from a detached sidebar, its dialog staying where it is", async () => {
    await act(async () => root.render(<Page detached={true} />));
    await click(".dlg-help");
    expect(action).toHaveBeenCalledWith("show-help", { topic: "dlg-remove-daemon" });
    expect(dialog()?.open).toBe(true);
    expect($("#help-view")).toBeNull();
  });
});
