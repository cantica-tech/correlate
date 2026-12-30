/**
 * cttc's sidebar (REQ-000021-sJpO9KMY Requirements 1 to 3), in cttc's markup
 * (`index.html:75-149`, `action-bar.html` for the detached one) so cttc's
 * rules in `shell.css` style it. It draws a layout and reports what the user
 * asks for; the main process keeps the layout. Under the dock controls, the
 * project panels and their toolbar (correlate-sidebar Phase 2,
 * REQ-000064-sJpO9KMY); the Sump and Events sections went to the tree's
 * node menus (Phase 3, REQ-000070-sJpO9KMY).
 */
import type { CSSProperties, ReactNode } from "react";
import { Icon } from "../icons/Icon.js";
import type { LayoutChange, SidebarLayout } from "./bridge.js";
import { inVsCode } from "./host.js";
import { railArrow } from "./rail.js";

export { railArrow };

/** The sidebar's props. */
export interface SidebarProps {
  layout: SidebarLayout;
  /** In the detached window: Bring Back in place of the dock controls. */
  detached?: boolean;
  onChange: (change: LayoutChange) => void;
  /** The toolbar and the project panels (correlate-sidebar Phase 2), under the dock controls. */
  projects?: ReactNode;
}

const DOCKS = [
  { to: "left", label: "◧", title: "Dock left" },
  { to: "right", label: "◨", title: "Dock right" },
] as const;

/** The sidebar. */
export function Sidebar({ layout, detached = false, onChange, projects }: SidebarProps) {
  const style: CSSProperties | undefined =
    !detached && !layout.collapsed && layout.dock !== "detached"
      ? { width: `${layout.width}px` }
      : undefined;
  return (
    <aside
      id="action-bar"
      className={detached ? "detached" : undefined}
      data-collapsed={detached ? undefined : String(layout.collapsed)}
      style={style}
    >
      {/* VS Code places its own side bar: no dock controls there (REQ-000133-sJpO9KMY). */}
      <div className="ab-dock-controls" hidden={inVsCode()}>
        {detached ? (
          <button
            type="button"
            id="ab-redock"
            className="btn-flat"
            title="Bring back into the main window"
            onClick={() => onChange({ dock: layout.lastDock })}
          >
            <Icon name="bring-back" svgClassName="btn-flat-icon" />
            Bring Back
          </button>
        ) : (
          <>
            <button
              type="button"
              id="ab-collapse-toggle"
              className="ab-dock-btn"
              title={layout.collapsed ? "Show sidebar" : "Hide sidebar"}
              aria-expanded={!layout.collapsed}
              onClick={() => onChange({ collapsed: !layout.collapsed })}
            >
              {railArrow(layout)}
            </button>
            {DOCKS.map((d) => (
              <button
                type="button"
                key={d.to}
                className="ab-dock-btn"
                data-dock-to={d.to}
                data-current={String(layout.dock === d.to)}
                title={d.title}
                onClick={() => onChange({ dock: d.to })}
              >
                {d.label}
              </button>
            ))}
            <button
              type="button"
              className="ab-dock-btn ab-dock-popout"
              data-dock-to="detached"
              data-current={String(layout.dock === "detached")}
              title="Detach into its own window"
              onClick={() => onChange({ dock: "detached" })}
            >
              ⧉
            </button>
          </>
        )}
      </div>
      {projects}
    </aside>
  );
}
