import LZString from "lz-string";
import * as NodeVM from "node:vm";
import { describe, expect, it, vi } from "vite-plus/test";
import {
  computeReachableBranch,
  computeShortestDirectedRoute,
  graphvizMods,
  parseGraphvizEdgeTitle,
  type ParsedEdge,
} from "../../../../../agent-native/upstream/packages/mods/desktop/localWeb/graphvizMods.ts";
import {
  graphviz,
  GRAPHVIZ_DRAFT_STORAGE_KEY,
  GRAPHVIZ_ENGINE_STORAGE_KEY,
  GRAPHVIZ_FORMAT_STORAGE_KEY,
  GRAPHVIZ_SHARED_STORAGE_KEY,
  GRAPHVIZ_STORAGE_WARNING_ATTR,
  graphvizPersistScript,
} from "./graphviz.ts";

const sampleEdges: readonly ParsedEdge[] = [
  "start->a0",
  "start->b0",
  "a0->a1",
  "a1->a2",
  "a2->a3",
  "a1->b3",
  "b0->b1",
  "b1->b2",
  "b2->b3",
  "b2->a3",
  "a3->a0",
  "a3->end",
  "b3->end",
]
  .map(parseGraphvizEdgeTitle)
  .filter((e): e is ParsedEdge => e !== null);

describe("Graphviz mods", () => {
  it("parses directed, undirected, and port-qualified edge titles", () => {
    expect(parseGraphvizEdgeTitle("a0->a1")).toEqual({ from: "a0", to: "a1", directed: true });
    expect(parseGraphvizEdgeTitle("nodeA:out->nodeB:in")).toEqual({
      from: "nodeA",
      to: "nodeB",
      directed: true,
    });
    expect(parseGraphvizEdgeTitle("x--y")).toEqual({ from: "x", to: "y", directed: false });
    expect(parseGraphvizEdgeTitle("not-an-edge")).toBeNull();
  });

  it("traces only reachable downstream nodes and edges from a selected node", () => {
    const branch = computeReachableBranch("a0", sampleEdges);
    expect([...branch.nodes].sort()).toEqual(["a0", "a1", "a2", "a3", "b3", "end"]);
    expect(branch.nodes.has("start")).toBe(false);
    expect(branch.nodes.has("b0")).toBe(false);
    expect(branch.nodes.has("b1")).toBe(false);
    expect(branch.nodes.has("b2")).toBe(false);
  });

  it("computes fewest directed edges for shortest route and returns null when unreachable", () => {
    const route = computeShortestDirectedRoute("start", "end", sampleEdges);
    expect(route).not.toBeNull();
    expect(route!.nodes).toEqual(["start", "a0", "a1", "b3", "end"]);
    expect(route!.edgeIndices).toHaveLength(4);
    expect(computeShortestDirectedRoute("end", "start", sampleEdges)).toBeNull();
  });

  it("exposes both independently toggleable Graphviz mods with zero em-dashes", () => {
    expect(graphvizMods.map((m) => m.id)).toEqual(["trace-branch", "shortest-route"]);
    for (const mod of graphvizMods) {
      expect(mod.script).toBeTruthy();
      expect(mod.style).toBeTruthy();
      expect(mod.name).not.toContain("\u2014");
      expect(mod.description).not.toContain("\u2014");
    }
  });
});

