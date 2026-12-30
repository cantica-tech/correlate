/**
 * Renderer entry point: loads the design tokens and mounts the shell into
 * `#root` of `renderer/index.html`; with `?view=sidebar`, the detached
 * sidebar's window (REQ-000021-sJpO9KMY), or VS Code's Primary Side Bar
 * (REQ-000133-sJpO9KMY, `shell/host.ts`). Bundled by
 * `build/build-renderer.js`.
 */
import { createRoot } from "react-dom/client";
import { App } from "./App.js";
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
createRoot(container).render(<App detached={sidebarOnly()} />);
