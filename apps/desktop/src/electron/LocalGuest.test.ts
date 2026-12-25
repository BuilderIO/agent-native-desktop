// oxlint-disable effecttsgo/node-builtin-import -- Exercise replacement and failed saves on real temporary files.
import * as NodeEvents from "node:events";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { beforeEach, expect, it, vi } from "vite-plus/test";
import { createLocalTab } from "./LocalTab.ts";

vi.mock("node:fs/promises", async (original) => ({
  ...(await original<typeof import("node:fs/promises")>()),
}));

const electron = vi.hoisted(() => {
  const sessions = new Map<string, unknown>();
  return {
    sessions,
    view: vi.fn(),
    save: vi.fn(),
    error: vi.fn(),
    fromPartition: vi.fn(),
    fromPath: vi.fn(),
  };
});

type FakeSession = ReturnType<typeof fakeSession>;
function fakeSession() {
  const downloads = new Set<unknown>();
  return {
    downloads,
    clearCache: vi.fn(async () => {}),
    setPermissionCheckHandler: vi.fn(),
    setPermissionRequestHandler: vi.fn(),
    on: vi.fn((_event: string, handler: unknown) => downloads.add(handler)),
    off: vi.fn((_event: string, handler: unknown) => downloads.delete(handler)),
    webRequest: { onBeforeRequest: vi.fn(), onBeforeSendHeaders: vi.fn() },
  };
}

vi.mock("electron", () => ({
  session: {
    fromPartition: (name: string) => electron.fromPartition(name),
    fromPath: (path: string) => electron.fromPath(path),
  },
  dialog: { showSaveDialog: electron.save, showErrorBox: electron.error },
  BrowserWindow: { fromWebContents: () => null },
  WebContentsView: class {
    constructor(options: unknown) {
      electron.view(options);
    }
    webContents = Object.assign(new NodeEvents.EventEmitter(), { setWindowOpenHandler: vi.fn() });
  },
}));

const origin = "http://127.0.0.1:34567";
const guest = { storage: "/profile/opencode/web", headers: { "x-launch": "token-1" } };

beforeEach(() => {
  electron.sessions.clear();
  electron.fromPartition.mockReset().mockImplementation(() => fakeSession());
  electron.fromPath.mockReset().mockImplementation((path: string) => {
    const known = electron.sessions.get(path) ?? fakeSession();
    electron.sessions.set(path, known);
    return known;
  });
});

async function headersFor(url: string, requestHeaders: Record<string, string> = {}) {
  const session = electron.sessions.get(guest.storage) as FakeSession;
  const listener = session.webRequest.onBeforeSendHeaders.mock.calls.at(-1)![0] as (
    details: { url: string; requestHeaders: Record<string, string> },
    answer: (response: { requestHeaders: Record<string, string> }) => void,
  ) => void;
  return new Promise<Record<string, string>>((resolve) =>
    listener({ url, requestHeaders }, (response) => resolve(response.requestHeaders)),
  );
}

it("gives every other loopback guest a fresh in-memory session and no token", async () => {
  const first = createLocalTab(origin);
  const second = createLocalTab(origin);
  expect(electron.fromPath).not.toHaveBeenCalled();
  const names = electron.fromPartition.mock.calls.map(([name]) => name);
  expect(new Set(names).size).toBe(2);
  for (const name of names) expect(name).toMatch(/^local-tab-\d+$/);
  for (const result of electron.fromPartition.mock.results)
    expect(result.value.webRequest.onBeforeSendHeaders).not.toHaveBeenCalled();
  await Promise.all([first.ready, second.ready]);
  for (const result of electron.fromPartition.mock.results)
    expect(result.value.clearCache).not.toHaveBeenCalled();
});

it("keeps a guest with storage in its own folder and never in a shared partition", async () => {
  createLocalTab(origin, undefined, guest);
  expect(electron.fromPartition).not.toHaveBeenCalled();
  expect(electron.fromPath).toHaveBeenCalledExactlyOnceWith(guest.storage);
  createLocalTab(origin, undefined, { ...guest, storage: "/other-profile/opencode/web" });
  expect(electron.sessions.get("/other-profile/opencode/web")).not.toBe(
    electron.sessions.get(guest.storage),
  );
});

