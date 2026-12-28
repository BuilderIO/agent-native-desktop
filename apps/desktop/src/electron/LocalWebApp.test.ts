// oxlint-disable effecttsgo/node-builtin-import -- Each launch runs a stand-in app from a real profile folder.
// oxlint-disable effecttsgo/global-fetch -- The test calls the loopback gateway the way the app's own tab does.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import {
  createLocalWebApp,
  createLocalWebModStore,
  installLocalWebRuntime,
  localWebEnv,
  privateSocketDirectory,
  seedProfileFiles,
  seedStarterFiles,
  stopLocalWebRuntime,
} from "./LocalWebApp.ts";
import { LOCAL_WEB_TOKEN_HEADER } from "./LocalWebGateway.ts";
import { answerMods } from "../../../../agent-native/upstream/packages/mods/desktop/localWeb/openWebuiMods.ts";
import type { LocalWebManifest } from "./LocalWebManifest.ts";
import { svgedit } from "./localWeb/svgedit.ts";
import { unpackPinnedTool } from "./T3BuildTools.ts";

vi.mock("./AppTab.ts", () => ({ createAppTab: (app: unknown) => app }));
vi.mock("./T3BuildTools.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./T3BuildTools.ts")>()),
  unpackPinnedTool: vi.fn(),
}));

// A stand-in app: it answers on the private socket and reports how it was started.
const script = `#!${process.execPath}
const http = require("node:http");
const at = process.argv.indexOf("--unix-sock");
if (process.argv.includes("--helper")) require("node:fs").writeFileSync("helper.pid", String(require("node:child_process").spawn(process.execPath, ["-e", "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000);"], { stdio: "ignore" }).pid));
http.createServer((req, res) => {
  if (req.url === "/healthz") { if (globalThis.sick) { res.writeHead(502); return res.end("bad gateway"); } return res.end("ok"); }
  if (req.url === "/sick") { globalThis.sick = true; return res.end("sick"); }
  if (req.url === "/well") { globalThis.sick = false; return res.end("well"); }
  if (req.url === "/exit") process.exit(1);
  res.writeHead(200, { "content-type": "text/html" });
  res.end("<html><head></head><body>" + JSON.stringify({ cookie: req.headers.cookie ?? "", home: process.env.HOME, args: process.argv.slice(2), env: Object.keys(process.env).sort() }) + "</body></html>");
}).listen(process.argv[at + 1]);
process.on("SIGTERM", () => { if (!process.argv.includes("--ignore-term")) process.exit(0); });
`;
const digest = NodeCrypto.createHash("sha256").update(script).digest("hex");
const release = {
  url: "https://example.test/app.tar.gz",
  bytes: 1000,
  sha256: "a".repeat(64),
  extract: ["app"],
  entry: "app",
  entrySha256: digest,
};
const manifest: LocalWebManifest = {
  id: "memos",
  name: "Notes",
  version: "1.2.3",
  repo: "https://example.test/notes",
  license: "MIT",
  release: { arm64: release, x64: release },
  run: {
    args: ({ socket, profile }) => [
      "--unix-sock",
      socket,
      "--data",
      NodePath.join(profile, "data"),
    ],
    folders: ["data"],
    ready: "/healthz",
    upstreamHeaders: ({ secret }) => ({ cookie: `owned=${secret}` }),
    hiddenCookies: ["owned"],
  },
  mods: [{ id: "hello", name: "Hello", description: "", script: "window.hello = 1;" }],
};

let base = "";
const stops: Array<() => Promise<void>> = [];
beforeEach(async () => {
  base = NodePath.join(await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "localweb-")), "memos");
  vi.mocked(unpackPinnedTool).mockReset();
  vi.mocked(unpackPinnedTool).mockImplementation(async (stage) => {
    await NodeFSP.writeFile(NodePath.join(stage, "archive"), "archive");
    await NodeFSP.writeFile(NodePath.join(stage, "app"), script);
  });
});
afterEach(async () => {
  vi.unstubAllEnvs();
  for (const stop of stops.splice(0)) await stop();
  await NodeFSP.rm(NodePath.dirname(base), { recursive: true, force: true });
});

const start = (app = createLocalWebApp(base, manifest)) =>
  (
    app.tab as unknown as {
      start(signal: AbortSignal): Promise<{
        origin: string;
        url: string;
        guest: {
          storage: string;
          headers: Record<string, string>;
          blobUrls?: boolean;
          exportExtensions?: readonly string[];
          savePicker?: { extension?: string };
          downloadFilenames?: readonly string[];
          imageDataExtensions?: readonly string[];
          allowedReadOrigins?: readonly string[];
        };
        exited: Promise<void>;
        health: () => Promise<"up" | "down">;
        stop(): Promise<void>;
      }>;
    }
  )
    .start(new AbortController().signal)
    .then((server) => {
      stops.push(server.stop);
      return server;
    });

