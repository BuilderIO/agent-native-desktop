// @effect-diagnostics nodeBuiltinImport:off -- Runs the page script against a stand-in app.
import * as NodeVM from "node:vm";
import { expect, it } from "vite-plus/test";
import { comfyui, earlyResultScript, STARTER_WORKFLOW_FILE, starterWorkflow } from "./comfyui.ts";
import { workflowComparison } from "../../../../../agent-native/upstream/packages/mods/desktop/localWeb/comfyuiMods.ts";
import { socketPatch } from "./comfyuiPins.ts";

const context = { socket: "/tmp/anw-x/s", profile: "/profile", runtime: "/runtime", secret: "s" };

it("runs only on Apple silicon with macOS 14 or later", () => {
  expect(comfyui.release.x64).toBeUndefined();
  expect(comfyui.minMacOS).toBe(14);
});

it("keeps ComfyUI offline, on the CPU and on its private socket", () => {
  const args = comfyui.run.args(context);
  expect(args).toEqual(
    expect.arrayContaining(["--unix-socket", "/tmp/anw-x/s", "--cpu", "--offline"]),
  );
  expect(args).toContain("--disable-auto-launch");
  expect(args.some((arg) => arg === "--listen" || arg === "--port")).toBe(false);
});

it("limits image sides, batch totals and decoded pixels before anything is allocated", () => {
  expect(comfyui.python?.source?.patched["nodes.py"]).toMatch(/^[0-9a-f]{64}$/);
  const hunk = socketPatch.split("--- a/nodes.py")[1] ?? "";
  expect(hunk).toContain("-MAX_RESOLUTION=16384");
  expect(hunk).toContain("+MAX_RESOLUTION=4096");
  expect(hunk).toContain("+MAX_PIXELS=MAX_RESOLUTION*MAX_RESOLUTION");
  expect(hunk).toContain("+Image.MAX_IMAGE_PIXELS=MAX_PIXELS");
  // The total is checked in EmptyImage before its first tensor is created.
  const guard = hunk.indexOf("+        if width * height * batch_size > MAX_PIXELS:");
  expect(guard).toBeGreaterThan(-1);
  expect(guard).toBeLessThan(hunk.indexOf("dtype = comfy.model_management.intermediate_dtype()"));
});

it("offers one model-free starter workflow in the person's own Workflows list", () => {
  const files = comfyui.run.starters?.(context) ?? {};
  expect(Object.keys(files)).toEqual([`data/user/default/workflows/${STARTER_WORKFLOW_FILE}`]);
  const graph = JSON.parse(starterWorkflow) as {
    nodes: {
      id: number;
      type: string;
      inputs: { link: number | null }[];
      outputs: { links?: number[] }[];
    }[];
    links: [number, number, number, number, number, string][];
  };
  expect(graph.nodes.map((node) => node.type)).toEqual([
    "EmptyImage",
    "ImageInvert",
    "PreviewImage",
  ]);
  // Every link joins an existing output to the input that names it, and no node needs a model.
  for (const [id, from, , to] of graph.links) {
    expect(graph.nodes.find((node) => node.id === from)!.outputs[0]!.links).toContain(id);
    expect(graph.nodes.find((node) => node.id === to)!.inputs[0]!.link).toBe(id);
  }
  expect(starterWorkflow).not.toMatch(/ckpt|safetensors|CheckpointLoader|LoraLoader/i);
});

// A stand-in for the page's app: events fire while the queue request is still waiting for its reply.
async function queueWith(early: readonly string[]) {
  const listeners: Record<string, ((event: { detail: object }) => void)[]> = {};
  const replayed: [string, boolean][] = [];
  const timers: (() => void)[] = [];
  const emit = (type: string, detail: object) =>
    (listeners[type] ?? []).forEach((listener) => listener({ detail }));
  const api = {
    addEventListener: (type: string, listener: (event: { detail: object }) => void) =>
      (listeners[type] ??= []).push(listener),
    dispatchCustomEvent: (type: string, detail: { replayed?: boolean }) => {
      replayed.push([type, detail.replayed === true]);
      emit(type, detail);
    },
    queuePrompt: async () => {
      for (const type of early) emit(type, { prompt_id: "mine" });
      emit("executed", { prompt_id: "someone-else" });
      return { prompt_id: "mine" };
    },
  };
  let start = () => {};
  NodeVM.runInNewContext(earlyResultScript, {
    window: { comfyAPI: { api: { api } } },
    setInterval: (run: () => void) => ((start = run), 1),
    clearInterval: () => {},
    setTimeout: (run: () => void) => timers.push(run),
  });
  start();
  await api.queuePrompt();
  while (timers.length) timers.shift()!();
  return replayed;
}

it("replays a run that finished before the queue reply, in order and marked", async () => {
  expect(comfyui.pageFix).toBe(earlyResultScript);
  expect(await queueWith(["execution_start", "executed", "execution_success"])).toEqual([
    ["execution_start", true],
    ["executed", true],
    ["execution_success", true],
  ]);
});

