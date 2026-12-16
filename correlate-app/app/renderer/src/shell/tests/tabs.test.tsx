// @vitest-environment jsdom
/**
 * The tabs (correlate-sidebar Phase 5, REQ-000077 to REQ-000080-sJpO9KMY):
 * the strip, the empty view, each tab's kept state, and what the recording
 * items allow in a tab. The window's own wiring is exercised end to end
 * (`tests/e2e/projects.test.ts`).
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ICONS } from "../../icons/icons.generated.js";
import { MenuBar } from "../../menubar/MenuBar.js";
import { Transport } from "../../recording/Transport.js";
import type { TabView } from "../bridge.js";
import { EmptyView, TabStrip } from "../TabStrip.js";
import { forgetTab, TabMemoryProvider, useTabMemory } from "../tabMemory.js";
import { recordingBlock, stepTab } from "../tabs.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const tab = (key: string, extra: Partial<TabView> = {}): TabView => ({
  key,
  kind: key.startsWith("p:") ? "project" : "metric",
  label: key.startsWith("p:")
    ? key.slice(2)
    : (key
        .replace(/^[mox]:/, "")
        .split("/")
        .pop() ?? key),
  title: key,
  project: key.startsWith("p:") ? key.slice(2) : null,
  path: key.startsWith("p:") ? null : `/m/${key}`,
  stream: null,
  ...extra,
});
const TABS = [tab("p:Payments"), tab("o:run.recording"), tab("p:Billing")];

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

const render = (node: React.ReactNode) => act(async () => root.render(node));
const tabs = () => [...host.querySelectorAll<HTMLElement>('[role="tab"]')];
const key = (el: Element | undefined, k: string) =>
  act(async () => {
    el?.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true }));
  });

describe("REQ-000077-sJpO9KMY: the tab strip", () => {
  it("is a tablist of the tabs in order, one selected and tabbable, each with its × for the pointer", async () => {
    await render(
      <TabStrip tabs={TABS} active="o:run.recording" onActivate={() => {}} onClose={() => {}} />,
    );
    expect(host.querySelector('[role="tablist"]')).not.toBeNull();
    expect(tabs().map((t) => t.querySelector(".tab-label")?.textContent)).toEqual([
      "Payments",
      "run.recording",
      "Billing",
    ]);
    expect(tabs().map((t) => t.getAttribute("aria-selected"))).toEqual(["false", "true", "false"]);
    expect(tabs().map((t) => t.tabIndex)).toEqual([-1, 0, -1]);
    expect(tabs()[1]?.getAttribute("aria-label")).toBe("run.recording (o:run.recording)");
    expect([...host.querySelectorAll<HTMLButtonElement>(".tab-close")].map((b) => b.title)).toEqual(
      ["Close Payments", "Close run.recording", "Close Billing"],
    );
    // The × is the pointer's: hidden from assistive technology, out of the tab
    // order; each tab says Delete or Ctrl+W closes it (FEAT-000083 revised).
    for (const b of host.querySelectorAll<HTMLButtonElement>(".tab-close")) {
      expect(b.getAttribute("aria-hidden")).toBe("true");
      expect(b.tabIndex).toBe(-1);
    }
    expect(tabs()[0]?.getAttribute("aria-describedby")).toBe("tab-strip-hint");
    expect(host.querySelector("#tab-strip-hint")?.textContent).toBe("Delete or Ctrl+W closes it.");
  });

  it("moves with the arrows, Home and End, wrapping; Delete and × close", async () => {
    const onActivate = vi.fn();
    const onClose = vi.fn();
    await render(
      <TabStrip tabs={TABS} active="p:Payments" onActivate={onActivate} onClose={onClose} />,
    );
    await key(tabs()[0], "ArrowRight");
    await key(tabs()[0], "ArrowLeft");
    await key(tabs()[0], "End");
    await key(tabs()[2], "Home");
    expect(onActivate.mock.calls.map((c) => c[0])).toEqual([
      "o:run.recording",
      "p:Billing",
      "p:Billing",
      "p:Payments",
    ]);
    await key(tabs()[1], "Delete");
    await act(async () => host.querySelectorAll<HTMLButtonElement>(".tab-close")[2]?.click());
    expect(onClose.mock.calls.map((c) => c[0])).toEqual(["o:run.recording", "p:Billing"]);
    expect(onActivate).toHaveBeenCalledTimes(4);
  });

  it("marks an unsaved project • and the recording's ⏺, in the accessible name too", async () => {
    await render(
      <TabStrip
        tabs={TABS}
        active="p:Payments"
        dirty={new Set(["Payments"])}
        recording="p:Billing"
        onActivate={() => {}}
        onClose={() => {}}
      />,
    );
    expect(tabs()[0]?.getAttribute("aria-label")).toBe("Payments, unsaved");
    expect(tabs()[0]?.textContent).toContain("•");
    expect(tabs()[2]?.getAttribute("aria-label")).toBe("Billing, recording");
    expect(tabs()[2]?.querySelector(".tab-rec")?.textContent).toBe("⏺");
  });

  it("draws nothing with no tab, and the empty view says what to do", async () => {
    await render(
      <>
        <TabStrip tabs={[]} active={null} onActivate={() => {}} onClose={() => {}} />
        <EmptyView />
      </>,
    );
    expect(host.querySelector('[role="tablist"]')).toBeNull();
    expect(host.textContent).toContain("Open a project or a metric file");
  });

  it("steps to the next and previous tab, wrapping (Ctrl+Tab, Ctrl+Shift+Tab)", () => {
    expect(stepTab(TABS, "p:Billing", 1)?.key).toBe("p:Payments");
    expect(stepTab(TABS, "p:Payments", -1)?.key).toBe("p:Billing");
    expect(stepTab([], null, 1)).toBeNull();
  });
});

/** A field whose value the shown tab keeps. */
function Field({ name }: { name: string }) {
  const [value, setValue] = useTabMemory(name, "");
  return <input aria-label={name} value={value} onChange={(e) => setValue(e.target.value)} />;
}

