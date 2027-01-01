/**
 * A Copy button that says what became of the copy (REQ-000142-sJpO9KMY): its
 * own label does, for a few seconds, so nothing around it moves.
 */
import { useEffect, useState } from "react";
import { Button, type ButtonProps } from "./Button.js";

/** How long the button says what it did, ms. */
export const COPY_SAID_MS = 3000;

/** The button's props: `text` is what it copies; the label and the click are its own. */
export interface CopyButtonProps extends Omit<ButtonProps, "children" | "onClick" | "kind"> {
  text: string;
}

/** What the button says: before a copy, and after one that worked or failed. */
const SAYS = {
  idle: "Copy",
  copied: "Copied to clipboard",
  failed: "Could not copy",
} as const;

/** Copy, then "Copied to clipboard" or "Could not copy" for `COPY_SAID_MS`. */
export function CopyButton({ text, ...rest }: CopyButtonProps) {
  // `at` makes each copy a new state, so a second click starts the time again.
  const [said, setSaid] = useState<{ what: keyof typeof SAYS; at: number }>({
    what: "idle",
    at: 0,
  });
  useEffect(() => {
    if (said.what === "idle") return;
    const timer = setTimeout(() => setSaid({ what: "idle", at: 0 }), COPY_SAID_MS);
    return () => clearTimeout(timer);
  }, [said]);
  const copy = async () => {
    let what: "copied" | "failed" = "failed";
    try {
      if (navigator.clipboard) {
        await navigator.clipboard.writeText(text);
        what = "copied";
      }
    } catch {
      // The system refused the clipboard: said on the button.
    }
    setSaid({ what, at: Date.now() });
  };
  return (
    <Button aria-live="polite" {...rest} onClick={() => void copy()}>
      {SAYS[said.what]}
    </Button>
  );
}
