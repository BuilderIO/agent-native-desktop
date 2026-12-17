// @effect-diagnostics nodeBuiltinImport:off -- Each launch runs a stand-in app from a real profile folder.
// @effect-diagnostics globalFetch:off -- The test calls the loopback gateway the way the app's own tab does.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import {
  createLocalWebApp,
  installLocalWebRuntime,
  localWebEnv,
  privateSocketDirectory,
  seedProfileFiles,
  stopLocalWebRuntime,
} from "./LocalWebApp.ts";
import { LOCAL_WEB_TOKEN_HEADER } from "./LocalWebGateway.ts";
import type { LocalWebManifest } from "./LocalWebManifest.ts";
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
http.createServer((req, res) => {
  if (req.url === "/healthz") return res.end("ok");
  res.writeHead(200, { "content-type": "text/html" });
  res.end("<html><head></head><body>" + JSON.stringify({ cookie: req.headers.cookie ?? "", home: process.env.HOME, args: process.argv.slice(2), env: Object.keys(process.env).sort() }) + "</body></html>");
}).listen(process.argv[at + 1]);
process.on("SIGTERM", () => process.exit(0));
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
          allowedReadOrigins?: readonly string[];
        };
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

it("refuses a socket path too long for the platform", async () => {
  const long = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "l-"));
  const deep = NodePath.join(long, "x".repeat(60), "y".repeat(60));
  await NodeFSP.mkdir(deep, { recursive: true });
  const saved = process.env.TMPDIR;
  process.env.TMPDIR = deep;
  try {
    await expect(privateSocketDirectory()).rejects.toThrow(
      "The temporary folder path is too long for a private socket.",
    );
    expect(await NodeFSP.readdir(deep)).toEqual([]);
  } finally {
    if (saved === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = saved;
    await NodeFSP.rm(long, { recursive: true, force: true });
  }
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

it("forwards opt-in manifest guest allowlist and blob settings to the isolated tab", async () => {
  const withGuest: LocalWebManifest = {
    ...manifest,
    guest: { allowedReadOrigins: ["https://open-vsx.org"], blobUrls: true },
  };
  const app = createLocalWebApp(base, withGuest);
  const started = await start(app);
  expect(started.guest.allowedReadOrigins).toEqual(["https://open-vsx.org"]);
  expect(started.guest.blobUrls).toBe(true);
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
