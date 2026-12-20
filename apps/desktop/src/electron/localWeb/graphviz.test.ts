import { describe, expect, it } from "vite-plus/test";
import {
  computeReachableBranch,
  computeShortestDirectedRoute,
  graphvizMods,
  parseGraphvizEdgeTitle,
  type ParsedEdge,
} from "../../../../../agent-native/upstream/packages/mods/desktop/localWeb/graphvizMods.ts";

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
