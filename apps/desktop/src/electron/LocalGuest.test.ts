// oxlint-disable effecttsgo/node-builtin-import -- Exercise replacement and failed saves on real temporary files.
import * as NodeEvents from "node:events";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { beforeEach, expect, it, vi } from "vite-plus/test";
import { codeServer } from "./localWeb/codeServer.ts";
import { comfyui } from "./localWeb/comfyui.ts";
import { memos } from "./localWeb/memos.ts";
import { openWebui } from "./localWeb/openWebui.ts";
import { mermaidDownloads } from "./localWeb/staticEditors.ts";
import { graphviz } from "./localWeb/graphviz.ts";
import { jsoncrack } from "./localWeb/jsoncrack.ts";
import { createDrawDBTab, createLocalTab } from "./LocalTab.ts";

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
    warning: vi.fn(),
    owner: vi.fn(),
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
  dialog: {
    showSaveDialog: electron.save,
    showErrorBox: electron.error,
    showMessageBox: electron.warning,
  },
  BrowserWindow: { fromWebContents: electron.owner },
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
  electron.save.mockReset();
  electron.warning.mockReset().mockResolvedValue(undefined);
  electron.owner.mockReset().mockReturnValue(null);
  electron.error.mockClear();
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

it.each([
  ["a local guest", origin, () => createLocalTab(origin, undefined, guest)],
  ["drawDB", "https://www.drawdb.app", () => createDrawDBTab(guest.storage)],
] as const)("lets %s copy from its own pages but never read the clipboard", (_, home, open) => {
  open();
  const session = electron.sessions.get(guest.storage) as FakeSession;
  const check = session.setPermissionCheckHandler.mock.lastCall![0];
  const request = session.setPermissionRequestHandler.mock.lastCall![0];
  const requested = (permission: string, requestingUrl: string) => {
    const answer = vi.fn();
    request({ getURL: () => home + "/" }, permission, answer, { requestingUrl });
    return answer.mock.lastCall![0];
  };
  for (const [permission, from, allowed] of [
    ["clipboard-sanitized-write", home + "/editor", true],
    ["clipboard-sanitized-write", "https://example.com/", false],
    ["clipboard-sanitized-write", "http://127.0.0.1:34568/", false],
    ["clipboard-read", home + "/editor", false],
    ["media", home + "/editor", false],
  ] as const) {
    expect(check(null, permission, from, {})).toBe(allowed);
    expect(requested(permission, from)).toBe(allowed);
  }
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

const mermaid = { guest: mermaidDownloads };
const png = "data:image/png;base64,iVBORw0KGgo=";
const svg = "data:image/svg+xml;charset=utf-8,%3Csvg%2F%3E";
const blob = "blob:" + origin + "/export";

it("stages each app’s own exports and the enabled patch download without adding a file picker", async () => {
  const storagePath = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "exports-"));
  const frame = { origin, isDestroyed: () => false, send: vi.fn() };
  try {
    for (const [app, name, url] of [
      [codeServer, "example.txt", blob],
      [jsoncrack, "jsoncrack.json", blob],
      [jsoncrack, "jsoncrack.yaml", blob],
      [jsoncrack, "jsoncrack.xml", blob],
      [jsoncrack, "jsoncrack.csv", blob],
      [jsoncrack, "patch.json", blob],
      [jsoncrack, "chart.png", png],
      [jsoncrack, "chart.jpeg", "data:image/jpeg;base64,/9j/2Q=="],
      [jsoncrack, "chart.svg", svg],
      [graphviz, "graphviz.png", png],
      [graphviz, "graphviz.svg", svg],
      [mermaid, "diagram.svg", "data:image/svg+xml;base64,PHN2Zy8+"],
      [mermaid, "diagram.png", "data:image/octet-stream;base64,iVBORw0KGgo="],
      [mermaid, "diagram.mmd", "data:text/plain;charset=utf-8,graph%20TD%0AA--%3EB"],
    ] as const) {
      createLocalTab(origin, undefined, {
        ...guest,
        ...app.guest,
        downloadFilenames: [
          ...(app.guest && "downloadFilenames" in app.guest
            ? (app.guest.downloadFilenames ?? [])
            : []),
          ...(name === "patch.json" ? ["patch.json"] : []),
        ],
      });
      expect(electron.view.mock.calls.at(-1)![0].webPreferences.preload).toBeUndefined();
      const session = electron.sessions.get(guest.storage) as FakeSession;
      expect(session.downloads.size).toBe(1);
      const download = session.on.mock.calls.at(-1)![1] as (...args: unknown[]) => void;
      const event = {
        defaultPrevented: false,
        preventDefault() {
          this.defaultPrevented = true;
        },
      };
      const bytes =
        url === blob
          ? Buffer.from('{"title":"é"}')
          : url.includes(";charset=utf-8,")
            ? Buffer.from(decodeURIComponent(url.split(",")[1]!))
            : Buffer.from(url.split(",")[1]!, "base64");
      const setSavePath = vi.fn();
      const once = vi.fn();
      const target = NodePath.join(storagePath, name);
      electron.save.mockResolvedValueOnce({ canceled: false, filePath: target });
      download(
        event,
        {
          getURL: () => url,
          getURLChain: () => [url],
          getFilename: () => name,
          getMimeType: () => "application/octet-stream",
          setSavePath,
          once,
          getReceivedBytes: () => bytes.length,
          getTotalBytes: () => bytes.length,
        },
        { mainFrame: frame, session: { storagePath } },
        frame,
      );
      expect(event.defaultPrevented, name).toBe(false);
      await NodeFSP.writeFile(setSavePath.mock.calls[0]![0], bytes);
      await once.mock.calls[0]![1]({}, "completed");
      expect(electron.save).toHaveBeenLastCalledWith(
        expect.objectContaining({ defaultPath: name }),
      );
      expect(await NodeFSP.readFile(target)).toEqual(bytes);
    }
    expect(electron.warning).not.toHaveBeenCalled();
    expect(electron.error).not.toHaveBeenCalled();
    expect(frame.send.mock.calls.some(([, url]) => url.startsWith("data:"))).toBe(false);
  } finally {
    await NodeFSP.rm(storagePath, { recursive: true, force: true });
  }
});

