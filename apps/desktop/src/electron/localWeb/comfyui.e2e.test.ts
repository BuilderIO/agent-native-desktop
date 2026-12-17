// @effect-diagnostics globalFetch:off globalTimers:off -- Talks to the real app through its gateway.
// @effect-diagnostics nodeBuiltinImport:off -- Real install and launch of the pinned ComfyUI in a throwaway profile.
import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeZlib from "node:zlib";
import { expect, it, vi } from "vite-plus/test";
import { comfyui, STARTER_WORKFLOW_FILE, starterWorkflow } from "./comfyui.ts";
import { gatewayClient, type OpenApp, runLocalWebE2e } from "./localWebE2e.ts";

vi.mock("../AppTab.ts", () => ({ createAppTab: (app: unknown) => app }));

// Set LOCAL_WEB_E2E=1 on a machine cleared for it. No model, account or provider is involved.
const enabled = process.env.LOCAL_WEB_E2E === "1";

function run(file: string, args: string[]) {
  return new Promise<string>((resolve) => {
    NodeChildProcess.execFile(file, args, (_, stdout) => resolve(stdout));
  });
}

// First pixel of an 8-bit RGB PNG. Every filter type leaves the first pixel as stored.
function firstPixel(png: Buffer) {
  const data: Buffer[] = [];
  for (let at = 8; at < png.length; at += 12 + png.readUInt32BE(at))
    if (png.toString("latin1", at + 4, at + 8) === "IDAT")
      data.push(png.subarray(at + 8, at + 8 + png.readUInt32BE(at)));
  return [...NodeZlib.inflateSync(Buffer.concat(data)).subarray(1, 4)];
}

// The app owns no network socket: only the private Unix socket, which only this user can open.
async function transport(base: string) {
  const line = (await run("/bin/ps", ["-axww", "-o", "pid=,command="]))
    .split("\n")
    .find((entry) => entry.includes(base) && entry.includes("--unix-socket"));
  NodeAssert.ok(line, "app process not found");
  const pid = line.trim().split(" ", 1)[0]!;
  const socket = /--unix-socket (\S+)/.exec(line)![1]!;
  const network = await run("/usr/sbin/lsof", ["-nP", "-a", "-p", pid, "-i"]);
  const unix = await run("/usr/sbin/lsof", ["-nP", "-a", "-p", pid, "-U"]);
  NodeAssert.equal(network.trim(), "");
  NodeAssert.ok(unix.includes(socket));
  const mode = (await NodeFSP.lstat(socket)).mode & 0o777;
  const parent = (await NodeFSP.lstat(NodePath.dirname(socket))).mode & 0o777;
  NodeAssert.equal(mode, 0o600);
  NodeAssert.equal(parent, 0o700);
  return { pid, socket, socketMode: "600", folderMode: "700", networkSockets: 0 };
}

// The app announces each run on its own websocket, addressed by a client id. A run is read back from
// its history only once the app has gone idle again, which is when it writes that history.
async function watchRuns(app: OpenApp) {
  const clientId = NodeCrypto.randomUUID();
  const socket = new WebSocket(`${app.origin.replace(/^http/, "ws")}/ws?clientId=${clientId}`, {
    headers: app.headers,
  } as never);
  const ended = new Set<string>();
  const written = new Set<string>();
  const waiting = new Map<string, { resolve: () => void; reject: (error: Error) => void }>();
  let failure: Error | undefined;
  const fail = (reason: string) => {
    failure ??= new Error(reason);
    for (const { reject } of waiting.values()) reject(failure);
    waiting.clear();
  };
  socket.addEventListener("message", (event) => {
    if (typeof event.data !== "string") return;
    const message = JSON.parse(event.data) as {
      type: string;
      data: { prompt_id?: string; status?: { exec_info?: { queue_remaining?: number } } };
    };
    if (
      (message.type === "execution_success" || message.type === "execution_error") &&
      message.data.prompt_id
    )
      ended.add(message.data.prompt_id);
    if (message.type === "status" && message.data.status?.exec_info?.queue_remaining === 0)
      for (const prompt of ended) {
        written.add(prompt);
        waiting.get(prompt)?.resolve();
        waiting.delete(prompt);
      }
  });
  socket.addEventListener("close", () => fail("The app's websocket closed before the run ended."));
  socket.addEventListener("error", () => fail("The app's websocket failed."));
  try {
    await new Promise<void>((resolve, reject) => {
      socket.addEventListener("open", () => resolve(), { once: true });
      socket.addEventListener(
        "error",
        () => reject(new Error("The app's websocket did not open.")),
        {
          once: true,
        },
      );
    });
  } catch (error) {
    socket.close();
    throw error;
  }
  return {
    clientId,
    settled: (prompt: string) =>
      failure
        ? Promise.reject(failure)
        : written.has(prompt)
          ? Promise.resolve()
          : new Promise<void>((resolve, reject) => waiting.set(prompt, { resolve, reject })),
    close: () => socket.close(),
  };
}

