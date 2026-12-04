/** Runs the app's own Vite dev server, with every plugin and its server routes, and no labs proxy. */
export const localServerRunner = String.raw`
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { createServer as createNetServer } from "node:net";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
const [appPath, appId] = process.argv.slice(2);
const require = createRequire(appPath + "/package.json");
const { createServer } = await import(pathToFileURL(require.resolve("vite")));
process.chdir(appPath);
process.env.APP_BASE_PATH = "/" + appId;
process.env.VITE_APP_BASE_PATH = "/" + appId;
// One port for the runner's whole life, so the registered URL survives Vite restarts. Nitro
// takes its dev port from PORT.
const port = await new Promise((resolve, reject) => {
  const probe = createNetServer().once("error", reject);
  probe.listen(0, "127.0.0.1", () => {
    const { port } = probe.address();
    probe.close(() => resolve(port));
  });
});
process.env.PORT = String(port);
// The parent drops stderr, so a deliberate exit names its reason on stdout.
function fail(reason) {
  console.log("LOCAL_PREVIEW_ERROR " + reason);
  process.exit(1);
}
const database = process.env.DATABASE_URL;
// .env loaders never replace a set variable, so pin every app-prefixed database variable a .env
// file names, or a loader already set, to the preview's database before Nitro reads the env.
function pinDatabase(mode) {
  const names = new Set(Object.keys(process.env));
  for (let dir = appPath; ; dir = dirname(dir)) {
    for (const file of [".env", ".env.local", ".env." + mode, ".env." + mode + ".local"]) {
      let text = "";
      try {
        text = readFileSync(join(dir, file), "utf8");
      } catch {}
      for (const [, name] of text.matchAll(/^\s*(?:export\s+)?([\w.-]+)\s*[=:]/gm)) names.add(name);
    }
    if (dirname(dir) === dir) break;
  }
  for (const name of names) {
    if (/(?:^|_)DATABASE_URL(?:_UNPOOLED)?$/.test(name)) process.env[name] = database;
  }
}
// The desktop shell attaches the person's labs session to labs previews only; keep it from the app.
function dropLabsSession(req) {
  delete req.headers["x-agent-native-labs-session"];
  for (let index = req.rawHeaders.length - 2; index >= 0; index -= 2) {
    if (req.rawHeaders[index].toLowerCase() === "x-agent-native-labs-session") req.rawHeaders.splice(index, 2);
  }
}
// Inline plugins outlive Vite restarts, and each restart hands configureServer its new HTTP server.
const preview = {
  name: "desktop-local-server",
  enforce: "pre",
  config(_config, { mode }) {
    pinDatabase(mode);
  },
  configureServer(server) {
    const http = server.httpServer;
    http?.prependListener("request", dropLabsSession);
    http?.prependListener("upgrade", dropLabsSession);
    // Every request is signed in as the dev user, so never serve anywhere but the registered address.
    http?.prependListener("listening", () => {
      const bound = http.address();
      if (bound?.address !== "127.0.0.1" || bound.port !== port) fail("listened on " + JSON.stringify(bound));
    });
    // Vite logs a failed restart and keeps running with no listener; exit so the parent unregisters it.
    http?.prependListener("error", (error) => {
      if (!http.listening) fail("could not listen on 127.0.0.1:" + port + " (" + (error.code ?? "error") + ")");
    });
  },
};
// App plugins' config hooks merge over inline config; this one runs after all of them.
const bind = {
  name: "desktop-local-server-bind",
  enforce: "post",
  config: { order: "post", handler: () => ({ server: { host: "127.0.0.1", port, strictPort: true } }) },
};
let server;
let closing = false;
async function close() {
  if (closing) return;
  closing = true;
  await server?.close();
  process.exit(0);
}
process.on("SIGTERM", close);
process.on("SIGINT", close);
process.on("disconnect", close);
server = await createServer({ plugins: [preview, bind], server: { cors: false } });
await server.listen();
console.log("LOCAL_PREVIEW http://127.0.0.1:" + port + "/" + appId);
`;
