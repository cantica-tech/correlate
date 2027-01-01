/**
 * What to collect on a host, picked from what runs there: a box to find a
 * container by its name or image, over the checklist. Shared by Add Data
 * Source… (REQ-000147-sJpO9KMY), Add Log Sump… and the setup wizard
 * (REQ-000148-sJpO9KMY).
 */
import { useState } from "react";
import type { Targets } from "./api.js";
import { TargetList } from "./TargetList.js";

/** The picker's props. */
export interface PickTargetsProps {
  /** The question over the list. */
  legend: string;
  targets: Targets;
  checked: ReadonlySet<string>;
  onChange: (checked: Set<string>) => void;
  disabled?: boolean;
}

/** The picker. */
export function PickTargets({ legend, targets, checked, onChange, disabled }: PickTargetsProps) {
  const [find, setFind] = useState("");
  const wanted = find.trim().toLowerCase();
  const has = (text: string) => text.toLowerCase().includes(wanted);
  const shown: Targets = {
    ...targets,
    containers: targets.containers.filter((c) => has(`${c.name} ${c.image}`)),
    services: targets.services?.filter((s) => has(s.name)) ?? null,
  };
  return (
    <fieldset className="keys-box" disabled={disabled}>
      <legend>{legend}</legend>
      <label className="ctl block">
        Find a container
        <input
          id="as-find"
          type="search"
          value={find}
          onChange={(e) => setFind(e.currentTarget.value)}
        />
      </label>
      <div className="as-targets">
        {wanted && shown.containers.length + (shown.services?.length ?? 0) === 0 ? (
          <p className="muted">Nothing there has that name.</p>
        ) : (
          <TargetList
            // What is found only: a collected container that is gone is not said gone by a search.
            targets={{ ...shown, followed: goneOnly(targets) }}
            checked={checked}
            onChange={onChange}
          />
        )}
      </div>
    </fieldset>
  );
}

/** What is collected and runs there no more: the list says it is no longer available. */
function goneOnly({ containers, services, followed }: Targets): Targets["followed"] {
  return {
    containers: followed.containers.filter((n) => !containers.some((c) => c.name === n)),
    services: followed.services.filter((n) => !services?.some((s) => s.name === n)),
  };
}
