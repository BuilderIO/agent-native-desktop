// oxlint-disable effecttsgo/node-builtin-import -- A stand-in Mailspring: a real process owning a real loopback port.
// oxlint-disable effecttsgo/global-json-in-effect -- Writes plain JSON fixtures for the stand-in.
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as Effect from "effect/Effect";

const FAKE_MAILSPRING_TOKEN = "synthetic-server-test-token";

const SERVER = `
  const http = require("node:http");
  http.createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      if (req.headers.authorization !== "Bearer ${FAKE_MAILSPRING_TOKEN}") return res.writeHead(401).end("{}");
      if (req.method === "DELETE") return res.writeHead(200).end();
      const message = JSON.parse(body);
      const reply = (result) => res.writeHead(200, { "content-type": "application/json", "mcp-session-id": "s" }).end(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }));
      if (message.method === "initialize") reply({ serverInfo: { name: "mailspring" } });
      else if (message.method === "tools/call") reply({ content: [{ type: "text", text: "synthetic " + message.params.name + " " + JSON.stringify(message.params.arguments) }] });
      else res.writeHead(202).end();
    });
  }).listen(0, "127.0.0.1", function () { console.log("PORT " + this.address().port); });
`;

/** Starts the stand-in under the Store's directory layout and writes the state and profile Desktop would. */
export const startFakeMailspring = Effect.fn("startFakeMailspring")(function* (stateDir: string) {
  const base = NodePath.join(stateDir, "launcher-packages", "mailspring");
  const macOS = NodePath.join(
    base,
    "source",
    "node_modules",
    "electron",
    "dist",
    "Electron.app",
    "Contents",
    "MacOS",
  );
  yield* Effect.promise(async () => {
    await NodeFSP.mkdir(macOS, { recursive: true });
    await NodeFSP.mkdir(NodePath.join(base, "profile"), { recursive: true });
    await NodeFSP.writeFile(NodePath.join(base, "source", "app", "mailsync"), "engine").catch(
      async () => {
        await NodeFSP.mkdir(NodePath.join(base, "source", "app"), { recursive: true });
        await NodeFSP.writeFile(NodePath.join(base, "source", "app", "mailsync"), "engine");
      },
    );
    await NodeFSP.symlink(process.execPath, NodePath.join(macOS, "Electron"));
  });
  const parent = NodeChildProcess.spawn(
    NodePath.join(macOS, "Electron"),
    [
      "-e",
      `const c = require("node:child_process").spawn(process.execPath, ["-e", ${JSON.stringify(SERVER)}], { stdio: ["ignore", "pipe", "inherit"] });
       c.stdout.pipe(process.stdout);
       process.on("SIGTERM", () => { c.kill(); process.exit(0); });`,
    ],
    { stdio: ["ignore", "pipe", "inherit"] },
  );
  yield* Effect.addFinalizer(() => Effect.sync(() => void parent.kill()));
  const port = yield* Effect.promise(
    () =>
      new Promise<number>((resolve) =>
        parent.stdout.once("data", (chunk: Buffer) =>
          resolve(Number(/PORT (\d+)/.exec(String(chunk))?.[1])),
        ),
      ),
  );
  const write = (state: Record<string, unknown>, mcp: Record<string, unknown> = {}) =>
    Effect.promise(async () => {
      await NodeFSP.writeFile(NodePath.join(base, "state.json"), JSON.stringify(state));
      await NodeFSP.writeFile(
        NodePath.join(base, "profile", "config.json"),
        JSON.stringify({
          "*": {
            core: {
              mcp: {
                enabled: true,
                accessLevel: "read-only",
                port,
                token: FAKE_MAILSPRING_TOKEN,
                ...mcp,
              },
            },
          },
        }),
      );
    });
  const running = { agentsEnabled: true, pid: parent.pid, launchedWith: { agents: true } };
  yield* write(running);
  const close = Effect.promise(async () => {
    const exited = new Promise((resolve) => parent.once("exit", resolve));
    parent.kill();
    await exited;
  });
  return { write, running, close };
});