const page = async (server: Awaited<ReturnType<typeof start>>) => {
  const response = await fetch(server.url, {
    headers: { ...server.guest.headers, accept: "text/html" },
  });
  return response.text();
};

it("installs the pinned entry once, keeps the whole folder, and never leaves the archive behind", async () => {
  const before = vi.fn();
  await installLocalWebRuntime(manifest, base, new AbortController().signal, before);
  expect(before).toHaveBeenCalledTimes(1);
  expect(vi.mocked(unpackPinnedTool).mock.calls[0]![1]).toEqual({
    title: "Notes",
    url: release.url,
    bytes: 1000,
    hash: release.sha256,
  });
  const folder = NodePath.join(base, "runtime", "1.2.3");
  const entries = (await NodeFSP.readdir(NodePath.join(base, "runtime"))).filter((name) =>
    name.startsWith(".setup-"),
  );
  expect(entries).toEqual([]);
  expect(await NodeFSP.readdir(folder)).toEqual(["app"]);
  expect((await NodeFSP.stat(NodePath.join(folder, "app"))).mode & 0o777).toBe(0o700);
  await installLocalWebRuntime(manifest, base, new AbortController().signal);
  expect(unpackPinnedTool).toHaveBeenCalledTimes(1);
});

it("refuses an entry whose digest differs from the pin and cleans up", async () => {
  vi.mocked(unpackPinnedTool).mockImplementation(async (stage) => {
    await NodeFSP.writeFile(NodePath.join(stage, "app"), "tampered");
  });
  await expect(
    installLocalWebRuntime(manifest, base, new AbortController().signal),
  ).rejects.toThrow("The tool checksum did not match.");
  const runtime = NodePath.join(base, "runtime");
  expect(await NodeFSP.readdir(runtime)).toEqual([]);
});

it("refuses a release that names a path outside its folder", async () => {
  const hostile = { ...release, entry: "../escape" };
  await expect(
    installLocalWebRuntime(
      { ...manifest, release: { arm64: hostile, x64: hostile } },
      base,
      new AbortController().signal,
    ),
  ).rejects.toThrow("The release names a path outside its folder.");
});

it("keeps the app inside its own profile and off the person's configuration", () => {
  const env = localWebEnv("/profile");
  expect(env.HOME).toBe("/profile/home");
  for (const key of [
    "XDG_DATA_HOME",
    "XDG_CONFIG_HOME",
    "XDG_STATE_HOME",
    "XDG_CACHE_HOME",
    "TMPDIR",
  ])
    expect(env[key]?.startsWith("/profile/")).toBe(true);
  expect(Object.keys(env).toSorted()).toEqual([
    "HOME",
    "LANG",
    "PATH",
    "SHELL",
    "TMPDIR",
    "XDG_CACHE_HOME",
    "XDG_CONFIG_HOME",
    "XDG_DATA_HOME",
    "XDG_STATE_HOME",
  ]);
});

it("starts on a private socket behind the token gateway and cleans up on stop", async () => {
  process.env.MEMOS_PORT = "9999";
  const server = await start();
  const body = JSON.parse(/<body>(.*)<\/body>/.exec(await page(server))![1]!) as {
    cookie: string;
    home: string;
    args: string[];
    env: string[];
  };
  const socket = body.args[1]!;
  expect(socket.startsWith(NodeOS.tmpdir())).toBe(true);
  expect(Buffer.byteLength(socket)).toBeLessThan(90);
  expect((await NodeFSP.stat(NodePath.dirname(socket))).mode & 0o777).toBe(0o700);
  const profile = NodePath.join(await NodeFSP.realpath(base), "profile");
  expect(body.home.startsWith(profile + NodePath.sep)).toBe(true);
  expect(body.args[3]).toBe(NodePath.join(profile, "data"));
  expect((await NodeFSP.stat(body.args[3]!)).isDirectory()).toBe(true);
  // The person's own environment never reaches the app.
  expect(body.env.some((name) => name.startsWith("MEMOS_"))).toBe(false);
  expect(body.cookie).toMatch(/^owned=[\w-]+$/);
  expect((await fetch(server.url)).status).toBe(403);
  expect(Object.keys(server.guest.headers)).toEqual([LOCAL_WEB_TOKEN_HEADER]);
  await server.stop();
  await expect(NodeFSP.stat(NodePath.dirname(socket))).rejects.toThrow();
  await expect(fetch(server.url, { headers: server.guest.headers })).rejects.toThrow();
  delete process.env.MEMOS_PORT;
});

