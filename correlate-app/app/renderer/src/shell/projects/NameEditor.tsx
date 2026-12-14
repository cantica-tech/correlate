/**
 * Naming in place (REQ-000065-sJpO9KMY; design section 4): the editor is
 * modal, so until Enter or Escape the focus stays in it (the sidebar behind
 * a shield ignores the pointer). Enter commits; a refused name keeps the
 * editor open with the reason under it, also said in the status bar's live
 * region by the caller. Escape cancels. The names' rules are the main
 * process's (ADR-000001), so there is one judge of a name.
 */
import { type KeyboardEvent, useEffect, useRef, useState } from "react";

/** The editor's props. */
export interface NameEditorProps {
  initial: string;
  /** What is named, for screen readers: "New project name". */
  label: string;
  /** Commit `name`: null when taken, else the reason it was refused. */
  onCommit: (name: string) => Promise<string | null>;
  onCancel: () => void;
  /** Why the initial name cannot stay, shown at once (an imported archive's name taken). */
  initialError?: string;
}

/** An inline name editor. */
export function NameEditor({ initial, label, onCommit, onCancel, initialError }: NameEditorProps) {
  const [value, setValue] = useState(initial);
  const [error, setError] = useState<string | null>(initialError ?? null);
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const done = useRef(false);

  useEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, []);

  const keys = async (event: KeyboardEvent<HTMLInputElement>) => {
    event.stopPropagation();
    if (event.key === "Escape") {
      event.preventDefault();
      done.current = true;
      onCancel();
      return;
    }
    if (event.key !== "Enter" || busy) return;
    event.preventDefault();
    setBusy(true);
    const refused = await onCommit(value);
    setBusy(false);
    if (refused === null) done.current = true;
    else {
      setError(refused);
      input.current?.focus();
    }
  };

  return (
    <span className="pn-editor">
      <input
        ref={input}
        className="pn-input"
        aria-label={label}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? "pn-editor-error" : undefined}
        value={value}
        maxLength={200}
        spellCheck={false}
        onChange={(event) => {
          setValue(event.target.value);
          setError(null);
        }}
        onKeyDown={(event) => void keys(event)}
        // Modal: the focus comes back until Enter or Escape ends it.
        onBlur={() => {
          if (!done.current) setTimeout(() => input.current?.focus(), 0);
        }}
      />
      {error ? (
        <span id="pn-editor-error" className="pn-error">
          {error}
        </span>
      ) : null}
    </span>
  );
}