it("adds the host's headers to the guest's own origin and sockets, from outside the page", async () => {
  createLocalTab(origin, undefined, guest);
  expect(await headersFor(origin + "/api/session")).toEqual({ "x-launch": "token-1" });
  expect(await headersFor("ws://127.0.0.1:34567/api/pty/p/connect", { accept: "*/*" })).toEqual({
    accept: "*/*",
    "x-launch": "token-1",
  });
  // The page cannot choose its own value.
  expect(await headersFor(origin + "/", { "x-launch": "forged" })).toEqual({
    "x-launch": "token-1",
  });
  for (const other of [
    "http://127.0.0.1:34568/",
    "ws://127.0.0.1:34568/",
    "http://localhost:34567/",
    "https://example.com/",
    "data:text/plain,x",
  ])
    expect(await headersFor(other)).toEqual({});
});

it("replaces the last launch's handlers and cached files when the same storage opens again", async () => {
  const first = createLocalTab(origin, undefined, guest);
  await first.ready;
  const second = createLocalTab("http://127.0.0.1:40000", undefined, {
    ...guest,
    headers: { "x-launch": "token-2" },
  });
  const session = electron.sessions.get(guest.storage) as FakeSession;
  expect(session.clearCache).toHaveBeenCalledTimes(2);
  await second.ready;
  // One download handler, not one per launch, and the newest token on the newest origin only.
  expect(session.downloads.size).toBe(1);
  expect(await headersFor("http://127.0.0.1:40000/")).toEqual({ "x-launch": "token-2" });
  expect(await headersFor(origin + "/")).toEqual({});
});

it("limits a guest with storage to its own origin", () => {
  createLocalTab(origin, undefined, guest);
  const session = electron.sessions.get(guest.storage) as FakeSession;
  const guard = session.webRequest.onBeforeRequest.mock.calls.at(-1)![0] as (
    details: { url: string; method: string; resourceType: string },
    answer: (response: { cancel: boolean }) => void,
  ) => void;
  const cancelled = (url: string, resourceType = "xhr") => {
    let cancel: boolean | undefined;
    guard({ url, method: "GET", resourceType }, (response) => (cancel = response.cancel));
    return cancel;
  };
  expect(cancelled(origin + "/api/session")).toBe(false);
  expect(cancelled("ws://127.0.0.1:34567/api/pty/p/connect")).toBe(false);
  expect(cancelled("blob:https://evil.example/550e8400-e29b-41d4-a716-446655440000")).toBe(true);
  expect(cancelled("http://127.0.0.1:34568/")).toBe(true);
  expect(cancelled("https://example.com/")).toBe(true);
  expect(cancelled("https://open-vsx.org/api/foo")).toBe(true);
  expect(cancelled("http://127.0.0.1:34568/", "mainFrame")).toBe(true);
});

it("blocks same-origin blob URLs when a guest opts out and allows them when opted in", () => {
  createLocalTab(origin, undefined, { ...guest, blobUrls: false });
  const session = electron.sessions.get(guest.storage) as FakeSession;
  const guard = session.webRequest.onBeforeRequest.mock.calls.at(-1)![0] as (
    details: { url: string; method: string; resourceType: string },
    answer: (response: { cancel: boolean }) => void,
  ) => void;
  let cancel: boolean | undefined;
  guard(
    {
      url: `blob:${origin}/550e8400-e29b-41d4-a716-446655440000`,
      method: "GET",
      resourceType: "xhr",
    },
    (response) => (cancel = response.cancel),
  );
  expect(cancel).toBe(true);
});