it("waits for an attached Open window before showing the Save window", async () => {
  const storagePath = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "exports-"));
  const owner = Object.assign(new NodeEvents.EventEmitter(), {
    focused: false,
    isFocused: () => owner.focused,
  });
  electron.owner.mockReturnValue(owner);
  const executeJavaScript = vi.fn(async () => {});
  const frame = {
    origin,
    isDestroyed: () => false,
    send: vi.fn(),
    get framesInSubtree() {
      return [{ executeJavaScript }];
    },
  };
  const bytes = Buffer.from("graph TD");
  const target = NodePath.join(storagePath, "diagram.mmd");
  const setSavePath = vi.fn();
  const once = vi.fn();
  const url = "data:text/plain;charset=utf-8,graph%20TD";
  try {
    createLocalTab(origin, undefined, { ...guest, ...mermaid.guest });
    const session = electron.sessions.get(guest.storage) as FakeSession;
    const download = session.on.mock.calls.at(-1)![1] as (...args: unknown[]) => void;
    electron.save.mockResolvedValueOnce({ canceled: false, filePath: target });
    download(
      { defaultPrevented: false, preventDefault: vi.fn() },
      {
        getURL: () => url,
        getURLChain: () => [url],
        getFilename: () => "diagram.mmd",
        getMimeType: () => "text/plain",
        setSavePath,
        once,
        getReceivedBytes: () => bytes.length,
        getTotalBytes: () => bytes.length,
      },
      { mainFrame: frame, session: { storagePath } },
      frame,
    );
    await NodeFSP.writeFile(setSavePath.mock.calls[0]![0], bytes);
    const done = once.mock.calls[0]![1]({}, "completed");
    await vi.waitFor(() => expect(owner.listenerCount("focus")).toBe(1));
    owner.emit("focus"); // Switching apps and back with the Open window still up.
    expect(electron.save).not.toHaveBeenCalled();

    owner.focused = true;
    await done;
    expect(await NodeFSP.readFile(target)).toEqual(bytes);
    expect(executeJavaScript).toHaveBeenCalledTimes(2);
  } finally {
    await NodeFSP.rm(storagePath, { recursive: true, force: true });
  }
});

