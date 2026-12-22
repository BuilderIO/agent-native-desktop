// oxlint-disable effecttsgo/node-builtin-import -- Isolated local recorder fixtures.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeEvents from "node:events";
import { describe, it, expect, vi } from "vite-plus/test";
import type * as Electron from "electron";
import { createRecorderHost } from "./RecorderHost.ts";

vi.mock("node:fs/promises", async (loadFs) => {
  const actual = await loadFs<typeof import("node:fs/promises")>();
  return { ...actual, open: vi.fn(actual.open) };
});

const mocks = vi.hoisted(() => ({
  window: vi.fn(),
  handle: vi.fn(),
  removeHandler: vi.fn(),
  register: vi.fn(),
  unregister: vi.fn(),
  isRegistered: vi.fn(),
  permission: vi.fn(),
  check: vi.fn(),
  display: vi.fn(),
  sources: vi.fn(),
  clipboard: vi.fn(),
  dialog: vi.fn(),
}));
vi.mock("electron", () => ({
  BrowserWindow: function BrowserWindow(options: unknown) {
    return mocks.window(options);
  },
  session: {
    fromPartition: () => ({
      setPermissionRequestHandler: mocks.permission,
      setPermissionCheckHandler: mocks.check,
      setDisplayMediaRequestHandler: mocks.display,
    }),
  },
  ipcMain: { handle: mocks.handle, removeHandler: mocks.removeHandler },
  globalShortcut: {
    register: mocks.register,
    unregister: mocks.unregister,
    isRegistered: mocks.isRegistered,
  },
  screen: {
    getAllDisplays: () => [],
    getPrimaryDisplay: () => ({ id: 1 }),
    getCursorScreenPoint: () => ({ x: 1000, y: 0 }),
    getDisplayNearestPoint: () => ({
      bounds: { x: 0, y: 0, width: 1440, height: 900 },
      workArea: { x: 0, y: 25, width: 1440, height: 875 },
    }),
    getDisplayMatching: () => ({ workArea: { x: 0, y: 25, width: 1440, height: 875 } }),
  },
  desktopCapturer: { getSources: mocks.sources },
  clipboard: { writeText: mocks.clipboard },
  dialog: { showSaveDialog: mocks.dialog },
  systemPreferences: { getMediaAccessStatus: () => "granted" },
}));

import * as NodeCrypto from "node:crypto";
import { createDurableSpool } from "./DurableSpool.ts";
import type { ClipUploadCheckpoint } from "./Upload.ts";
const captureId = "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa",
  recordingId = "bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb";
