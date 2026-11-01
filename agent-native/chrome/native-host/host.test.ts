import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeStream from "node:stream";
import * as NodeTest from "node:test";
import { NativeMessageReader, writeNativeMessage } from "./stdio.ts";
import { runNativeHost } from "./host.ts";

function encode(value: unknown): Buffer {
  const body = Buffer.from(JSON.stringify(value));
  const header = Buffer.alloc(4);
  header.writeUInt32LE(body.length);
  return Buffer.concat([header, body]);
}

NodeTest.test(
  "native messages decode split little-endian frames and reject oversized input",
  async () => {
    const input = new NodeStream.PassThrough();
    const reader = new NativeMessageReader(input);
    const frame = encode({ id: "a", op: "begin" });
    input.write(frame.subarray(0, 2));
    input.write(frame.subarray(2, 6));
    input.write(frame.subarray(6));
    NodeAssert.deepEqual(await reader.read(), { kind: "message", value: { id: "a", op: "begin" } });
    const bad = Buffer.alloc(4);
    bad.writeUInt32LE(65537);
    const malformed = new NodeStream.PassThrough();
    const badReader = new NativeMessageReader(malformed);
    malformed.write(bad);
    await NodeAssert.rejects(badReader.read(), /limit|length/i);
  },
);

NodeTest.test(
  "JSON null is a message, while partial frames and stream failures reject",
  async () => {
    const input = new NodeStream.PassThrough();
    const reader = new NativeMessageReader(input);
    input.write(encode(null));
    NodeAssert.deepEqual(await reader.read(), { kind: "message", value: null });
    input.end(Buffer.from([3, 0, 0, 0, 123]));
    await NodeAssert.rejects(reader.read(), /truncated/i);

    const failed = new NodeStream.PassThrough();
    const failedReader = new NativeMessageReader(failed);
    failed.write(Buffer.concat([encode({ queued: true }), Buffer.alloc(4).fill(255)]));
    await NodeAssert.rejects(failedReader.read(), /length/i);
    failedReader.dispose();
    reader.dispose();
  },
);

NodeTest.test("reader bounds queued frames and detaches listeners on disposal", async () => {
  const input = new NodeStream.PassThrough();
  const reader = new NativeMessageReader(input);
  const frame = encode({ ok: true });
  input.write(Buffer.concat(Array.from({ length: 17 }, () => frame)));
  await NodeAssert.rejects(reader.read(), /queue/i);
  reader.dispose();
  NodeAssert.equal(input.listenerCount("data"), 0);
});

NodeTest.test("actual child stdio accepts and emits Chrome little-endian framing", async () => {
  const source = `import(${JSON.stringify(new URL("./host.ts", import.meta.url).href)}).then(({runNativeHost})=>runNativeHost({configuredVerifiedExtensionId:'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',suppliedOrigin:'chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',verifyHostOwnership:async()=>true,selectHostInvocation:async()=>'host-owned',createSession:async()=>({status:'ok',value:{scope:()=>({target:'app',context:{workspace:'w'}}),begin:async()=>({status:'ok',value:'nonce'}),accept:async()=>({status:'ok',value:false}),inventory:async()=>({status:'ok',value:[]}),close:()=>{}}}),input:process.stdin,output:process.stdout})).then(()=>process.exit(0),()=>process.exit(1));`;
  const child = NodeChildProcess.spawn(
    process.execPath,
    ["--experimental-strip-types", "-e", source],
    {
      stdio: ["pipe", "pipe", "ignore"],
    },
  );
  const reader = new NativeMessageReader(child.stdout);
  await writeNativeMessage(child.stdin, { id: "child-1", op: "begin" });
  NodeAssert.deepEqual(await reader.read(), {
    kind: "message",
    value: { id: "child-1", status: "ok", value: "nonce" },
  });
  child.stdin.end();
  await new Promise<void>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (code) =>
      code === 0 ? resolve() : reject(new Error(`Child exited ${code}`)),
    );
  });
});