it("reports the health of the server it launched: down on a 502 while alive, up on recovery, down after exit", async () => {
  const server = await start();
  const ask = (path: string) => fetch(server.origin + path, { headers: server.guest.headers });
  expect(await server.health()).toBe("up");
  await ask("/sick");
  expect(await server.health()).toBe("down");
  await ask("/well");
  expect(await server.health()).toBe("up");
  await ask("/exit").catch(() => undefined);
  await server.exited;
  expect(await server.health()).toBe("down");
  await server.stop();
});

it("force-stops an app that ignores the stop signal and still removes its private socket", async () => {
  const stuck: LocalWebManifest = {
    ...manifest,
    run: { ...manifest.run, args: (context) => [...manifest.run.args(context), "--ignore-term"] },
  };
  const server = await start(createLocalWebApp(base, stuck));
  const body = JSON.parse((await page(server)).replace(/^.*<body>|<\/body>.*$/g, "")) as {
    args: string[];
  };
  const folder = NodePath.dirname(body.args[1]!);
  await server.stop();
  await expect(NodeFSP.stat(folder)).rejects.toThrow();
  await expect(fetch(server.url, { headers: server.guest.headers })).rejects.toThrow();
});

it("stops the app together with a helper it started that ignores the stop signal", async () => {
  const withHelper: LocalWebManifest = {
    ...manifest,
    run: { ...manifest.run, args: (context) => [...manifest.run.args(context), "--helper"] },
  };
  const server = await start(createLocalWebApp(base, withHelper));
  const pidFile = NodePath.join(await NodeFSP.realpath(base), "profile", "helper.pid");
  const helper = Number(
    await vi.waitFor(async () => {
      const text = await NodeFSP.readFile(pidFile, "utf8");
      expect(text).not.toBe("");
      return text;
    }),
  );
  const alive = () => {
    try {
      process.kill(helper, 0);
      return true;
    } catch {
      return false;
    }
  };
  try {
    expect(alive()).toBe(true);
    await server.stop();
    await expect.poll(alive, { timeout: 1_000 }).toBe(false);
  } finally {
    if (alive()) process.kill(helper, "SIGKILL");
  }
});

it("recovers after the app exits on its own: stopping still cleans up and it starts again", async () => {
  const first = await start();
  const body = JSON.parse((await page(first)).replace(/^.*<body>|<\/body>.*$/g, "")) as {
    args: string[];
  };
  const folder = NodePath.dirname(body.args[1]!);
  await fetch(`${first.origin}/exit`, { headers: first.guest.headers }).catch(() => undefined);
  await first.exited;
  await first.stop();
  await expect(NodeFSP.stat(folder)).rejects.toThrow();
  const second = await start();
  expect(second.origin).toBe(first.origin);
  expect(await page(second)).toContain("<body>");
});

it("reopens at the same origin so the page keeps its browser storage", async () => {
  const first = await start();
  const origin = first.origin;
  await first.stop();
  expect((await start()).origin).toBe(origin);
});

it("adds a mod only after it is turned on, and turning it off restores the stock page", async () => {
  const app = createLocalWebApp(base, manifest);
  expect(await app.mods()).toEqual([
    { id: "hello", name: "Hello", description: "", enabled: false },
  ]);
  expect(await page(await start(app))).not.toContain("/__local-web/");
  await app.setMod("hello", true);
  expect((await app.mods())[0]!.enabled).toBe(true);
  expect(await page(await start(app))).toContain('<script defer src="/__local-web/hello.js">');
  await app.setMod("hello", false);
  expect(await page(await start(app))).not.toContain("/__local-web/");
  await expect(app.setMod("nope", true)).rejects.toThrow("Unknown mod.");
});

it("persists sibling choices submitted together and recovers the exact set after restart", async () => {
  const catalog = async () =>
    ["check-anchors", "check-overlaps"].map((id) => ({ id, name: id, description: "" }));
  const store = createLocalWebModStore(base, catalog);
  await Promise.all([store.setMod("check-anchors", true), store.setMod("check-overlaps", true)]);
  expect((await createLocalWebModStore(base, catalog).enabled()).map((mod) => mod.id)).toEqual([
    "check-anchors",
    "check-overlaps",
  ]);
  await store.setMod("check-anchors", false);
  expect((await store.enabled()).map((mod) => mod.id)).toEqual(["check-overlaps"]);
});

