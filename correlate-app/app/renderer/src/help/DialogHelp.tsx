/**
 * The question mark beside a dialog's title (REQ-000145-sJpO9KMY): its
 * summary on hover or focus, the dialog's guide when pressed.
 */
import { type RefObject, useId, useState } from "react";
import { TOPICS } from "./topics.js";
import "./dialoghelp.css";

/** The summary's width, in CSS pixels, and the room kept around it. */
const TIP = { width: 300, margin: 8 };

/** The question mark's props. */
export interface DialogHelpProps {
  /** The dialog's help (`TOPICS`); nothing is drawn for one without. */
  topic: string | undefined;
  onAsk: () => void;
  button: RefObject<HTMLButtonElement | null>;
}

/** The question mark, and its summary while it is pointed at or focused. */
export function DialogHelp({ topic, onAsk, button }: DialogHelpProps) {
  const tipId = useId();
  const [tip, setTip] = useState<{ left: number; top: number } | null>(null);
  const found = topic === undefined ? undefined : TOPICS[topic];
  if (!found) return null;
  // Over the dialog, whose edges would cut it off; within the window.
  const show = () => {
    const at = button.current?.getBoundingClientRect();
    if (!at) return;
    const most = window.innerWidth - TIP.width - TIP.margin;
    setTip({ left: Math.max(TIP.margin, Math.min(at.left, most)), top: at.bottom + 6 });
  };
  const hide = () => setTip(null);
  return (
    <>
      <button
        ref={button}
        type="button"
        className="dlg-help"
        aria-label="Help"
        aria-describedby={tip ? tipId : undefined}
        onMouseEnter={show}
        onMouseLeave={hide}
        onFocus={show}
        onBlur={hide}
        onClick={() => {
          hide();
          onAsk();
        }}
      >
        ?
      </button>
      {tip ? (
        <span id={tipId} role="tooltip" className="dlg-help-tip" style={tip}>
          {found.summary} <span className="dlg-help-more muted">Click for more information</span>
        </span>
      ) : null}
    </>
  );
}
