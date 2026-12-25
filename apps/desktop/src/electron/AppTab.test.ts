import * as NodeEvents from "node:events";
import { expect, it, vi } from "vite-plus/test";
import { appTabStepError, createAppTab, formatAppTabFailureLog } from "./AppTab.ts";
import { createLocalTab } from "./LocalTab.ts";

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

it("logs the real step, sanitized cause, and bounded stderr locally while keeping the renderer message clean", async () => {
  const { owner } = fixture();
  const rootCause = Object.assign(
    new Error(
      "sandbox-exec failed at /Users/alice/Library/Application Support/studio https://user:pw@example.com/dl?token=secret123 Bearer eyJsecret",
    ),
    { code: "EACCES", stdout: "private document content that must never be logged" },
  );
  const stderr =
    "sandbox-exec: /Users/alice/project denied cookie=topsecret123 " + "x".repeat(1200);
  const tagged = appTabStepError("start", rootCause, stderr);
  const app = createAppTab({
    id: "hyperframes",
    start: async () => {
      throw tagged;
    },
    remove: async () => {},
  });
  using errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
  let caught: unknown;
  try {
    await app.open(owner);
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(Error);
  const err = caught as Error;
  expect(err.message).toBe("Could not start HyperFrames. Check your connection and try again.");
  expect(err.message).not.toContain("sandbox-exec");
  expect(err.message).not.toContain("secret123");
  expect(err.cause).toBe(tagged);
  expect(errorLog).toHaveBeenCalledOnce();
  const logged = String(errorLog.mock.calls[0]?.[0] ?? "");
  expect(logged).toContain("[app-tab] hyperframes open failed (step: start):");
  expect(logged).toContain("EACCES:");
  expect(logged).toContain("~/Library/Application Support/studio");
  expect(logged).toContain("https://example.com/dl");
  expect(logged).toContain("Bearer [redacted]");
  expect(logged).toContain("cookie=[redacted]");
  expect(logged).toContain("| stderr:");
  expect(logged).not.toContain("/Users/alice");
  expect(logged).not.toContain("user:pw");
  expect(logged).not.toContain("secret123");
  expect(logged).not.toContain("eyJsecret");
  expect(logged).not.toContain("topsecret123");
  expect(logged).not.toContain("private document content");
  expect(logged.length).toBeLessThan(1200);
});

it("reports plain free-space and failed-download messages instead of generic connection text", async () => {
  const { owner } = fixture();
  using _errorLog = vi.spyOn(console, "error").mockImplementation(() => {});

  const spaceApp = createAppTab({
    id: "hyperframes",
    start: async () => {
      throw appTabStepError(
        "export tools",
        new Error("Free 600 MB to install Studio export tools."),
      );
    },
    remove: async () => {},
  });
  await expect(spaceApp.open(owner)).rejects.toThrow(
    "Not enough free space to install HyperFrames. Free up disk space and try again.",
  );

  const enospcApp = createAppTab({
    id: "hyperframes",
    start: async () => {
      throw appTabStepError("npm", Object.assign(new Error("write failed"), { code: "ENOSPC" }));
    },
    remove: async () => {},
  });
  await expect(enospcApp.open(owner)).rejects.toThrow(
    "Not enough free space to install HyperFrames. Free up disk space and try again.",
  );

  const downloadApp = createAppTab({
    id: "hyperframes",
    start: async () => {
      throw appTabStepError("export tools", new Error("Could not download Chrome Headless Shell."));
    },
    remove: async () => {},
  });
  await expect(downloadApp.open(owner)).rejects.toThrow(
    "Could not download HyperFrames. Check your connection and try again.",
  );

  const loopbackApp = createAppTab({
    id: "hyperframes",
    start: async () => {
      throw appTabStepError("start", new Error("fetch failed http://127.0.0.1:51234/api/projects"));
    },
    remove: async () => {},
  });
  await expect(loopbackApp.open(owner)).rejects.toThrow(
    "Could not start HyperFrames. Check your connection and try again.",
  );

  expect(formatAppTabFailureLog("hyperframes", appTabStepError("node", new Error("bad tar")))).toBe(
    "[app-tab] hyperframes open failed (step: node): bad tar",
  );
});
