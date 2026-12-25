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
  GRAPHVIZ_OWN_HASH_KEY,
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
    const win: Record<string, unknown> = {
      localStorage,
      location: { hash: options.hash ?? "", search: options.search ?? "" },
      history: { state: options.historyState ?? null },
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
    const context = {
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
      triggerUpdateState: () => {
        graphvizOnline.dispatchEvent({ type: "updateState" });
      },
      engineEl,
      formatEl,
      rendered,
      showError,
      runAgain: () => NodeVM.runInNewContext(graphvizPersistScript, context),
      fireWindow: (type: string, event: Record<string, unknown> = {}) => {
        for (const fn of windowListeners.get(type) ?? []) fn(event);
      },
    };
  }

  it("attaches the persistence script as Graphviz Online's pageFix", () => {
    expect(graphviz.pageFix).toBe(graphvizPersistScript);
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
    const hashA = "#" + encodeURIComponent(dotA);

    const first = runPage({ storage });
    first.typeDot(dotA);
    first.triggerUpdateState();
    expect(storage.get(GRAPHVIZ_OWN_HASH_KEY)).toBe(hashA);

    // User types B and changes format to json, then reloads before the 1.5 s render delay updates the hash.
    first.typeDot(dotB);
    first.formatEl.value = "json";
    first.formatEl.dispatchEvent();

    // Reload with stale #A and history.state from updateState -> stored B and json must win.
    const reloadedWithState = runPage({
      storage,
      initialDot: dotA,
      hash: hashA,
      historyState: { content: encodeURIComponent(dotA), engine: "dot" },
    });
    expect(reloadedWithState.getDot()).toBe(dotB);
    expect(reloadedWithState.formatEl.value).toBe("json");

    // Reopen at stale #A even without history.state -> matched via own-hash marker, B still wins.
    const reopenedOwnHash = runPage({ storage, initialDot: dotA, hash: hashA });
    expect(reopenedOwnHash.getDot()).toBe(dotB);
    expect(reopenedOwnHash.formatEl.value).toBe("json");
  });

  it("keeps the user's own stored graph untouched across viewing, failed loading, and editing a shared link", () => {
    const ownDot = "digraph { Mine -> Safe }";
    const storage = new Map<string, string>([[GRAPHVIZ_DRAFT_STORAGE_KEY, ownDot]]);
    const sharedHash = "#" + encodeURIComponent("digraph { Shared -> Graph }");

    // Opening a shared link and closing without editing leaves own storage untouched.
    const viewed = runPage({
      storage,
      initialDot: "digraph { Shared -> Graph }",
      hash: sharedHash,
    });
    expect(viewed.getDot()).toBe("digraph { Shared -> Graph }");
    expect(viewed.rendered).not.toHaveBeenCalled();
    viewed.fireWindow("pagehide");
    viewed.fireWindow("beforeunload", { preventDefault: vi.fn(), returnValue: undefined });
    expect(storage.get(GRAPHVIZ_DRAFT_STORAGE_KEY)).toBe(ownDot);
    expect(storage.has(GRAPHVIZ_SHARED_STORAGE_KEY)).toBe(false);

    // Editing a shared link stores in the separate shared slot and never overwrites the own graph.
    viewed.typeDot("digraph { Shared -> Edited }");
    expect(storage.get(GRAPHVIZ_DRAFT_STORAGE_KEY)).toBe(ownDot);
    expect(JSON.parse(storage.get(GRAPHVIZ_SHARED_STORAGE_KEY)!)).toMatchObject({
      link: sharedHash,
      dot: "digraph { Shared -> Edited }",
    });
    const reloadedShared = runPage({
      storage,
      initialDot: "digraph { Shared -> Graph }",
      hash: sharedHash,
    });
    expect(reloadedShared.getDot()).toBe("digraph { Shared -> Edited }");

    // A ?url=... link whose fetch settles late or fails never overwrites own storage.
    const urlPage = runPage({
      storage,
      initialDot: "digraph G { sample }",
      search: "?url=https://example.com/diagram.dot",
    });
    urlPage.programmaticLoad("digraph { Late -> Fetch }");
    urlPage.fireWindow("pagehide");
    expect(storage.get(GRAPHVIZ_DRAFT_STORAGE_KEY)).toBe(ownDot);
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