const picture = "ComfyUI_00001_.png";
const output = origin + "/api/view?filename=" + picture + "&subfolder=&type=output&rand=0.5";

it("allows only GET on the declared image endpoint and leaves workflow requests alone", async () => {
  createLocalTab(origin, undefined, { ...guest, ...comfyui.guest });
  const session = electron.sessions.get(guest.storage) as FakeSession;
  const guard = session.webRequest.onBeforeRequest.mock.calls.at(-1)![0] as (
    details: { url: string; method: string; resourceType: string },
    answer: (response: { cancel: boolean }) => void,
  ) => void;
  for (const [url, method, cancel] of [
    [output, "GET", false],
    [output, "POST", true],
    [output, "HEAD", true],
    [origin + "/api/prompt", "POST", false],
  ] as const) {
    const answer = vi.fn();
    guard({ url, method, resourceType: "other" }, answer);
    expect(answer).toHaveBeenCalledWith({ cancel });
    await Promise.resolve();
  }
  expect(electron.warning).toHaveBeenCalledTimes(2);
});

it.each(["output", "temp"])(
  "saves only a complete ComfyUI %s PNG and keeps the previous image on cancel or interruption",
  async (type) => {
    const name = type === "temp" ? "ComfyUI_temp_abcde_00001_.png" : picture;
    const url = output.replace(picture, name).replace("type=output", "type=" + type);
    const storagePath = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "picture-"));
    const frame = { origin, isDestroyed: () => false, send: vi.fn() };
    const bytes = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
      "base64",
    );
    try {
      createLocalTab(origin, undefined, { ...guest, ...comfyui.guest, savePicker: {} });
      const session = electron.sessions.get(guest.storage) as FakeSession;
      const download = session.on.mock.calls.at(-1)![1] as (...args: unknown[]) => void;
      const target = NodePath.join(storagePath, name);
      await NodeFSP.writeFile(target, "old");
      for (const mode of ["cancel", "interrupted", "short", "save"]) {
        const data = mode === "short" ? bytes.subarray(0, 16) : bytes;
        const setSavePath = vi.fn();
        const once = vi.fn();
        const preventDefault = vi.fn();
        electron.save
          .mockReset()
          .mockResolvedValue({ canceled: mode === "cancel", filePath: target });
        let total = bytes.length;
        download(
          { preventDefault },
          {
            getURL: () => url,
            getURLChain: () => [url],
            getFilename: () => name,
            getMimeType: () => "image/png",
            getContentDisposition: () => 'filename="' + name + '"',
            getTotalBytes: () => total,
            getReceivedBytes: () => data.length,
            setSavePath,
            once,
          },
          { mainFrame: frame, session: { storagePath } },
          frame,
        );
        expect(preventDefault).not.toHaveBeenCalled();
        await NodeFSP.writeFile(setSavePath.mock.calls[0]![0], data);
        total = data.length;
        await once.mock.calls[0]![1]({}, mode === "interrupted" ? mode : "completed");
        expect(await NodeFSP.readdir(NodePath.join(storagePath, "Local Exports"))).toEqual([]);
        expect(await NodeFSP.readFile(target)).toEqual(
          mode === "save" ? bytes : Buffer.from("old"),
        );
        if (mode === "cancel" || mode === "save") {
          expect(electron.save).toHaveBeenCalledExactlyOnceWith({
            defaultPath: name,
            filters: [{ name: "PNG", extensions: ["png"] }],
          });
        } else expect(electron.save).not.toHaveBeenCalled();
      }
      expect(electron.error).toHaveBeenCalledTimes(2);
      expect(electron.warning).not.toHaveBeenCalled();
      expect(frame.send).not.toHaveBeenCalled();
    } finally {
      await NodeFSP.rm(storagePath, { recursive: true, force: true });
    }
  },
);

