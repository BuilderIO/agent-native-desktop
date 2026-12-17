// @effect-diagnostics nodeBuiltinImport:off -- The manifest names files inside the pinned runtime and the private profile.
import * as NodePath from "node:path";
import { PYTHON_SOURCE_FOLDER, pythonRuntimeEnv } from "../LocalWebPython.ts";
import type { LocalWebManifest } from "../LocalWebManifest.ts";
import { requirementsLock, socketPatch } from "./comfyuiPins.ts";
import { openWebui } from "./openWebui.ts";

const version = "0.49.0";
const commit = "4cd0211e433881c7b939b136c1286b103988e991";

// Option G adds a three-node graph that makes an image without any model, so a new person can
// press Run at once. It only adds nodes; whatever is on the canvas stays.
export const imageStarterScript = `(() => {
  document.addEventListener("keydown", (event) => {
    if (event.code !== "KeyG" || !event.altKey || event.metaKey || event.ctrlKey) return;
    const app = window.comfyAPI?.app?.app;
    const make = window.LiteGraph?.createNode?.bind(window.LiteGraph);
    if (!app?.graph || !make) return;
    event.preventDefault();
    const bottom = app.graph._nodes.reduce((low, node) => Math.max(low, node.pos[1] + node.size[1]), 0);
    const nodes = ["EmptyImage", "ImageInvert", "PreviewImage"].map((type, index) => {
      const node = make(type);
      app.graph.add(node);
      node.pos = [80 + index * 340, bottom + 80];
      return node;
    });
    nodes[0].connect(0, nodes[1], 0);
    nodes[1].connect(0, nodes[2], 0);
    app.graph.setDirtyCanvas(true, true);
  });
})();
`;

// A small corner note with how long the last run took, from the app's own run events.
export const runTimeScript = `(() => {
  const wait = setInterval(() => {
    const api = window.comfyAPI?.api?.api;
    if (!api) return;
    clearInterval(wait);
    const note = document.createElement("div");
    note.setAttribute("role", "status");
    note.dataset.mod = "run-time";
    note.style.cssText = "position:fixed;left:50%;transform:translateX(-50%);bottom:12px;z-index:1000;padding:4px 10px;border-radius:6px;font:12px sans-serif;background:var(--comfy-menu-bg,#222);color:var(--input-text,#eee);pointer-events:none";
    note.hidden = true;
    document.body.appendChild(note);
    let began = 0;
    const show = (text) => {
      note.textContent = text;
      note.hidden = false;
    };
    const seconds = () => ((performance.now() - began) / 1000).toFixed(1) + " s";
    api.addEventListener("execution_start", (event) => {
      if (event.detail?.replayed) return;
      began = performance.now();
      show("Running");
    });
    api.addEventListener("execution_success", (event) => {
      if (!event.detail?.replayed) show("Last run " + seconds());
    });
    api.addEventListener("execution_error", () => show("Run failed after " + seconds()));
    api.addEventListener("execution_interrupted", () => show("Run stopped after " + seconds()));
  }, 100);
})();
`;

// The page shows a result only while its job is the one running, and it learns which job is its own
// from the reply to the queue request. A quick graph, such as the starter, can finish before that
// reply, and its preview then stays empty. This replays the run's start, results and end, in order,
// right after a late reply. Replays are marked so the run time mod does not count them.
export const earlyResultScript = `(() => {
  const wait = setInterval(() => {
    const api = window.comfyAPI?.api?.api;
    if (!api) return;
    clearInterval(wait);
    const recent = [];
    for (const type of ["execution_start", "executed", "execution_success"])
      api.addEventListener(type, (event) => {
        if (event.detail.replayed) return;
        recent.push([type, event.detail]);
        if (recent.length > 200) recent.shift();
      });
    const queue = api.queuePrompt.bind(api);
    api.queuePrompt = async (...args) => {
      const reply = await queue(...args);
      const early = recent.filter(([, detail]) => detail.prompt_id === reply?.prompt_id);
      if (early.some(([type]) => type === "executed"))
        setTimeout(() => {
          for (const [type, detail] of early)
            api.dispatchCustomEvent(type, { ...detail, replayed: true });
          // The canvas paints only when marked, and the picture is still loading at this point.
          for (const wait of [100, 600, 2000])
            setTimeout(() => window.comfyAPI?.app?.app?.graph?.setDirtyCanvas(true, true), wait);
        }, 0);
      return reply;
    };
  }, 50);
})();
`;

