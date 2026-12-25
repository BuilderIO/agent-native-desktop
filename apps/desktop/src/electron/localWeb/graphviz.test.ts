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
  }) {
    const store = options.storage ?? new Map<string, string>();
    let dot = options.initialDot ?? "digraph G { a -> b }";
    const changeListeners: Array<() => void> = [];
    const windowListeners = new Map<string, Array<(event: unknown) => void>>();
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
    const engineEl = makeSelect(["dot", "neato", "fdp"], "dot");
    const formatEl = makeSelect(["svg", "png-image-element"], "svg");
    const session = {
      getDocument: () => ({ getValue: () => dot }),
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
      },
    };
    const localStorage = {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => {
        if (options.throwOnWrite) throw new Error("QuotaExceededError");
        store.set(key, value);
      },
    };
    const win: Record<string, unknown> = {
      localStorage,
      location: { hash: options.hash ?? "", search: options.search ?? "" },
      addEventListener: (type: string, fn: (event: unknown) => void) => {
        const list = windowListeners.get(type) ?? [];
        list.push(fn);
        windowListeners.set(type, list);
      },
    };
    const context = {
      window: win,
      globalThis: {} as Record<string, unknown>,
      GraphvizOnline: { editor, show_error: showError },
      document: {
        querySelector: (selector: string) =>
          selector === "#engine select"
            ? engineEl
            : selector === "#format select"
              ? formatEl
              : null,
      },
      Event,
      URLSearchParams,
      setInterval: vi.fn(),
      clearInterval: vi.fn(),
    };
    context.globalThis = context;
    NodeVM.runInNewContext(graphvizPersistScript, context);
    return {
      store,
      getDot: () => dot,
      typeDot: (next: string) => {
        dot = next;
        for (const fn of changeListeners) fn();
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

  it("persists DOT edits, engine, and format immediately and restores them on reopen", () => {
    const storage = new Map<string, string>();
    const first = runPage({ storage });
    first.typeDot("digraph { SaveMe -> Last }");
    first.engineEl.value = "neato";
    first.engineEl.dispatchEvent();
    first.formatEl.value = "png-image-element";
    first.formatEl.dispatchEvent();

    expect(storage.get(GRAPHVIZ_DRAFT_STORAGE_KEY)).toBe("digraph { SaveMe -> Last }");
    expect(storage.get(GRAPHVIZ_ENGINE_STORAGE_KEY)).toBe("neato");
    expect(storage.get(GRAPHVIZ_FORMAT_STORAGE_KEY)).toBe("png-image-element");

    const reopened = runPage({ storage });
    expect(reopened.getDot()).toBe("digraph { SaveMe -> Last }");
    expect(reopened.rendered).toHaveBeenCalledWith("digraph { SaveMe -> Last }");
    expect(reopened.engineEl.value).toBe("neato");
    expect(reopened.formatEl.value).toBe("png-image-element");
  });

  it("does not overwrite an explicit shared URL graph with a stored draft", () => {
    const storage = new Map<string, string>([
      [GRAPHVIZ_DRAFT_STORAGE_KEY, "digraph { Stored -> Draft }"],
    ]);
    const page = runPage({
      storage,
      initialDot: "digraph { Shared -> Graph }",
      hash: "#digraph%20%7B%20Shared%20-%3E%20Graph%20%7D",
    });
    expect(page.getDot()).toBe("digraph { Shared -> Graph }");
    expect(page.rendered).not.toHaveBeenCalled();
  });

  it("warns via show_error and vetoes beforeunload when browser storage fails", () => {
    const page = runPage({ throwOnWrite: true });
    page.typeDot("digraph { Unsaved -> Work }");
    expect(page.showError).toHaveBeenCalledWith({
      message: expect.stringMatching(/storage is full or unavailable/i),
    });

    const beforeUnload = { preventDefault: vi.fn(), returnValue: undefined as unknown };
    page.fireWindow("beforeunload", beforeUnload);
    expect(beforeUnload.preventDefault).toHaveBeenCalledOnce();
    expect(beforeUnload.returnValue).toBe("");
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
