/**
 * Renderer entry point: loads the design tokens and mounts the shell into
 * `#root` of `renderer/index.html`; with `?view=sidebar`, the detached
 * sidebar's window (REQ-000021-sJpO9KMY), or VS Code's Primary Side Bar
 * (REQ-000133-sJpO9KMY, `shell/host.ts`); in VS Code, a floating dialog's
 * window (REQ-000134-sJpO9KMY). Bundled by
 * `build/build-renderer.js`.
 */
import { createRoot } from "react-dom/client";
import { App } from "./App.js";
import { FloatingHost } from "./floating/floating.js";
import { sidebarOnly } from "./shell/host.js";
// cttc's design tokens and base type (br-STYLE-000001-sJpO9KMY), bundled into
// renderer/dist/bundle.css.
import "./theme/tokens.css";
// cttc's rules, every area's, in cttc's own order (build/cttc-css.js).
import "./theme/cttc.generated.css";

const container = document.getElementById("root");
if (!container) {
  throw new Error("renderer/index.html is missing #root");
}
// A floating dialog's window, in VS Code (REQ-000134-sJpO9KMY): that dialog alone.
if (window.correlateHost?.view === "dialog") {
  document.documentElement.classList.add("floating-page");
  createRoot(container).render(<FloatingHost bridge={window.correlate} />);
} else createRoot(container).render(<App detached={sidebarOnly()} />);
