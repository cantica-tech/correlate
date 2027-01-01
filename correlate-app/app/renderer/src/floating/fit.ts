/**
 * How tall a floating dialog's window opens (REQ-000138-sJpO9KMY): as tall as
 * the dialog's content, so that no empty space is left in it. VS Code sizes a
 * window only as it opens it, so the page that opens the dialog measures it
 * first: drawn once out of sight, as the window will show it, and removed.
 */
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

/** The height VS Code's own title bar takes in a dialog's window, in CSS pixels. */
export const TITLE_BAR = 35;

/**
 * The height of the dialog `element` draws in a window `width` wide, in CSS
 * pixels; undefined when it cannot be told. Drawn as markup alone: none of its
 * effects run, so it asks the app nothing, and what it loads is not counted.
 */
export function dialogHeight(element: ReactElement, width: number): number | undefined {
  const box = document.createElement("div");
  box.className = "floating-measure";
  box.inert = true;
  box.style.width = `${width}px`;
  try {
    box.innerHTML = renderToStaticMarkup(element);
    const dialog = box.querySelector("dialog");
    if (!dialog) return undefined;
    // The page's security policy drops the styles written in markup, not these.
    for (const el of box.querySelectorAll<HTMLElement>("[style]"))
      el.style.cssText = el.getAttribute("style") ?? "";
    dialog.open = true;
    document.body.append(box);
    // Nothing is laid out in jsdom: 0.
    return Math.ceil(dialog.getBoundingClientRect().height) || undefined;
  } catch (error) {
    console.warn("A dialog's height could not be measured:", error);
    return undefined;
  } finally {
    box.remove();
  }
}

/**
 * In a dialog's window, which has no room to spare: an error that appears, and
 * the fields a choice brings, are scrolled to, above the dialog's buttons.
 * Returns what stops it.
 */
export function keepInSight(): () => void {
  let said = "";
  const errors = new MutationObserver(() => {
    const shown = [...document.querySelectorAll<HTMLElement>("dialog[open] .error")].find(
      (e) => !e.hidden && e.textContent,
    );
    const now = shown?.textContent ?? "";
    if (now !== said) shown?.scrollIntoView?.({ block: "nearest" });
    said = now;
  });
  errors.observe(document.body, {
    subtree: true,
    childList: true,
    characterData: true,
    attributeFilter: ["hidden"],
  });
  const chosen = (event: Event) => {
    const box = event.target instanceof Element ? event.target.closest("fieldset") : null;
    // Drawn with what the choice brings by the next frame.
    if (box) requestAnimationFrame(() => box.scrollIntoView?.({ block: "nearest" }));
  };
  document.addEventListener("change", chosen);
  return () => {
    errors.disconnect();
    document.removeEventListener("change", chosen);
  };
}