it("offers changes written to the app's custom folder as one more mod", async () => {
  const app = createLocalWebApp(base, manifest);
  const custom = NodePath.join(base, "custom");
  await NodeFSP.mkdir(custom, { recursive: true });
  await NodeFSP.writeFile(NodePath.join(custom, "mod.css"), "body{color:red}");
  expect((await app.mods()).map((mod) => [mod.id, mod.enabled])).toEqual([
    ["hello", false],
    ["custom", false],
  ]);
  await app.setMod("custom", true);
  expect(await page(await start(app))).toContain(
    '<link rel="stylesheet" href="/__local-web/custom.css">',
  );
  await NodeFSP.writeFile(NodePath.join(custom, "mod.css"), "x".repeat(256 * 1024 + 1));
  expect((await app.mods()).map((mod) => mod.id)).toEqual(["hello"]);
});

it("removes only the installed release, never the notes", async () => {
  const app = createLocalWebApp(base, manifest);
  await installLocalWebRuntime(manifest, base, new AbortController().signal);
  const profile = NodePath.join(base, "profile");
  await NodeFSP.mkdir(profile, { recursive: true });
  await NodeFSP.writeFile(NodePath.join(profile, "notes.db"), "notes");
  await (app.tab as unknown as { remove(): Promise<void> }).remove();
  await expect(NodeFSP.stat(NodePath.join(base, "runtime"))).rejects.toThrow();
  expect(await NodeFSP.readFile(NodePath.join(profile, "notes.db"), "utf8")).toBe("notes");
});

it("falls back to a short private folder when the temporary folder is too long for a socket", async () => {
  const long = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "l-"));
  const deep = NodePath.join(long, "x".repeat(60), "y".repeat(60));
  await NodeFSP.mkdir(deep, { recursive: true });
  const saved = process.env.TMPDIR;
  process.env.TMPDIR = deep;
  let folder: string | undefined;
  try {
    const result = await privateSocketDirectory();
    folder = result.folder;
    expect(result.socket.startsWith("/tmp/anw-")).toBe(true);
    expect(Buffer.byteLength(result.socket)).toBeLessThanOrEqual(90);
    expect((await NodeFSP.stat(folder)).mode & 0o777).toBe(0o700);
    expect(await NodeFSP.readdir(deep)).toEqual([]);
  } finally {
    if (saved === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = saved;
    if (folder) await NodeFSP.rm(folder, { recursive: true, force: true });
    await NodeFSP.rm(long, { recursive: true, force: true });
  }
});

it("offers a starter file once: a deleted one stays deleted, an edited or pre-existing one is never overwritten", async () => {
  const profile = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "starter-"));
  const mine = NodePath.join(profile, "workflows", "start.json");
  try {
    await seedStarterFiles(profile, { "workflows/start.json": "starter" });
    expect(await NodeFSP.readFile(mine, "utf8")).toBe("starter");
    expect((await NodeFSP.stat(NodePath.join(profile, ".starters.json"))).mode & 0o777).toBe(0o600);

    await NodeFSP.writeFile(mine, "edited");
    await seedStarterFiles(profile, { "workflows/start.json": "starter" });
    expect(await NodeFSP.readFile(mine, "utf8")).toBe("edited");

    await NodeFSP.rm(mine);
    await seedStarterFiles(profile, { "workflows/start.json": "starter" });
    await seedStarterFiles(profile, { "workflows/start.json": "starter" });
    await expect(NodeFSP.stat(mine)).rejects.toThrow();

    // A file that is already there when a starter first appears counts as seeded, even if deleted later.
    await NodeFSP.writeFile(NodePath.join(profile, "workflows", "other.json"), "theirs");
    await seedStarterFiles(profile, { "workflows/other.json": "starter" });
    expect(await NodeFSP.readFile(NodePath.join(profile, "workflows", "other.json"), "utf8")).toBe(
      "theirs",
    );
    await NodeFSP.rm(NodePath.join(profile, "workflows", "other.json"));
    await seedStarterFiles(profile, { "workflows/other.json": "starter" });
    await expect(NodeFSP.stat(NodePath.join(profile, "workflows", "other.json"))).rejects.toThrow();

    // A new starter in a later release is still offered once.
    await seedStarterFiles(profile, {
      "workflows/start.json": "starter",
      "workflows/new.json": "n",
    });
    expect(await NodeFSP.readFile(NodePath.join(profile, "workflows", "new.json"), "utf8")).toBe(
      "n",
    );
    await expect(NodeFSP.stat(mine)).rejects.toThrow();

    // A marker that cannot be trusted seeds nothing and is left exactly as it is.
    const marker = NodePath.join(profile, ".starters.json");
    const keep = async (content: string) => {
      await NodeFSP.rm(marker, { recursive: true, force: true });
      await NodeFSP.writeFile(marker, content);
      await seedStarterFiles(profile, {
        "workflows/start.json": "starter",
        "workflows/more.json": "m",
      });
      await expect(NodeFSP.stat(mine)).rejects.toThrow();
      await expect(
        NodeFSP.stat(NodePath.join(profile, "workflows", "more.json")),
      ).rejects.toThrow();
      expect(await NodeFSP.readFile(marker, "utf8")).toBe(content);
    };
    await keep("not json");
    await keep('{"handled":["workflows/start.json"]}');
    await keep('["workflows/start.json", 7]');
    await NodeFSP.rm(marker);
    await NodeFSP.mkdir(marker);
    await seedStarterFiles(profile, { "workflows/start.json": "starter" });
    expect((await NodeFSP.stat(marker)).isDirectory()).toBe(true);
    await expect(NodeFSP.stat(mine)).rejects.toThrow();
    await NodeFSP.rm(marker, { recursive: true });

    // An app with no starters does no work at all.
    const quiet = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "starter-none-"));
    try {
      await seedStarterFiles(quiet, {});
      expect(await NodeFSP.readdir(quiet)).toEqual([]);
    } finally {
      await NodeFSP.rm(quiet, { recursive: true, force: true });
    }
  } finally {
    await NodeFSP.rm(profile, { recursive: true, force: true });
  }
});

