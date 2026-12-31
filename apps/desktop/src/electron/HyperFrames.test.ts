// oxlint-disable effecttsgo/node-builtin-import -- Model Electron's real event lifecycle without starting a browser or downloading binaries.
import * as NodeEvents from "node:events";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { expect, it, vi } from "vite-plus/test";
import { createHyperFrames } from "./HyperFrames.ts";
import { startStudio } from "./HyperFramesRuntime.ts";
import { createAppTab } from "./AppTab.ts";
import { createLocalTab, createWorldMonitorTab } from "./LocalTab.ts";

vi.mock("electron", () => ({
  app: { getPath: () => "/session" },
  BrowserWindow: {
    fromWebContents: () => ({
      getContentBounds: () => ({ x: 30, y: 80, width: 1200, height: 800 }),
    }),
  },
}));
vi.mock("./LocalTab.ts", () => ({
  createLocalTab: vi.fn(),
  createWorldMonitorTab: vi.fn(),
  worldMonitorUrl: "https://www.worldmonitor.app/dashboard",
}));
vi.mock("./HyperFramesRuntime.ts", () => ({ startStudio: vi.fn() }));

function fixture() {
  const exit = Promise.withResolvers<void>();
  const origin = "http://127.0.0.1:53000";
  const server = {
    origin,
    url: origin + "/#project/project",
    version: "test",
    stop: vi.fn(async () => exit.resolve()),
    exited: exit.promise,
  };
  let loadedUrl = "";
  const contents = Object.assign(new NodeEvents.EventEmitter(), {
    session: { webRequest: { onHeadersReceived: vi.fn() } },
    loadURL: vi.fn(async (url: string) => {
      loadedUrl = url;
    }),
    getURL: () => loadedUrl,
    executeJavaScriptInIsolatedWorld: vi.fn(async () => true),
    isDestroyed: () => false,
    close: vi.fn(),
  });
  const tab = {
    view: { webContents: contents, setBounds: vi.fn(), setVisible: vi.fn() },
    place: vi.fn(),
    detach: vi.fn(),
    focused: () => false,
  };
  vi.mocked(createLocalTab).mockReturnValue(tab as unknown as ReturnType<typeof createLocalTab>);
  vi.mocked(startStudio).mockReset().mockResolvedValue(server);
  const owner = Object.assign(new NodeEvents.EventEmitter(), {
    send: vi.fn(),
    isDestroyed: () => false,
  }) as unknown as Electron.WebContents;
  return { exit, server, contents, tab, owner, studio: createHyperFrames("fixture") };
}

it("keeps one process across tab changes, rejects another owner and drains a crash", async () => {
  const { studio, owner, exit, server, tab, contents } = fixture();
  await Promise.all([studio.open(owner), studio.open(owner)]);
  expect(startStudio).toHaveBeenCalledOnce();
  expect(contents.loadURL).toHaveBeenCalledExactlyOnceWith(server.url);
  const guest = vi.mocked(createLocalTab).mock.calls.at(-1)?.[2];
  expect(guest?.storage).toBe(NodePath.join("/session", "HyperFrames"));
  expect(guest?.allowBlobExport?.("index-0-000s.png", "image/png")).toBe(true);
  expect(guest?.allowBlobExport?.("index-0-000s.png", "text/html")).toBe(false);
  expect(guest?.allowBlobExport?.("../index-0-000s.png", "image/png")).toBe(false);
  expect(guest?.allowBlobExport?.("index.html", "image/png")).toBe(false);
  const other = { isDestroyed: () => false } as Electron.WebContents;
  await expect(studio.open(other)).rejects.toThrow("another window");
  const rect = { x: 10, y: 20, width: 800, height: 500 };
  expect(() => studio.bounds(other, rect)).toThrow();
  studio.bounds(owner, rect);
  studio.bounds(owner, null);
  studio.bounds(owner, { ...rect, width: 600 });
  expect(tab.place).toHaveBeenCalledTimes(2);
  expect(server.stop).not.toHaveBeenCalled();
  exit.resolve();
  await exit.promise;
  await studio.close();
  expect(owner.send).toHaveBeenCalledOnce();
  expect(contents.close).toHaveBeenCalledOnce();
  expect(server.stop).toHaveBeenCalledOnce();
});

it("stops on load failure and can reopen without inheriting a stale tab", async () => {
  const { studio, owner, contents, server } = fixture();
  contents.loadURL.mockRejectedValueOnce(new Error("fixture failure"));
  await expect(studio.open(owner)).rejects.toThrow("Could not start");
  expect(server.stop).toHaveBeenCalledOnce();
  const next = fixture();
  await studio.open(owner);
  owner.emit("destroyed");
  await studio.close();
  expect(next.server.stop).toHaveBeenCalledOnce();
  expect(owner.send).not.toHaveBeenCalled();
});

it("cancels an open when the launcher quits during setup", async () => {
  const { studio, owner } = fixture();
  const opening = studio.open(owner);
  await studio.close();
  await expect(opening).rejects.toThrow("Could not start");
  expect(startStudio).not.toHaveBeenCalled();
});