const identity = JSON.stringify(["qa@example.invalid", "qa-user", "qa-org"]);
const content = new Uint8Array([1, 2, 3]);
async function seed(dir: string, state: "boundary" | "in-flight" | "refused") {
  const spool = createDurableSpool(NodePath.join(dir, "clips-recorder"));
  const current = () => {};
  await spool.createCapture(
    {
      captureId,
      identity,
      bytes: content.buffer,
      mimeType: "video/webm",
      durationMs: 1000,
      title: "Recording",
      savedAt: "2026-11-03T12:00:00.000Z",
    },
    current,
  );
  await spool.attachUpload(captureId, recordingId, identity, current);
  const base = {
    id: recordingId,
    identity,
    bytes: 3,
    mimeType: "video/webm",
    durationMs: 1000,
    sha256: NodeCrypto.createHash("sha256").update(content).digest("hex"),
  };
  const checkpoint: ClipUploadCheckpoint =
    state === "boundary"
      ? { ...base, state, mode: "buffered", index: 0, offset: 0 }
      : { ...base, state };
  await spool.checkpoint(captureId, checkpoint, current);
}
async function setup() {
  for (const mock of Object.values(mocks)) mock.mockReset();
  mocks.isRegistered.mockReturnValue(false);
  mocks.register.mockReturnValue(true);
  const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "recorder-restart-"));
  let email = "qa@example.invalid",
    statusRefusal = 0,
    bytesReceived = 0;
  const requests: Array<{ url: string; method: string }> = [];
  let stallStatus = false;
  const statusStarted = Promise.withResolvers<void>();
  const fetch = vi.fn(async (url: string, init?: RequestInit) => {
    const u = new URL(url);
    requests.push({ url, method: init?.method || "GET" });
    if (u.pathname.endsWith("/auth/session"))
      return Response.json({ email, userId: "qa-user", orgId: "qa-org" });
    if (u.pathname.endsWith("/status") && stallStatus) {
      statusStarted.resolve();
      return new Promise<Response>((_resolve, reject) =>
        init?.signal?.addEventListener("abort", () => reject(new Error("Recovery cancelled")), {
          once: true,
        }),
      );
    }
    if (u.pathname.endsWith("/status"))
      return statusRefusal
        ? Response.json({ error: "refused" }, { status: statusRefusal })
        : Response.json({ recording: { id: recordingId, status: "uploading" } });
    if (u.pathname.endsWith("/create-recording")) throw Error("unexpected duplicate create");
    if (u.pathname.endsWith("/chunk") && u.searchParams.get("isFinal") === "0") {
      bytesReceived += (init!.body as Uint8Array).byteLength;
      return Response.json({
        ok: true,
        finalized: false,
        index: Number(u.searchParams.get("index")),
        bytes: (init!.body as Uint8Array).byteLength,
      });
    }
    if (u.pathname.endsWith("/chunk"))
      return Response.json({
        ok: true,
        finalized: true,
        status: "ready",
        sourceSizeBytes: bytesReceived,
        durationMs: 1000,
      });
    throw Error("unexpected request");
  });
  const session = { fetch, cookies: new NodeEvents.EventEmitter() } as unknown as Electron.Session;
  let windows: Array<any> = [];
  let host: Awaited<ReturnType<typeof createRecorderHost>>;
  async function start() {
    windows = [];
    mocks.handle.mockReset();
    mocks.window.mockImplementation((config) => {
      const emitter = new NodeEvents.EventEmitter(),
        frame = {};
      let url = "";
      const win = Object.assign(emitter, {
        config,
        destroyed: false,
        webContents: Object.assign(new NodeEvents.EventEmitter(), {
          mainFrame: frame,
          getURL: () => url,
          send: vi.fn(),
          setWindowOpenHandler: vi.fn(),
        }),
        isDestroyed: () => win.destroyed,
        setVisibleOnAllWorkspaces: vi.fn(),
        setContentProtection: vi.fn(),
        setPosition: vi.fn(),
        setSize: vi.fn(),
        setBounds: vi.fn(),
        setIgnoreMouseEvents: vi.fn(),
        showInactive: vi.fn(),
        isVisible: () => true,
        hide: vi.fn(),
        loadFile: vi.fn(async (file: string, options: { hash: string }) => {
          url = `file://${file}#${options.hash}`;
        }),
        destroy: vi.fn(() => {
          win.destroyed = true;
          emitter.emit("closed");
        }),
      });
      windows.push(win);
      return win;
    });
    host = await createRecorderHost({
      stateDir: dir,
      platform: "darwin",
      preload: "/fixture/preload.cjs",
      session: () => session,
      openClip: vi.fn(),
      registerWindow: vi.fn(),
      onError: vi.fn(),
    });
    await host.show();
  }
  const invoke = (command: string, payload?: unknown) => {
    const w = windows[0];
    return mocks.handle.mock.calls[0]![1](
      { sender: w.webContents, senderFrame: w.webContents.mainFrame },
      command,
      payload,
    );
  };
  await start();
  return {
    dir,
    requests,
    invoke,
    seed: (state: "boundary" | "in-flight" | "refused") => seed(dir, state),
    setEmail: (v: string) => {
      email = v;
    },
    stallStatus: () => {
      stallStatus = true;
      return statusStarted.promise;
    },
    resumeStatus: () => {
      stallStatus = false;
    },
    refuseStatus: (v: number) => {
      statusRefusal = v;
    },
    restart: async () => {
      host.dispose();
      await start();
    },
    cleanup: async () => {
      host.dispose();
      await NodeFSP.rm(dir, { recursive: true, force: true });
    },
  };
}
describe("host crash recovery", () => {
  it("lists only the matching authenticated capture and exports its bytes after restart", async () => {
    const f = await setup();
    try {
      await f.seed("boundary");
      await f.restart();
      const entries = await f.invoke("recoveryList");
      expect(entries).toEqual(
        expect.arrayContaining([expect.objectContaining({ id: recordingId })]),
      );
      const destination = NodePath.join(f.dir, "export.webm");
      mocks.dialog.mockResolvedValueOnce({ canceled: false, filePath: destination });
      await expect(f.invoke("recoveryExport", { id: recordingId })).resolves.toMatchObject({
        status: "saved",
      });
      expect(await NodeFSP.readFile(destination)).toEqual(Buffer.from(content));
      f.setEmail("other@example.invalid");
      expect(await f.invoke("recoveryList")).toEqual([]);
      await expect(f.invoke("recoveryExport", { id: recordingId })).rejects.toThrow();
      await expect(f.invoke("recoveryRestore", { id: recordingId })).rejects.toThrow();
    } finally {
      await f.cleanup();
    }
  });
  it("cancels an in-flight recovery read without sending a later upload", async () => {
    const f = await setup();
    try {
      await f.seed("boundary");
      const started = f.stallStatus();
      const restoring = f
        .invoke("recoveryRestore", { id: recordingId })
        .catch((error: unknown) => error);
      await started;
      await expect(f.invoke("recoveryCancel", { id: recordingId })).resolves.toMatchObject({
        status: "cancelled",
      });
      expect(await restoring).toBeInstanceOf(Error);
      expect(f.requests.filter((r) => r.method === "POST")).toHaveLength(0);
      f.resumeStatus();
      await f.restart();
      await expect(f.invoke("recoveryRestore", { id: recordingId })).resolves.toMatchObject({
        status: "completed",
        id: recordingId,
      });
    } finally {
      await f.cleanup();
    }
  });
  it("keeps a lost create response export-only without POST", async () => {
    const f = await setup();
    try {
      await f.seed("in-flight");
      await f.restart();
      const result = await f.invoke("recoveryRestore", { id: recordingId });
      expect(result).toMatchObject({ status: "needs-local-export" });
      expect(f.requests.filter((x) => x.method === "POST")).toHaveLength(0);
    } finally {
      await f.cleanup();
    }
  });
  it("resumes a confirmed boundary using the same recording id", async () => {
    const f = await setup();
    try {
      await f.seed("boundary");
      await f.restart();
      await expect(f.invoke("recoveryRestore", { id: recordingId })).resolves.toMatchObject({
        status: "completed",
        id: recordingId,
      });
      expect(f.requests.some((x) => x.url.includes("/create-recording"))).toBe(false);
      expect(
        f.requests.filter((x) => x.method === "POST").every((x) => x.url.includes(recordingId)),
      ).toBe(true);
    } finally {
      await f.cleanup();
    }
  });
  it("keeps a refusal terminal after another restart", async () => {
    const f = await setup();
    try {
      await f.seed("boundary");
      f.refuseStatus(403);
      await expect(f.invoke("recoveryRestore", { id: recordingId })).rejects.toThrow();
      await f.restart();
      const before = f.requests.filter((x) => x.url.endsWith("/status")).length;
      await expect(f.invoke("recoveryRestore", { id: recordingId })).resolves.toMatchObject({
        status: "stopped",
      });
      expect(f.requests.filter((x) => x.url.endsWith("/status"))).toHaveLength(before);
      expect(f.requests.filter((x) => x.method === "POST")).toHaveLength(0);
    } finally {
      await f.cleanup();
    }
  });
});
