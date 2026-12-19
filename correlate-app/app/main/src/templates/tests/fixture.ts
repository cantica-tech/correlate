/** What the templates' tests share: a template as Save as Template… makes it. */
import type { SumpTemplate } from "../template.js";

/** A template as Save as Template… makes it. */
export function sample(name = "web"): Omit<SumpTemplate, "id" | "createdAt"> {
  return {
    name,
    image: { kind: "default" },
    sumpPort: 8765,
    sshPort: 22,
    selfFollowed: { containers: ["api"], services: [] },
    streams: [
      {
        kind: "ssh",
        target: "ops@db1",
        port: 2222,
        private: true,
        followed: { containers: ["pg"], services: [] },
      },
      {
        kind: "logsump",
        url: "http://logs:8080",
        dockerHost: "edge",
        private: false,
        followed: { containers: [], services: ["web"] },
      },
    ],
    events: [{ name: "cpu high", stream: "self", match: "any", conditions: [] }],
  };
}