it("allows opt-in same-origin blob URLs and read-only origins without leaking launch headers", async () => {
  createLocalTab(origin, undefined, {
    ...guest,
    blobUrls: true,
    allowedReadOrigins: [
      "https://cdn.example.com",
      "https://open-vsx.org",
      "http://insecure.example",
    ],
  });
  const session = electron.sessions.get(guest.storage) as FakeSession;
  const guard = session.webRequest.onBeforeRequest.mock.calls.at(-1)![0] as (
    details: { url: string; method: string; resourceType: string },
    answer: (response: { cancel: boolean }) => void,
  ) => void;
  const cancelled = (url: string, method = "GET", resourceType = "xhr") => {
    let cancel: boolean | undefined;
    guard({ url, method, resourceType }, (response) => (cancel = response.cancel));
    return cancel;
  };
  expect(cancelled(`blob:${origin}/550e8400-e29b-41d4-a716-446655440000`)).toBe(false);
  expect(cancelled("blob:https://evil.example/550e8400-e29b-41d4-a716-446655440000")).toBe(true);
  expect(cancelled("blob:null/550e8400-e29b-41d4-a716-446655440000")).toBe(true);
  expect(cancelled("https://cdn.example.com/asset.png", "GET")).toBe(false);
  expect(cancelled("https://cdn.example.com/asset.png", "HEAD")).toBe(false);
  expect(cancelled("https://cdn.example.com/asset.png", "POST")).toBe(true);
  expect(cancelled("https://cdn.example.com/asset.png", "GET", "mainFrame")).toBe(true);
  expect(cancelled("https://user:pass@cdn.example.com/asset.png", "GET")).toBe(true);
  expect(cancelled("https://open-vsx.org/vscode/asset/foo/icon.png", "GET", "image")).toBe(false);
  expect(cancelled("https://open-vsx.org/vscode/gallery", "POST", "xhr")).toBe(true);
  expect(cancelled("http://insecure.example/icon.png", "GET", "image")).toBe(true);
  expect(cancelled("https://marketplace.visualstudio.com/items", "GET", "xhr")).toBe(true);
  expect(await headersFor("https://cdn.example.com/asset.png")).toEqual({});
  expect(await headersFor("https://open-vsx.org/icon.png")).toEqual({});
});

it("hides native file pickers even in guests with no export permission", () => {
  createLocalTab(origin, undefined, guest);
  const { webPreferences } = electron.view.mock.calls.at(-1)![0];
  expect(webPreferences.disableBlinkFeatures).toBe("FileSystemAccessLocal");
  expect(webPreferences.preload).toBeUndefined();
});

