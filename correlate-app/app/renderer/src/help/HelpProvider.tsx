/** The Shell's side of the dialogs' help (REQ-000145-sJpO9KMY; `helpContext.ts`). */
import { type ReactNode, useCallback, useMemo, useState } from "react";
import type { ShellBridge } from "../shell/bridge.js";
import { HelpContext, type HelpOwner, type HelpPlace } from "./helpContext.js";
import { TOPICS } from "./topics.js";

/**
 * The help of the dialogs under it. A detached sidebar has no main area: it
 * asks the main window, and its dialogs stay where they are.
 */
export function HelpProvider({
  bridge,
  detached,
  children,
}: {
  bridge: Pick<ShellBridge, "sidebar">;
  detached: boolean;
  children: ReactNode;
}) {
  const [at, setAt] = useState<HelpPlace | null>(null);
  const [owner, setOwner] = useState<HelpOwner | null>(null);
  const show = useCallback(
    (topic: string, asked?: HelpOwner) => {
      const found = TOPICS[topic];
      if (!found) return;
      if (detached) return void bridge.sidebar.action("show-help", { topic });
      setAt({ guide: found.guide, section: found.section });
      setOwner((was) => asked ?? was);
    },
    [bridge, detached],
  );
  const close = useCallback(() => {
    setAt(null);
    setOwner(null);
  }, []);
  const release = useCallback(
    (key: string) => setOwner((was) => (was?.key === key ? null : was)),
    [],
  );
  const api = useMemo(
    () => ({ at, owner, show, go: setAt, close, release }),
    [at, owner, show, close, release],
  );
  return <HelpContext.Provider value={api}>{children}</HelpContext.Provider>;
}
