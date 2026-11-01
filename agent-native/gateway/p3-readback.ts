import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeChildProcess from "node:child_process";
import * as NodeNet from "node:net";

const temp = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "t3-p3-"));
const link = NodePath.resolve("agent-native/gateway/node_modules");
const pi =
  "/Users/steve/Projects/builder/agent-native/framework/.tmp/replica-home/t3-runtime/pi-proof/node_modules/.bin/pi";
let linked = false;
try {
  await NodeFSP.symlink(NodePath.resolve("packages/provider-pi/node_modules"), link, "dir");
  linked = true;
  const wrapper = NodePath.join(temp, "pi-wrapper");
  await NodeFSP.writeFile(
    wrapper,
    `#!/bin/sh\nprintf '%s' "$$" > "$T3_PROOF_PID_FILE"\nexec "${pi}" "$@"\n`,
    { mode: 0o700 },
  );
  const child = NodeChildProcess.spawn(
    NodePath.resolve("node_modules/.bin/vp"),
    ["test", "run", "agent-native/gateway/t3-adapter.test.ts"],
    {
      stdio: "inherit",
      env: {
        PATH: process.env.PATH,
        HOME: temp,
        TMPDIR: temp,
        T3_PROOF_PI_BINARY: wrapper,
        T3_PROOF_PID_FILE: NodePath.join(temp, "pid"),
        T3_PROOF_PORT_FILE: NodePath.join(temp, "port"),
        T3_PROOF_LOCATOR: NodePath.join(temp, "locator.json"),
        T3_PROOF_BROKER_PORT_FILE: NodePath.join(temp, "broker-port"),
      },
    },
  );
  const outcome = await new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(
    (resolve, reject) => {
      child.once("error", reject);
      child.once("exit", (code, signal) => resolve({ code, signal }));
    },
  );
  if (outcome.code !== 0) throw new Error(`adapter runner failed: ${JSON.stringify(outcome)}`);
  const pid = Number(await NodeFSP.readFile(NodePath.join(temp, "pid"), "utf8"));
  const port = Number(await NodeFSP.readFile(NodePath.join(temp, "port"), "utf8"));
  if (!Number.isSafeInteger(pid) || pid <= 0 || !Number.isSafeInteger(port) || port <= 0)
    throw new Error("Invalid process or port readback");
  try {
    process.kill(pid, 0);
    throw new Error(`Pi process ${pid} remains alive`);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
  }
  const brokerPort = Number(await NodeFSP.readFile(NodePath.join(temp, "broker-port"), "utf8"));
  if (!Number.isSafeInteger(brokerPort) || brokerPort <= 0) throw new Error("Invalid broker port");
  for (const listenerPort of [port, brokerPort]) {
    const probe = NodeNet.createServer();
    await new Promise<void>((resolve, reject) => {
      probe.once("error", reject);
      probe.listen(listenerPort, "127.0.0.1", resolve);
    });
    await new Promise<void>((resolve, reject) =>
      probe.close((error) => (error ? reject(error) : resolve())),
    );
  }
  await assertMissing(NodePath.join(temp, "locator.json"));
  console.log(
    `P3 readback: Pi PID ${pid} absent; fake and broker ports ${port}, ${brokerPort} rebound; locator removed`,
  );
} finally {
  if (linked) await NodeFSP.unlink(link);
  await NodeFSP.rm(temp, { recursive: true, force: true });
}

async function assertMissing(path: string) {
  try {
    await NodeFSP.access(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  throw new Error("Locator remains after shutdown");
}
