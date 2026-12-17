// @effect-diagnostics nodeBuiltinImport:off -- Runs the page script against a stand-in app.
import * as NodeVM from "node:vm";
import { expect, it } from "vite-plus/test";
import { comfyui, earlyResultScript, STARTER_WORKFLOW_FILE, starterWorkflow } from "./comfyui.ts";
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
