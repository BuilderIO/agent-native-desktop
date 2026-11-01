import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHmac, randomBytes } from "node:crypto";
import { createInterface } from "node:readline";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { NativeHelperHost } from "../host.ts";
import { spawnPrivateHelper } from "./process.ts";

const script = fileURLToPath(new URL("./private-helper.ts", import.meta.url));
test("real private child authenticates and closes, and wrong token is rejected", async () => {
  const host = new NativeHelperHost(spawnPrivateHelper);
  await Promise.all([host.start(), host.start()]);
  await Promise.all([host.close(), host.close()]);
  const controller = new AbortController();
  const helper = await spawnPrivateHelper(randomBytes(32).toString("hex"), controller.signal);
  try {
    await assert.rejects(
      helper.authenticate(randomBytes(32).toString("hex"), controller.signal),
      /authentication failed/,
    );
  } finally {
    await helper.stop();
  }
});

test("helper rejects replay of an already accepted proof", async () => {
  const token = randomBytes(32).toString("hex");
  const child = spawn(process.execPath, [script], { stdio: ["pipe", "pipe", "ignore", "pipe"] });
  const secret = child.stdio[3];
  if (!secret || !("end" in secret)) throw new Error("No secret pipe");
  secret.end(token);
  const lines = createInterface({ input: child.stdout! });
  const iterator = lines[Symbol.asyncIterator]();
  try {
    const hello = JSON.parse((await iterator.next()).value!);
    const proof = createHmac("sha256", token).update(`host:${hello.nonce}`).digest("hex");
    child.stdin!.write(JSON.stringify({ proof }) + "\n");
    assert.ok(JSON.parse((await iterator.next()).value!).ready);
    const exited = once(child, "exit");
    child.stdin!.write(JSON.stringify({ proof }) + "\n");
    const [code] = await exited;
    assert.equal(code, 1);
  } finally {
    lines.close();
    if (child.exitCode === null && child.signalCode === null) child.kill();
  }
});
