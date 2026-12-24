/**
 * TEST-000384-sJpO9KMY (br-LOGV-000003-sJpO9KMY, FR-000383-sJpO9KMY): ANSI
 * SGR colours and styles become classes of the theme's colours, a reset ends
 * them, and every other escape code is dropped; and a panel's slots map to
 * records and lines when some are open (TEST-000383-sJpO9KMY).
 */
import { describe, expect, it } from "vitest";
import { ansiSpans, basicOf256, nearestBasic, stripEscapes } from "../ansi.js";
import { recordAt, slotCount, slotOf, sortOpened } from "../layout.js";

describe("TEST-000384-sJpO9KMY: escape codes", () => {
  it("draws the standard and bright colours, and a reset ends them", () => {
    expect(ansiSpans("a \x1b[31mred\x1b[0m b \x1b[92mgreen\x1b[39m c")).toEqual([
      { text: "a ", classes: [] },
      { text: "red", classes: ["ansi-fg-1"] },
      { text: " b ", classes: [] },
      { text: "green", classes: ["ansi-fg-2"] },
      { text: " c", classes: [] },
    ]);
    expect(ansiSpans("\x1b[44;1mx\x1b[22my\x1b[m")).toEqual([
      { text: "x", classes: ["ansi-bg-4", "ansi-bold"] },
      { text: "y", classes: ["ansi-bg-4"] },
    ]);
  });

  it("draws styles: bold, dim, italic, underline, inverse, strike", () => {
    const [span] = ansiSpans("\x1b[1;2;3;4;7;9ms");
    expect(span?.classes).toEqual([
      "ansi-bold",
      "ansi-dim",
      "ansi-italic",
      "ansi-underline",
      "ansi-inverse",
      "ansi-strike",
    ]);
    expect(ansiSpans("\x1b[4mu\x1b[24mn")[1]).toEqual({ text: "n", classes: [] });
  });

  it("draws 256 colours and true colours as the nearest theme colour", () => {
    expect(ansiSpans("\x1b[38;5;196mx")[0]?.classes).toEqual(["ansi-fg-1"]);
    expect(ansiSpans("\x1b[38;2;10;200;20mx")[0]?.classes).toEqual(["ansi-fg-2"]);
    expect(ansiSpans("\x1b[48:5:12mx")[0]?.classes).toEqual(["ansi-bg-4"]);
    expect(basicOf256(9)).toBe(1);
    expect(basicOf256(232)).toBe(0);
    expect(basicOf256(255)).toBe(7);
    expect(nearestBasic(250, 250, 0)).toBe(3);
  });

  it("drops every other code: cursor moves, erase, titles, character sets", () => {
    const text =
      "\x1b[2J\x1b[1;1Hhome\x1b[K \x1b]0;a title\x07ok \x1b]8;;http://x\x1b\\link\x1b(B\x1b";
    expect(ansiSpans(text)).toEqual([{ text: "home ok link", classes: [] }]);
    expect(stripEscapes(text)).toBe("home ok link");
    expect(stripEscapes("\x1b[1;31mER\x1b[0mROR")).toBe("ERROR");
  });

  it("leaves plain text as one span", () => {
    expect(ansiSpans("plain")).toEqual([{ text: "plain", classes: [] }]);
    expect(ansiSpans("")).toEqual([]);
  });
});

describe("TEST-000383-sJpO9KMY: a panel's slots with records open", () => {
  const opened = sortOpened([
    { index: 5, extra: 2 },
    { index: 1, extra: 3 },
    { index: 5, extra: 9 },
    { index: 7, extra: 0 },
  ]);

  it("counts an open record's further lines", () => {
    expect(opened).toEqual([
      { index: 1, extra: 3 },
      { index: 5, extra: 2 },
    ]);
    expect(slotCount(10, opened)).toBe(15);
    expect(slotCount(10, [])).toBe(10);
  });

  it("maps slots to records and lines, and back", () => {
    const expected = [
      [0, 0],
      [1, 0],
      [1, 1],
      [1, 2],
      [1, 3],
      [2, 0],
      [3, 0],
      [4, 0],
      [5, 0],
      [5, 1],
      [5, 2],
      [6, 0],
    ];
    expected.forEach(([index, line], slot) => {
      expect(recordAt(slot, opened)).toEqual({ index, line });
      expect(slotOf(index as number, opened, line)).toBe(slot);
    });
  });
});
