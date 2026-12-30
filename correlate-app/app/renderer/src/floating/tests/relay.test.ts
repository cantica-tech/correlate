/**
 * TEST-000424-sJpO9KMY (FR-000423-sJpO9KMY): a floating dialog's props cross
 * as JSON, its owner's callbacks are called back, the bridge is the dialog
 * page's own, and what JSON cannot say keeps the dialog in its page.
 */
import { describe, expect, it, vi } from "vitest";
import { NotCarried, Relay, type RelayMessage } from "../relay.js";

/** Two ends wired to each other through JSON, as through the extension. */
function pair(props: () => unknown, ownerBridge?: object, pageBridge?: object) {
  let owner: Relay;
  let page: Relay;
  const wire = (to: () => Relay) => (message: RelayMessage) =>
    void Promise.resolve().then(() => to().receive(JSON.parse(JSON.stringify(message))));
  owner = new Relay(
    wire(() => page),
    ownerBridge,
    props,
  );
  page = new Relay(
    wire(() => owner),
    pageBridge,
  );
  const shown = () =>
    page.decode(JSON.parse(JSON.stringify(owner.encode(props(), [])))) as Record<string, unknown>;
  return { owner, page, shown };
}

describe("TEST-000424-sJpO9KMY: a floating dialog's relay", () => {
  it("carries data, undefined included, and calls the owner's latest callback", async () => {
    const first = vi.fn(() => 1);
    const latest = vi.fn((n: number) => n + 1);
    let props: Record<string, unknown> = {
      open: true,
      sump: { id: "s", tags: [1, null] },
      gone: undefined,
      onClose: first,
    };
    const { shown } = pair(() => props);
    const p = shown();
    expect(p.open).toBe(true);
    expect(p.sump).toEqual({ id: "s", tags: [1, null] });
    expect("gone" in p && p.gone === undefined).toBe(true);
    props = { ...props, onClose: latest };
    expect(await (p.onClose as (n: number) => Promise<number>)(41)).toBe(42);
    expect(first).not.toHaveBeenCalled();
    // The same stub each time: a dialog's effects do not run again for it.
    expect(shown().onClose).toBe(p.onClose);
  });

  it("BUG-000125-sJpO9KMY: a button's click event does not stop its callback", async () => {
    const onClose = vi.fn((..._args: unknown[]) => "closed");
    const { shown } = pair(() => ({ onClose }));
    const click = shown().onClose as (event: unknown) => Promise<string>;
    // React's event, and the DOM's: `onClick={onClose}` passes the first.
    class SyntheticEvent {
      nativeEvent = new Event("click");
    }
    expect(await click(new SyntheticEvent())).toBe("closed");
    expect(await click(new Event("click"))).toBe("closed");
    expect(onClose.mock.calls).toEqual([[undefined], [undefined]]);
  });

  it("hands functions over both ways: a listener is called back, an unsubscribe called", async () => {
    const stop = vi.fn();
    let heard: ((v: string) => void) | undefined;
    const props = {
      subscribe: (listener: (v: string) => void) => {
        heard = listener;
        return stop;
      },
    };
    const { shown } = pair(() => props);
    const got: string[] = [];
    const unsubscribe = (shown().subscribe as (l: (v: string) => void) => () => void)((v) =>
      got.push(v),
    );
    await vi.waitFor(() => expect(heard).toBeDefined());
    heard?.("hello");
    await vi.waitFor(() => expect(got).toEqual(["hello"]));
    unsubscribe();
    await vi.waitFor(() => expect(stop).toHaveBeenCalledOnce());
  });

  it("gives the dialog its own page's bridge, a method keeping its object", async () => {
    const ownerBridge = { sump: { request: vi.fn() } };
    const pageBridge = {
      sump: {
        base: "page",
        request(this: { base: string }) {
          return this.base;
        },
      },
    };
    const props = { bridge: ownerBridge, request: ownerBridge.sump.request };
    const { shown } = pair(() => props, ownerBridge, pageBridge);
    const p = shown();
    expect(p.bridge).toBe(pageBridge);
    expect((p.request as () => string)()).toBe("page");
    expect(ownerBridge.sump.request).not.toHaveBeenCalled();
  });

  it("refuses what JSON cannot say, so that the dialog stays in its page", () => {
    const relay = new Relay(
      () => {},
      undefined,
      () => ({}),
    );
    class Thing {}
    const loop: Record<string, unknown> = {};
    loop.self = loop;
    for (const bad of [new Thing(), loop, { $$typeof: Symbol.for("react.element") }, Number.NaN])
      expect(() => relay.encode({ bad }, [])).toThrow(NotCarried);
  });

  it("fails what still waits when the dialog closes", async () => {
    const relay = new Relay(() => {}, undefined);
    const answer = relay.call({ handle: 1 }, []);
    relay.reset();
    await expect(answer).rejects.toThrow("the dialog closed");
  });
});
