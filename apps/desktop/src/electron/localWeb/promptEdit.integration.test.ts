// oxlint-disable effecttsgo/node-builtin-import -- Runs a stand-in app from a disposable folder, the way a launch does.
// oxlint-disable effecttsgo/global-fetch -- The test calls the loopback gateway the way the app's own tab does.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { createLocalWebApp } from "../LocalWebApp.ts";
import type { LocalWebManifest } from "../LocalWebManifest.ts";
import { unpackPinnedTool } from "../T3BuildTools.ts";
import { createLocalWebApps } from "./index.ts";
import { memos } from "./memos.ts";

vi.mock("../AppTab.ts", () => ({ createAppTab: (app: unknown) => app }));
vi.mock("../T3BuildTools.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../T3BuildTools.ts")>()),
  unpackPinnedTool: vi.fn(),
}));

// A stand-in notes app on the private socket. It stands in for Memos only: no gate is opened and
// no real release is fetched. Painting needs a real guest window, so the page text is what we check.
const script = `#!${process.execPath}
const http = require("node:http");
const at = process.argv.indexOf("--unix-sock");
http.createServer((req, res) => {
  if (req.url === "/healthz") return res.end("ok");
  res.writeHead(200, { "content-type": "text/html" });
  res.end("<html><head></head><body><textarea></textarea></body></html>");
}).listen(process.argv[at + 1]);
process.on("SIGTERM", () => process.exit(0));
`;
const release = {
  url: "https://example.test/app.tar.gz",
  bytes: 1000,
  sha256: "a".repeat(64),
  extract: ["app"],
  entry: "app",
  entrySha256: NodeCrypto.createHash("sha256").update(script).digest("hex"),
};
const standIn: LocalWebManifest = {
  ...memos,
  release: { arm64: release, x64: release },
  run: { args: ({ socket }) => ["--unix-sock", socket], ready: "/healthz" },
};

let root = "";
const stops: Array<() => Promise<void>> = [];
beforeEach(async () => {
  root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "prompt edit "));
  vi.mocked(unpackPinnedTool).mockReset();
  vi.mocked(unpackPinnedTool).mockImplementation(async (stage) => {
    await NodeFSP.writeFile(NodePath.join(stage, "archive"), "archive");
    await NodeFSP.writeFile(NodePath.join(stage, "app"), script);
  });
});
afterEach(async () => {
  for (const stop of stops.splice(0)) await stop();
  await NodeFSP.rm(root, { recursive: true, force: true });
});

// One launch of the app, as opening its tab does. Nothing carries over except the folder.
async function open() {
  const app = createLocalWebApp(NodePath.join(root, "memos"), standIn);
  const server = await (
    app.tab as unknown as {
      start(signal: AbortSignal): Promise<{
        origin: string;
        url: string;
        guest: { headers: Record<string, string> };
        stop(): Promise<void>;
      }>;
    }
  ).start(new AbortController().signal);
  stops.push(server.stop);
  const get = async (path: string) => {
    const response = await fetch(new URL(path, server.origin), {
      headers: { ...server.guest.headers, accept: "text/html" },
    });
    return { status: response.status, body: await response.text() };
  };
  return { get, stop: server.stop };
}

// The same steps the chat's apply tool takes through the shared source actions.
function chat() {
  const apps = createLocalWebApps((id) => NodePath.join(root, id));
  const step = (action: string, workspace?: string, reviewedPatch?: string) =>
    apps.edit(action, "memos", { workspace, reviewedPatch }) as Promise<{
      workspace?: string;
      patch?: string;
      applied?: boolean;
    }>;
  return { step };
}

it("chat edit applies, shows on reload, survives a cold reopen, and Undo restores the original", async () => {
  const stock = await open();
  const original = (await stock.get("/")).body;
  expect(original).not.toContain("/__local-web/custom.css");

  // Prompt in the default chat: the agent writes the change in its workspace, then applies it.
  const first = chat();
  const { workspace = "" } = await first.step("localWebEditWorkspace");
  const css = "textarea{font-size:1.4em}";
  await NodeFSP.writeFile(NodePath.join(workspace, "mod.css"), css);
  const { patch = "" } = await first.step("editorReview", workspace);
  expect(await first.step("editorApplyDraft", workspace, patch)).toEqual({ applied: true });

  // The tab reloads: the page now links the change and the gateway serves it.
  await stock.stop();
  const changed = await open();
  const page = (await changed.get("/")).body;
  expect(page).toContain('<link rel="stylesheet" href="/__local-web/custom.css">');
  expect(await changed.get("/__local-web/custom.css")).toEqual({ status: 200, body: css });
  expect(page.replace(/<link[^>]*custom\.css">/, "")).toBe(original);

  // Quit and cold reopen with fresh objects: the change is still there.
  await changed.stop();
  const reopened = await open();
  expect((await reopened.get("/")).body).toBe(page);
  expect((await reopened.get("/__local-web/custom.css")).body).toBe(css);

  // Undo from a fresh process, then the next launch is the original page again.
  await chat().step("editorRollback");
  await reopened.stop();
  const undone = await open();
  expect((await undone.get("/")).body).toBe(original);
  expect((await undone.get("/__local-web/custom.css")).status).toBe(404);
});
