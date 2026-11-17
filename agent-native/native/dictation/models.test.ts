import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, expect, it, vi } from "vitest";

vi.mock("node:fs/promises", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:fs/promises")>()),
  statfs: vi.fn(async () => ({ bavail: 16 * 1024 ** 3, bsize: 1 })),
}));
import { createVoiceModelStore } from "./models.ts";

const dirs: string[] = [];
afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(dirs.splice(0).map((dir) => NodeFSP.rm(dir, { recursive: true, force: true })));
});
const content = "small artifact";
const artifact = {
  id: "test",
  url: "https://example.test/model",
  sha256: NodeCrypto.createHash("sha256").update(content).digest("hex"),
  bytes: Buffer.byteLength(content),
  license: "test",
  noticeUrl: "https://example.test/license",
};
async function fixture(fetcher: typeof fetch) {
  const directory = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "voice-model-"));
  dirs.push(directory);
  return {
    directory,
    store: createVoiceModelStore({ directory, artifacts: [artifact], fetch: fetcher }),
  };
}
const signal = () => new AbortController().signal;
const response = (text: string) => new Response(text);

it("downloads and verifies once, then reuses verified cache without network", async () => {
  const fetcher = vi.fn(async () => response(content));
  const { store, directory } = await fixture(fetcher);
  const file = await store.prepare("test", signal());
  expect(await NodeFSP.readFile(file, "utf8")).toBe(content);
  expect((await NodeFSP.stat(file)).mode & 0o777).toBe(0o600);
  expect(await store.prepare("test", signal())).toBe(file);
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(await NodeFSP.readdir(directory)).toHaveLength(1);
});

it.each(["short", "oversize", "corrupt"])(
  "rejects %s downloads and removes temporary files",
  async (kind) => {
    const text =
      kind === "short" ? "x" : kind === "oversize" ? content + "x" : "x".repeat(content.length);
    const { store, directory } = await fixture(async () => response(text));
    await expect(store.prepare("test", signal())).rejects.toThrow();
    expect(await NodeFSP.readdir(directory)).toEqual([]);
  },
);

it("reports model status by length without re-hashing", async () => {
  const { store, directory } = await fixture(async () => response(content));
  expect(await store.status()).toEqual([
    { id: "test", state: "missing", bytes: artifact.bytes, downloadedBytes: 0, license: "test" },
  ]);
  await NodeFSP.writeFile(NodePath.join(directory, `${artifact.sha256}.gguf`), content, {
    mode: 0o600,
  });
  expect(await store.status()).toEqual([
    {
      id: "test",
      state: "ready",
      bytes: artifact.bytes,
      downloadedBytes: artifact.bytes,
      license: "test",
    },
  ]);
});

it("redownloads a corrupted cache", async () => {
  const fetcher = vi.fn(async () => response(content));
  const { store } = await fixture(fetcher);
  const file = await store.prepare("test", signal());
  await NodeFSP.writeFile(file, "bad");
  expect(await store.prepare("test", signal())).toBe(file);
  expect(await NodeFSP.readFile(file, "utf8")).toBe(content);
  expect(fetcher).toHaveBeenCalledTimes(2);
});

it("cleans up when a download stream fails", async () => {
  const { store, directory } = await fixture(
    async () =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode("small"));
            controller.error(new Error("network"));
          },
        }),
      ),
  );
  await expect(store.prepare("test", signal())).rejects.toThrow();
  expect(await NodeFSP.readdir(directory)).toEqual([]);
});

it("coalesces concurrent downloads without letting a second caller abort the owner", async () => {
  let release!: (value: Response) => void;
  let notifyStarted!: () => void;
  const started = new Promise<void>((resolve) => {
    notifyStarted = resolve;
  });
  const fetcher = vi.fn(
    () =>
      new Promise<Response>((resolve) => {
        release = resolve;
        notifyStarted();
      }),
  );
  const { store } = await fixture(fetcher);
  const first = store.prepare("test", signal());
  await started;
  const controller = new AbortController();
  const second = store.prepare("test", controller.signal);
  controller.abort();
  let outcome = "stuck";
  void second.then(
    () => {
      outcome = "resolved";
    },
    () => {
      outcome = "rejected";
    },
  );
  for (let i = 0; i < 20; i++) await Promise.resolve();
  release(response(content));
  expect(await NodeFSP.readFile(await first, "utf8")).toBe(content);
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(outcome).toBe("rejected");
});

it("reports byte progress for a streamed model and verifies before ready", async () => {
  const directory = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "voice-model-"));
  dirs.push(directory);
  const onProgress = vi.fn();
  const encoded = new TextEncoder().encode(content);
  const store = createVoiceModelStore({
    directory,
    artifacts: [artifact],
    onProgress,
    fetch: async () =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(encoded.slice(0, 5));
            controller.enqueue(encoded.slice(5));
            controller.close();
          },
        }),
      ),
  });
  await store.prepare("test", signal());
  expect(onProgress.mock.calls).toContainEqual([
    "test",
    "downloading",
    { downloadedBytes: 5, totalBytes: artifact.bytes },
  ]);
  expect(onProgress.mock.calls).toContainEqual([
    "test",
    "downloading",
    { downloadedBytes: artifact.bytes, totalBytes: artifact.bytes },
  ]);
  expect(onProgress.mock.calls.at(-1)?.slice(0, 2)).toEqual(["test", "ready"]);
});

it("refuses a download below the disk floor before making a request", async () => {
  vi.mocked(NodeFSP.statfs).mockResolvedValueOnce({ bavail: 0, bsize: 1 } as never);
  const fetcher = vi.fn(async () => response(content));
  const { store, directory } = await fixture(fetcher);
  await expect(store.prepare("test", signal())).rejects.toThrow("Not enough free disk space");
  expect(fetcher).not.toHaveBeenCalled();
  expect(await NodeFSP.readdir(directory)).toEqual([]);
});