it("replays nothing when no result arrived early", async () => {
  expect(await queueWith(["execution_start"])).toEqual([]);
});

interface MenuExtension {
  getNodeMenuItems?: (node: object) => { content: string; callback: () => void }[];
  menuCommands?: { path: string[] }[];
  commands?: { label: string; function: () => void }[];
}

function loadMods(trace: boolean, compare: boolean) {
  const extensions: MenuExtension[] = [];
  const keys = new Set<(event: { key: string }) => void>();
  const canvas = {
    selectedItems: new Set<unknown>(),
    selectNodes(nodes: object[]) {
      this.selectedItems = new Set(nodes);
    },
    deselectAll() {
      this.selectedItems.clear();
    },
  };
  const app = { canvas, registerExtension: (entry: MenuExtension) => extensions.push(entry) };
  for (const mod of comfyui.mods ?? []) {
    if (!(mod.id === "trace-inputs" ? trace : compare)) continue;
    let start = () => {};
    NodeVM.runInNewContext(mod.script!, {
      setInterval: (run: () => void) => ((start = run), 1),
      clearInterval: () => {},
      window: {
        comfyAPI: { app: { app } },
        addEventListener: (_: string, listener: (event: { key: string }) => void) =>
          keys.add(listener),
        removeEventListener: (_: string, listener: (event: { key: string }) => void) =>
          keys.delete(listener),
      },
    });
    start();
  }
  return { extensions, canvas, keys };
}

it.each([
  [false, false],
  [true, false],
  [false, true],
  [true, true],
])("registers only enabled ComfyUI commands (trace %s, compare %s)", (trace, compare) => {
  const { extensions, canvas, keys } = loadMods(trace, compare);
  expect(extensions).toHaveLength(Number(trace) + Number(compare));
  expect(keys.size).toBe(0);
  expect(canvas.selectedItems.size).toBe(0);
  const workflow = extensions.find((e) => e.commands);
  expect(workflow?.menuCommands?.[0]?.path).toEqual(compare ? ["Workflow"] : undefined);
  expect(workflow?.commands?.[0]?.label).toBe(compare ? "Compare workflows" : undefined);
  const source = { inputs: [{}], getInputNode: (): object => root };
  const branch = { inputs: [{}], getInputNode: () => source };
  const root = { inputs: [{}, {}], getInputNode: (i: number) => (i ? source : branch) };
  const action = extensions.find((e) => e.getNodeMenuItems)?.getNodeMenuItems?.(root)[0];
  expect(action?.content).toBe(trace ? "Trace inputs" : undefined);
  action?.callback();
  expect(canvas.selectedItems.size).toBe(trace ? 3 : 0);
  for (const listener of keys) listener({ key: "Escape" });
  expect(canvas.selectedItems.size).toBe(0);
  expect(keys.size).toBe(0);
});

it("compares matching frontend nodes by ID, ignoring link IDs, layout, and ambiguous matches", () => {
  const sampler = { id: 7, type: "KSampler", widgets_values: [42, "fixed", 8, "euler"] };
  const source = { id: 8, type: "Source" };
  const current = { nodes: [sampler, source], links: [[1, 8, 0, 7, 0]] };
  const graph = {
    serialize: () => current,
    getNodeById: () => ({
      widgets: ["seed", "control_after_generate", "steps", "sampler_name"].map((name) => ({
        name,
      })),
      inputs: [{ name: "model" }],
    }),
  };
  const compare = (revision: object): unknown =>
    NodeVM.runInNewContext(workflowComparison + "\ndifferences(graph,revision)", {
      graph,
      revision,
    });
  const changed = { ...sampler, widgets_values: [10, "randomize", 12, "heun"] };
  const links = [{ id: 9, origin_id: 8, origin_slot: 1, target_id: 7, target_slot: 0 }];
  expect(compare({ nodes: [source, changed], links })).toMatchObject([
    { label: "Seed", before: 42, after: 10 },
    { label: "Steps", before: 8, after: 12 },
    { label: "Sampler", before: "euler", after: "heun" },
    { label: "model", before: "#8 · output 1", after: "#8 · output 2" },
  ]);
  expect(
    compare({ nodes: [source, { ...sampler, pos: [9, 5] }], links: [[22, 8, 0, 7, 0]] }),
  ).toEqual([]);
  for (const nodes of [
    [source, changed, { ...sampler, id: "7" }],
    [source, { ...changed, type: "Other" }],
    [source, { ...changed, id: 27 }],
  ]) {
    expect(compare({ nodes, links })).toEqual([]);
  }
  expect(compare({ nodes: current.nodes, links: [...links, ...links] })).toEqual([]);
  expect(() => compare({ prompt: {} })).toThrow();
});