it("closes only the failed dashboard when Studio is still running", async () => {
  const web = fixture();
  vi.mocked(createWorldMonitorTab).mockReturnValue(
    web.tab as unknown as ReturnType<typeof createWorldMonitorTab>,
  );
  const { studio, owner, server, contents } = fixture();
  const site = createAppTab({ id: "worldmonitor" });
  await studio.open(owner);
  await site.open(owner);
  expect(startStudio).toHaveBeenCalledOnce();
  expect(web.contents.loadURL).toHaveBeenCalledExactlyOnceWith(
    "https://www.worldmonitor.app/dashboard",
  );
  expect(web.contents.executeJavaScriptInIsolatedWorld).not.toHaveBeenCalled();
  expect(contents.executeJavaScriptInIsolatedWorld).toHaveBeenCalledOnce();
  web.contents.emit("render-process-gone");
  expect(owner.send).toHaveBeenCalledExactlyOnceWith(
    "desktop:launcher-tab-stopped",
    "worldmonitor",
  );
  expect(web.contents.close).toHaveBeenCalledOnce();
  expect(contents.close).not.toHaveBeenCalled();
  expect(server.stop).not.toHaveBeenCalled();
  await studio.close();
  expect(server.stop).toHaveBeenCalledOnce();
});

it("serves a verified frontend edition through the loopback gateway and stops both together", async () => {
  await using root = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "hf-edition-tab-"),
  );
  const distDir = NodePath.join(root.path, "dist");
  await NodeFSP.mkdir(distDir, { recursive: true });
  await NodeFSP.writeFile(
    NodePath.join(distDir, "index.html"),
    "<!doctype html><html><head><title>HyperFrames Studio</title></head><body>edition</body></html>",
  );

  const { owner, server, contents } = fixture();
  const studio = createHyperFrames(root.path, {
    activeFrontendDist: async () => ({
      dir: distDir,
      id: "edition-abc123",
      preview: true,
      version: "0.10.42",
    }),
  });

  const info = await studio.open(owner);
  expect(info.version).toBe("0.10.42");
  const loadedUrl = contents.getURL();
  expect(loadedUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/#project\/project$/);
  expect(loadedUrl).not.toBe(server.url);
  const gatewayOrigin = new URL(loadedUrl).origin;
  expect(createLocalTab).toHaveBeenLastCalledWith(gatewayOrigin);

  // oxlint-disable-next-line effecttsgo/global-fetch -- Verify live gateway serves the edition shell before close.
  const res = await fetch(`${gatewayOrigin}/`);
  expect(res.status).toBe(200);
  expect(await res.text()).toContain("edition");

  await studio.close();
  expect(server.stop).toHaveBeenCalledOnce();
  // oxlint-disable-next-line effecttsgo/global-fetch -- Confirm gateway listener closed along with the pinned server.
  await expect(fetch(`${gatewayOrigin}/`)).rejects.toThrow();
});

it("falls back cleanly to unmodified stock when an edition directory fails validation", async () => {
  await using root = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "hf-edition-fallback-"),
  );
  const { owner, server, contents } = fixture();
  const studio = createHyperFrames(root.path, {
    activeFrontendDist: async () => ({
      dir: NodePath.join(root.path, "missing-dist"),
      id: "edition-broken",
      preview: false,
    }),
  });

  await studio.open(owner);
  expect(contents.loadURL).toHaveBeenCalledExactlyOnceWith(server.url);
  await studio.close();
  expect(server.stop).toHaveBeenCalledOnce();
});

it("returns local review feedback to the owner once, then removes only the idle runtime", async () => {
  const { owner, server, contents, tab } = fixture();
  const done = Promise.withResolvers<string>();
  const remove = vi.fn(async () => {});
  const review = createAppTab({
    id: "plannotator",
    start: async () => ({ ...server, exited: done.promise }),
    remove,
  });
  await review.open(owner);
  expect(() => review.remove()).toThrow();
  expect(contents.loadURL).toHaveBeenCalledWith(server.url);
  const handle = contents.session.webRequest.onHeadersReceived.mock.calls[0]![0];
  const resume = vi.fn();
  const submit = { method: "POST", url: server.origin + "/api/feedback" };
  handle({ ...submit, statusCode: 409 }, resume);
  handle({ ...submit, statusCode: 200, url: server.origin + "/api/plan" }, resume);
  expect(tab.view.setVisible).not.toHaveBeenCalled();
  handle({ ...submit, statusCode: 200 }, resume);
  expect(tab.view.setVisible).toHaveBeenCalledExactlyOnceWith(false);
  expect(resume).toHaveBeenCalledTimes(3);
  expect(owner.send).not.toHaveBeenCalled();
  done.resolve("Check the distance.");
  await vi.waitFor(() =>
    expect(owner.send).toHaveBeenCalledExactlyOnceWith(
      "desktop:launcher-tab-stopped",
      "plannotator",
      "Check the distance.",
    ),
  );
  await review.remove();
  expect(remove).toHaveBeenCalledOnce();
  expect(server.stop).toHaveBeenCalledOnce();
});

it("reopens kept Studio builds with the same web storage and bound origin", async () => {
  await using root = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "hf-reopen-"));
  const dir = NodePath.join(root.path, "dist");
  await NodeFSP.mkdir(dir);
  await NodeFSP.writeFile(NodePath.join(dir, "index.html"), "<html>studio</html>");
  const open = async () => {
    const { owner } = fixture();
    const studio = createHyperFrames(root.path, {
      activeFrontendDist: async () => ({ dir, id: "kept", preview: false }),
    });
    await studio.open(owner);
    const call = vi.mocked(createLocalTab).mock.calls.at(-1);
    await studio.close();
    return call;
  };
  const first = await open();
  expect(first?.[2]?.storage).toBe(NodePath.join(root.path, "web"));
  expect(await open()).toEqual(first);
});