// The graph from the Option G mod, saved as a workflow in the person's own Workflows list so a new
// person can open it and press Run with no model. It is offered once per profile: a deleted copy
// stays deleted, and a file of the same name that already exists is never touched.
export const STARTER_WORKFLOW_FILE = "start-here-no-model.json";
export const starterWorkflow = JSON.stringify(
  {
    id: "5c1e7a52-3f0b-4f5e-9a4e-6f1f0a2c8b11",
    revision: 0,
    last_node_id: 3,
    last_link_id: 2,
    nodes: [
      {
        id: 1,
        type: "EmptyImage",
        pos: [80, 120],
        size: [315, 130],
        flags: {},
        order: 0,
        mode: 0,
        inputs: [],
        outputs: [{ name: "IMAGE", type: "IMAGE", links: [1] }],
        properties: { "Node name for S&R": "EmptyImage" },
        widgets_values: [512, 512, 1, 1993170],
      },
      {
        id: 2,
        type: "ImageInvert",
        pos: [440, 120],
        size: [225, 46],
        flags: {},
        order: 1,
        mode: 0,
        inputs: [{ name: "image", type: "IMAGE", link: 1 }],
        outputs: [{ name: "IMAGE", type: "IMAGE", links: [2] }],
        properties: { "Node name for S&R": "ImageInvert" },
      },
      {
        id: 3,
        type: "PreviewImage",
        pos: [710, 120],
        size: [260, 270],
        flags: {},
        order: 2,
        mode: 0,
        inputs: [{ name: "images", type: "IMAGE", link: 2 }],
        outputs: [],
        properties: { "Node name for S&R": "PreviewImage" },
      },
    ],
    links: [
      [1, 1, 0, 2, 0, "IMAGE"],
      [2, 2, 0, 3, 0, "IMAGE"],
    ],
    groups: [],
    config: {},
    extra: {},
    version: 0.4,
  },
  null,
  2,
);

// ComfyUI publishes no wheel for this commit, so the pinned source archive is unpacked and patched
// to listen on a private socket. It runs on the CPU, bundles no model and starts offline.
export const comfyui: LocalWebManifest = {
  id: "comfyui",
  name: "ComfyUI",
  version,
  repo: "https://github.com/Comfy-Org/ComfyUI",
  license: "GPL-3.0",
  // PyTorch's macOS arm64 wheels in the lock need macOS 14.
  minMacOS: 14,
  // Same interpreter as Open WebUI. PyTorch ships no Intel Mac build.
  release: { arm64: openWebui.release.arm64 },
  python: {
    lock: { text: requirementsLock },
    source: {
      archive: {
        url: `https://github.com/Comfy-Org/ComfyUI/archive/${commit}.tar.gz`,
        bytes: 13_222_074,
        sha256: "800c877a288babad8099e17b68a0f6bc30ebbfda7e6020a50df42881430eeabf",
      },
      patch: socketPatch,
      patched: {
        "server.py": "85163eed6a21215803ad4d9967c3f909a1e0d8210e89717f5754173df493751d",
        "main.py": "30d45a6e7d817ad017f9b07e0a4989353b1cfc501d02dbab368b8e33f581beb0",
        "comfy/cli_args.py": "fd4dc5c3cf1808c8e00e21b5bad31bca526d804409f3d5be3312905539499a96",
        "nodes.py": "22a746f1150fc7806babc2718f95f86b446f65f32af7911907126f8c67b88b25",
      },
    },
  },
  run: {
    args: ({ socket, profile, runtime }) => [
      NodePath.join(runtime, PYTHON_SOURCE_FOLDER, "main.py"),
      "--unix-socket",
      socket,
      "--base-directory",
      NodePath.join(profile, "data"),
      "--cpu",
      "--offline",
      "--disable-auto-launch",
    ],
    env: ({ runtime }) => {
      const env = pythonRuntimeEnv(runtime);
      return {
        ...env,
        PYTHONPATH: [NodePath.join(runtime, PYTHON_SOURCE_FOLDER), env.PYTHONPATH].join(":"),
        HF_HUB_OFFLINE: "1",
        HF_HUB_DISABLE_TELEMETRY: "1",
        DO_NOT_TRACK: "1",
      };
    },
    folders: ["data", "data/custom_nodes"],
    starters: () => ({
      [`data/user/default/workflows/${STARTER_WORKFLOW_FILE}`]: starterWorkflow,
    }),
    ready: "/system_stats",
    websockets: true,
  },
  guest: { blobUrls: true },
  pageFix: earlyResultScript,
  mods: [
    {
      id: "image-starter",
      name: "Image starter",
      description: "Press Option G to add a ready-to-run image graph that needs no model.",
      script: imageStarterScript,
    },
    {
      id: "run-time",
      name: "Run time",
      description: "Show how long your last run took.",
      script: runTimeScript,
    },
  ],
};