it("always adds an app's page fix, without listing it as a mod", async () => {
  const app = createLocalWebApp(base, { ...manifest, pageFix: "window.fixed = 1;" });
  const server = await start(app);
  expect(await page(server)).toContain("/__local-web/app-fix.js");
  expect((await app.mods()).map((mod) => mod.id)).toEqual(["hello"]);
});

it("does not put a starter file back when the app is launched again after the person deleted it", async () => {
  const app = createLocalWebApp(base, {
    ...manifest,
    run: { ...manifest.run, starters: () => ({ "data/starter.txt": "starter" }) },
  });
  const file = NodePath.join(base, "profile", "data", "starter.txt");
  await start(app);
  expect(await NodeFSP.readFile(file, "utf8")).toBe("starter");
  for (const stop of stops.splice(0)) await stop();
  await NodeFSP.rm(file);
  await start(app);
  await expect(NodeFSP.stat(file)).rejects.toThrow();
});

it("seeds profile files once, keeps the person's edits, and never follows a link", async () => {
  const profile = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "seed-"));
  try {
    await seedProfileFiles(profile, { "config/app.xml": "first", "top.txt": "top" });
    expect(await NodeFSP.readFile(NodePath.join(profile, "config/app.xml"), "utf8")).toBe("first");
    expect((await NodeFSP.stat(NodePath.join(profile, "config/app.xml"))).mode & 0o777).toBe(0o600);
    await NodeFSP.writeFile(NodePath.join(profile, "config/app.xml"), "edited");
    await seedProfileFiles(profile, { "config/app.xml": "second" });
    expect(await NodeFSP.readFile(NodePath.join(profile, "config/app.xml"), "utf8")).toBe("edited");

    const outside = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "outside-"));
    await NodeFSP.symlink(outside, NodePath.join(profile, "linked"));
    await expect(seedProfileFiles(profile, { "linked/stolen.txt": "x" })).rejects.toThrow(
      "The app seeds a file outside its profile.",
    );
    await NodeFSP.symlink(NodePath.join(outside, "target"), NodePath.join(profile, "file-link"));
    await seedProfileFiles(profile, { "file-link": "x" });
    expect(await NodeFSP.readdir(outside)).toEqual([]);
    await NodeFSP.rm(outside, { recursive: true, force: true });

    for (const hostile of ["../escape", "/abs", "a//b", ".hidden/x", "a/./b", "a\\b", "", "a/.."])
      await expect(seedProfileFiles(profile, { [hostile]: "x" }), hostile).rejects.toThrow(
        "The app seeds a file outside its profile.",
      );
  } finally {
    await NodeFSP.rm(profile, { recursive: true, force: true });
  }
});

it("allows the bundle download only on launches with Collect code enabled", async () => {
  const app = createLocalWebApp(base, { ...manifest, mods: answerMods });
  for (const [compare, collect] of [
    [true, false],
    [true, true],
    [false, true],
    [false, false],
  ] as const) {
    await app.setMod("compare-answers", compare);
    await app.setMod("collect-code", collect);
    const server = await start(app);
    const html = await page(server);
    expect(html.includes("/__local-web/compare-answers.js")).toBe(compare);
    expect(html.includes("/__local-web/collect-code.js")).toBe(collect);
    expect(server.guest.blobUrls).toBe(collect);
    expect(server.guest.downloadFilenames).toEqual(collect ? ["reply-code.md"] : undefined);
    await server.stop();
  }
});