NodeTest.test(
  "entry is unavailable without verified ID and host ownership; no invocation selected",
  async () => {
    const input = new NodeStream.PassThrough();
    const output = new NodeStream.PassThrough();
    let selected = false;
    const result = await runNativeHost({
      configuredVerifiedExtensionId: undefined,
      suppliedOrigin: "chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      verifyHostOwnership: async () => true,
      selectHostInvocation: async () => {
        selected = true;
        return "host-owned";
      },
      createSession: async () => ({ status: "unavailable" }),
      input,
      output,
    });
    NodeAssert.deepEqual(result, { status: "unavailable" });
    NodeAssert.equal(selected, false);
  },
);

NodeTest.test("wrong scope origin and unowned bootstrap fail before session creation", async () => {
  for (const options of [
    {
      suppliedOrigin: "chrome-extension://bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
      verifyHostOwnership: async () => true,
    },
    {
      suppliedOrigin: "chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      verifyHostOwnership: async () => false,
    },
  ]) {
    let created = false;
    const result = await runNativeHost({
      configuredVerifiedExtensionId: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      ...options,
      selectHostInvocation: async () => "selected-by-host",
      createSession: async () => {
        created = true;
        return { status: "unavailable" };
      },
      input: new NodeStream.PassThrough(),
      output: new NodeStream.PassThrough(),
    });
    NodeAssert.deepEqual(result, { status: "unavailable" });
    NodeAssert.equal(created, false);
  }
});

NodeTest.test("clean stdio disconnect closes the run-scoped session", async () => {
  const input = new NodeStream.PassThrough();
  const output = new NodeStream.PassThrough();
  let closed = false;
  const session = {
    scope: () => ({
      target: "app",
      context: {
        authority: "https://example.test",
        workspace: "w",
        accountEpoch: "e",
        revocation: 1,
      },
    }),
    begin: async () => ({ status: "ok", value: "nonce" }),
    accept: async () => ({ status: "ok", value: false }),
    inventory: async () => ({ status: "ok", value: false }),
    close: () => {
      closed = true;
    },
  };
  const running = runNativeHost({
    configuredVerifiedExtensionId: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    suppliedOrigin: "chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    verifyHostOwnership: async () => true,
    selectHostInvocation: async () => "selected-on-host",
    createSession: async () => ({ status: "ok", value: session as never }),
    input,
    output,
  });
  input.end();
  NodeAssert.deepEqual(await running, { status: "ok", value: undefined });
  NodeAssert.equal(closed, true);
});

NodeTest.test("disconnect ends the host while a session operation is pending", async () => {
  const input = new NodeStream.PassThrough();
  const output = new NodeStream.PassThrough();
  let closed = false;
  let began!: () => void;
  const beganOperation = new Promise<void>((resolve) => {
    began = resolve;
  });
  const session = {
    scope: () => ({ target: "app", context: { workspace: "w" } }),
    begin: () => {
      began();
      return new Promise(() => {});
    },
    accept: async () => ({ status: "ok", value: false }),
    inventory: async () => ({ status: "ok", value: [] }),
    close: () => {
      closed = true;
    },
  };
  const running = runNativeHost({
    configuredVerifiedExtensionId: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    suppliedOrigin: "chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    verifyHostOwnership: async () => true,
    selectHostInvocation: async () => "selected-on-host",
    createSession: async () => ({ status: "ok", value: session as never }),
    input,
    output,
  });
  input.write(encode({ id: "pending", op: "begin" }));
  await beganOperation;
  input.end();
  NodeAssert.deepEqual(await running, { status: "revoked" });
  NodeAssert.equal(closed, true);
});

NodeTest.test("both Chrome origin spellings bind to the exact manifest origin", async () => {
  for (const suffix of ["", "/"]) {
    const canonical = "chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/";
    let verified = "";
    let bound = "";
    const result = await runNativeHost({
      configuredVerifiedExtensionId: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      suppliedOrigin: canonical.slice(0, -1) + suffix,
      verifyHostOwnership: async (origin) => {
        verified = origin;
        return true;
      },
      selectHostInvocation: async () => "host-only",
      createSession: async (_invocation, origin) => {
        bound = origin;
        return { status: "unavailable" };
      },
      input: new NodeStream.PassThrough(),
      output: new NodeStream.PassThrough(),
    });
    NodeAssert.equal(result.status, "unavailable");
    NodeAssert.equal(verified, canonical);
    NodeAssert.equal(bound, canonical);
  }
});
