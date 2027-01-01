/**
 * What is rarely changed, folded under its words (REQ-000148-sJpO9KMY). `start`
 * shows it from the beginning, as when something in it is already chosen;
 * from then on only the user opens and folds it.
 */
import { type ReactNode, useState } from "react";

export function More({
  id,
  summary,
  start = false,
  children,
}: {
  id: string;
  summary: string;
  start?: boolean;
  children: ReactNode;
}) {
  const [first] = useState(start);
  return (
    <details id={id} className="as-more" open={first}>
      <summary>{summary}</summary>
      {children}
    </details>
  );
}
