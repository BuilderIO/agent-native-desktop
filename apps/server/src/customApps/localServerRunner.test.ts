// oxlint-disable effecttsgo/global-fetch-in-effect, effecttsgo/node-builtin-import -- Real HTTP probes and listeners reach the spawned preview runners.
import * as NodeHttp from "node:http";
import * as NodeNet from "node:net";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as LocalAppPreview from "./LocalAppPreview.ts";
import { localPreviewRunner } from "./localPreviewRunner.ts";
import { localServerRunner } from "./localServerRunner.ts";

// A stand-in for Vite: loads the config, records the plugin names it was given, applies their
// config hooks' server options and serves their middlewares, so the runners' plugin lists and
// request handling can be checked without a build.
const fakeVite = `
import { createServer as createHttpServer } from "node:http";
import { writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
export const mergeConfig = (a, b) => ({ ...a, ...b, server: { ...a.server, ...b.server } });
export async function createServer(inline) {
  const loaded = (await import(pathToFileURL(inline.configFile ?? process.cwd() + "/vite.config.ts").href)).default;
  const config = typeof loaded === "function" ? await loaded({ command: "serve", mode: "development" }) : loaded;
  const plugins = [...(inline.plugins ?? []), ...config.plugins];
  writeFileSync("plugins.json", JSON.stringify(plugins.map((plugin) => plugin.name)));
  let options = { ...config.server, ...inline.server };
  for (const plugin of plugins) {
    const hook = plugin.config?.handler ?? plugin.config;
    options = { ...options, ...(await hook?.(config, { mode: "development" }))?.server };
  }
  const stack = [];
  const server = { config: { base: config.base ?? "/" }, middlewares: { use: (handler) => stack.push(handler) } };
  server.httpServer = createHttpServer((req, res) => {
    let index = 0;
    const next = () => { const handler = stack[index++]; if (handler) handler(req, res, next); else res.writeHead(404).end(); };
    next();
  });
  for (const plugin of plugins) await plugin.configureServer?.(server);
  server.listen = () => new Promise((resolve) => server.httpServer.listen(options.port ?? 0, options.host, resolve));
  server.close = () => new Promise((resolve) => server.httpServer.close(() => resolve()));
  return server;
}
`;
const appConfig = `
export default {
  plugins: [
    { name: "react-router" },
    {
      name: "app-server",
      configureServer(server) {
        server.middlewares.use((req, res, next) => {
          if (!req.url.startsWith("/mail-2/_agent-native/")) return next();
          res.setHeader("content-type", "application/json");
          res.end(JSON.stringify({
            session: req.headers["x-agent-native-labs-session"] ?? null,
            rawSession: req.rawHeaders.some((name) => name.toLowerCase() === "x-agent-native-labs-session"),
            database: process.env.DATABASE_URL ?? null,
          }));
        });
      },
    },
  ],
};
`;

