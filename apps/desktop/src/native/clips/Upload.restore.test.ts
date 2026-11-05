// @effect-diagnostics nodeBuiltinImport:off -- Private local recovery fixtures.
import { test } from "vite-plus/test";
import * as NodeAssert from "node:assert/strict";
import { createClipUpload, type ClipUploadCheckpoint } from "./Upload.ts";

function fixture() {
  const identity = JSON.stringify(["person@example.test", "user", "org"]);
  const input = {
    bytes: new Uint8Array([1, 2, 3]).buffer,
    mimeType: "video/webm",
    durationMs: 1000,
  };
  let saved: ClipUploadCheckpoint | undefined;
  let attempts = 0,
    failCheckpointAt = 0,
    createLost = false,
    refusal = 0,
    status = "uploading";
  const requests: { url: string; method: string }[] = [];
  const opened: string[] = [];
  let serverId = "";
  const session = {
    async fetch(url: string, init?: RequestInit) {
      requests.push({ url, method: init?.method || "GET" });
      if (refusal) return Response.json({ error: "refused" }, { status: refusal });
      if (url.endsWith("/auth/session"))
        return Response.json({ email: "person@example.test", userId: "user", orgId: "org" });
      if (url.endsWith("/create-recording")) {
        serverId = JSON.parse(String(init?.body)).id;
        if (createLost) throw new Error("lost create response");
        return Response.json({ result: { id: serverId, uploadMode: "buffered" } });
      }
      if (url.endsWith("/status"))
        return Response.json({
          recording: {
            id: serverId,
            status,
            sourceSizeBytes: status === "ready" ? input.bytes.byteLength : null,
            durationMs: input.durationMs,
          },
        });
      const params = new URL(url).searchParams;
      if (params.get("isFinal") === "1") {
        status = "ready";
        return Response.json({
          ok: true,
          finalized: true,
          status: "ready",
          sourceSizeBytes: input.bytes.byteLength,
          durationMs: input.durationMs,
        });
      }
      return Response.json({
        ok: true,
        finalized: false,
        index: Number(params.get("index")),
        bytes: (init!.body as Uint8Array).byteLength,
      });
    },
  };
  const make = () =>
    createClipUpload({
      session: () => session,
      isCurrent: () => true,
      expectedIdentity: () => identity,
      open: (id) => opened.push(id),
      save: async () => {},
      checkpoint: async (value) => {
        attempts++;
        if (attempts === failCheckpointAt) throw new Error("checkpoint unavailable");
        saved = structuredClone(value);
      },
    });
  return {
    input,
    requests,
    opened,
    make,
    saved: () => saved!,
    failAt: (n: number) => {
      failCheckpointAt = n;
    },
    loseCreate: () => {
      createLost = true;
    },
    refuse: (n: number) => {
      refusal = n;
    },
    setStatus: (value: string) => {
      status = value;
    },
  };
}
test("restores a confirmed boundary and finishes with the same recording id", async () => {
  const f = fixture();
  f.failAt(3); // create in-flight, acknowledged boundary, fail before chunk
  await NodeAssert.rejects(f.make().upload(f.input), /checkpoint unavailable/);
  const saved = f.saved();
  NodeAssert.equal(saved.state, "boundary");
  const result = await f.make().restore(f.input, saved);
  NodeAssert.equal(result.status, "completed");
  if (result.status === "completed") NodeAssert.equal(result.id, saved.id);
  NodeAssert.equal(f.requests.filter((r) => r.url.endsWith("/create-recording")).length, 1);
  NodeAssert.deepEqual(f.opened, [saved.id]);
});
test("lost create never issues another POST, and can verify a ready original", async () => {
  const f = fixture();
  f.loseCreate();
  await NodeAssert.rejects(f.make().upload(f.input), /lost create/);
  const saved = f.saved();
  NodeAssert.equal(saved.state, "in-flight");
  const writes = f.requests.filter((r) => r.method === "POST").length;
  NodeAssert.deepEqual(await f.make().restore(f.input, saved), { status: "needs-local-export" });
  NodeAssert.equal(f.requests.filter((r) => r.method === "POST").length, writes);
  f.setStatus("ready");
  const ready = await f.make().restore(f.input, saved);
  NodeAssert.equal(ready.status, "completed");
});
test("durably latches refusal and never checks status or posts afterward", async () => {
  const f = fixture();
  f.failAt(3);
  await NodeAssert.rejects(f.make().upload(f.input));
  f.refuse(403);
  await NodeAssert.rejects(f.make().restore(f.input, f.saved()), /Upload stopped/);
  const saved = f.saved();
  NodeAssert.equal(saved.state, "refused");
  const count = f.requests.length;
  NodeAssert.deepEqual(await f.make().restore(f.input, saved), { status: "stopped" });
  NodeAssert.equal(f.requests.length, count);
});
test("wrong local bytes cannot trigger network", async () => {
  const f = fixture();
  f.failAt(3);
  await NodeAssert.rejects(f.make().upload(f.input));
  const count = f.requests.length;
  NodeAssert.deepEqual(
    await f.make().restore({ ...f.input, bytes: new Uint8Array([3, 2, 1]).buffer }, f.saved()),
    { status: "needs-local-export" },
  );
  NodeAssert.equal(f.requests.length, count);
});
test.each([401, 409])(
  "restoration persists refusal %s before allowing another attempt",
  async (code) => {
    const f = fixture();
    f.failAt(3);
    await NodeAssert.rejects(f.make().upload(f.input));
    f.refuse(code);
    await NodeAssert.rejects(f.make().restore(f.input, f.saved()), /Upload stopped/);
    const count = f.requests.length;
    NodeAssert.deepEqual(await f.make().restore(f.input, f.saved()), { status: "stopped" });
    NodeAssert.equal(f.requests.length, count);
  },
);

test("refused restore fences the same operation after discard, while a new operation may upload", async () => {
  const f = fixture();
  f.failAt(3);
  const input = { ...f.input, operationId: "00000000-0000-4000-8000-000000000001" };
  await NodeAssert.rejects(f.make().upload(input));
  const uploader = f.make();
  const saved = { ...f.saved(), state: "refused" as const };
  NodeAssert.deepEqual(await uploader.restore(input, saved), { status: "stopped" });
  uploader.discardPending();
  const count = f.requests.length;
  await NodeAssert.rejects(uploader.upload({ ...input, title: "changed" }), /stopped/);
  NodeAssert.equal(f.requests.length, count);
  await uploader.upload({ ...input, operationId: "00000000-0000-4000-8000-000000000002" });
});
test("uncertain restore prevents creating a new recording for the same operation", async () => {
  const f = fixture();
  f.loseCreate();
  await NodeAssert.rejects(f.make().upload(f.input));
  const uploader = f.make();
  NodeAssert.deepEqual(await uploader.restore(f.input, f.saved()), {
    status: "needs-local-export",
  });
  uploader.discardPending();
  const count = f.requests.length;
  await NodeAssert.rejects(uploader.upload({ ...f.input, title: "changed" }), /uncertain/);
  NodeAssert.equal(f.requests.length, count);
});