it("refuses unsupported downloads once per attempt, including after a relaunch", async () => {
  const frame = { origin, isDestroyed: () => false, send: vi.fn() };
  for (const [
    policy,
    name,
    url,
    source = frame,
    chain = [url],
    mime = "image/png",
    disposition = `filename="${name}"`,
    length = 100,
  ] of [
    [codeServer.guest, "example.app", blob, frame, [blob], "application/octet-stream"],
    [codeServer.guest, "../example.txt", blob, frame, [blob], "text/plain"],
    [codeServer.guest, "example.txt", blob, frame, [origin + "/redirect", blob], "text/plain"],
    [comfyui.guest, picture, output.replace("34567", "34568")],
    [comfyui.guest, picture, output.replace("127.0.0.1", "user@127.0.0.1")],
    [comfyui.guest, picture, output.replace("/view", "/viewer")],
    [comfyui.guest, picture, output, frame, [origin + "/redirect", output]],
    [comfyui.guest, picture, output, { ...frame }],
    [comfyui.guest, picture, output, { ...frame, origin: "https://other.example" }],
    [comfyui.guest, picture, output.replace("output", "input")],
    [comfyui.guest, picture, output.replace("&type=output", "")],
    [comfyui.guest, picture, output.replace("output", "other")],
    [comfyui.guest, picture, output + "&type=temp"],
    [comfyui.guest, picture, output.replace("subfolder=", "subfolder=..%2F")],
    [comfyui.guest, picture, output + "&filename=other.png"],
    [comfyui.guest, picture, output + "&preview=webp"],
    [comfyui.guest, picture, output.replace(picture, "..%2F" + picture)],
    [comfyui.guest, "../" + picture, output],
    [comfyui.guest, "a.js.png", output.replace(picture, "a.js.png")],
    [comfyui.guest, "a.png.js", output.replace(picture, "a.png.js")],
    [comfyui.guest, "a.jpeg", output.replace(picture, "a.jpeg")],
    [comfyui.guest, "other.png", output],
    [comfyui.guest, picture, output, frame, [output], "text/html"],
    [comfyui.guest, picture, output, frame, [output], "image/png", 'filename="bad.png"'],
    [comfyui.guest, picture, output, frame, [output], "image/png", undefined, 0],
    [comfyui.guest, "token-1.png", output.replace(picture, "token-1.png")],
    [comfyui.guest, picture, output + "&access_token=token-1"],
    [memos.guest, picture, output],
    [jsoncrack.guest, "patch.json", blob],
    [jsoncrack.guest, "other.json", blob],
    [jsoncrack.guest, "jsoncrack.json", "blob:https://other.example/export"],
    [jsoncrack.guest, "jsoncrack.json", blob, frame, ["https://example.org/", blob]],
    [jsoncrack.guest, "chart.png", "https://example.org/image.png"],
    [jsoncrack.guest, "chart.png", png, frame, ["https://example.org/", png]],
    [jsoncrack.guest, "chart.png", png, { ...frame }],
    [jsoncrack.guest, "chart.png", png, { ...frame, origin: "https://example.org" }],
    [jsoncrack.guest, "chart.png", "data:text/html,hello"],
    [jsoncrack.guest, "chart.svg", png],
    [jsoncrack.guest, "chart.png", "data:image/png;charset=utf-8,hello"],
    [jsoncrack.guest, "chart.png.js", png],
    [graphviz.guest, "graphviz.jpeg", "data:image/jpeg;base64,/9j/2Q=="],
    [graphviz.guest, "graphviz.png", blob],
    [mermaid.guest, "diagram.mmd", "data:text/html,hello"],
    [mermaid.guest, "diagram.svg", "data:image/octet-stream;base64,iVBORw0KGgo="],
    [mermaid.guest, "diagram.png", "data:image/octet-stream;base64,iVBORw0KGgo=", { ...frame }],
    [graphviz.guest, "diagram.png", "data:image/octet-stream;base64,iVBORw0KGgo="],
    [{ savePicker: { extension: "svg" }, exportExtensions: ["svg"] }, "drawing.svg", svg],
    [{}, "chart.png", png],
    [{}, "other.json", blob],
  ] as const) {
    createLocalTab(origin, undefined, { ...guest, ...policy });
    const session = electron.sessions.get(guest.storage) as FakeSession;
    const event = {
      defaultPrevented: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
    };
    const setSavePath = vi.fn();
    electron.warning.mockClear();
    for (const listener of session.downloads) {
      const download = listener as (...args: unknown[]) => void;
      download(
        event,
        {
          getURL: () => url,
          getURLChain: () => chain,
          getFilename: () => name,
          getMimeType: () => mime,
          getContentDisposition: () => disposition,
          getTotalBytes: () => length,
          setSavePath,
        },
        { mainFrame: source.origin === origin ? frame : source, session: {} },
        source,
      );
    }
    expect(event.defaultPrevented, name).toBe(true);
    expect(setSavePath).not.toHaveBeenCalled();
    expect(electron.warning).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(electron.warning.mock.calls)).not.toContain("token-1");
    await Promise.resolve();
    expect(electron.error).not.toHaveBeenCalled();
    expect(electron.save).not.toHaveBeenCalled();
  }
});

