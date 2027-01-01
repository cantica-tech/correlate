/**
 * Comparing what a container wrote (its Docker log) with what the Sump
 * kept of it, line by line.
 */

/**
 * Which of `expected` (`{ ts, text }` from Docker) reached `got` (the
 * Sump's records). Lines within `edgeS` seconds of the window's start, or
 * `lagS` of its end (a relay's delay), are left out of the count.
 * `mode` "equal" wants each line as a line of a record: a record holds the
 * lines a container wrote in one go (br-RECORD-000005-sJpO9KMY), Docker one
 * line each; "contains" wants it inside some record (a relay that wraps it,
 * as Filebeat's JSON does).
 */
export function compare(expected, got, { since, until, edgeS = 3, lagS = 3, mode = "equal" }) {
  const from = since.getTime() + edgeS * 1000;
  const to = until.getTime() - lagS * 1000;
  const wanted = expected.filter((l) => {
    const t = Date.parse(l.ts);
    return t >= from && t <= to;
  });
  const missing = [];
  if (mode === "equal") {
    const pool = new Map();
    for (const r of got) {
      for (const text of r.text.split("\n")) pool.set(text, (pool.get(text) ?? 0) + 1);
    }
    for (const l of wanted) {
      const n = pool.get(l.text) ?? 0;
      if (n > 0) pool.set(l.text, n - 1);
      else missing.push(l);
    }
  } else {
    const texts = got.map((r) => r.text);
    for (const l of wanted) {
      const escaped = JSON.stringify(l.text).slice(1, -1);
      if (!texts.some((t) => t.includes(l.text) || t.includes(escaped))) missing.push(l);
    }
  }
  const seen = new Set();
  const twice = [];
  for (const r of got) {
    const key = `${r.ts}|${r.text}`;
    if (seen.has(key)) twice.push(r);
    seen.add(key);
  }
  return { wanted: wanted.length, got: got.length, missing, duplicates: twice.length, twice };
}

/** One line saying how a comparison went. */
export function describe(name, c) {
  const miss = c.missing.length
    ? `; missing ${c.missing.length}, e.g. ${JSON.stringify(c.missing[0].text.slice(0, 100))}`
    : "";
  return `${name}: Docker wrote ${c.wanted} line(s) in the window, the Sump has ${c.got} record(s)${miss}${c.duplicates ? `; ${c.duplicates} kept twice, e.g. ${c.twice[0].ts} ${JSON.stringify(c.twice[0].text.slice(0, 100))}` : ""}`;
}
