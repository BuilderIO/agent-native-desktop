import { describe, expect, it } from "vite-plus/test";
import { createClipUpload, type ClipUploadCheckpoint } from "./Upload.ts";

function fixture(
  options: {
    mode?: string;
    pending?: boolean;
    waitingStorage?: boolean;
    recoveryDisabled?: boolean;
    loseFinalizeResponse?: boolean;
    wrongBytes?: boolean;
    backupFailure?: boolean;
    refusalBody?: Record<string, unknown>;
    beforeSave?: () => Promise<void>;
    expectedIdentity?: () => string | undefined;
    finalFailureOnce?: boolean;
    finalFailureAlways?: boolean;
    rejectChunkStatus?: number;
    hangFinalOnce?: boolean;
    chunkTimeoutMs?: number;
    htmlFinalStatus?: number;
    hangCreate?: boolean;
    requestTimeoutMs?: number;
    createFailureOnce?: boolean;
    checkpoint?: boolean;
    serviceBaseUrl?: string;
  } = {},
) {
  const requests: { url: URL; init: RequestInit | undefined }[] = [];
  const saved: unknown[] = [];
  const opened: string[] = [];
  const checkpoints: ClipUploadCheckpoint[] = [];
  let email = "qa@example.test";
  let current = true;
  let ready = !options.pending;
  let refusal = 0;
  let finalCalls = 0;
  let createCalls = 0;
  let serverId = "";
  let storageReady = !options.waitingStorage;
  let storageFinalized = false;
  const input = {
    bytes: new Uint8Array([1, 2, 3]).buffer,
    mimeType: "video/webm",
    durationMs: 1100,
    title: "QA test",
  };
  const session = {
    fetch: async (url: string, init?: RequestInit) => {
      requests.push({ url: new URL(url), init });
      if (url.endsWith("/auth/session"))
        return Response.json({ email, userId: email, orgId: "qa" });
      if (refusal) return Response.json({ error: "refused" }, { status: refusal });
      if (options.refusalBody) return Response.json(options.refusalBody);
      if (url.endsWith("/create-recording") && options.hangCreate)
        // A real fetch rejects when its signal aborts; without that this bound could never fire.
        return new Promise<Response>((_resolve, reject) => {
          const signal = (init as RequestInit | undefined)?.signal;
          if (!signal) return;
          if (signal.aborted) return reject(signal.reason);
          signal.addEventListener("abort", () => reject(signal.reason), { once: true });
        });
      if (url.endsWith("/create-recording")) {
        createCalls++;
        if (options.createFailureOnce && createCalls === 1) throw new Error("Create response lost");
        expect(saved).toHaveLength(
          requests.filter((request) => request.url.pathname.endsWith("/create-recording")).length,
        );
        serverId = JSON.parse(String(init?.body)).id;
        return Response.json({
          result: { id: serverId, uploadMode: options.mode ?? "buffered" },
        });
      }
      const receipt = {
        status: ready ? "ready" : "processing",
        sourceSizeBytes: options.wrongBytes ? 2 : input.bytes.byteLength,
        durationMs: 1100,
        verificationPending: !ready,
      };
      if (url.endsWith("/finalize-recording")) {
        expect(JSON.parse(String(init?.body))).toEqual({ id: serverId });
        storageFinalized = storageReady;
        if (storageFinalized && options.loseFinalizeResponse)
          throw new Error("finalize response lost");
        return Response.json({
          ...receipt,
          id: serverId,
          status: storageReady ? "ready" : "waiting_storage",
        });
      }
      if (url.endsWith("/status")) {
        if (
          (options.waitingStorage && !storageFinalized) ||
          options.finalFailureAlways ||
          (options.finalFailureOnce && finalCalls === 1) ||
          options.createFailureOnce
        )
          return Response.json({
            recording: {
              id: serverId,
              status: "uploading",
              recoveryEnabled: !options.recoveryDisabled,
            },
          });
        return Response.json({ recording: { id: serverId, ...receipt } });
      }
      if (new URL(url).searchParams.get("isFinal") === "1") {
        finalCalls++;
        if (options.waitingStorage)
          return Response.json(
            { ok: true, finalized: false, status: "waiting_storage", storageSetupRequired: true },
            { status: 202 },
          );
        if (options.hangFinalOnce && finalCalls === 1)
          // A real fetch rejects when its signal aborts; this mock has to do the same or the bound cannot fire.
          return new Promise<Response>((_resolve, reject) => {
            const signal = (init as RequestInit | undefined)?.signal;
            if (!signal) return;
            if (signal.aborted) return reject(signal.reason);
            signal.addEventListener("abort", () => reject(signal.reason), { once: true });
          });
        if (options.htmlFinalStatus)
          return new Response("<!doctype html><html><body>gateway</body></html>", {
            status: options.htmlFinalStatus,
            headers: { "Content-Type": "text/html" },
          });
        if (options.rejectChunkStatus)
          return new Response("bad request", { status: options.rejectChunkStatus });
        if (options.finalFailureAlways || (options.finalFailureOnce && finalCalls === 1))
          throw new Error("Final request not accepted");
      }
      const params = new URL(url).searchParams;
      if (params.get("isFinal") !== "1")
        return Response.json({
          ok: true,
          finalized: false,
          index: Number(params.get("index")),
          bytes: (init!.body as Uint8Array).byteLength,
        });
      return Response.json({ ok: true, finalized: ready, ...receipt });
    },
  };
  const makeUploader = () =>
    createClipUpload({
      ...(options.serviceBaseUrl ? { serviceBaseUrl: options.serviceBaseUrl } : {}),
      ...(options.checkpoint
        ? {
            checkpoint: async (value) => {
              checkpoints.push(value);
            },
          }
        : {}),
      ...(options.expectedIdentity ? { expectedIdentity: options.expectedIdentity } : {}),
      ...(options.chunkTimeoutMs === undefined ? {} : { chunkTimeoutMs: options.chunkTimeoutMs }),
      ...(options.requestTimeoutMs === undefined
        ? {}
        : { requestTimeoutMs: options.requestTimeoutMs }),
      session: () => session,
      isCurrent: () => current,
      open: (id) => {
        opened.push(id);
      },
      save: async (bytes, metadata) => {
        if (options.backupFailure) throw new Error("Backup unavailable");
        await options.beforeSave?.();
        saved.push({ bytes, metadata });
      },
    });
  return {
    input,
    requests,
    saved,
    opened,
    uploader: makeUploader(),
    makeUploader,
    checkpoints,
    setEmail: (v: string) => {
      email = v;
    },
    setCurrent: (v: boolean) => {
      current = v;
    },
    setReady: () => {
      ready = true;
    },
    connectStorage: () => {
      storageReady = true;
    },
    refuse: (v: number) => {
      refusal = v;
    },
  };
}

