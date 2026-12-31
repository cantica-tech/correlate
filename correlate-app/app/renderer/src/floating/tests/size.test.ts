/**
 * TEST-000431-sJpO9KMY (FR-000427-sJpO9KMY): a floating dialog's window is
 * the size the dialog gives, never bigger than the screen has room for.
 */
import { expect, it } from "vitest";
import { fitScreen } from "../floating.js";

const size = { width: 640, height: 860 };

it("TEST-000431-sJpO9KMY: keeps the dialog's size where the screen has room", () => {
  expect(fitScreen(size, { availWidth: 1920, availHeight: 1055 })).toEqual(size);
});

it("TEST-000431-sJpO9KMY: is cut to a smaller screen, with a margin", () => {
  expect(fitScreen(size, { availWidth: 1280, availHeight: 700 })).toEqual({
    width: 640,
    height: 660,
  });
});

it("TEST-000431-sJpO9KMY: is left alone where the screen says nothing", () => {
  expect(fitScreen(size, { availWidth: 0, availHeight: 0 })).toEqual(size);
});
