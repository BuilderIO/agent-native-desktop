import * as NodeTest from "node:test";
import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeReadline from "node:readline";
import * as NodeEvents from "node:events";
import * as NodeURL from "node:url";
import { NativeHelperHost } from "../host.ts";
import { spawnPrivateHelper } from "./process.ts";

const script = NodeURL.fileURLToPath(new URL("./private-helper.ts", import.meta.url));
NodeTest.test(
  "real private child authenticates and closes, and wrong token is rejected",
  async () => {
    const host = new NativeHelperHost(spawnPrivateHelper);
    await Promise.all([host.start(), host.start()]);
    await Promise.all([host.close(), host.close()]);
    const controller = new AbortController();
    const helper = await spawnPrivateHelper(
      NodeCrypto.randomBytes(32).toString("hex"),
      controller.signal,
    );
    try {
      await NodeAssert.rejects(
        helper.authenticate(NodeCrypto.randomBytes(32).toString("hex"), controller.signal),
        /authentication failed/,
      );
    } finally {
      await helper.stop();
    }
  },
);

NodeTest.test("helper rejects replay of an already accepted proof", async () => {
  const token = NodeCrypto.randomBytes(32).toString("hex");
  const child = NodeChildProcess.spawn(process.execPath, [script], {
    stdio: ["pipe", "pipe", "ignore", "pipe"],
  });
  const secret = child.stdio[3];
  if (!secret || !("end" in secret)) throw new Error("No secret pipe");
  secret.end(token);
  const lines = NodeReadline.createInterface({ input: child.stdout! });
  const iterator = lines[Symbol.asyncIterator]();
  try {
    const hello = JSON.parse((await iterator.next()).value!);
    const proof = NodeCrypto.createHmac("sha256", token)
      .update(`host:${hello.nonce}`)
      .digest("hex");
    child.stdin!.write(JSON.stringify({ proof }) + "\n");
    NodeAssert.ok(JSON.parse((await iterator.next()).value!).ready);
    const exited = NodeEvents.once(child, "exit");
    child.stdin!.write(JSON.stringify({ proof }) + "\n");
    const [code] = await exited;
    NodeAssert.equal(code, 1);
  } finally {
    lines.close();
    if (child.exitCode === null && child.signalCode === null) child.kill();
  }
});