describe("REQ-000078-sJpO9KMY: a tab's view state kept while in the background", () => {
  const type = async (value: string) => {
    const input = host.querySelector("input");
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value);
      input?.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };

  it("gives a tab back what its view held; another tab starts afresh; a closed tab forgets", async () => {
    const values = new Map<string, unknown>();
    const show = (t: string) =>
      render(
        <TabMemoryProvider tab={t} values={values} key={t}>
          <Field name="log:api:query" />
        </TabMemoryProvider>,
      );
    await show("p:Payments");
    await type("timeout");
    await show("p:Billing");
    expect(host.querySelector("input")?.value).toBe("");
    await show("p:Payments");
    expect(host.querySelector("input")?.value).toBe("timeout");
    forgetTab(values, "p:Payments");
    await show("p:Billing");
    await show("p:Payments");
    expect(host.querySelector("input")?.value).toBe("");
  });
});

describe("REQ-000079-sJpO9KMY: the recording items follow the active tab", () => {
  const running = { project: "Payments", projectName: "Payments", sump: "deploy@host" };

  it("needs a live view; in another project's tab, says where it runs", () => {
    expect(recordingBlock(null, null)).toBe("Recording needs a live view of a Sump");
    expect(recordingBlock(tab("o:run.recording"), null)).toBe(
      "Recording needs a live view of a Sump",
    );
    expect(recordingBlock(tab("p:Billing"), null)).toBeNull();
    expect(recordingBlock(tab("p:Payments"), running)).toBeNull();
    expect(recordingBlock(tab("p:Billing"), running)).toBe(
      "A recording runs on deploy@host in Payments; stop it there first",
    );
  });

  it("disables the transport and the File menu's items, saying why", async () => {
    const why = "A recording runs on deploy@host in Payments; stop it there first";
    await render(
      <>
        <Transport
          status="recording"
          onStart={() => {}}
          onPause={() => {}}
          onStop={() => {}}
          blocked={why}
        />
        <MenuBar
          onAction={() => {}}
          disabled={{ "start-recording": why, "pause-recording": why, "stop-recording": why }}
        />
      </>,
    );
    for (const id of ["btn-start-recording", "btn-pause-recording", "btn-stop-recording"]) {
      const b = host.querySelector<HTMLButtonElement>(`#${id}`);
      expect(b?.disabled).toBe(true);
      expect(b?.title).toBe(why);
    }
    const stop = host.querySelector<HTMLButtonElement>('[data-action="stop-recording"]');
    expect(stop?.disabled).toBe(true);
    expect(stop?.title).toContain(why);
    expect(host.querySelector<HTMLButtonElement>('[data-action="save-project"]')?.disabled).toBe(
      false,
    );
  });
});

describe("REQ-000085-sJpO9KMY: each tab's type icon", () => {
  it("shows a project's tab with the project icon, a track's with track, a recording's with recordind", async () => {
    await render(
      <TabStrip
        tabs={[tab("p:Payments"), tab("m:Payments:web.track"), tab("o:run.recording")]}
        active="p:Payments"
        onActivate={() => {}}
        onClose={() => {}}
      />,
    );
    const icons = [...host.querySelectorAll<HTMLElement>(".tab-icon")].map((i) => i.innerHTML);
    // Each icon's markup, as the page serializes it.
    const drawn = (svg: string) => {
      const box = document.createElement("div");
      box.innerHTML = svg;
      return box.innerHTML;
    };
    expect(icons).toEqual([ICONS.project, ICONS.track, ICONS.recordind].map(drawn));
    expect(host.querySelector(".tab-icon")?.getAttribute("aria-hidden")).toBe("true");
  });
});