it("forwards opt-in manifest guest allowlist and blob settings to the isolated tab", async () => {
  const withGuest: LocalWebManifest = {
    ...manifest,
    guest: {
      allowedReadOrigins: ["https://open-vsx.org"],
      blobUrls: true,
      downloadFilenames: ["jsoncrack.json"],
      imageDataExtensions: ["png"],
    },
  };
  const app = createLocalWebApp(base, withGuest);
  const started = await start(app);
  expect(started.guest.allowedReadOrigins).toEqual(["https://open-vsx.org"]);
  expect(started.guest.blobUrls).toBe(true);
  expect(started.guest.downloadFilenames).toEqual(["jsoncrack.json"]);
  expect(started.guest.imageDataExtensions).toEqual(["png"]);
  expect(started.guest.savePicker).toBeUndefined();
});

it("still stops the process and removes sockets when closing the gateway throws", async () => {
  const stopProcess = vi.fn(async () => true);
  const removeSockets = vi.fn(async () => {});
  await expect(
    stopLocalWebRuntime({
      name: "Code OSS",
      closeGateway: async () => {
        throw new Error("gateway close failed");
      },
      stopProcess,
      removeSockets,
    }),
  ).rejects.toThrow("gateway close failed");
  expect(stopProcess).toHaveBeenCalledTimes(1);
  expect(removeSockets).toHaveBeenCalledTimes(1);
});

it("surfaces failed process shutdown without removing active socket state", async () => {
  const gatewayError = new Error("gateway close failed");
  const stopProcess = vi.fn(async () => false);
  const removeSockets = vi.fn(async () => {});

  await expect(
    stopLocalWebRuntime({
      name: "Code OSS",
      closeGateway: async () => {},
      stopProcess,
      removeSockets,
    }),
  ).rejects.toThrow("Could not stop Code OSS cleanly.");
  expect(removeSockets).not.toHaveBeenCalled();

  const failure = await stopLocalWebRuntime({
    name: "Code OSS",
    closeGateway: async () => {
      throw gatewayError;
    },
    stopProcess,
    removeSockets,
  }).catch((error: unknown) => error);
  expect(failure).toBeInstanceOf(Error);
  expect((failure as Error).message).toBe("Could not stop Code OSS cleanly.");
  expect((failure as Error & { cause?: unknown }).cause).toBe(gatewayError);
  expect(stopProcess).toHaveBeenCalledTimes(2);
  expect(removeSockets).not.toHaveBeenCalled();
});

const loopbackScript = `#!${process.execPath}
const http = require("node:http");
const port = Number(process.argv[process.argv.indexOf("--port") + 1]);
const expected = "Bearer " + process.env.UPSTREAM_SECRET;
http.createServer((req, res) => {
  if (req.headers.authorization !== expected) {
    res.writeHead(401);
    res.end("unauthorized");
    return;
  }
  if (req.url === "/ready") {
    res.writeHead(200);
    res.end("ok");
    return;
  }
  res.writeHead(200, { "content-type": "text/html" });
  res.end("<html><head></head><body>" + JSON.stringify({ runtime: process.env.APP_RUNTIME, auth: req.headers.authorization }) + "</body></html>");
}).listen(port, "127.0.0.1");
process.on("SIGTERM", () => process.exit(0));
`;
const loopbackDigest = NodeCrypto.createHash("sha256").update(loopbackScript).digest("hex");
const loopbackRelease = {
  ...release,
  entrySha256: loopbackDigest,
};

it("starts opt-in loopback apps with context.runtime and per-launch upstream auth", async () => {
  vi.mocked(unpackPinnedTool).mockImplementation(async (stage) => {
    await NodeFSP.writeFile(NodePath.join(stage, "archive"), "archive");
    await NodeFSP.writeFile(NodePath.join(stage, "app"), loopbackScript);
  });
  const loopbackManifest: LocalWebManifest = {
    ...manifest,
    id: "openclaw",
    release: { arm64: loopbackRelease, x64: loopbackRelease },
    run: {
      transport: "loopback",
      args: ({ port }) => ["--port", String(port)],
      env: ({ secret, runtime }) => ({ UPSTREAM_SECRET: secret, APP_RUNTIME: runtime }),
      ready: "/ready",
      readyHeaders: ({ secret }) => ({ authorization: `Bearer ${secret}` }),
      upstreamHeaders: ({ secret }) => ({ authorization: `Bearer ${secret}` }),
      websockets: true,
    },
    guest: {
      blobUrls: true,
      allowedReadOrigins: ["https://cdn.example.com"],
    },
  };
  const server = await start(createLocalWebApp(base, loopbackManifest));
  expect(server.guest.blobUrls).toBe(true);
  expect(server.guest.allowedReadOrigins).toEqual(["https://cdn.example.com"]);
  const body = JSON.parse(/<body>(.*)<\/body>/.exec(await page(server))![1]!) as {
    runtime: string;
    auth: string;
  };
  expect(body.runtime).toBe(NodePath.join(await NodeFSP.realpath(base), "runtime", "1.2.3"));
  expect(body.auth).toMatch(/^Bearer [\w-]+$/);
  expect((await fetch(server.url)).status).toBe(403);
  await server.stop();
  await expect(fetch(server.url, { headers: server.guest.headers })).rejects.toThrow();
});

