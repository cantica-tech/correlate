/**
 * Whether a Sump can be installed on this computer (br-CONN-000006-sJpO9KMY):
 * asked by Add Log Sump… and the setup wizard each time they come to where a
 * Sump goes, so Docker started meanwhile is seen.
 */
import { useEffect, useState } from "react";
import type { ShellBridge } from "./bridge.js";

/**
 * Docker on this computer: refused by the user, being asked, not answering,
 * or answering. Only the last lets a Sump be installed here
 * (br-CONN-000006-sJpO9KMY).
 */
export type DockerHere = "refused" | "checking" | "absent" | "ready";

/** Why no Sump can be installed on this computer: beside the choice, and as its page's problem. */
export const NO_LOCAL: Record<Exclude<DockerHere, "ready">, { note: string; problem: string }> = {
  refused: { note: "Docker is not used here", problem: "Docker is not used on this computer." },
  checking: {
    note: "checking for Docker…",
    problem: "Still checking for Docker on this computer: try again in a moment.",
  },
  absent: {
    note: "Docker does not answer here",
    problem: "Docker does not answer on this computer: start it, or choose a host over SSH.",
  },
};

/** Docker here, asked while `open` and again whenever `again` changes. */
export function useDockerHere(bridge: ShellBridge, open: boolean, again: unknown): DockerHere {
  const [refused, setRefused] = useState(false);
  /** Whether Docker answers here; null until it was asked. */
  const [answers, setAnswers] = useState<boolean | null>(null);
  useEffect(() => {
    if (!open) return;
    setAnswers(null);
    void bridge.preferences?.docker?.().then((d) => setRefused(d.refused));
  }, [open, bridge]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `again` asks again.
  useEffect(() => {
    if (!open) return;
    let current = true;
    const answer = (docker: boolean) => {
      if (current) setAnswers(docker);
    };
    // An older main process has no plan: the install itself checks Docker.
    if (!bridge.sump.plan) answer(true);
    else
      bridge.sump.plan().then(
        (p) => answer(p.docker),
        () => answer(false),
      );
    return () => {
      current = false;
    };
  }, [open, bridge, again]);
  if (refused) return "refused";
  return answers === null ? "checking" : answers ? "ready" : "absent";
}
