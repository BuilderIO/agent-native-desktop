import * as NodeEvents from "node:events";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { setUnsavedEditorsDeps } from "../window/UnsavedEditors.ts";
import { createAppTab } from "./AppTab.ts";
import { createLocalTab } from "./LocalTab.ts";

afterEach(() => {
  setUnsavedEditorsDeps(undefined);
});

vi.mock("electron", () => ({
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
    loadURL: vi.fn<Electron.WebContents["loadURL"]>(async () => {}),
    getURL: () => origin + "/",
    executeJavaScriptInIsolatedWorld: vi.fn(async () => true),
    isDestroyed: () => false,
    close: vi.fn(),
  });
  const tab = {
    view: { webContents: contents, setBounds: vi.fn() },
    detach: vi.fn(),
    place: vi.fn(),
    ready: ready.promise,
  };
  vi.mocked(createLocalTab)
    .mockReset()
    .mockReturnValue(tab as unknown as ReturnType<typeof createLocalTab>);
  const owner = Object.assign(new NodeEvents.EventEmitter(), {
    send: vi.fn(),
    isDestroyed: () => false,
  }) as unknown as Electron.WebContents;
  const start = vi.fn(async () => server);
  const app = createAppTab({
    id: "opencode",
    start,
    remove: async () => {},
  });
  return { app, owner, contents, ready, server, start, tab };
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

it("retries an empty local shell once in the same session before reporting Open", async () => {
  const { app, owner, contents, ready, server } = fixture();
  contents.executeJavaScriptInIsolatedWorld.mockResolvedValueOnce(false);
  ready.resolve();
  const opened = await Promise.all([app.open(owner), app.open(owner)]);
  expect(opened).toEqual([{ version: "test" }, { version: "test" }]);
  expect(createLocalTab).toHaveBeenCalledTimes(1);
  expect(contents.loadURL).toHaveBeenCalledTimes(2);
  expect(contents.executeJavaScriptInIsolatedWorld).toHaveBeenCalledTimes(2);
  expect(server.stop).not.toHaveBeenCalled();
  await app.close();
});

it("stops a persistently empty app and allows a fresh manual Retry", async () => {
  const { app, owner, contents, ready, server, start } = fixture();
  contents.executeJavaScriptInIsolatedWorld.mockResolvedValue(false);
  ready.resolve();
  await expect(app.open(owner)).rejects.toThrow("Could not start OpenCode");
  expect(contents.loadURL).toHaveBeenCalledTimes(2);
  expect(server.stop).toHaveBeenCalledTimes(1);
  const next = fixture();
  start.mockResolvedValueOnce(next.server);
  next.ready.resolve();
  await expect(app.open(owner)).resolves.toEqual({ version: "test" });
  expect(next.contents.loadURL).toHaveBeenCalledTimes(1);
  await app.close();
});

it.each(["allowed", "denied", "revoked", "invalid", "still-empty"] as const)(
  "allows only one host-validated recovery proposal for a persistent empty shell (%s)",
  async (scenario) => {
    const { app, owner, contents, ready, server } = fixture();
    const authorized = vi.fn(() => scenario !== "denied");
    const propose = vi.fn(async () => {
      if (scenario === "revoked") authorized.mockReturnValue(false);
      return scenario === "invalid" ? { url: "https://example.invalid" } : "revalidate-entry";
    });
    contents.executeJavaScriptInIsolatedWorld
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(false)
      .mockResolvedValue(scenario !== "still-empty");
    ready.resolve();
    const result = app.open(owner, { authorized, propose });
    if (scenario === "allowed") {
      await expect(result).resolves.toEqual({ version: "test" });
      expect(server.stop).not.toHaveBeenCalled();
      expect(contents.loadURL).toHaveBeenLastCalledWith(origin + "/", {
        extraHeaders: "Cache-Control: no-cache\n",
      });
    } else {
      await expect(result).rejects.toThrow("Could not start OpenCode");
      expect(server.stop).toHaveBeenCalledTimes(1);
    }
    expect(propose).toHaveBeenCalledTimes(scenario === "denied" ? 0 : 1);
    expect(contents.loadURL).toHaveBeenCalledTimes(
      scenario === "allowed" || scenario === "still-empty" ? 3 : 2,
    );
    await app.close();
  },
);

it("revokes a pending proposal on owner loss and ignores a late response", async () => {
  const { app, owner, contents, ready, server } = fixture();
  const started = Promise.withResolvers<AbortSignal>();
  const answer = Promise.withResolvers<string>();
  contents.executeJavaScriptInIsolatedWorld.mockResolvedValue(false);
  ready.resolve();
  const opening = app.open(owner, {
    authorized: () => true,
    propose: (_reason, signal) => {
      started.resolve(signal);
      return answer.promise;
    },
  });
  const signal = await started.promise;
  owner.emit("destroyed");
  await expect(opening).rejects.toThrow("Could not start OpenCode");
  expect(signal.aborted).toBe(true);
  answer.resolve("revalidate-entry");
  await app.close();
  expect(contents.loadURL).toHaveBeenCalledTimes(2);
  expect(server.stop).toHaveBeenCalledTimes(1);
});

it("never retries a cancelled navigation or asks a provider to override it", async () => {
  const { app, owner, contents, ready } = fixture();
  contents.loadURL.mockRejectedValueOnce(
    Object.assign(new Error("aborted"), { code: "ERR_ABORTED" }),
  );
  const propose = vi.fn();
  ready.resolve();
  await expect(app.open(owner, { authorized: () => true, propose })).rejects.toThrow(
    "Could not start OpenCode",
  );
  expect(contents.loadURL).toHaveBeenCalledTimes(1);
  expect(propose).not.toHaveBeenCalled();
});

it("sizes the detached guest before navigation and places it at the latest bounds only after mount", async () => {
  const { app, owner, contents, ready, tab } = fixture();
  const bounds = { x: 1, y: 2, width: 400, height: 300 };
  const checking = Promise.withResolvers<void>();
  const mounted = Promise.withResolvers<boolean>();
  contents.executeJavaScriptInIsolatedWorld.mockImplementationOnce(() => {
    checking.resolve();
    return mounted.promise;
  });
  ready.resolve();
  const result = app.open(owner);
  await checking.promise;
  expect(tab.view.setBounds).toHaveBeenCalledWith({ x: 0, y: 0, width: 1200, height: 800 });
  expect(tab.view.setBounds).toHaveBeenCalledBefore(contents.loadURL);
  app.bounds(owner, bounds);
  app.bounds(owner, null);
  app.bounds(owner, { ...bounds, x: 10 });
  expect(tab.place).not.toHaveBeenCalled();
  mounted.resolve(true);
  await result;
  expect(tab.place).toHaveBeenCalledExactlyOnceWith(expect.anything(), { ...bounds, x: 10 });
  await app.close();
});

it("rejects a changed origin before inspecting or reloading its document", async () => {
  const { app, owner, contents, ready } = fixture();
  contents.getURL = () => "http://127.0.0.1:34568/";
  const propose = vi.fn();
  ready.resolve();
  await expect(app.open(owner, { authorized: () => true, propose })).rejects.toThrow(
    "Could not start OpenCode",
  );
  expect(contents.loadURL).toHaveBeenCalledTimes(1);
  expect(contents.executeJavaScriptInIsolatedWorld).not.toHaveBeenCalled();
  expect(propose).not.toHaveBeenCalled();
});

it("only forwards code drafts from the visible, loaded tab to its current owner", async () => {
  const { owner, server, ready } = fixture();
  const reviewReply = vi.fn(() => true);
  let draft:
    | ((selection: string, action: "inline" | "theme" | "route-comment") => boolean)
    | undefined;
  const app = createAppTab({
    id: "code-server",
    name: "VS Code (OSS)",
    start: async (_signal, forward) => {
      draft = forward;
      return { ...server, reviewReply };
    },
    remove: async () => {},
  });
  ready.resolve();
  await app.open(owner);
  expect(draft?.("hidden", "route-comment")).toBe(false);
  expect(draft?.("hidden", "inline")).toBe(false);
  app.bounds(owner, { x: 0, y: 0, width: 900, height: 600 });
  expect(draft?.("visible", "inline")).toBe(true);
  expect(owner.send).toHaveBeenCalledExactlyOnceWith("desktop:launcher-local-web-selection", {
    id: "code-server",
    action: "inline",
    selection: "visible",
  });
  expect(draft?.("note", "route-comment")).toBe(true);
  expect(app.reviewReply(fixture().owner, "id", "wrong owner")).toBeFalsy();
  expect(app.reviewReply(owner, "id", "proposal")).toBe(true);
  expect(draft?.("colors", "theme")).toBe(true);
  expect(owner.send).toHaveBeenLastCalledWith("desktop:launcher-local-web-selection", {
    id: "code-server",
    action: "theme",
    selection: "colors",
  });
  await app.close();
  expect(draft?.("colors", "theme")).toBe(false);
  expect(app.reviewReply(owner, "id", "stale")).toBeFalsy();
  expect(reviewReply).toHaveBeenCalledExactlyOnceWith("id", "proposal");
  expect(draft?.("stale", "inline")).toBe(false);
});

it("confirms beforeunload on watched AppTab close/reload and skips side-effect-excluded apps", async () => {
  const { owner, ready } = fixture();
  const makeContents = (veto: boolean) =>
    Object.assign(new NodeEvents.EventEmitter(), {
      loadURL: vi.fn(async () => {}),
      getURL: () => origin + "/",
      executeJavaScript: vi.fn(async (script: string) =>
        script.includes("BeforeUnloadEvent") ? veto : false,
      ),
      executeJavaScriptInIsolatedWorld: vi.fn(async () => true),
      isDestroyed: () => false,
      close: vi.fn(),
    });

  // Watched app (Pireel): prompts once on veto, keeps open on Cancel, closes on Discard.
  const pireelContents = makeContents(true);
  const pireel = createAppTab({
    id: "pireel",
    name: "Pireel",
    url: origin + "/",
    createView: () =>
      ({
        view: { webContents: pireelContents, setBounds: vi.fn() },
        detach: vi.fn(),
        place: vi.fn(),
        ready: Promise.resolve(),
      }) as unknown as ReturnType<typeof createLocalTab>,
  });
  await pireel.open(owner);
  expect(await pireel.checkUnsaved()).toBe(true);

  const showMessageBox = vi.fn(async () => ({ response: 0, checkboxChecked: false }));
  setUnsavedEditorsDeps({ showMessageBox });
  expect(await pireel.close({ confirm: true })).toBe(false);
  expect(showMessageBox).toHaveBeenCalledOnce();
  expect(pireelContents.close).not.toHaveBeenCalled();

  showMessageBox.mockResolvedValueOnce({ response: 1, checkboxChecked: false });
  expect(await pireel.close({ confirm: true, action: "reload" })).toBe(true);
  expect(showMessageBox).toHaveBeenCalledTimes(2);
  expect(pireelContents.close).toHaveBeenCalledOnce();
  pireelContents.emit("destroyed");

  // Side-effect-excluded app (Actual Budget): never probes beforeunload on close or checkUnsaved.
  const actualContents = makeContents(true);
  const actual = createAppTab({
    id: "actual-budget",
    name: "Actual Budget",
    url: origin + "/",
    createView: () =>
      ({
        view: { webContents: actualContents, setBounds: vi.fn() },
        detach: vi.fn(),
        place: vi.fn(),
        ready: Promise.resolve(),
      }) as unknown as ReturnType<typeof createLocalTab>,
  });
  ready.resolve();
  await actual.open(owner);
  expect(await actual.checkUnsaved()).toBe(false);
  expect(await actual.close({ confirm: true })).toBe(true);
  expect(actualContents.executeJavaScript).not.toHaveBeenCalled();
  expect(actualContents.close).toHaveBeenCalledOnce();
});

it("leaves a replacement session open if the tab was reopened while a close dialog was open", async () => {
  const { owner } = fixture();
  const views: Array<{ close: ReturnType<typeof vi.fn>; emit: (e: string) => void }> = [];
  const makeView = () => {
    const contents = Object.assign(new NodeEvents.EventEmitter(), {
      loadURL: vi.fn(async () => {}),
      getURL: () => origin + "/",
      executeJavaScript: vi.fn(async (script: string) => script.includes("BeforeUnloadEvent")),
      executeJavaScriptInIsolatedWorld: vi.fn(async () => true),
      isDestroyed: () => false,
      close: vi.fn(),
    });
    views.push(contents);
    return {
      view: { webContents: contents, setBounds: vi.fn() },
      detach: vi.fn(),
      place: vi.fn(),
      ready: Promise.resolve(),
    } as unknown as ReturnType<typeof createLocalTab>;
  };

  const tab = createAppTab({
    id: "pireel",
    name: "Pireel",
    url: origin + "/",
    createView: () => makeView(),
  });
  await tab.open(owner);
  const firstToken = tab.sessionToken();
  expect(firstToken).toBeDefined();

  // Simulate session replaced while a batch confirmation was open.
  await tab.close();
  await tab.open(owner);
  expect(tab.sessionToken()).not.toBe(firstToken);
  expect(await tab.close({ expectedSession: firstToken! })).toBe(false);
  expect(views[1]!.close).not.toHaveBeenCalled();

  await tab.close();
  expect(views[1]!.close).toHaveBeenCalledOnce();
  views.forEach((v) => v.emit("destroyed"));
});