describe("desktop clip upload", () => {
  it("records an export-only checkpoint when the server disables upload recovery", async () => {
    const f = fixture({ waitingStorage: true, recoveryDisabled: true, checkpoint: true });
    await expect(f.uploader.upload(f.input)).rejects.toThrow("Video storage is not connected");
    const attempts = f.requests.filter((r) => r.init?.method === "POST").length;
    await expect(f.makeUploader().restore(f.input, f.checkpoints.at(-1)!)).resolves.toEqual({
      status: "needs-local-export",
    });
    expect(f.checkpoints.at(-1)?.state).toBe("local-export");
    expect(f.requests.filter((r) => r.init?.method === "POST")).toHaveLength(attempts);
  });
  it.each([false, true])(
    "recovers a storage-blocked upload (lost response: %s)",
    async (loseFinalizeResponse) => {
      const f = fixture({ waitingStorage: true, checkpoint: true, loseFinalizeResponse });
      await expect(f.uploader.upload(f.input)).rejects.toThrow("Video storage is not connected");
      expect(f.opened).toHaveLength(0);
      expect(f.checkpoints.at(-1)?.state).toBe("waiting-storage");
      const chunks = f.requests.filter((r) => r.url.pathname.endsWith("/chunk")).length;
      await expect(f.makeUploader().restore(f.input, f.checkpoints.at(-1)!)).resolves.toEqual({
        status: "storage-required",
      });
      f.connectStorage();
      await expect(f.makeUploader().restore(f.input, f.checkpoints.at(-1)!)).resolves.toMatchObject(
        {
          status: "completed",
          id: f.checkpoints[0]?.id,
        },
      );
      expect(f.requests.filter((r) => r.url.pathname.endsWith("/chunk"))).toHaveLength(chunks);
      expect(f.saved).toHaveLength(1);
    },
  );
  it("backs up before creating a private recording and verifies completion before opening", async () => {
    const f = fixture();
    const result = await f.uploader.upload(f.input);
    expect(result).toEqual({
      id: f.opened[0],
      url: `https://beta.clips.agent-native.com/r/${f.opened[0]}`,
    });
    expect(f.saved).toHaveLength(1);
    const writes = f.requests.filter((r) => r.init?.method === "POST");
    expect(JSON.parse(String(writes[0]!.init?.body))).toMatchObject({
      title: "QA test",
      visibility: "private",
      expectedOwnerEmail: "qa@example.test",
      recordingPlatform: "desktop",
    });
    expect(writes[1]!.url.searchParams.get("isFinal")).toBe("0");
    expect(writes[2]!.url.searchParams.get("isFinal")).toBe("1");
    expect((writes[2]!.init!.body as Uint8Array).byteLength).toBe(0);
    expect(f.opened).toHaveLength(1);
    expect(f.requests.every((r) => r.url.origin === "https://beta.clips.agent-native.com")).toBe(
      true,
    );
  });

  it("uses the app-prefixed actions and API with the auth session at the base origin", async () => {
    const f = fixture({ serviceBaseUrl: "https://labs.agent-native.com/clips" });
    const result = await f.uploader.upload(f.input);
    expect(result.url).toBe(`https://labs.agent-native.com/clips/r/${f.opened[0]}`);
    const urls = f.requests.map((request) => request.url.href);
    expect(urls).toContain("https://labs.agent-native.com/_agent-native/auth/session");
    expect(urls).toContain(
      "https://labs.agent-native.com/clips/_agent-native/actions/create-recording",
    );
    expect(urls.some((url) => new URL(url).pathname.startsWith("/clips/api/uploads/"))).toBe(true);
    expect(urls.every((url) => new URL(url).origin === "https://labs.agent-native.com")).toBe(true);
  });

  it("sends a short streaming clip in the final request", async () => {
    const f = fixture({ mode: "streaming" });
    await f.uploader.upload(f.input);
    const chunks = f.requests.filter((r) => r.url.pathname.endsWith("/chunk"));
    expect(chunks).toHaveLength(1);
    expect(chunks[0]!.url.searchParams.get("isFinal")).toBe("1");
    expect((chunks[0]!.init!.body as Uint8Array).byteLength).toBe(3);
  });

  it("opens an accepted upload and retains the local file until status confirms it", async () => {
    const f = fixture({ pending: true, checkpoint: true });
    const uploaded = await f.uploader.upload(f.input);
    expect(uploaded.verificationPending).toBe(true);
    expect(f.opened).toEqual([uploaded.id]);
    expect(f.checkpoints.at(-1)?.state).toBe("verifying");
    const recovering = f.makeUploader();
    const posts = f.requests.filter((r) => r.init?.method === "POST").length;
    await expect(recovering.restore(f.input, f.checkpoints.at(-1)!)).resolves.toEqual({
      status: "processing",
    });
    expect(f.checkpoints.at(-1)?.state).toBe("verifying");
    f.setReady();
    await expect(recovering.restore(f.input, f.checkpoints.at(-1)!)).resolves.toEqual({
      id: uploaded.id,
      url: uploaded.url,
      status: "completed",
    });
    expect(f.requests.filter((r) => r.init?.method === "POST")).toHaveLength(posts);
    expect(f.checkpoints.at(-1)?.state).toBe("completed");
    expect(f.saved).toHaveLength(1);
  });

  it("refuses account changes before retrying a pending write", async () => {
    const f = fixture({ pending: true, checkpoint: true });
    await f.uploader.upload(f.input);
    const posts = f.requests.filter((r) => r.init?.method === "POST").length;
    f.setEmail("other@example.test");
    await expect(f.makeUploader().restore(f.input, f.checkpoints.at(-1)!)).rejects.toThrow(
      "session changed",
    );
    expect(f.requests.filter((r) => r.init?.method === "POST")).toHaveLength(posts);
  });

  it("latches a refused write and never retries through another route", async () => {
    const f = fixture();
    f.refuse(409);
    await expect(f.uploader.upload(f.input)).rejects.toThrow("409");
    const count = f.requests.length;
    await expect(f.uploader.upload(f.input)).rejects.toThrow("409");
    expect(f.requests).toHaveLength(count);
  });

  it("denies a revoked workspace before any network call", async () => {
    const f = fixture();
    f.setCurrent(false);
    await expect(f.uploader.upload(f.input)).rejects.toThrow("session changed");
    expect(f.requests).toHaveLength(0);
  });
  it("does not create a recording if the durable backup fails", async () => {
    const f = fixture({ backupFailure: true });
    await expect(f.uploader.upload(f.input)).rejects.toThrow("Backup unavailable");
    expect(f.requests.filter((r) => r.init?.method === "POST")).toHaveLength(0);
    expect(f.opened).toHaveLength(0);
  });

  it("does not open a ready receipt with missing source bytes", async () => {
    const f = fixture({ wrongBytes: true });
    // Source lib/upload-verification.ts `verifyFinalizeReceipt` names the confirmed byte count in this sentence.
    await expect(f.uploader.upload(f.input)).rejects.toThrow(
      "Clip may be incomplete. The server confirmed 2 of 3 source bytes; the local backup was kept.",
    );
    expect(f.opened).toHaveLength(0);
    expect(f.saved).toHaveLength(1);
  });

  it("aligns streaming chunks and sends the remaining bytes only once", async () => {
    const f = fixture({ mode: "streaming" });
    f.input.bytes = new Uint8Array(15 * 256 * 1024 + 19).buffer;
    await f.uploader.upload(f.input);
    const chunks = f.requests.filter((r) => r.url.pathname.endsWith("/chunk"));
    expect(chunks.map((r) => (r.init!.body as Uint8Array).byteLength)).toEqual([
      15 * 256 * 1024,
      19,
    ]);
    expect(chunks.map((r) => r.url.searchParams.get("index"))).toEqual(["0", "1"]);
    expect(chunks.map((r) => r.url.searchParams.get("isFinal"))).toEqual(["0", "1"]);
  });
  it.each([401, 403, 409])("labels refusal %s as stopped and does not retry", async (status) => {
    const f = fixture();
    f.refuse(status);
    await expect(f.uploader.upload(f.input)).rejects.toThrow("Upload stopped:");
    const count = f.requests.length;
    await expect(f.uploader.upload(f.input)).rejects.toThrow("Upload stopped:");
    expect(f.requests).toHaveLength(count);
  });

  it.each([{ approvalRequired: true }, { status: "refused" }, { errorCode: "approval_required" }])(
    "latches successful HTTP responses that carry an approval or refusal",
    async (body) => {
      const f = fixture({ refusalBody: body });
      await expect(f.uploader.upload(f.input)).rejects.toThrow("Upload stopped:");
      const count = f.requests.length;
      await expect(f.uploader.upload(f.input)).rejects.toThrow("Upload stopped:");
      expect(f.requests).toHaveLength(count);
    },
  );

  it("discards only pending memory and preserves the durable backup", async () => {
    const f = fixture({ wrongBytes: true });
    await expect(f.uploader.upload(f.input)).rejects.toThrow("local backup was kept");
    const firstId = (f.saved[0] as { metadata: { id: string } }).metadata.id;
    f.uploader.discardPending();
    f.setReady();
    const next = await f.uploader.upload({ ...f.input, bytes: new Uint8Array([4, 5]).buffer });
    expect(next.id).not.toBe(firstId);
    expect(f.saved).toHaveLength(2);
  });

  it("refuses to discard while a backup or upload is in flight", async () => {
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const f = fixture({
      beforeSave: async () => {
        entered.resolve();
        await release.promise;
      },
    });
    const upload = f.uploader.upload(f.input);
    await entered.promise;
    try {
      expect(() => f.uploader.discardPending()).toThrow("already running");
    } finally {
      release.resolve();
    }
    await upload;
  });

  it("rechecks the authenticated account after backup before the create write", async () => {
    const f = fixture({
      beforeSave: async () => {
        f.setEmail("switched@example.test");
      },
    });
    await expect(f.uploader.upload(f.input)).rejects.toThrow("session changed");
    expect(f.requests.filter((r) => r.init?.method === "POST")).toHaveLength(0);
    expect(f.saved).toHaveLength(1);
  });

  it("refuses captures above 512 MiB before copying, saving or requesting", async () => {
    const f = fixture();
    await expect(
      f.uploader.upload({ ...f.input, bytes: new ArrayBuffer(512 * 1024 * 1024 + 1) }),
    ).rejects.toThrow("Invalid recording");
    expect(f.requests).toHaveLength(0);
    expect(f.saved).toHaveLength(0);
  });
  it("denies an account changed between capture preparation and stop before any creation", async () => {
    const f = fixture({
      expectedIdentity: () => JSON.stringify(["qa@example.test", "qa@example.test", "qa"]),
    });
    f.setEmail("different@example.test");
    await expect(f.uploader.upload(f.input)).rejects.toThrow("session changed");
    expect(f.requests.filter((r) => r.init?.method === "POST")).toHaveLength(0);
    expect(f.opened).toHaveLength(0);
  });

  it("denies a missing capture identity when a preparation identity provider is configured", async () => {
    const f = fixture({ expectedIdentity: () => undefined });
    await expect(f.uploader.upload(f.input)).rejects.toThrow("session changed");
    expect(f.requests.filter((r) => r.init?.method === "POST")).toHaveLength(0);
  });

  it("never resends an uncertain final request after a user retry", async () => {
    // The source retries a chunk up to three times, so this scenario now needs a failure that outlasts that
    // budget: the point of the test - an uncertain final request is never resent on a user retry - is unchanged.
    const f = fixture({ finalFailureAlways: true });
    await expect(f.uploader.upload(f.input)).rejects.toThrow("Final request not accepted");
    await expect(f.uploader.upload(f.input)).rejects.toThrow("uncertain");
    const creates = f.requests.filter((r) => r.url.pathname.endsWith("/create-recording"));
    const finals = f.requests.filter((r) => r.url.searchParams.get("isFinal") === "1");
    expect(creates).toHaveLength(1);
    // One attempt per retry budget (source clips-local-export uploadChunk: 3 attempts), then it gives up. What
    // this test guards is unchanged: the user retry above never created a second recording or a fourth final.
    expect(finals).toHaveLength(3);
    expect(
      f.requests.filter(
        (r) => r.url.pathname.endsWith("/chunk") && r.url.searchParams.get("isFinal") === "0",
      ),
    ).toHaveLength(1);
    expect(f.opened).toHaveLength(0);
  });

  it("retries a chunk the network dropped, and keeps exactly one recording", async () => {
    const f = fixture({ finalFailureOnce: true });
    await expect(f.uploader.upload(f.input)).resolves.toBeTruthy();
    const creates = f.requests.filter((r) => r.url.pathname.endsWith("create-recording"));
    const finals = f.requests.filter((r) => r.url.searchParams.get("isFinal") === "1");
    expect(creates).toHaveLength(1);
    expect(finals).toHaveLength(2);
  });

  it("bounds a chunk request, so a stalled connection fails and is retried", async () => {
    const f = fixture({ hangFinalOnce: true, chunkTimeoutMs: 10 });
    await expect(f.uploader.upload(f.input)).resolves.toBeTruthy();
    const finals = f.requests.filter((r) => r.url.searchParams.get("isFinal") === "1");
    expect(finals).toHaveLength(2);
  });

  // Source uploadChunk: an HTML page from a proxy or CDN is reported as such, not as a generic parse failure.
  // Source recording-start-guard: a create request that never answers is a failure, not an indefinite wait.
  it("gives up on a create request that never answers, and keeps the recording", async () => {
    const f = fixture({ hangCreate: true, requestTimeoutMs: 10 });
    await expect(f.uploader.upload(f.input)).rejects.toThrow(
      "The server did not answer within 1 seconds; the local recording was kept",
    );
  });

  it("names a platform page instead of pretending the result was malformed", async () => {
    const f = fixture({ htmlFinalStatus: 200 });
    await expect(f.uploader.upload(f.input)).rejects.toThrow(
      "The server answered with a page instead of a result (200)",
    );
    const finals = f.requests.filter((r) => r.url.searchParams.get("isFinal") === "1");
    expect(finals).toHaveLength(1);
  });

  it("retries a platform page when it comes with a server error", async () => {
    const f = fixture({ htmlFinalStatus: 503 });
    await expect(f.uploader.upload(f.input)).rejects.toThrow(
      "The server answered with a page instead of a result (503)",
    );
    const finals = f.requests.filter((r) => r.url.searchParams.get("isFinal") === "1");
    expect(finals).toHaveLength(3);
  });

  it("does not retry a chunk the server rejected as a bad request", async () => {
    const f = fixture({ rejectChunkStatus: 400 });
    await expect(f.uploader.upload(f.input)).rejects.toThrow("Recording request failed (400)");
    const finals = f.requests.filter((r) => r.url.searchParams.get("isFinal") === "1");
    expect(finals).toHaveLength(1);
  });

  it("keeps an uncertain creation recover-only when upload mode cannot be recovered", async () => {
    const f = fixture({ createFailureOnce: true });
    await expect(f.uploader.upload(f.input)).rejects.toThrow("Create response lost");
    await expect(f.uploader.upload(f.input)).rejects.toThrow("uncertain");
    expect(f.requests.filter((r) => r.init?.method === "POST")).toHaveLength(1);
    expect(f.saved).toHaveLength(1);
    expect(f.opened).toHaveLength(0);
  });
});