async function proveGraph(app: OpenApp, base: string, evidence: string) {
  const call = (path: string, init: RequestInit = {}) =>
    fetch(app.origin + path, {
      ...init,
      headers: { ...app.headers, ...(init.headers as Record<string, string> | undefined) },
    });
  const graph = {
    "1": {
      class_type: "EmptyImage",
      inputs: { width: 64, height: 64, batch_size: 1, color: 0x336699 },
    },
    "2": { class_type: "ImageInvert", inputs: { image: ["1", 0] } },
    "3": { class_type: "PreviewImage", inputs: { images: ["2", 0] } },
  };
  type Entry = {
    status: { status_str: string; messages: [string, { exception_message?: string }][] };
    outputs: Record<string, { images: { filename: string; subfolder: string; type: string }[] }>;
  };
  const runs = await watchRuns(app);
  try {
    const queue = async (prompt: object) => {
      const queued = await call("/prompt", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ prompt, client_id: runs.clientId }),
      });
      NodeAssert.equal(queued.status, 200);
      return ((await queued.json()) as { prompt_id: string }).prompt_id;
    };
    const finished = async (prompt: string) => {
      await runs.settled(prompt);
      return ((await (await call(`/history/${prompt}`)).json()) as Record<string, Entry>)[prompt];
    };
    const sized = (inputs: object) => ({
      ...graph,
      "1": { ...graph["1"], inputs: { ...graph["1"].inputs, ...inputs } },
    });
    const id = await queue(graph);
    const entry = await finished(id);
    NodeAssert.equal(entry?.status.status_str, "success");
    const image = entry!.outputs["3"]!.images[0]!;
    const png = Buffer.from(
      await (await call(`/view?${new URLSearchParams(image)}`)).arrayBuffer(),
    );
    await NodeFSP.writeFile(NodePath.join(evidence, "inverted.png"), png);
    const pixel = firstPixel(png);
    // ComfyUI truncates float pixels to bytes, so a channel may land one below the exact inverse.
    [0xcc, 0x99, 0x66].forEach((want, channel) =>
      NodeAssert.ok(Math.abs(pixel[channel]! - want) <= 1),
    );
    // A side over the limit is refused when the graph is checked, before any image is allocated.
    const oversized = await call("/prompt", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ prompt: sized({ width: 4104 }) }),
    });
    NodeAssert.equal(oversized.status, 400);
    NodeAssert.match(await oversized.text(), /bigger than max of 4096/);
    // A small batch still runs. A batch whose total is over budget stops before its first tensor.
    NodeAssert.equal(
      (await finished(await queue(sized({ batch_size: 4 }))))?.status.status_str,
      "success",
    );
    const heavy = await finished(await queue(sized({ width: 4096, height: 4096, batch_size: 2 })));
    NodeAssert.equal(heavy?.status.status_str, "error");
    NodeAssert.match(
      JSON.stringify(heavy?.status.messages),
      /Image too large: width x height x batch_size can be at most 16777216 pixels, but 4096 x 4096 x 2 is 33554432/,
    );
    return { prompt: id, pixel, pngBytes: png.length, ...(await transport(base)) };
  } finally {
    runs.close();
  }
}

// oxlint-disable-next-line t3code/no-test-timeout-or-unreasoned-skip -- A real download and install takes minutes and only runs when asked for.
it.skipIf(!enabled)(
  "installs, runs a model-free graph on a private socket, adds the starter mods and undoes them",
  { timeout: 1_500_000 },
  async () => {
    const output = await NodeFSP.mkdtemp(
      NodePath.join(process.env.LOCAL_WEB_E2E_EVIDENCE ?? "/private/tmp", "comfyui-e2e-"),
    );
    await runLocalWebE2e(
      comfyui,
      async ({ open, setMod, base, log }) => {
        let app = await open();
        let client = gatewayClient(app);
        const stock = await client.get("/");
        expect(stock.status).toBe(200);
        expect(stock.text).toContain("/__local-web/app-fix.js");
        for (const mod of comfyui.mods ?? [])
          expect(stock.text).not.toContain(`/__local-web/${mod.id}.`);
        expect((await fetch(app.origin + "/system_stats")).status).toBe(403);
        const proof = await proveGraph(app, NodePath.join(base, comfyui.id), output);
        log.step("ran EmptyImage to ImageInvert to PreviewImage on the CPU", {
          pixel: proof.pixel.join(","),
          socketMode: proof.socketMode,
          folderMode: proof.folderMode,
          networkSockets: proof.networkSockets,
        });

        // The starter workflow is in the person's own list, and an edit of it is never overwritten.
        const saved = `/api/userdata/${encodeURIComponent(`workflows/${STARTER_WORKFLOW_FILE}`)}`;
        const seeded = await client.get(saved);
        expect(seeded.status).toBe(200);
        expect(seeded.text).toBe(starterWorkflow);
        const mine = NodePath.join(
          base,
          comfyui.id,
          "profile/data/user/default/workflows",
          STARTER_WORKFLOW_FILE,
        );
        await NodeFSP.writeFile(mine, `${starterWorkflow}\n`);
        log.step("the model-free starter workflow is listed in the person's Workflows");

        const starters = comfyui.mods ?? [];
        const toggle = async (on: boolean) => {
          await app.stop();
          for (const mod of starters) await setMod(mod.id, on);
          app = await open();
          client = gatewayClient(app);
        };
        await toggle(true);
        const modded = await client.get("/");
        for (const mod of starters) {
          expect(modded.text).toContain(`/__local-web/${mod.id}.js`);
          expect((await client.get(`/__local-web/${mod.id}.js`)).text).toBe(mod.script);
        }
        expect((await client.get(saved)).text).toBe(`${starterWorkflow}\n`);
        await toggle(false);
        const off = (await client.get("/")).text;
        for (const mod of starters) expect(off).not.toContain(`/__local-web/${mod.id}.`);
        // Deleting the starter is final: it does not come back on the next launch.
        await NodeFSP.rm(mine);
        await app.stop();
        app = await open();
        client = gatewayClient(app);
        expect((await client.get(saved)).status).toBe(404);
        log.step("both starter mods served, then removed");
      },
      output,
    );
  },
);