it("shows one refusal sheet for a burst and allows another after dismissal", async () => {
  const owner = {};
  const contents = {};
  const closed = Promise.withResolvers<void>();
  electron.owner.mockReturnValue(owner);
  electron.warning.mockReturnValueOnce(closed.promise);
  createLocalTab(origin, undefined, guest);
  const session = electron.sessions.get(guest.storage) as FakeSession;
  const download = session.on.mock.calls.at(-1)![1] as (...args: unknown[]) => void;
  const refuse = () => {
    const event = {
      defaultPrevented: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
    };
    download(event, { getURL: () => "https://example.org/file" }, contents, null);
    expect(event.defaultPrevented).toBe(true);
  };
  for (let i = 0; i < 10; i++) refuse();
  expect(electron.warning).toHaveBeenCalledTimes(1);
  expect(electron.owner).toHaveBeenCalledWith(contents);
  expect(electron.warning).toHaveBeenCalledExactlyOnceWith(
    owner,
    expect.objectContaining({ type: "warning" }),
  );
  closed.resolve();
  await closed.promise;
  refuse();
  expect(electron.warning).toHaveBeenCalledTimes(2);
});

it("only stages the listed workflow, chat and memo blob exports", async () => {
  const storagePath = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "guest-"));
  const frame = { origin, isDestroyed: () => false, send: vi.fn() };
  try {
    for (const [app, allowed, denied] of [
      [comfyui, ["workflow.json", "workflow.png"], ["layer.psd"]],
      [
        openWebui,
        ["chat-example.txt", "chat-example.pdf", "usage-2026.png", "users.csv"],
        ["config-1.json", "webui.db", "other.csv"],
      ],
      [memos, ["memo-1.png"], ["memos-export.zip"]],
    ] as const) {
      createLocalTab(origin, undefined, {
        ...guest,
        ...app.guest,
        savePicker: {},
        exportExtensions: app.guest?.saveExtensions ?? [],
      });
      const session = electron.sessions.get(guest.storage) as FakeSession;
      const download = session.on.mock.calls.at(-1)![1] as (...args: unknown[]) => void;
      for (const name of [...allowed, ...denied]) {
        const event = {
          defaultPrevented: false,
          preventDefault() {
            this.defaultPrevented = true;
          },
        };
        const setSavePath = vi.fn();
        download(
          event,
          {
            getURL: () => blob,
            getURLChain: () => [blob],
            getMimeType: () => "application/json",
            getFilename: () => name,
            setSavePath,
            once: vi.fn(),
          },
          { mainFrame: frame, session: { storagePath } },
          frame,
        );
        const permitted = allowed.some((filename) => filename === name);
        expect(event.defaultPrevented, name).toBe(!permitted);
        expect(setSavePath).toHaveBeenCalledTimes(permitted ? 1 : 0);
      }
    }
  } finally {
    await NodeFSP.rm(storagePath, { recursive: true, force: true });
  }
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
    expect(electron.warning).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ message: expect.stringMatching(/save/) }),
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