it.live("runs the app's own server in local-server mode and the labs proxy by default", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const dir = yield* fs.makeTempDirectoryScoped({ prefix: "local-server-runner-test-" });
    const app = `${dir}/mail-2`;
    yield* fs.makeDirectory(`${app}/node_modules/vite`, { recursive: true });
    yield* fs.writeFileString(`${app}/package.json`, '{"name":"mail-2","type":"module"}');
    yield* fs.writeFileString(
      `${app}/node_modules/vite/package.json`,
      '{"name":"vite","type":"module","exports":"./index.js"}',
    );
    yield* fs.writeFileString(`${app}/node_modules/vite/index.js`, fakeVite);
    yield* fs.writeFileString(`${app}/vite.config.ts`, appConfig);
    yield* fs.writeFileString(`${dir}/labs.mjs`, localPreviewRunner);
    yield* fs.writeFileString(`${dir}/local.mjs`, localServerRunner);
    const plugins = fs
      .readFileString(`${app}/plugins.json`)
      .pipe(Effect.map((text) => JSON.parse(text) as string[]));
    const probe = (url: string, path: string) =>
      Effect.promise(() =>
        fetch(new URL(path, url), {
          headers: { "x-agent-native-labs-session": "an_session=secret" },
        }).then(async (response) => ({ status: response.status, body: await response.text() })),
      );
    yield* Effect.gen(function* () {
      const previews = yield* LocalAppPreview.LocalAppPreview;
      const labs = yield* previews.start("mail-2", app, `${dir}/labs.mjs`, "labs");
      expect(yield* plugins).toEqual([
        "desktop-labs-proxy",
        "react-router",
        "desktop-client-document",
        "desktop-live-build-identity",
      ]);
      expect((yield* probe(labs, "/elsewhere")).status).toBe(403);
      const signIn = yield* Effect.promise(() =>
        fetch(new URL("/mail-2/sign-in?c=return", labs), { redirect: "manual" }),
      );
      expect(signIn.status).toBe(302);
      expect(signIn.headers.get("location")).toBe(
        "https://labs.agent-native.com/mail-2/sign-in?c=return",
      );
      expect(signIn.headers.get("cache-control")).toBe("no-store");
      yield* previews.stop("mail-2");

      const database = `pglite:${dir}/data/pglite`;
      const local = yield* previews.start("mail-2", app, `${dir}/local.mjs`, "local-server", {
        DATABASE_URL: database,
      });
      expect(local).toMatch(/^http:\/\/127\.0\.0\.1:[0-9]+\/mail-2$/);
      expect(yield* plugins).toEqual([
        "desktop-local-server",
        "desktop-local-server-bind",
        "react-router",
        "app-server",
      ]);
      const action = yield* probe(local, "/mail-2/_agent-native/actions/probe");
      expect(action.status).toBe(200);
      expect(JSON.parse(action.body)).toEqual({ session: null, rawSession: false, database });
      expect((yield* probe(local, "/elsewhere")).status).toBe(404);
    }).pipe(Effect.provide(LocalAppPreview.layer));
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

// A Nitro-like app on real Vite: .env files load into process.env without replacing set values, the
// server environment is snapshotted in a config hook (Nitro's dev worker copies it there), and the
// dev port falls back to a shared default when PORT is unset.
const restartingAppConfig = String.raw`
import { readFileSync } from "node:fs";
import { createServer, request } from "node:http";
const load = (file) => {
  let text = "";
  try { text = readFileSync(file, "utf8"); } catch {}
  for (const [, name, value] of text.matchAll(/^(?:export )?(\w+)=(.*)$/gm)) process.env[name] ??= value;
};
load("../.env");
const seen = (req) => ({
  session: req.headers["x-agent-native-labs-session"] ?? null,
  rawSession: req.rawHeaders.some((name) => name.toLowerCase() === "x-agent-native-labs-session"),
});
export default {
  logLevel: "silent",
  appType: "custom",
  optimizeDeps: { noDiscovery: true },
  server: { watch: null },
  plugins: [
    {
      name: "nitro-like",
      config() {
        load(".env");
        globalThis.databases = Object.fromEntries(
          Object.entries(process.env).filter(([name]) => name.includes("DATABASE_URL")),
        );
        return { server: { port: Number(process.env.PORT) || Number(process.env.DEFAULT_PORT) } };
      },
      configureServer(server) {
        const instance = (globalThis.instances = (globalThis.instances ?? 0) + 1);
        // Another server takes the default port during the first restart, then this preview's own.
        const taken = [process.env.DEFAULT_PORT, process.env.PORT][instance - 1];
        if (taken) {
          server.httpServer.once("close", () =>
            createServer((_req, res) => res.end("{}")).on("error", () => {}).listen(Number(taken), "127.0.0.1"),
          );
        }
        server.httpServer.once("listening", () => request(process.env.LISTENING_URL + instance).end());
        server.httpServer.on("upgrade", (req, socket) => {
          socket.end("HTTP/1.1 200 OK\r\nconnection: close\r\n\r\n" + JSON.stringify(seen(req)));
        });
        server.middlewares.use((req, res, next) => {
          if (req.url === "/mail-2/restart") {
            res.end();
            // As Vite does for a config or .env change: log a failed restart and keep running.
            server.restart().catch(() => {});
            return;
          }
          if (req.url !== "/mail-2/probe") return next();
          res.end(JSON.stringify({ ...seen(req), databases: globalThis.databases }));
        });
      },
    },
  ],
};
`;

const listen = (server: NodeHttp.Server | NodeNet.Server) =>
  new Promise<number>((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve((server.address() as NodeNet.AddressInfo).port)),
  );
const freePort = Effect.promise(async () => {
  const probe = NodeNet.createServer();
  const port = await listen(probe);
  await new Promise((resolve) => probe.close(resolve));
  return port;
});
// An app whose `vite` is the repo's real Vite, with the local-server runner next to it.
const realViteApp = Effect.fn("localServerRunnerTest.realViteApp")(function* (
  dir: string,
  config: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const app = `${dir}/mail-2`;
  yield* fs.makeDirectory(`${app}/node_modules/vite`, { recursive: true });
  yield* fs.writeFileString(`${app}/package.json`, '{"name":"mail-2","type":"module"}');
  yield* fs.writeFileString(
    `${app}/node_modules/vite/package.json`,
    '{"name":"vite","type":"module","exports":"./index.js"}',
  );
  yield* fs.writeFileString(
    `${app}/node_modules/vite/index.js`,
    `export * from ${JSON.stringify(import.meta.resolve("vite-plus"))};`,
  );
  yield* fs.writeFileString(`${app}/vite.config.mjs`, config);
  yield* fs.writeFileString(`${dir}/local.mjs`, localServerRunner);
  return app;
});

it.live("keeps its port, the labs header strip and the database pins across a Vite restart", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const dir = yield* fs.makeTempDirectoryScoped({ prefix: "local-server-restart-test-" });
    const app = yield* realViteApp(dir, restartingAppConfig);
    yield* fs.writeFileString(
      `${dir}/.env`,
      "DATABASE_URL=postgres://labs.invalid/root\nMAIL_2_DATABASE_URL=postgres://labs.invalid/app\n",
    );
    yield* fs.writeFileString(
      `${app}/.env`,
      "export OTHER_DATABASE_URL_UNPOOLED=postgres://labs.invalid/unpooled\n",
    );
    const defaultPort = yield* freePort;
    let restarted!: () => void;
    const listening = new Promise<void>((resolve) => (restarted = resolve));
    const callback = yield* Effect.acquireRelease(
      Effect.promise(async () => {
        const server = NodeHttp.createServer((req, res) => {
          res.end();
          if (req.url === "/2") restarted();
        });
        return { server, port: await listen(server) };
      }),
      ({ server }) => Effect.promise(() => new Promise((resolve) => server.close(resolve))),
    );
    const headers = { "x-agent-native-labs-session": "an_session=secret" };
    const probe = (url: string) =>
      Effect.promise(() =>
        fetch(new URL("/mail-2/probe", url), { headers }).then((response) => response.json()),
      );
    const upgrade = (url: string) =>
      Effect.promise(
        () =>
          new Promise<unknown>((resolve, reject) => {
            NodeHttp.request(new URL("/mail-2/socket", url), {
              headers: { ...headers, connection: "Upgrade", upgrade: "probe" },
            })
              .once("response", (response) => {
                let body = "";
                response
                  .setEncoding("utf8")
                  .on("data", (chunk: string) => (body += chunk))
                  .once("end", () => resolve(JSON.parse(body)));
              })
              .once("error", reject)
              .end();
          }),
      );
    yield* Effect.gen(function* () {
      const previews = yield* LocalAppPreview.LocalAppPreview;
      const database = `pglite:${dir}/data/pglite`;
      const url = yield* previews.start("mail-2", app, `${dir}/local.mjs`, "local-server", {
        DATABASE_URL: database,
        DEFAULT_PORT: String(defaultPort),
        LISTENING_URL: `http://127.0.0.1:${callback.port}/`,
      });
      yield* fs.writeFileString(`${app}/.env`, "LATE_DATABASE_URL=postgres://labs.invalid/late\n", {
        flag: "a",
      });
      yield* Effect.promise(() => fetch(new URL("/mail-2/restart", url)));
      yield* Effect.promise(() => listening);
      expect(yield* probe(url)).toEqual({
        session: null,
        rawSession: false,
        databases: {
          DATABASE_URL: database,
          MAIL_2_DATABASE_URL: database,
          OTHER_DATABASE_URL_UNPOOLED: database,
          LATE_DATABASE_URL: database,
        },
      });
      expect(yield* upgrade(url)).toEqual({ session: null, rawSession: false });

      // Another server takes this preview's own port during the next restart: the runner exits
      // rather than run on with no listener, and the parent reports the preview gone.
      const events = yield* previews.changes.pipe(Stream.toQueue({ capacity: "unbounded" }));
      yield* Effect.promise(() => fetch(new URL("/mail-2/restart", url)));
      expect(yield* Queue.take(events)).toBe("mail-2");
      expect(previews.running().size).toBe(0);
    }).pipe(Effect.provide(LocalAppPreview.layer));
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

// An app plugin can move the server two ways: a config hook, which the runner's last config hook
// overrides, and a configResolved mutation, which only the runner's bound-address check catches.
const movingAppConfig = String.raw`
export default {
  logLevel: "silent",
  appType: "custom",
  optimizeDeps: { noDiscovery: true },
  server: { watch: null },
  plugins: [
    {
      name: "moves-server",
      config: () => ({
        server: { host: "0.0.0.0", port: Number(process.env.OTHER_PORT), strictPort: false },
      }),
      configResolved(config) {
        if (process.env.MOVE_RESOLVED) config.server.host = "0.0.0.0";
      },
      configureServer(server) {
        server.middlewares.use((req, res, next) =>
          req.url === "/mail-2/address" ? res.end(JSON.stringify(server.httpServer.address())) : next(),
        );
      },
    },
  ],
};
`;

it.live("serves only on 127.0.0.1 and its own port when an app plugin moves the server", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const dir = yield* fs.makeTempDirectoryScoped({ prefix: "local-server-bind-test-" });
    const app = yield* realViteApp(dir, movingAppConfig);
    const env = { OTHER_PORT: String(yield* freePort) };
    yield* Effect.gen(function* () {
      const previews = yield* LocalAppPreview.LocalAppPreview;
      const url = yield* previews.start("mail-2", app, `${dir}/local.mjs`, "local-server", env);
      const address = yield* Effect.promise(() =>
        fetch(new URL("/mail-2/address", url)).then((response) => response.json()),
      );
      expect(address).toMatchObject({ address: "127.0.0.1", port: Number(new URL(url).port) });
      yield* previews.stop("mail-2");

      const failed = yield* previews
        .start("mail-2", app, `${dir}/local.mjs`, "local-server", { ...env, MOVE_RESOLVED: "1" })
        .pipe(Effect.flip);
      expect(failed.detail).toMatch(/^listened on \{"address":"0\.0\.0\.0"/);
      expect(previews.running().size).toBe(0);
    }).pipe(Effect.provide(LocalAppPreview.layer));
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
