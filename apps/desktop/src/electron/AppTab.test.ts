// @effect-diagnostics nodeBuiltinImport:off -- Model Electron's real event lifecycle without starting a browser.
import * as NodeEvents from "node:events";
import { expect, it, vi } from "vite-plus/test";
import { createAppTab } from "./AppTab.ts";
import { createLocalTab } from "./LocalTab.ts";

vi.mock("electron", () => ({ BrowserWindow: { fromWebContents: () => ({}) } }));
vi.mock("./LocalTab.ts", () => ({
  createLocalTab: vi.fn(),
  createWorldMonitorTab: vi.fn(),
  worldMonitorUrl: "https://www.worldmonitor.app/dashboard",
}));

const origin = "http://127.0.0.1:34567";

function fixture(guest?: { storage: string; headers: Record<string, string> }) {
  const exit = Promise.withResolvers<void>();
  const ready = Promise.withResolvers<void>();
  const server = {
    origin,
    url: origin + "/",
    version: "test",
    ...(guest ? { guest } : {}),
    exited: exit.promise,
    stop: vi.fn(async () => exit.resolve()),
  };
  const contents = Object.assign(new NodeEvents.EventEmitter(), {
    loadURL: vi.fn(async () => {}),
    isDestroyed: () => false,
    close: vi.fn(),
  });
  const tab = {
    view: { webContents: contents },
    detach: vi.fn(),
    ready: ready.promise,
  };
  vi.mocked(createLocalTab)
    .mockReset()
    .mockReturnValue(tab as unknown as ReturnType<typeof createLocalTab>);
  const owner = Object.assign(new NodeEvents.EventEmitter(), {
    send: vi.fn(),
    isDestroyed: () => false,
  }) as unknown as Electron.WebContents;
  const app = createAppTab({
    id: "opencode",
    start: async () => server,
    remove: async () => {},
  });
  return { app, owner, contents, ready };
}

it("opens a guest with its storage and token, and loads it only after the session is ready", async () => {
  const guest = { storage: "/profile/web", headers: { "x-launch": "token" } };
  const { app, owner, contents, ready } = fixture(guest);
  const opening = app.open(owner);
  await vi.waitFor(() => expect(createLocalTab).toHaveBeenCalled());
  expect(createLocalTab).toHaveBeenCalledExactlyOnceWith(origin, undefined, guest);
  await Promise.resolve();
  expect(contents.loadURL).not.toHaveBeenCalled();
  ready.resolve();
  await opening;
  expect(contents.loadURL).toHaveBeenCalledExactlyOnceWith(origin + "/");
  await app.close();
});

it("opens a server without a guest as before", async () => {
  const { app, owner, ready } = fixture();
  ready.resolve();
  await app.open(owner);
  expect(createLocalTab).toHaveBeenCalledExactlyOnceWith(origin);
  await app.close();
});
