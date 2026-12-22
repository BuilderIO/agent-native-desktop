// oxlint-disable effecttsgo/node-builtin-import -- Drives real loopback servers and processes to prove the port-ownership check.
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import { afterEach, describe, expect, it } from "vite-plus/test";
import {
  callMailspringReadTool,
  MAILSPRING_READ_TOOLS,
  resolveMailspringAgentLink,
  type MailspringProbe,
} from "./mailspringLocalAgents.ts";

const execFile = NodeUtil.promisify(NodeChildProcess.execFile);
const TOKEN = "synthetic-token-for-loopback-test";
const cleanup: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  for (const undo of cleanup.splice(0).toReversed()) await undo();
});

const probe: MailspringProbe = {
  join: (...parts) => NodePath.join(...parts),
  readText: (path) => NodeFSP.readFile(path, "utf8").catch(() => undefined),
  exists: (path) =>
    NodeFSP.stat(path).then(
      () => true,
      () => false,
    ),
  run: (file, args) =>
    execFile(file.endsWith("/lsof") ? "lsof" : file, [...args], { timeout: 10_000 }).then(
      (result) => result.stdout,
      () => undefined,
    ),
};

/** Stands in for Mailspring's /mcp endpoint: bearer token, a session id, JSON or event-stream replies. */
const SERVER = `
const http = require("node:http");
const calls = [];
const server = http.createServer((req, res) => {
  let body = "";
  req.on("data", (chunk) => (body += chunk));
  req.on("end", () => {
    if (req.headers.authorization !== "Bearer ${TOKEN}") {
      res.writeHead(401).end("{}");
      return;
    }
    if (req.method === "DELETE") return res.writeHead(200).end();
    const message = JSON.parse(body);
    if (message.method === "initialize") {
      res.writeHead(200, { "content-type": "application/json", "mcp-session-id": "s1" });
      res.end(JSON.stringify({ jsonrpc: "2.0", id: message.id, result: { serverInfo: { name: process.env.SERVER_NAME || "mailspring" } } }));
    } else if (message.method === "tools/call") {
      calls.push(message.params.name);
      const payload = JSON.stringify({ jsonrpc: "2.0", id: message.id, result: { content: [{ type: "text", text: message.params.name + ":" + JSON.stringify(message.params.arguments) + ":" + calls.join(",") }] } });
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.end("event: message\\ndata: " + payload + "\\n\\n");
    } else {
      res.writeHead(202).end();
    }
  });
});
server.listen(0, "127.0.0.1", () => console.log("PORT " + server.address().port));
`;

function waitFor(child: NodeChildProcess.ChildProcess, pattern: RegExp) {
  return new Promise<string>((resolve, reject) => {
    let output = "";
    child.stdout?.on("data", (chunk: Buffer) => {
      output += chunk.toString();
      const match = pattern.exec(output);
      if (match) resolve(match[1] ?? match[0]);
    });
    child.once("exit", () => reject(new Error(`exited early: ${output}`)));
  });
}

async function fixture(options: { listenerUnderElectron: boolean; serverName?: string }) {
  const base = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "ms-agents-"));
  cleanup.push(() => NodeFSP.rm(base, { recursive: true, force: true }));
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
  await NodeFSP.mkdir(macOS, { recursive: true });
  await NodeFSP.mkdir(NodePath.join(base, "source", "app"), { recursive: true });
  await NodeFSP.writeFile(NodePath.join(base, "source", "app", "mailsync"), "engine");
  const electron = NodePath.join(macOS, "Electron");
  await NodeFSP.symlink(process.execPath, electron);

  const env = { ...process.env, SERVER_NAME: options.serverName ?? "mailspring" };
  const holder = options.listenerUnderElectron
    ? `const { spawn } = require("node:child_process");
       const child = spawn(process.execPath, ["-e", ${JSON.stringify(SERVER)}], { stdio: ["ignore", "pipe", "inherit"] });
       child.stdout.pipe(process.stdout);
       process.on("SIGTERM", () => { child.kill(); process.exit(0); });`
    : "setInterval(() => {}, 1000);";
  const parent = NodeChildProcess.spawn(electron, ["-e", holder], {
    env,
    stdio: ["ignore", "pipe", "inherit"],
  });
  cleanup.push(() => void parent.kill());
  const squatter = NodeChildProcess.spawn(process.execPath, ["-e", SERVER], {
    env,
    stdio: ["ignore", "pipe", "inherit"],
  });
  cleanup.push(() => void squatter.kill());
  const squatterPort = Number(await waitFor(squatter, /PORT (\d+)/));
  const port = options.listenerUnderElectron
    ? Number(await waitFor(parent, /PORT (\d+)/))
    : squatterPort;

  const write = async (state: Record<string, unknown>, mcp: Record<string, unknown> = {}) => {
    await NodeFSP.writeFile(NodePath.join(base, "state.json"), JSON.stringify(state));
    await NodeFSP.mkdir(NodePath.join(base, "profile"), { recursive: true });
    await NodeFSP.writeFile(
      NodePath.join(base, "profile", "config.json"),
      JSON.stringify({
        "*": {
          core: { mcp: { enabled: true, accessLevel: "read-only", port, token: TOKEN, ...mcp } },
        },
      }),
    );
  };
  const running = { agentsEnabled: true, pid: parent.pid, launchedWith: { agents: true } };
  await write(running);
  return { base, write, running, port, parent };
}

