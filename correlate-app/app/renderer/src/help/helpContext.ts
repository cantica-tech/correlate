/**
 * Asking for a dialog's help (REQ-000145-sJpO9KMY): the guide opens in the
 * main area, where the data shows, and the dialog that asked steps aside
 * until it is closed, everything typed in it kept. Apart from its provider
 * (`HelpProvider.tsx`) so that the shared dialog can ask.
 */
import { createContext } from "react";

/** Where the help is open. */
export interface HelpPlace {
  /** The guide's file. */
  guide: string;
  /** A heading's address in it. */
  section?: string;
}

/** The dialog that stepped aside for its help. */
export interface HelpOwner {
  /** That dialog, and no other. */
  key: string;
  /** Its title, as the way back names it. */
  title: string;
}

/** The help, as components ask for it. */
export interface HelpApi {
  /** Where it is open here; null when it is not, or opens in another window. */
  at: HelpPlace | null;
  /** The dialog aside until the help closes. */
  owner: HelpOwner | null;
  /** Open a dialog's help (`topics.ts`); the dialog steps aside only when it opens in its own window. */
  show: (topic: string, owner?: HelpOwner) => void;
  /** Go to another place in the guides. */
  go: (place: HelpPlace) => void;
  /** Close it; the dialog comes back. */
  close: () => void;
  /** That dialog is gone: the help stays, with nothing to go back to. */
  release: (key: string) => void;
}

/** Without a Shell (a component alone), there is nowhere to open it. */
export const HelpContext = createContext<HelpApi>({
  at: null,
  owner: null,
  show: () => {},
  go: () => {},
  close: () => {},
  release: () => {},
});
