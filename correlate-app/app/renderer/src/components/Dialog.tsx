/**
 * cttc's modal (REQ-000020-sJpO9KMY Requirement 1): a native `<dialog>`,
 * opened with `showModal()` so the page behind it is inert and focus stays
 * inside. Escape closes it, as the browser does and as in cttc, and the
 * owner is told; a click on the backdrop does nothing, as in cttc.
 *
 * Left of its title is the icon of what it is about, as the tree draws it.
 * Beside the title, a question mark says what it is for (REQ-000145-sJpO9KMY,
 * `help/topics.ts`) and opens its guide in the main area; the dialog steps
 * aside meanwhile, closed on screen only, and comes back as it was.
 */
import { type ReactNode, useContext, useEffect, useRef } from "react";
import { DialogHelp } from "../help/DialogHelp.js";
import { HelpContext } from "../help/helpContext.js";
import { Icon, type IconName } from "../icons/Icon.js";

/** The dialog's props. */
export interface DialogProps {
  /** Shown as a modal while true. */
  open: boolean;
  /** Called when the dialog closes on its own (Escape). */
  onClose: () => void;
  /**
   * It stays whatever Escape does, until its owner closes it: while it works,
   * or shows what is shown only once (BUG-000132-sJpO9KMY).
   */
  held?: boolean;
  /** Its title, in an `<h2>`, which also names the dialog; null for none (its panes have theirs). */
  title: ReactNode;
  /**
   * The icon left of the title: its entity's, as in the tree
   * (`projects/nodeIcons.ts`); null for none. Asked of every dialog, so a new
   * one is not left without by mistake.
   */
  icon: IconName | null;
  /** Buttons, right-aligned in `.dlg-actions` below the body. */
  actions?: ReactNode;
  /** An `id` for the element, as cttc's `#dlg-…`. */
  id?: string;
  /** Its help (`help/topics.ts`), when the dialog serves several actions; its `id` otherwise. */
  topic?: string;
  className?: string;
  children?: ReactNode;
}

let counter = 0;

/** What takes the focus in a dialog. */
const FIELDS = "button, input, select, textarea, a[href], [tabindex]";

/** A modal dialog with a title, a body and its buttons. */
export function Dialog({
  open,
  onClose,
  held = false,
  title,
  icon,
  actions,
  id,
  topic = id,
  className,
  children,
}: DialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useRef(`dlg-title-${++counter}`).current;
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const holding = useRef(false);
  holding.current = open && held;

  const help = useContext(HelpContext);
  const helpRef = useRef(help);
  helpRef.current = help;
  const question = useRef<HTMLButtonElement>(null);
  const aside = help.owner?.key === titleId;
  /** Closing to step aside, or stepping back: its owner is not told. */
  const was = useRef({ aside: false, quiet: false });

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    const back = was.current.aside && !aside;
    was.current.aside = aside;
    if (open && !aside && !dialog.open) {
      // Another dialog's help would be left under this one, and inert with it.
      if (helpRef.current.owner) helpRef.current.close();
      dialog.showModal();
      const mark = question.current;
      if (back) mark?.focus();
      // The browser starts on the first button, which is not one to start on.
      else if (mark && document.activeElement === mark)
        [...dialog.querySelectorAll<HTMLElement>(FIELDS)]
          .find((el) => el !== mark && !el.matches(":disabled") && el.offsetParent !== null)
          ?.focus();
    }
    if ((!open || aside) && dialog.open) {
      was.current.quiet = aside;
      dialog.close();
    }
    if (!open && aside) helpRef.current.release(titleId);
  }, [open, aside, titleId]);
  useEffect(() => () => helpRef.current.release(titleId), [titleId]);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    const closed = () => {
      if (was.current.quiet) was.current.quiet = false;
      // The browser lets a second Escape through a refused one.
      else if (holding.current) dialog.showModal();
      else onCloseRef.current();
    };
    const cancel = (event: Event) => {
      if (holding.current && event.target === dialog) event.preventDefault();
    };
    dialog.addEventListener("close", closed);
    dialog.addEventListener("cancel", cancel);
    return () => {
      dialog.removeEventListener("close", closed);
      dialog.removeEventListener("cancel", cancel);
    };
  }, []);

  return (
    <dialog
      ref={ref}
      id={id}
      className={className}
      aria-labelledby={title === null ? undefined : titleId}
    >
      <div className={title === null ? "dlg-title dlg-untitled" : "dlg-title"}>
        {title === null ? null : (
          <h2 id={titleId}>
            {icon === null ? null : <Icon name={icon} className="dlg-icon" />}
            {title}
          </h2>
        )}
        <DialogHelp
          topic={topic}
          button={question}
          onAsk={() =>
            help.show(topic ?? "", {
              key: titleId,
              title: ref.current?.querySelector("h2")?.textContent ?? "the form",
            })
          }
        />
      </div>
      {children}
      {actions ? <div className="dlg-actions">{actions}</div> : null}
    </dialog>
  );
}