const available = await execFile("lsof", ["-v"]).then(
  () => true,
  (error: NodeJS.ErrnoException) => error.code !== "ENOENT",
);

describe.skipIf(!available)("Mailspring local agents link", () => {
  it("connects to the listener owned by the running Mailspring and reads through the allowlist", async () => {
    const { base } = await fixture({ listenerUnderElectron: true });
    const link = await resolveMailspringAgentLink(base, probe);
    expect(link.ok).toBe(true);
    if (!link.ok) return;
    const result = await callMailspringReadTool(link, "get_selected_threads", {});
    expect(result).toEqual({
      isError: false,
      text: "get_selected_threads:{}:get_selected_threads",
    });
  });

  it("never sends the token to a different program on the port", async () => {
    const { base } = await fixture({ listenerUnderElectron: false });
    const link = await resolveMailspringAgentLink(base, probe);
    expect(link).toMatchObject({ ok: false, code: "unverified" });
  });

  it("refuses a server that is not Mailspring even on the right process", async () => {
    const { base } = await fixture({ listenerUnderElectron: true, serverName: "other" });
    const link = await resolveMailspringAgentLink(base, probe);
    if (!link.ok) throw new Error("expected a link");
    const result = await callMailspringReadTool(link, "get_selected_threads", {});
    expect(result.isError).toBe(true);
    expect(result.text).toContain("not reachable or is not the Mailspring");
  });

  it("says off, closed and restart needed instead of using stale access", async () => {
    const { base, write, running, parent } = await fixture({ listenerUnderElectron: true });
    await write({ ...running, agentsEnabled: false });
    expect(await resolveMailspringAgentLink(base, probe)).toMatchObject({ code: "off" });

    await write({ ...running, launchedWith: { agents: false } });
    expect(await resolveMailspringAgentLink(base, probe)).toMatchObject({
      code: "restart_needed",
    });

    await write(running, { enabled: false });
    expect(await resolveMailspringAgentLink(base, probe)).toMatchObject({ code: "off" });

    await write(running);
    expect((await resolveMailspringAgentLink(base, probe)).ok).toBe(true);
    parent.kill();
    await new Promise((resolve) => parent.once("exit", resolve));
    expect(await resolveMailspringAgentLink(base, probe)).toMatchObject({ code: "closed" });
  });

  it("does not trust a recycled pid that is not Mailspring's Electron", async () => {
    const { base, write, running } = await fixture({ listenerUnderElectron: true });
    await write({ ...running, pid: process.pid });
    expect(await resolveMailspringAgentLink(base, probe)).toMatchObject({ code: "closed" });
  });

  it("refuses when the access level is no longer read-only or the build is gone", async () => {
    const { base, write, running } = await fixture({ listenerUnderElectron: true });
    await write(running, { accessLevel: "read-write" });
    expect(await resolveMailspringAgentLink(base, probe)).toMatchObject({
      code: "access_changed",
    });
    await write(running);
    await NodeFSP.rm(NodePath.join(base, "source"), { recursive: true, force: true });
    expect(await resolveMailspringAgentLink(base, probe)).toMatchObject({
      code: "not_installed",
    });
  });

  it("answers off with no state at all and for a missing profile", async () => {
    const empty = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "ms-agents-empty-"));
    cleanup.push(() => NodeFSP.rm(empty, { recursive: true, force: true }));
    expect(await resolveMailspringAgentLink(empty, probe)).toMatchObject({ code: "off" });
  });
});

describe("Mailspring read allowlist", () => {
  it("lists only read tools and refuses every write or send tool without any request", async () => {
    expect(MAILSPRING_READ_TOOLS).toEqual(["get_selected_threads"]);
    let requests = 0;
    const fetchImpl = (async () => {
      requests += 1;
      return new Response("{}");
    }) as unknown as typeof fetch;
    for (const tool of [
      "list_accounts",
      "list_folders",
      "search_mail",
      "list_threads",
      "get_thread",
      "get_message",
      "send_draft",
      "create_draft",
      "reply_to_thread",
      "trash_threads",
      "archive_threads",
      "move_to_folder",
      "set_labels",
      "schedule_send",
      "get_attachment",
      "__proto__",
    ]) {
      const result = await callMailspringReadTool({ port: 1, token: TOKEN }, tool, {}, fetchImpl);
      expect(result.isError).toBe(true);
    }
    const overridden = await callMailspringReadTool(
      { port: 1, token: TOKEN },
      "get_selected_threads",
      { threadId: "outside" },
      fetchImpl,
    );
    expect(overridden.isError).toBe(true);
    expect(requests).toBe(0);
  });

  it("keeps the token out of an error and never follows a redirect", async () => {
    const seen: RequestInit[] = [];
    const fetchImpl = (async (_url: string, init: RequestInit) => {
      seen.push(init);
      throw new Error(`connect failed with Bearer ${TOKEN}`);
    }) as unknown as typeof fetch;
    const result = await callMailspringReadTool(
      { port: 41_000, token: TOKEN },
      "get_selected_threads",
      {},
      fetchImpl,
    );
    expect(result.text).not.toContain(TOKEN);
    expect(result.text).toContain("[redacted]");
    expect(seen[0]?.redirect).toBe("error");
  });
});