describe("Graphviz draft persistence pageFix", () => {
  function runPage(options: {
    storage?: Map<string, string>;
    throwOnWrite?: boolean;
    initialDot?: string;
    hash?: string;
    search?: string;
    historyState?: unknown;
    ready?: boolean;
  }) {
    const store = options.storage ?? new Map<string, string>();
    let throwOnWrite = options.throwOnWrite ?? false;
    let dot = options.initialDot ?? "digraph G { a -> b }";
    let ready = options.ready ?? true;
    const changeListeners: Array<() => void> = [];
    const appListeners = new Map<string, Array<(event: unknown) => void>>();
    const windowListeners = new Map<string, Array<(event: unknown) => void>>();
    const intervals = new Map<number, () => void>();
    let nextIntervalId = 1;
    const banners: Array<{
      attrs: Record<string, string>;
      textContent: string;
      style: { cssText: string };
      remove: () => void;
    }> = [];

    const rendered = vi.fn((next: string) => {
      dot = next;
      for (const listener of changeListeners) listener();
    });
    const showError = vi.fn();
    const makeSelect = (values: string[], initial: string) => {
      const listeners: Array<() => void> = [];
      return {
        value: initial,
        options: values.map((value) => ({ value })),
        addEventListener: (_type: string, fn: () => void) => listeners.push(fn),
        dispatchEvent: () => {
          for (const fn of listeners) fn();
          return true;
        },
      };
    };
    const engineEl = makeSelect(["circo", "dot", "fdp", "neato"], "dot");
    const formatEl = makeSelect(["svg", "png", "json", "xdot", "plain", "ps"], "svg");
    const session = {
      getDocument: () => ({ getValue: () => dot }),
      setValue: (next: string) => {
        dot = next;
        for (const listener of changeListeners) listener();
      },
      setValueAndRenderGraphImmediately: rendered,
      on: (event: string, fn: () => void) => {
        if (event === "change") changeListeners.push(fn);
      },
    };
    const editor = {
      getSession: () => session,
      getValue: () => dot,
      setValue: (next: string) => {
        dot = next;
        for (const listener of changeListeners) listener();
      },
    };
    const localStorage = {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => {
        if (throwOnWrite) throw new Error("QuotaExceededError");
        store.set(key, value);
      },
    };
    const location = {
      href: `http://127.0.0.1/index.html${options.search ?? ""}${options.hash ?? ""}`,
      search: options.search ?? "",
      hash: options.hash ?? "",
    };
    const history: {
      state: unknown;
      pushState: (state: unknown, unused: string, url?: string | URL | null) => void;
      replaceState: (state: unknown, unused: string, url?: string | URL | null) => void;
    } = {
      state: options.historyState ?? null,
      pushState(state, _unused, url) {
        this.state = state;
        if (url) {
          const parsed = new URL(String(url), "http://127.0.0.1/index.html");
          location.href = parsed.toString();
          location.search = parsed.search;
          location.hash = parsed.hash;
        }
      },
      replaceState(state, _unused, url) {
        this.state = state;
        if (url) {
          const parsed = new URL(String(url), "http://127.0.0.1/index.html");
          location.href = parsed.toString();
          location.search = parsed.search;
          location.hash = parsed.hash;
        }
      },
    };
    const win: Record<string, unknown> = {
      localStorage,
      location,
      history,
      addEventListener: (type: string, fn: (event: unknown) => void) => {
        const list = windowListeners.get(type) ?? [];
        list.push(fn);
        windowListeners.set(type, list);
      },
    };
    const graphvizOnline = {
      editor,
      show_error: showError,
      addEventListener: (type: string, fn: (event: unknown) => void) => {
        const list = appListeners.get(type) ?? [];
        list.push(fn);
        appListeners.set(type, list);
      },
      dispatchEvent: (event: { type: string }) => {
        for (const fn of appListeners.get(event.type) ?? []) fn(event);
        return true;
      },
    };
    const body = {
      appendChild: (node: (typeof banners)[number]) => {
        banners.push(node);
        return node;
      },
    };
    const share = new EventTarget();
    const shareUrl = { value: "", style: { display: "none" }, select: vi.fn() };
    const context = {
      URL,
      window: win,
      globalThis: {} as Record<string, unknown>,
      GraphvizOnline: graphvizOnline,
      document: {
        documentElement: {
          classList: { contains: (cls: string) => cls === "ready" && ready },
        },
        body,
        createElement: (_tag: string) => {
          const el = {
            attrs: {} as Record<string, string>,
            textContent: "",
            style: { cssText: "" },
            setAttribute(name: string, value: string) {
              this.attrs[name] = value;
            },
            remove() {
              const idx = banners.indexOf(el);
              if (idx >= 0) banners.splice(idx, 1);
            },
          };
          return el;
        },
        querySelector: (selector: string) => {
          if (selector === "#share") return share;
          if (selector === "#shareurl") return shareUrl;
          if (selector === "#engine select") return engineEl;
          if (selector === "#format select") return formatEl;
          if (selector === `[${GRAPHVIZ_STORAGE_WARNING_ATTR}]`) return banners[0] ?? null;
          return null;
        },
      },
      Event,
      URLSearchParams,
      setInterval: (fn: () => void) => {
        const id = nextIntervalId++;
        intervals.set(id, fn);
        return id;
      },
      clearInterval: (id: number) => {
        intervals.delete(id);
      },
    };
    context.globalThis = context;
    NodeVM.runInNewContext(graphvizPersistScript, context);
    return {
      store,
      banners,
      share,
      shareUrl,
      decode: (value: string) =>
        (
          context.globalThis.LZString as { decompressFromEncodedURIComponent(s: string): string }
        ).decompressFromEncodedURIComponent(value),
      getDot: () => dot,
      setThrowOnWrite: (next: boolean) => {
        throwOnWrite = next;
      },
      setReady: (next: boolean) => {
        ready = next;
      },
      tickIntervals: (count = 1) => {
        for (let i = 0; i < count; i++) {
          for (const fn of Array.from(intervals.values())) fn();
        }
      },
      typeDot: (next: string) => {
        dot = next;
        for (const fn of changeListeners) fn();
      },
      programmaticLoad: (next: string) => {
        session.setValueAndRenderGraphImmediately(next);
      },
      location,
      history,
      engineEl,
      formatEl,
      rendered,
      showError,
      runUpdateState: () => {
        // Mirrors upstream main.js:255-268: pushes hash + ?engine=<val> + { content, engine }.
        const updated = new URL(location.href);
        const content = encodeURIComponent(dot);
        updated.hash = content;
        updated.searchParams.set("engine", engineEl.value);
        history.pushState({ content, engine: engineEl.value }, "", updated.toString());
      },
      reloadState: () => ({
        hash: location.hash,
        search: location.search,
        historyState: history.state,
        initialDot:
          location.hash.length > 1
            ? decodeURIComponent(location.hash.slice(1))
            : "digraph G { a -> b }",
      }),
      runAgain: () => NodeVM.runInNewContext(graphvizPersistScript, context),
      fireWindow: (type: string, event: Record<string, unknown> = {}) => {
        for (const fn of windowListeners.get(type) ?? []) fn(event);
      },
    };
  }

  it("shares the current diagram offline and reads compressed links before the editor starts", () => {
    const page = runPage({ search: "?compressed=old&private=unused" });
    const dot = 'digraph { "🦊" -> "A & B + #" }';
    page.typeDot(dot);
    const upstream = vi.fn();
    page.share.addEventListener("click", upstream);
    page.share.dispatchEvent(new Event("click", { cancelable: true }));
    expect(upstream).not.toHaveBeenCalled();
    expect(page.shareUrl.select).toHaveBeenCalled();
    const link = new URL(page.shareUrl.value);
    expect(link.origin + link.pathname).toBe("https://dreampuf.github.io/GraphvizOnline/");
    expect([...link.searchParams.keys()]).toEqual(["engine", "format", "compressed"]);
    const receiver = runPage({ ready: false });
    expect(link.searchParams.get("compressed")).toBe(LZString.compressToEncodedURIComponent(dot));
    expect(receiver.decode(link.searchParams.get("compressed")!)).toBe(dot);
  });

  it("attaches the persistence script as Graphviz Online's early pageFix", () => {
    expect(graphviz.pageFix).toBe(graphvizPersistScript);
    expect(graphviz.pageFixEarly).toBe(true);
  });

  it("persists DOT edits, real engine, and real format immediately and restores them on reopen", () => {
    const storage = new Map<string, string>();
    const first = runPage({ storage });
    first.typeDot("digraph { SaveMe -> Last }");
    first.engineEl.value = "neato";
    first.engineEl.dispatchEvent();
    first.formatEl.value = "png";
    first.formatEl.dispatchEvent();

    expect(storage.get(GRAPHVIZ_DRAFT_STORAGE_KEY)).toBe("digraph { SaveMe -> Last }");
    expect(storage.get(GRAPHVIZ_ENGINE_STORAGE_KEY)).toBe("neato");
    expect(storage.get(GRAPHVIZ_FORMAT_STORAGE_KEY)).toBe("png");

    const reopened = runPage({ storage });
    expect(reopened.getDot()).toBe("digraph { SaveMe -> Last }");
    expect(reopened.rendered).toHaveBeenCalledWith("digraph { SaveMe -> Last }");
    expect(reopened.engineEl.value).toBe("neato");
    expect(reopened.formatEl.value).toBe("png");
  });

  it("restores newer stored DOT and format over a stale app-written URL hash on reload", () => {
    const storage = new Map<string, string>();
    const dotA = "digraph { A -> Old }";
    const dotB = "digraph { B -> UnrenderedOrBroken";

    const first = runPage({ storage });
    first.typeDot(dotA);
    first.runUpdateState();

    // User types B and switches format to json, then reloads before the 1.5 s render delay updates the hash.
    first.typeDot(dotB);
    first.formatEl.value = "json";
    first.formatEl.dispatchEvent();

    // Reload with the exact hash, search (?engine=dot), and history.state produced by pushState -> B + json win.
    const reloaded = runPage({ storage, ...first.reloadState() });
    expect(reloaded.getDot()).toBe(dotB);
    expect(reloaded.formatEl.value).toBe("json");
  });

  it("keeps the newer rendered hash on reload when storage was full and retries saving it", () => {
    const storage = new Map<string, string>([
      [GRAPHVIZ_DRAFT_STORAGE_KEY, "digraph { Old -> Stored }"],
    ]);
    const page = runPage({ storage });
    page.setThrowOnWrite(true);
    page.typeDot("digraph { New -> RenderedOnly }");
    page.runUpdateState();
    expect(page.banners).toHaveLength(1);
    expect(storage.get(GRAPHVIZ_DRAFT_STORAGE_KEY)).toBe("digraph { Old -> Stored }");

    // Storage recovers before Reload: hash holds the newer rendered graph (anSaved === false), so it wins and saves.
    const reloaded = runPage({ storage, throwOnWrite: false, ...page.reloadState() });
    expect(reloaded.getDot()).toBe("digraph { New -> RenderedOnly }");
    expect(storage.get(GRAPHVIZ_DRAFT_STORAGE_KEY)).toBe("digraph { New -> RenderedOnly }");
    expect(reloaded.banners).toHaveLength(0);
  });

  it("keeps shared links isolated across render + pushState + reload, editing, and late ?url= loads", () => {
    const ownDot = "digraph { Mine -> Safe }";
    const storage = new Map<string, string>([[GRAPHVIZ_DRAFT_STORAGE_KEY, ownDot]]);
    const sharedHash = "#" + encodeURIComponent("digraph { Shared -> Graph }");

    // 1. Open shared #link -> upstream renders & calls pushState(?engine=dot#Shared) -> reload: stays on shared graph.
    const viewed = runPage({
      storage,
      initialDot: "digraph { Shared -> Graph }",
      hash: sharedHash,
    });
    viewed.runUpdateState();
    viewed.fireWindow("pagehide");
    viewed.fireWindow("beforeunload", { preventDefault: vi.fn(), returnValue: undefined });
    expect(storage.get(GRAPHVIZ_DRAFT_STORAGE_KEY)).toBe(ownDot);
    expect(storage.has(GRAPHVIZ_SHARED_STORAGE_KEY)).toBe(false);

    const reloadedViewed = runPage({ storage, ...viewed.reloadState() });
    expect(reloadedViewed.getDot()).toBe("digraph { Shared -> Graph }");
    expect(storage.get(GRAPHVIZ_DRAFT_STORAGE_KEY)).toBe(ownDot);

    // 2. Edit shared link -> pushState mutates search+hash -> reload: edited shared text comes back, own graph untouched.
    reloadedViewed.typeDot("digraph { Shared -> Edited }");
    reloadedViewed.formatEl.value = "ps";
    reloadedViewed.formatEl.dispatchEvent();
    reloadedViewed.runUpdateState();
    expect(storage.get(GRAPHVIZ_DRAFT_STORAGE_KEY)).toBe(ownDot);

    const reloadedEdited = runPage({ storage, ...reloadedViewed.reloadState() });
    expect(reloadedEdited.getDot()).toBe("digraph { Shared -> Edited }");
    expect(reloadedEdited.formatEl.value).toBe("ps");
    expect(storage.get(GRAPHVIZ_DRAFT_STORAGE_KEY)).toBe(ownDot);

    // 3. ?url= link that loads late: edits before or after late fetch stay in the shared slot, never marked own.
    const urlPage = runPage({
      storage,
      initialDot: "digraph G { sample }",
      search: "?url=https://example.com/diagram.dot",
    });
    // Edit before late fetch finishes -> must stay shared, never overwrite own graph.
    urlPage.typeDot("digraph { Early -> EditBeforeFetch }");
    urlPage.runUpdateState();
    expect(storage.get(GRAPHVIZ_DRAFT_STORAGE_KEY)).toBe(ownDot);
    expect((urlPage.history.state as { anOwner?: string }).anOwner).toBe("shared");

    // Late fetch settling via programmaticLoad does not mark own or overwrite own graph.
    const urlPageLate = runPage({
      storage: new Map<string, string>([[GRAPHVIZ_DRAFT_STORAGE_KEY, ownDot]]),
      initialDot: "digraph G { sample }",
      search: "?url=https://example.com/diagram.dot",
    });
    urlPageLate.programmaticLoad("digraph { Late -> Fetch }");
    urlPageLate.runUpdateState();
    urlPageLate.fireWindow("pagehide");
    expect(urlPageLate.store.get(GRAPHVIZ_DRAFT_STORAGE_KEY)).toBe(ownDot);
    expect(urlPageLate.store.has(GRAPHVIZ_SHARED_STORAGE_KEY)).toBe(false);
    expect((urlPageLate.history.state as { anOwner?: string }).anOwner).toBe("shared");

    urlPageLate.typeDot("digraph { Late -> UserEdit }");
    urlPageLate.runUpdateState();
    expect(urlPageLate.store.get(GRAPHVIZ_DRAFT_STORAGE_KEY)).toBe(ownDot);
    const reloadedUrl = runPage({ storage: urlPageLate.store, ...urlPageLate.reloadState() });
    expect(reloadedUrl.getDot()).toBe("digraph { Late -> UserEdit }");
    expect(urlPageLate.store.get(GRAPHVIZ_DRAFT_STORAGE_KEY)).toBe(ownDot);
  });

  it("keeps waiting past 200 ticks until startup marks the page ready", () => {
    const storage = new Map<string, string>([
      [GRAPHVIZ_DRAFT_STORAGE_KEY, "digraph { Slow -> Ready }"],
    ]);
    const page = runPage({ storage, ready: false });
    page.tickIntervals(250);
    expect(page.rendered).not.toHaveBeenCalled();

    page.setReady(true);
    page.tickIntervals(1);
    expect(page.getDot()).toBe("digraph { Slow -> Ready }");
    expect(page.rendered).toHaveBeenCalledTimes(1);
  });

  it("keeps one persistent warning banner and vetoes beforeunload until storage succeeds again", () => {
    const page = runPage({ throwOnWrite: true });
    page.typeDot("digraph { Unsaved -> Work }");
    page.typeDot("digraph { Unsaved -> Work2 }");
    expect(page.banners).toHaveLength(1);
    expect(page.banners[0]!.attrs.role).toBe("alert");
    expect(page.banners[0]!.textContent).toMatch(/storage is full or unavailable/i);
    expect(page.showError).not.toHaveBeenCalled();

    const beforeUnload = { preventDefault: vi.fn(), returnValue: undefined as unknown };
    page.fireWindow("beforeunload", beforeUnload);
    expect(beforeUnload.preventDefault).toHaveBeenCalledOnce();
    expect(beforeUnload.returnValue).toBe("");

    // Once storage recovers and a save succeeds, the banner clears and unload is allowed.
    page.setThrowOnWrite(false);
    page.typeDot("digraph { Recovered -> Saved }");
    expect(page.banners).toHaveLength(0);
    const afterRecovery = { preventDefault: vi.fn(), returnValue: undefined as unknown };
    page.fireWindow("beforeunload", afterRecovery);
    expect(afterRecovery.preventDefault).not.toHaveBeenCalled();
  });

  it("treats an unstamped pushState matching the hash as own work instead of shared", () => {
    const storage = new Map<string, string>([
      [GRAPHVIZ_DRAFT_STORAGE_KEY, "digraph { Stored -> Own }"],
    ]);
    const defaultDot = "digraph G { a -> b }";
    const encoded = encodeURIComponent(defaultDot);
    // Simulate upstream main.js calling pushState({ content, engine }) before pageFix installed.
    const page = runPage({
      storage,
      initialDot: defaultDot,
      hash: "#" + encoded,
      search: "?engine=dot",
      historyState: { content: encoded, engine: "dot" },
    });
    expect(page.getDot()).toBe("digraph { Stored -> Own }");
    page.typeDot("digraph { Stored -> EditedOwn }");
    expect(storage.get(GRAPHVIZ_DRAFT_STORAGE_KEY)).toBe("digraph { Stored -> EditedOwn }");
    expect(storage.has(GRAPHVIZ_SHARED_STORAGE_KEY)).toBe(false);
  });

  it("is idempotent if injected more than once", () => {
    const storage = new Map<string, string>([
      [GRAPHVIZ_DRAFT_STORAGE_KEY, "digraph { Once -> Only }"],
    ]);
    const page = runPage({ storage });
    expect(page.rendered).toHaveBeenCalledTimes(1);
    page.runAgain();
    expect(page.rendered).toHaveBeenCalledTimes(1);
  });
});