it("saves Open WebUI chat JSON under the app's names regardless of the chat title", async () => {
  const storagePath = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "chat-"));
  const frame = { origin, isDestroyed: () => false, send: vi.fn() };
  const stamp = "1798185600000";
  const single = `chat-export-${stamp}.json`;
  const config = `config-${stamp}.json`;
  try {
    createLocalTab(origin, undefined, { ...guest, ...openWebui.guest, savePicker: {} });
    const session = electron.sessions.get(guest.storage) as FakeSession;
    const download = session.on.mock.calls.at(-1)![1] as (...args: unknown[]) => void;
    const contents = { mainFrame: frame, session: { storagePath } };
    const data = Buffer.from(JSON.stringify([{ title: config }, { title: 'Résumé #1 / "雪" 🌿' }]));
    const item = {
      getURL: () => blob,
      getURLChain: () => [blob],
      getMimeType: () => "application/json",
      getReceivedBytes: () => data.length,
      getTotalBytes: () => data.length,
    };
    for (const prefix of [
      "chat-export",
      "all-chats-export",
      "playground-chat",
      "folder-Notes #1 (été) 🌿-export",
      "archived-chat-export",
      "archivierter-chat-export",
      "exportar chats archivados",
      "导出已归档对话",
    ]) {
      const name = `${prefix}-${stamp}.json`;
      const setSavePath = vi.fn();
      const once = vi.fn();
      const target = NodePath.join(storagePath, name);
      electron.save.mockResolvedValueOnce({ canceled: false, filePath: target });
      const event = new Event("will-download", { cancelable: true });
      download(event, { ...item, getFilename: () => name, setSavePath, once }, contents, frame);
      expect(event.defaultPrevented, name).toBe(false);
      expect(setSavePath, name).toHaveBeenCalledTimes(1);
      await NodeFSP.writeFile(setSavePath.mock.calls[0]![0], data);
      await once.mock.calls[0]![1]({}, "completed");
      expect(electron.save).toHaveBeenLastCalledWith(
        expect.objectContaining({ defaultPath: name }),
      );
      expect(await NodeFSP.readFile(target)).toEqual(data);
    }
    expect(electron.warning).not.toHaveBeenCalled();
    for (const [name, overrides = {}, source = frame] of [
      [config],
      [`chat-${config}`],
      [`tools-export-${stamp}.json`],
      [`models-export-${stamp}.json`],
      [`folder-../config-export-${stamp}.json`],
      ["chat-export-1.json"],
      [single + ".json"],
      [`folder-evil\u202e-export-${stamp}.json`],
      [single, { getURL: () => origin + "/api/v1/chats/all" }],
      [single, { getURL: () => "blob:https://example.org/file" }],
      [single, { getURLChain: () => [origin, blob] }],
      [single, { getMimeType: () => "text/html" }],
      [single, {}, { ...frame }],
    ] as const) {
      const event = new Event("will-download", { cancelable: true });
      const setSavePath = vi.fn();
      electron.warning.mockClear();
      download(
        event,
        { ...item, ...overrides, getFilename: () => name, setSavePath },
        contents,
        source,
      );
      expect(event.defaultPrevented, name).toBe(true);
      expect(setSavePath).not.toHaveBeenCalled();
      expect(electron.warning).toHaveBeenCalledTimes(1);
      await Promise.resolve();
    }
  } finally {
    await NodeFSP.rm(storagePath, { recursive: true, force: true });
  }
});
