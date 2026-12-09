// @vitest-environment jsdom
/**
 * The projects' tree (REQ-000067-sJpO9KMY; design section 7): the WAI-ARIA
 * tree pattern's roles and states, its keys, type-ahead, and focus that
 * follows a request (after a deletion, a naming).
 */
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Tree, type TreeItem } from "../projects/Tree.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ITEMS: TreeItem[] = [
  {
    id: "p:1",
    label: "Payments",
    state: "unsaved",
    mark: "•",
    children: [
      { id: "p:1/sumps", label: "Log Sumps", children: [{ id: "s:1:a", label: "deploy@host" }] },
      {
        id: "p:1/metrics",
        label: "Metrics",
        children: [
          { id: "m:1:a", label: "alpha.recording" },
          { id: "m:1:b", label: "beta.recording", state: "missing: gone", mark: "⊘" },
        ],
      },
    ],
  },
];

let host: HTMLDivElement;
let root: Root;
const calls = {
  open: vi.fn(),
  rename: vi.fn(),
  remove: vi.fn(),
  menu: vi.fn(),
  select: vi.fn(),
};

/** The tree with its expansion kept, as its caller keeps it. */
function Harness({ focusRequest = null }: { focusRequest?: { id: string; seq: number } | null }) {
  const [expanded, setExpanded] = useState(new Set(["p:1", "p:1/sumps"]));
  return (
    <Tree
      items={ITEMS}
      label="Project Payments"
      expanded={expanded}
      onToggle={(id, open) =>
        setExpanded((e) => {
          const next = new Set(e);
          if (open) next.add(id);
          else next.delete(id);
          return next;
        })
      }
      selected="p:1"
      onSelect={calls.select}
      onOpen={calls.open}
      onRename={calls.rename}
      onDelete={calls.remove}
      onMenu={calls.menu}
      focusRequest={focusRequest}
    />
  );
}

const rows = () => [...host.querySelectorAll<HTMLElement>('[role="treeitem"]')];
const focused = () => (document.activeElement as HTMLElement | null)?.dataset.id;
const press = (key: string, init: KeyboardEventInit = {}) =>
  act(() => {
    document.activeElement?.dispatchEvent(
      new KeyboardEvent("keydown", { key, bubbles: true, ...init }),
    );
  });

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  for (const f of Object.values(calls)) f.mockClear();
  act(() => root.render(<Harness />));
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe("REQ-000067-sJpO9KMY: the tree's roles", () => {
  it("is a tree of treeitems with their level, expansion, selection and state", () => {
    expect(host.querySelector('[role="tree"]')?.getAttribute("aria-label")).toBe(
      "Project Payments",
    );
    expect(rows().map((r) => [r.dataset.id, r.getAttribute("aria-level")])).toEqual([
      ["p:1", "1"],
      ["p:1/sumps", "2"],
      ["s:1:a", "3"],
      ["p:1/metrics", "2"],
    ]);
    const [project, sumps, sump, metrics] = rows();
    expect(project?.getAttribute("aria-expanded")).toBe("true");
    expect(metrics?.getAttribute("aria-expanded")).toBe("false");
    expect(sump?.hasAttribute("aria-expanded")).toBe(false);
    expect(project?.getAttribute("aria-selected")).toBe("true");
    expect(sumps?.getAttribute("aria-selected")).toBe("false");
    // The state is part of the accessible name.
    expect(project?.getAttribute("aria-label")).toBe("Payments, unsaved");
    // One row is tabbable: the selected one.
    expect(rows().map((r) => r.tabIndex)).toEqual([0, -1, -1, -1]);
  });
});

describe("REQ-000067-sJpO9KMY: the tree's keys", () => {
  it("moves with the arrows, Home and End, and expands and collapses", () => {
    act(() => rows()[0]?.focus());
    press("ArrowDown");
    expect(focused()).toBe("p:1/sumps");
    press("End");
    expect(focused()).toBe("p:1/metrics");
    press("ArrowRight");
    expect(rows().map((r) => r.dataset.id)).toContain("m:1:a");
    press("ArrowRight");
    expect(focused()).toBe("m:1:a");
    press("ArrowLeft");
    expect(focused()).toBe("p:1/metrics");
    press("ArrowLeft");
    expect(rows().map((r) => r.dataset.id)).not.toContain("m:1:a");
    press("Home");
    expect(focused()).toBe("p:1");
    press("ArrowUp");
    expect(focused()).toBe("p:1");
  });

  it("opens with Enter, renames with F2, deletes with Delete, and opens the menu", () => {
    act(() => rows()[0]?.focus());
    press("Enter");
    expect(calls.open).toHaveBeenCalledWith("p:1");
    press("F2");
    expect(calls.rename).toHaveBeenCalledWith("p:1");
    press("Delete");
    expect(calls.remove).toHaveBeenCalledWith("p:1");
    press("F10", { shiftKey: true });
    press("ContextMenu");
    expect(calls.menu).toHaveBeenCalledTimes(2);
    expect(calls.menu.mock.calls[0]?.[0]).toBe("p:1");
  });

  it("moves to the next row starting with a typed letter", () => {
    act(() => rows()[0]?.focus());
    press("d");
    expect(focused()).toBe("s:1:a");
    press("m");
    expect(focused()).toBe("p:1/metrics");
    press("p");
    expect(focused()).toBe("p:1");
  });

  it("gives focus to a requested row", () => {
    act(() => root.render(<Harness focusRequest={{ id: "s:1:a", seq: 1 }} />));
    expect(focused()).toBe("s:1:a");
  });
});
