/**
 * Each tab's view state, kept in memory while the tab is in the background
 * (correlate-sidebar Phase 5, REQ-000078-sJpO9KMY; design section 5): only
 * the active tab's view is mounted, so what its components hold (a log
 * panel's search and scroll, the chart's cursor) is kept here by tab and
 * name, and given back when the tab is shown again. Outside a provider (a
 * component alone, the parity pages) it is plain component state.
 */
import { createContext, type ReactNode, useCallback, useContext, useMemo, useState } from "react";

interface TabMemory {
  /** The tab shown. */
  tab: string;
  /** Every tab's values, by `<tab>\u0000<name>`. */
  values: Map<string, unknown>;
}

const Context = createContext<TabMemory | null>(null);

/** Keep the values of the components below under `tab`, in `values` (one map for every tab). */
export function TabMemoryProvider({
  tab,
  values,
  children,
}: {
  tab: string;
  values: Map<string, unknown>;
  children: ReactNode;
}) {
  const memory = useMemo(() => ({ tab, values }), [tab, values]);
  return <Context.Provider value={memory}>{children}</Context.Provider>;
}

/** Forget a closed tab's values. */
export function forgetTab(values: Map<string, unknown>, tab: string): void {
  for (const key of [...values.keys()]) if (key.startsWith(`${tab}\u0000`)) values.delete(key);
}

/**
 * `useState`, remembered for the shown tab under `name`: back on the tab, the
 * value it had. `name` tells apart the values of one tab (a panel's own name).
 */
export function useTabMemory<T>(
  name: string,
  initial: T,
): [T, (next: T | ((previous: T) => T)) => void] {
  const memory = useContext(Context);
  const key = memory ? `${memory.tab}\u0000${name}` : null;
  const [value, setValue] = useState<T>(() =>
    memory && key && memory.values.has(key) ? (memory.values.get(key) as T) : initial,
  );
  const set = useCallback(
    (next: T | ((previous: T) => T)) =>
      setValue((previous) => {
        const v = typeof next === "function" ? (next as (previous: T) => T)(previous) : (next as T);
        if (memory && key) memory.values.set(key, v);
        return v;
      }),
    [memory, key],
  );
  return [value, set];
}

/** The value remembered for the shown tab under `name`, without state (read once at mount). */
export function useRemembered<T>(name: string): { get(): T | undefined; set(v: T): void } {
  const memory = useContext(Context);
  const key = memory ? `${memory.tab}\u0000${name}` : null;
  return useMemo(
    () => ({
      get: () => (memory && key ? (memory.values.get(key) as T | undefined) : undefined),
      set: (v: T) => {
        if (memory && key) memory.values.set(key, v);
      },
    }),
    [memory, key],
  );
}
