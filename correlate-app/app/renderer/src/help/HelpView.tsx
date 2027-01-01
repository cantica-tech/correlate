/**
 * The guides in the main area (REQ-000145-sJpO9KMY), where the data shows:
 * opened by a dialog's question mark on that dialog's section, with the list
 * of guides and a search of them all, to read further. The data stays as it
 * is underneath. While a dialog waits aside, the rest of the window waits
 * with it, as under the dialog itself; the way back is named after it.
 */
import {
  type KeyboardEvent,
  type MouseEvent,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Button } from "../components/index.js";
import { GUIDE_PAGES } from "./guides.generated.js";
import { HelpContext, type HelpPlace } from "./helpContext.js";
import { searchGuides } from "./search.js";
import "./helpview.css";

/** Everything beside `view` and its ancestors, made inert; what undoes it. */
function holdTheRest(view: HTMLElement): () => void {
  const held: HTMLElement[] = [];
  for (let el: HTMLElement | null = view; el && el !== document.body; el = el.parentElement)
    for (const other of el.parentElement?.children ?? [])
      if (other !== el && other instanceof HTMLElement && !other.inert) {
        other.inert = true;
        held.push(other);
      }
  return () => {
    for (const el of held) el.inert = false;
  };
}

/** The help, when it is open in this window. */
export function HelpView() {
  const help = useContext(HelpContext);
  return help.at ? <HelpShown at={help.at} /> : null;
}

/** The help, open at `at`. */
function HelpShown({ at }: { at: HelpPlace }) {
  const { owner, go, close } = useContext(HelpContext);
  const view = useRef<HTMLElement>(null);
  const article = useRef<HTMLElement>(null);
  const [query, setQuery] = useState("");
  const found = useMemo(() => searchGuides(GUIDE_PAGES, query), [query]);
  const guide = GUIDE_PAGES.find((g) => g.file === at.guide) ?? GUIDE_PAGES[0];
  const searching = query.trim() !== "";

  // Before the dialog comes back: nothing around it is inert then.
  const waiting = owner !== null;
  useLayoutEffect(() => {
    if (!waiting || !view.current) return;
    return holdTheRest(view.current);
  }, [waiting]);

  // The section asked for, read from its heading.
  useEffect(() => {
    if (searching) return;
    const box = article.current;
    const heading = at.section
      ? box?.querySelector<HTMLElement>(`[id="${CSS.escape(at.section)}"]`)
      : box?.querySelector<HTMLElement>("h1");
    if (!heading) return;
    heading.tabIndex = -1;
    heading.focus({ preventScroll: true });
    heading.scrollIntoView?.({ block: "start" });
  }, [at, searching]);

  const open = (place: HelpPlace) => {
    setQuery("");
    go(place);
  };
  /** A link of a guide to another, or to a heading. */
  const follow = (event: MouseEvent) => {
    const href = (event.target as HTMLElement).closest?.("a")?.getAttribute("href");
    if (!href || /^[a-z]+:/i.test(href)) return;
    event.preventDefault();
    const [file, section] = href.split("#");
    open({ guide: file || at.guide, ...(section ? { section } : {}) });
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "Escape") return;
    event.stopPropagation();
    if (searching) setQuery("");
    else close();
  };

  return (
    <section id="help-view" ref={view} aria-label="Help" onKeyDown={onKeyDown}>
      <header>
        <Button id="help-close" onClick={close}>
          {owner ? `← Back to ${owner.title}` : "Close Help"}
        </Button>
        <input
          id="help-search"
          type="search"
          aria-label="Search the guides"
          placeholder="Search the guides"
          value={query}
          onChange={(e) => setQuery(e.currentTarget.value)}
        />
      </header>
      <div className="help-body">
        <nav aria-label="Guides">
          <ul>
            {GUIDE_PAGES.map((g) => (
              <li key={g.file}>
                <button
                  type="button"
                  aria-current={!searching && g.file === guide?.file ? "page" : undefined}
                  onClick={() => open({ guide: g.file })}
                >
                  {g.title}
                </button>
              </li>
            ))}
          </ul>
        </nav>
        {searching ? (
          <div className="help-found" role="status">
            <p className="muted">
              {found.length === 0
                ? "Nothing found. Try fewer or other words."
                : `${found.length} section${found.length === 1 ? "" : "s"} found`}
            </p>
            <ul>
              {found.map((f) => (
                <li key={`${f.place.guide}#${f.place.section}`}>
                  <button type="button" onClick={() => open(f.place)}>
                    <strong>{f.title}</strong> <span className="muted">{f.guide}</span>
                    <span className="help-excerpt">{f.excerpt}</span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        ) : (
          // biome-ignore lint/a11y/useKeyWithClickEvents: follows the links in it, which Enter clicks.
          <article
            ref={article}
            key={guide?.file}
            onClick={follow}
            // biome-ignore lint/security/noDangerouslySetInnerHtml: our own guides, built in, their markup shown as text (`build/build-help.js`).
            dangerouslySetInnerHTML={{
              __html: guide?.sections.map((s) => s.html).join("") ?? "",
            }}
          />
        )}
      </div>
    </section>
  );
}
