/**
 * cttc's side of the sidebar's parity check (REQ-000021-sJpO9KMY
 * Requirement 5): cttc's sidebar markup (`index.html:75-149`, and
 * `action-bar.html` for the detached window, at d8a444b), written out as
 * cttc's own code would leave it for a given layout (`data-current`, the
 * rail arrow). Drawn under cttc's own `style.css`, it is what our
 * React sidebar must look like. Since correlate-sidebar's Phase 2
 * (FEAT-000070-sJpO9KMY, ADR-000012) the frame is compared without cttc's
 * flat Preferences, About and Quit entries, which moved to the project
 * toolbar and the menus; the project panels are a new concept, not cttc's.
 * Since Phase 3 (REQ-000070-sJpO9KMY) it is compared without cttc's Sump and
 * Events sections either, whose entries moved to the tree's node menus.
 */
import { ICONS } from "../../renderer/src/icons/icons.generated.js";
import type { SidebarLayout } from "../../renderer/src/shell/bridge.js";
import { railArrow } from "../../renderer/src/shell/rail.js";

const svg = (name: keyof typeof ICONS, cls?: string) =>
  cls ? ICONS[name].replace("<svg ", `<svg class="${cls}" `) : ICONS[name];

/** cttc's markup for this layout; `detached` is the detached window's. */
export function cttcSidebar(layout: SidebarLayout, detached = false): string {
  const dockControls = detached
    ? `<button type="button" id="ab-redock" class="btn-flat" title="Bring back into the main window">${svg("bring-back", "btn-flat-icon")}Bring Back</button>`
    : `<button type="button" id="ab-collapse-toggle" class="ab-dock-btn" title="${layout.collapsed ? "Show sidebar" : "Hide sidebar"}">${railArrow(layout)}</button>` +
      `<button type="button" class="ab-dock-btn" data-dock-to="left" data-current="${layout.dock === "left"}" title="Dock left">◧</button>` +
      `<button type="button" class="ab-dock-btn" data-dock-to="right" data-current="${layout.dock === "right"}" title="Dock right">◨</button>` +
      `<button type="button" class="ab-dock-btn ab-dock-popout" data-dock-to="detached" data-current="${layout.dock === "detached"}" title="Detach into its own window">⧉</button>`;
  const aside = detached
    ? `<aside id="action-bar" class="detached">`
    : `<aside id="action-bar" data-collapsed="${layout.collapsed}">`;
  return `${aside}<div class="ab-dock-controls">${dockControls}</div></aside>`;
}

/**
 * The script that sets the sidebar's width as cttc's `applyActionBarSize`
 * does (`app.js:4502-4511`), through the element's style: the pages' CSP
 * refuses a `style` attribute written as markup, as it would in cttc.
 */
export function cttcWidthScript(layout: SidebarLayout, detached = false): string {
  if (detached || layout.collapsed) return "";
  return `document.getElementById("action-bar").style.width = "${layout.width}px";`;
}