it("only replaces the chosen drawing after a complete, permitted download", async () => {
  createLocalTab(origin, undefined, {
    ...guest,
    blobUrls: true,
    savePicker: { extension: "svg" },
    exportExtensions: ["svg"],
  });
  const session = electron.sessions.get(guest.storage) as FakeSession;
  const download = session.on.mock.calls.at(-1)![1] as (...args: unknown[]) => void;
  const url = "blob:" + origin + "/drawing";
  const frame = { origin, isDestroyed: vi.fn(() => false), send: vi.fn() };
  const folder = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "drawing-"));
  const target = NodePath.join(folder, "existing.svg");
  const storagePath = NodePath.join(folder, "profile");
  const root = NodePath.join(storagePath, "Local Exports");
  const old = ".export-12345678-1234-4321-8123-123456789abc";
  const fresh = ".export-12345678-1234-4321-8123-123456789abd";
  const drawing = "<svg><circle r='4'/></svg>";
  try {
    await NodeFSP.writeFile(target, "original");
    await NodeFSP.mkdir(root, { recursive: true });
    for (const name of [old, fresh, ".export-unrelated"]) {
      const path = NodePath.join(root, name);
      await NodeFSP.writeFile(path, "saved");
      if (name !== fresh) await NodeFSP.utimes(path, 1, 1);
    }
    async function save(path: string | undefined, body: string, name = "drawing.svg") {
      electron.save.mockResolvedValue({ canceled: !path, filePath: path });
      const event = {
        defaultPrevented: false,
        preventDefault() {
          this.defaultPrevented = true;
        },
      };
      const setSavePath = vi.fn();
      const once = vi.fn();
      const item = {
        getURL: () => url,
        getFilename: () => name,
        getReceivedBytes: () => body.length,
        getTotalBytes: () => drawing.length,
        once,
        setSavePath,
      };
      download(event, item, { mainFrame: frame, session: { storagePath } }, frame);
      if (event.defaultPrevented) {
        expect(setSavePath).not.toHaveBeenCalled();
        return;
      }
      const stage = setSavePath.mock.calls[0]![0];
      expect(NodePath.dirname(stage)).toBe(root);
      await NodeFSP.writeFile(stage, body);
      await once.mock.calls[0]![1]({}, "completed");
    }
    await save(target, drawing, "drawing.js");
    expect(electron.save).not.toHaveBeenCalled();
    expect(electron.error).toHaveBeenLastCalledWith(
      expect.any(String),
      expect.stringMatching(/type/),
    );
    electron.error.mockClear();
    await save(undefined, drawing);
    expect(frame.send).toHaveBeenLastCalledWith("local-save-result", url, "");
    expect(electron.error).not.toHaveBeenCalled();
    expect(electron.save).toHaveBeenCalledWith({
      defaultPath: "drawing.svg",
      filters: [{ name: "SVG", extensions: ["svg"] }],
    });
    await save(target, "<svg>");
    expect(frame.send).toHaveBeenLastCalledWith("local-save-result", url, null);
    expect(electron.error).toHaveBeenLastCalledWith(
      expect.any(String),
      expect.stringMatching(/incomplete/),
    );
    await save(NodePath.join(target, "refused.svg"), drawing);
    expect(electron.error).toHaveBeenLastCalledWith(
      expect.any(String),
      expect.stringMatching(/folder/),
    );
    expect(electron.error).toHaveBeenCalledTimes(2);
    expect(await NodeFSP.readFile(target, "utf8")).toBe("original");
    await save(target, drawing);
    expect(await NodeFSP.readFile(target, "utf8")).toBe(drawing);
    expect((await NodeFSP.readdir(root)).sort()).toEqual([fresh, ".export-unrelated"]);
    expect(frame.send).toHaveBeenLastCalledWith("local-save-result", url, "existing.svg");
    const { webPreferences } = electron.view.mock.calls.at(-1)![0];
    expect(webPreferences.preload).toMatch(/local-save-preload\.cjs$/);
    expect(webPreferences.additionalArguments).toEqual(["--local-save-extension=.svg"]);

    // A new destination on another volume must not retain a partial copy.
    const other = NodePath.join(folder, "other.svg");
    const crossDevice = Object.assign(new Error("Different volume"), { code: "EXDEV" });
    using rename = vi.spyOn(NodeFSP, "rename");
    rename.mockRejectedValueOnce(crossDevice);
    const openFile = NodeFSP.open;
    using open = vi.spyOn(NodeFSP, "open");
    open.mockImplementationOnce(async (...args) => {
      const file = await openFile(...args);
      vi.spyOn(file, "sync").mockRejectedValueOnce(new Error("No space left"));
      return file;
    });
    await save(other, drawing);
    expect(frame.send).toHaveBeenLastCalledWith("local-save-result", url, null);
    await expect(NodeFSP.stat(other)).rejects.toMatchObject({ code: "ENOENT" });

    rename.mockImplementationOnce(async () => {
      await NodeFSP.writeFile(other, "another writer");
      throw crossDevice;
    });
    await save(other, drawing);
    expect(await NodeFSP.readFile(other, "utf8")).toBe("another writer");

    // The choice is final even when the originating tab closes as the dialog returns.
    frame.send.mockClear();
    electron.save.mockImplementationOnce(async () => {
      frame.isDestroyed.mockReturnValue(true);
      return { canceled: false, filePath: other };
    });
    await save(other, drawing);
    expect(await NodeFSP.readFile(other, "utf8")).toBe(drawing);
    expect(frame.send).not.toHaveBeenCalled();
  } finally {
    await NodeFSP.rm(folder, { recursive: true, force: true });
  }
});

it("only updates a streamed save after confirmation and keeps the last copy on cancel", async () => {
  const page = {} as {
    showSaveFilePicker(options: { suggestedName: string }): Promise<FileSystemFileHandle>;
  };
  vi.stubGlobal("window", page);
  try {
    const { installLocalSave } = await import("./LocalSaveGuest.ts");
    const finish = installLocalSave();
    let reply: string | null = "first.svg";
    vi.stubGlobal("document", {
      createElement: () => ({
        href: "",
        click() {
          finish(this.href, reply);
        },
      }),
    });
    const handle = await page.showSaveFilePicker({ suggestedName: "untitled.svg" });
    const save = async (text: string) =>
      new Blob([text]).stream().pipeTo(await handle.createWritable());
    await save("<svg/>");
    expect(handle.name).toBe("first.svg");
    reply = "";
    await expect(save("cancelled")).rejects.toMatchObject({ name: "AbortError" });
    reply = null;
    await expect(save("refused")).rejects.toMatchObject({ name: "NotAllowedError" });
    expect(await (await handle.getFile()).text()).toBe("<svg/>");
    reply = "second.svg";
    await save("<svg><rect/></svg>");
    expect(handle.name).toBe("second.svg");
    expect(await (await handle.getFile()).text()).toBe("<svg><rect/></svg>");
  } finally {
    vi.unstubAllGlobals();
  }
});