it("refuses opt-in loopback apps without per-launch upstream authentication", async () => {
  vi.mocked(unpackPinnedTool).mockImplementation(async (stage) => {
    await NodeFSP.writeFile(NodePath.join(stage, "archive"), "archive");
    await NodeFSP.writeFile(NodePath.join(stage, "app"), loopbackScript);
  });
  const unauthed: LocalWebManifest = {
    ...manifest,
    id: "openclaw",
    release: { arm64: loopbackRelease, x64: loopbackRelease },
    run: {
      transport: "loopback",
      args: ({ port }) => ["--port", String(port)],
      ready: "/ready",
    },
  };
  await expect(start(createLocalWebApp(base, unauthed))).rejects.toThrow(
    "Loopback local web apps must authenticate upstream requests.",
  );

  const staticHeader: LocalWebManifest = {
    ...unauthed,
    run: {
      ...unauthed.run,
      upstreamHeaders: () => ({ authorization: "Bearer static-not-per-launch" }),
    },
  };
  await expect(start(createLocalWebApp(base, staticHeader))).rejects.toThrow(
    "Loopback local web apps must use a per-launch upstream secret.",
  );
});

async function fakeBuildTools() {
  // Stand-ins for the tools the build finds on the person's Mac.
  const bin = NodePath.join(NodePath.dirname(base), "bin");
  await NodeFSP.mkdir(bin);
  const tools = {
    git: 'echo "git version 2.50.0"',
    node: 'echo "v26.1.0"',
    pnpm: [
      'if [ "$1" = "--version" ]; then echo "12.26.0"; fi',
      'if [ "$3" = "build" ]; then /bin/mkdir -p out; echo built > out/index.html; echo updated > out/editor.html; fi',
    ].join("\n"),
  };
  for (const [name, body] of Object.entries(tools))
    await NodeFSP.writeFile(NodePath.join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  vi.stubEnv("PATH", bin);
}
it("builds a source-only app on its first install", async () => {
  await fakeBuildTools();
  vi.mocked(unpackPinnedTool).mockImplementation(async (stage) => {
    await NodeFSP.mkdir(NodePath.join(stage, "source"));
  });
  const source = {
    ...release,
    extract: ["source"],
    entry: "site/index.html",
    entrySha256: "",
  };
  await installLocalWebRuntime(
    {
      ...manifest,
      release: { arm64: source, x64: source },
      staticSite: {
        root: "site",
        build: { sourceRoot: "source", buildFilter: "www", outputDir: "out" },
      },
    },
    base,
    new AbortController().signal,
  );
  const page = NodePath.join(base, "runtime", "1.2.3", "site", "index.html");
  expect(await NodeFSP.readFile(page, "utf8")).toBe("built\n");
});

it("serves staticSite local web apps over a private socket, injects enabled mods, and refuses path escapes", async () => {
  const indexHtml =
    "<!doctype html><html><head></head><body><h1>Static Local App</h1></body></html>";
  const entrySha256 = NodeCrypto.createHash("sha256").update(indexHtml).digest("hex");
  vi.mocked(unpackPinnedTool).mockImplementation(async (stage) => {
    await NodeFSP.mkdir(NodePath.join(stage, "site"), { recursive: true });
    await NodeFSP.writeFile(NodePath.join(stage, "site", "index.html"), indexHtml);
    await NodeFSP.writeFile(NodePath.join(stage, "secret.txt"), "do-not-serve");
  });
  const staticRelease = {
    url: "https://example.test/static.tar.gz",
    bytes: 512,
    sha256: "b".repeat(64),
    extract: ["site"],
    entry: "site/index.html",
    entrySha256,
  };
  const { pageFix: _, ...stock } = svgedit;
  const staticManifest: LocalWebManifest = {
    ...stock,
    release: { arm64: staticRelease, x64: staticRelease },
    staticSite: { root: "site" },
    run: {
      args: () => [],
      ready: "/index.html",
      startPath: () => "/index.html",
    },
    mods: [
      { id: "alpha", name: "Alpha", description: "", script: "window.alpha = true;" },
      { id: "beta", name: "Beta", description: "", script: "window.beta = true;" },
    ],
  };

  const app = createLocalWebApp(base, staticManifest);
  const stockServer = await start(app);
  expect(stockServer.guest.savePicker).toEqual({ extension: "svg" });
  expect(stockServer.guest.exportExtensions).toEqual(["svg", "pdf"]);
  expect(await page(stockServer)).toContain("<h1>Static Local App</h1>");
  expect(await page(stockServer)).not.toContain("/__local-web/");
  expect(
    (await fetch(`${stockServer.origin}/../secret.txt`, { headers: stockServer.guest.headers }))
      .status,
  ).toBe(404);
  expect((await fetch(stockServer.url)).status).toBe(403);
  await stockServer.stop();

  await app.setMod("alpha", true);
  const moddedServer = await start(app);
  const moddedHtml = await page(moddedServer);
  expect(moddedHtml).toContain('<script defer src="/__local-web/alpha.js">');
  expect(moddedHtml).not.toContain("beta.js");
  await moddedServer.stop();

  await app.setMod("alpha", false);
  const restoredServer = await start(app);
  expect(await page(restoredServer)).not.toContain("/__local-web/");
  await restoredServer.stop();
});

it("opens the existing JSON Crack export offline until a replacement is installed", async () => {
  const { jsoncrack } = await import("./localWeb/jsoncrack.ts");
  await fakeBuildTools();
  const app = createLocalWebApp(base, {
    ...jsoncrack,
    staticSite: {
      ...jsoncrack.staticSite!,
      build: { sourceRoot: "source", buildFilter: "www", outputDir: "out" },
    },
  });
  const put = async (version: string) => {
    const site = NodePath.join(base, "runtime", version, "site");
    await NodeFSP.mkdir(site, { recursive: true });
    await NodeFSP.writeFile(
      NodePath.join(site, "editor.html"),
      "<html><head></head><body>" + version + "</body></html>",
    );
  };
  await put("5.0.0");
  const profile = NodePath.join(base, "profile");
  await NodeFSP.mkdir(profile);
  await NodeFSP.writeFile(NodePath.join(profile, "saved.json"), "saved");
  const mod = jsoncrack.mods![0]!.id;
  await app.setMod(mod, true);
  const custom = NodePath.join(base, "custom", "mod.css");
  await NodeFSP.mkdir(NodePath.dirname(custom));
  await NodeFSP.writeFile(custom, "body{color:red}");
  vi.mocked(unpackPinnedTool).mockRejectedValueOnce(new Error("offline"));
  const legacy = await start(app);
  expect(await page(legacy)).toContain("5.0.0</body>");
  expect(legacy.guest.allowedReadOrigins).toEqual(["https://unpkg.com"]);
  await vi.waitFor(() => expect(unpackPinnedTool).toHaveBeenCalledTimes(1));
  await legacy.stop();
  vi.mocked(unpackPinnedTool)
    .mockClear()
    .mockImplementationOnce(async (_stage, _spec, _files, signal) => {
      await new Promise<void>((resolve) =>
        signal.addEventListener("abort", () => resolve(), { once: true }),
      );
      signal.throwIfAborted();
    });
  const interrupted = await start(app);
  await vi.waitFor(() => expect(unpackPinnedTool).toHaveBeenCalledOnce());
  await interrupted.stop();
  expect(await NodeFSP.readdir(NodePath.join(base, "runtime"))).toEqual(["5.0.0"]);
  const gate = Promise.withResolvers<void>();
  vi.mocked(unpackPinnedTool).mockImplementationOnce(async (stage) => {
    await gate.promise;
    await NodeFSP.mkdir(NodePath.join(stage, "source"));
  });
  const online = await start(app);
  try {
    expect(await page(online)).toContain("5.0.0</body>");
    await vi.waitFor(() => expect(unpackPinnedTool).toHaveBeenCalledTimes(2));
  } finally {
    gate.resolve();
  }
  const next = NodePath.join(base, "runtime", jsoncrack.version, "site", "editor.html");
  await vi.waitFor(async () => expect(await NodeFSP.readFile(next, "utf8")).toContain("updated"), {
    timeout: 5000,
  });
  expect(await page(online)).toContain("5.0.0</body>");
  await online.stop();
  const current = await start(app);
  expect(current.guest.allowedReadOrigins).toBeUndefined();
  expect(await page(current)).toContain("updated");
  expect(unpackPinnedTool).toHaveBeenCalledTimes(2);
  expect(await NodeFSP.readFile(custom, "utf8")).toBe("body{color:red}");
  expect(await NodeFSP.readFile(NodePath.join(profile, "saved.json"), "utf8")).toBe("saved");
  expect(await app.mods()).toContainEqual(expect.objectContaining({ id: mod, enabled: true }));
});
