import * as NodeEvents from "node:events";
import { afterEach, expect, it, vi } from "vite-plus/test";
import {
  confirmUnsavedEditorsQuit,
  confirmDiscardUnsavedEditors,
  isConfirmingUnsavedEditors,
  QUIT_SETTLE_AFTER_INPUT_MS,
  watchUnsavedEditors,
  setUnsavedEditorsDeps,
} from "../window/UnsavedEditors.ts";
import { actualBudgetSaveNote } from "./ActualBudgetSource.ts";
import { appTabStepError, createAppTab, formatAppTabFailureLog } from "./AppTab.ts";
import { createLocalTab } from "./LocalTab.ts";

afterEach(() => {
  setUnsavedEditorsDeps(undefined);
});

const windows = await vi.hoisted(async () => {
  const { EventEmitter } = await import("node:events");
  class Window extends EventEmitter {
    static fromWebContents = (_owner: Electron.WebContents) =>
      Object.assign(new EventEmitter(), {
        getContentBounds: () => ({ x: 30, y: 80, width: 1200, height: 800 }),
      });
    readonly options: Electron.BrowserWindowConstructorOptions;
    constructor(options: Electron.BrowserWindowConstructorOptions) {
      super();
      this.options = options;
      opened.push(this);
    }
    destroyed = false;
    isDestroyed = () => this.destroyed;
    isFullScreen = vi.fn(() => false);
    isMinimized = () => false;
    focus = vi.fn();
    show = vi.fn();
    close = () => {
      const preventDefault = vi.fn();
      this.emit("close", { preventDefault });
      if (!preventDefault.mock.calls.length) this.destroy();
    };
    destroy = () => {
      this.destroyed = true;
      this.emit("closed");
    };
  }
  const opened: Window[] = [];
  return { Window, opened };
});

const page = new EventTarget();
const send = vi.hoisted(() => vi.fn<(channel: string) => void>());
vi.mock("electron", () => ({ BrowserWindow: windows.Window, ipcRenderer: { send } }));
vi.mock("./ElectronWindow.ts", () => ({
  isBackgroundProof: () => false,
  registerAuxiliaryWindow: vi.fn(),
}));
vi.mock("./LocalTab.ts", () => ({
  webPreferences: { sandbox: true },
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
    ipc: new NodeEvents.EventEmitter(),
    loadURL: vi.fn<Electron.WebContents["loadURL"]>(async () => {}),
    getURL: () => origin + "/",
    executeJavaScriptInIsolatedWorld: vi.fn(async () => true),
    isDestroyed: () => false,
    close: vi.fn(),
    focus: vi.fn(),
    insertCSS: vi.fn(async (_css: string) => "workbench"),
    removeInsertedCSS: vi.fn(async (_key: string) => {}),
    setIgnoreMenuShortcuts: vi.fn(),
  });
  const tab = {
    view: { webContents: contents, setBounds: vi.fn() },
    focused: () => true,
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

it("hides a withdrawn session across windows without closing it or hiding its replacement", async () => {
  const { app, owner, ready, tab, server } = fixture();
  ready.resolve();
  await app.open(owner);
  const token = app.sessionToken()!;
  const rect = { x: 0, y: 0, width: 600, height: 400 };
  app.bounds(owner, rect);
  app.hideSession(Symbol("previous session"));
  expect(tab.detach).not.toHaveBeenCalled();
  app.hideSession(token);
  expect(tab.detach).toHaveBeenCalledOnce();
  expect(server.stop).not.toHaveBeenCalled();
  await app.close();
});
it("opens a server without a guest as before", async () => {
  const { app, owner, ready } = fixture();
  ready.resolve();
  await app.open(owner);
  expect(createLocalTab).toHaveBeenCalledExactlyOnceWith(origin);
  await app.close();
});

it("ignores late placement while closing and reopens after a failed server stop", async () => {
  const { app, owner, ready, server, start } = fixture();
  ready.resolve();
  await app.open(owner);
  using log = vi.spyOn(console, "error").mockImplementation(() => {});
  server.stop.mockRejectedValueOnce(new Error("stop failed"));
  const closing = app.close();
  const rect = { x: 0, y: 0, width: 400, height: 300 };
  app.bounds(owner, rect);
  expect(await closing).toBe(true);
  expect(log).toHaveBeenCalledOnce();
  expect(() => app.bounds(owner, rect)).toThrow("App is closed.");
  await app.open(owner);
  expect(start).toHaveBeenCalledTimes(2);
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

it("builds failure logs strictly from fixed-form allowlisted fields with zero free text", async () => {
  const { owner } = fixture();
  const hostile = [
    "Q4-salaries-2026.csv",
    "Confidential board memo about acquisition",
    "/Users/Jane Doe/Documents/budget.csv",
    "/Users/Jane Doe/a;b;c/notes.txt",
    '\\"tok_escaped_999\\"',
    "https://private.internal.corp/v1/secret-path-token-777/pkg.tgz?token=secret123",
    "Bearer eyJsecret",
  ].join(" ");
  const rootCause = Object.assign(new Error(`open failed: ${hostile}`), {
    code: "EACCES",
    statusCode: 403,
    stdout: "private document content that must never be logged",
  });
  const stderr = [
    hostile,
    'sandbox-exec: deny(1) file-read-data /Users/Jane Doe/a;b;c/Q4-salaries-2026.csv \\"tok_escaped_999\\"',
    "cookie=topsecret123 " + "x".repeat(400),
  ].join("\n");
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
  expect(err.message).toBe("Could not start HyperFrames. Try again.");
  expect(err.cause).toBe(tagged);
  expect(errorLog).toHaveBeenCalledOnce();
  const logged = String(errorLog.mock.calls[0]?.[0] ?? "");
  const expectedBytes = Buffer.byteLength(stderr, "utf8");
  expect(logged).toBe(
    `[app-tab] hyperframes open failed (step: start): error=Error, code=EACCES, http=403, host=other, sandbox=file-read-data, stderrBytes=${expectedBytes}`,
  );
  for (const forbidden of [
    "Q4-salaries-2026.csv",
    "Confidential",
    "Jane Doe",
    "a;b;c",
    "tok_escaped_999",
    "private.internal.corp",
    "secret-path-token-777",
    "secret123",
    "eyJsecret",
    "topsecret123",
    "private document content",
  ]) {
    expect(logged).not.toContain(forbidden);
  }

  const unknownFields = formatAppTabFailureLog(
    "hyperframes",
    appTabStepError(
      "node",
      Object.assign(new Error(hostile), {
        name: "CustomSecretError",
        code: "E_NOT_IN_LIST",
        signal: "SIGKILL",
      }),
      hostile,
    ),
  );
  expect(unknownFields).toBe(
    `[app-tab] hyperframes open failed (step: node): error=other, code=other, signal=SIGKILL, host=other, stderrBytes=${Buffer.byteLength(hostile, "utf8")}`,
  );
});

it("reads execFile stderr on npm failures using only structured fields and classifies registry errors as downloads", async () => {
  const { owner } = fixture();
  const stderr = [
    "npm ERR! code E403",
    "npm ERR! 403 Forbidden - GET https://registry.npmjs.org/v1/tok_npm_path_777/hyperframes.tgz",
    'npm ERR! detail "tok_quoted_npm_888" Q4-salaries-2026.csv',
  ].join("\n");
  const npmErr = Object.assign(new Error("Command failed: npm ci"), {
    code: 1,
    stderr,
  });
  const app = createAppTab({
    id: "hyperframes",
    start: async () => {
      throw appTabStepError("npm", npmErr);
    },
    remove: async () => {},
  });
  using errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
  await expect(app.open(owner)).rejects.toThrow(
    "Could not download HyperFrames. Check your connection and try again.",
  );
  expect(errorLog).toHaveBeenCalledOnce();
  const logged = String(errorLog.mock.calls[0]?.[0] ?? "");
  expect(logged).toBe(
    `[app-tab] hyperframes open failed (step: npm): error=Error, code=E403, exit=1, http=403, host=registry.npmjs.org, stderrBytes=${Buffer.byteLength(stderr, "utf8")}`,
  );
  expect(logged).not.toContain("tok_npm_path_777");
  expect(logged).not.toContain("tok_quoted_npm_888");
  expect(logged).not.toContain("Q4-salaries-2026.csv");
});

it("reports plain free-space and failed-download messages and keeps local start failures free of connection copy", async () => {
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

  // Outer "fetch failed" with loopback address only in inner cause must NOT say "Check your connection".
  const innerLoopback = Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:53782"), {
    code: "ECONNREFUSED",
    address: "127.0.0.1",
    port: 53782,
  });
  const namedLocalApp = createAppTab({
    id: "code-server",
    name: "VS Code (OSS)",
    start: async () => {
      throw new TypeError("fetch failed", { cause: innerLoopback });
    },
    remove: async () => {},
  });
  await expect(namedLocalApp.open(owner)).rejects.toThrow(
    "Could not start VS Code (OSS). Try again.",
  );

  const loopbackStartApp = createAppTab({
    id: "hyperframes",
    start: async () => {
      throw appTabStepError("start", new TypeError("fetch failed", { cause: innerLoopback }));
    },
    remove: async () => {},
  });
  await expect(loopbackStartApp.open(owner)).rejects.toThrow(
    "Could not start HyperFrames. Try again.",
  );

  // Unknown app IDs passed directly to the formatter log as "own-app".
  expect(formatAppTabFailureLog("My Private App", new Error("boom"))).toBe(
    "[app-tab] own-app open failed: error=Error",
  );
});

it.each([
  {
    label: "fetch failed with UND_ERR_CONNECT_TIMEOUT",
    error: () =>
      appTabStepError(
        "node",
        new TypeError("fetch failed", {
          cause: Object.assign(new Error("connect timeout"), { code: "UND_ERR_CONNECT_TIMEOUT" }),
        }),
      ),
    expected: "Could not download HyperFrames. Check your connection and try again.",
  },
  {
    label: "fetch failed with UND_ERR_SOCKET",
    error: () =>
      appTabStepError(
        "node",
        new TypeError("fetch failed", {
          cause: Object.assign(new Error("other side closed"), { code: "UND_ERR_SOCKET" }),
        }),
      ),
    expected: "Could not download HyperFrames. Check your connection and try again.",
  },
  {
    label: "CERT_HAS_EXPIRED",
    error: () =>
      appTabStepError(
        "export tools",
        Object.assign(new Error("cert"), { code: "CERT_HAS_EXPIRED" }),
      ),
    expected: "Could not download HyperFrames. Check your connection and try again.",
  },
  {
    label: "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
    error: () =>
      appTabStepError(
        "export tools",
        Object.assign(new Error("leaf"), { code: "UNABLE_TO_VERIFY_LEAF_SIGNATURE" }),
      ),
    expected: "Could not download HyperFrames. Check your connection and try again.",
  },
  {
    label: "unknown code does not block exact host download message",
    error: () =>
      appTabStepError(
        "export tools",
        Object.assign(new Error("Could not download FFmpeg."), { code: "CUSTOM_TRANSIENT" }),
      ),
    expected: "Could not download HyperFrames. Check your connection and try again.",
  },
  {
    label: "EACCES blocks download message fallback",
    error: () =>
      appTabStepError(
        "export tools",
        Object.assign(new Error("Could not download FFmpeg."), { code: "EACCES" }),
      ),
    expected: "Could not start HyperFrames. Try again.",
  },
  {
    label: "Downloads file path stays general",
    error: () =>
      appTabStepError(
        "render server",
        new Error("Could not read /Users/Jane Doe/Downloads/Q4-salaries.csv"),
      ),
    expected: "Could not start HyperFrames. Try again.",
  },
  {
    label: "wrong-size and checksum mismatch stay general",
    error: () => appTabStepError("export tools", new Error("The tool checksum did not match.")),
    expected: "Could not start HyperFrames. Try again.",
  },
])("classifies AppTab failure: $label", async ({ error, expected }) => {
  const { owner } = fixture();
  using _errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
  const app = createAppTab({
    id: "hyperframes",
    start: async () => {
      throw error();
    },
    remove: async () => {},
  });
  await expect(app.open(owner)).rejects.toThrow(expected);
});

it("gives a second concurrent opener the clean error message and logs once", async () => {
  const { owner } = fixture();
  const pending = Promise.withResolvers<never>();
  const app = createAppTab({
    id: "hyperframes",
    start: () => pending.promise,
    remove: async () => {},
  });
  using errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
  const first = app.open(owner);
  const second = app.open(owner);
  pending.reject(
    appTabStepError(
      "start",
      new Error("raw internal error /Users/alice/secret-quarterly-plan.docx"),
    ),
  );
  const [r1, r2] = await Promise.allSettled([first, second]);
  expect(r1.status).toBe("rejected");
  expect(r2.status).toBe("rejected");
  expect((r1 as PromiseRejectedResult).reason.message).toBe(
    "Could not start HyperFrames. Try again.",
  );
  expect((r2 as PromiseRejectedResult).reason.message).toBe(
    "Could not start HyperFrames. Try again.",
  );
  expect(errorLog).toHaveBeenCalledOnce();
});

it("does not log cancelled starts as failures while still logging timeouts", async () => {
  const { owner, contents, ready } = fixture();
  const started = Promise.withResolvers<AbortSignal>();
  const cancelledApp = createAppTab({
    id: "hyperframes",
    start: (signal) => {
      started.resolve(signal);
      return new Promise((_, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      });
    },
    remove: async () => {},
  });
  using errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
  const opening = cancelledApp.open(owner);
  await started.promise;
  await cancelledApp.close();
  await expect(opening).rejects.toThrow("Could not start HyperFrames. Try again.");
  expect(errorLog).not.toHaveBeenCalled();

  const { app: abortedNavApp, owner: navOwner, contents: navContents, ready: navReady } = fixture();
  navContents.loadURL.mockRejectedValueOnce(
    Object.assign(new Error("aborted"), { code: "ERR_ABORTED" }),
  );
  navReady.resolve();
  await expect(abortedNavApp.open(navOwner)).rejects.toThrow(
    "Could not start OpenCode. Try again.",
  );
  expect(errorLog).not.toHaveBeenCalled();

  const timedOutApp = createAppTab({
    id: "hyperframes",
    start: async () => {
      throw appTabStepError("start", new DOMException("The operation timed out.", "TimeoutError"));
    },
    remove: async () => {},
  });
  await expect(timedOutApp.open(owner)).rejects.toThrow("Could not start HyperFrames. Try again.");
  expect(errorLog).toHaveBeenCalledOnce();
  expect(String(errorLog.mock.calls[0]?.[0] ?? "")).toBe(
    "[app-tab] hyperframes open failed (step: start): error=TimeoutError",
  );
  void contents;
  void ready;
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

  // Side-effect-excluded app (Actual Budget): never probes beforeunload; its own check saves an
  // open note instead.
  const actualContents = makeContents(false);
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
  expect(actual.unsavedTarget()).toMatchObject({ title: "Actual Budget" });
  expect(await actual.close({ confirm: true })).toBe(true);
  expect(actualContents.executeJavaScript).toHaveBeenCalledWith(actualBudgetSaveNote);
  expect(actualContents.executeJavaScript).not.toHaveBeenCalledWith(
    expect.stringContaining("BeforeUnloadEvent"),
  );
  expect(showMessageBox).toHaveBeenCalledTimes(2);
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

it("moves one editor between the pane and the Mac window without restarting it", async () => {
  const { start, owner, contents, tab, ready, server } = fixture();
  const app = createAppTab({
    id: "code-server",
    name: "VS Code (OSS)",
    start,
    remove: async () => {},
  });
  const rect = { x: 10, y: 60, width: 750, height: 500 };
  ready.resolve();
  await app.open(owner);
  app.bounds(owner, rect);
  expect(tab.place).toHaveBeenLastCalledWith(expect.anything(), rect);
  expect(() => app.setSeparate(fixture().owner, true)).toThrow();
  const before = windows.opened.length;
  app.setSeparate(owner, true);
  const popup = windows.opened.at(-1)!;
  expect(popup.options).toMatchObject({
    titleBarStyle: "hiddenInset",
    trafficLightPosition: { x: 12, y: 10 },
    webPreferences: { sandbox: true },
  });
  expect(tab.place).toHaveBeenLastCalledWith(popup, null);
  expect(owner.send).toHaveBeenLastCalledWith("desktop:launcher-t3-window", true, "code-server");
  app.bounds(owner, null);
  app.setSeparate(owner, true);
  await app.open(owner);
  expect(windows.opened.length).toBe(before + 1);
  expect(contents.insertCSS.mock.calls.at(-1)?.[0]).toContain("padding-left: 84px");
  popup.isFullScreen.mockReturnValue(true);
  popup.emit("enter-full-screen");
  expect(contents.insertCSS.mock.calls.at(-1)?.[0]).toContain("padding-left: 0px");
  popup.isFullScreen.mockReturnValue(false);
  popup.emit("leave-full-screen");
  contents.emit("dom-ready");
  expect(contents.insertCSS.mock.calls.at(-1)?.[0]).toContain("padding-left: 84px");
  for (const code of ["KeyW", "KeyP", "KeyS", "KeyQ", "KeyZ", "KeyV"]) {
    contents.emit(
      "before-input-event",
      {},
      { type: "keyDown", key: code.slice(3).toLowerCase(), code, meta: true },
    );
    expect(contents.setIgnoreMenuShortcuts).toHaveBeenLastCalledWith(
      ["KeyW", "KeyP", "KeyS"].includes(code),
    );
  }
  await Promise.resolve();
  app.setSeparate(owner, false);
  expect(contents.listenerCount("before-input-event")).toBe(0);
  expect(contents.listenerCount("dom-ready")).toBe(0);
  expect(contents.removeInsertedCSS).toHaveBeenCalledWith("workbench");
  expect(owner.send).toHaveBeenLastCalledWith("desktop:launcher-t3-window", false, "code-server");
  app.bounds(owner, rect, true);
  expect(tab.place).toHaveBeenLastCalledWith(expect.anything(), rect);
  expect(start).toHaveBeenCalledTimes(1);
  expect(contents.loadURL).toHaveBeenCalledTimes(1);
  expect(server.stop).not.toHaveBeenCalled();
  await app.close();
  expect(server.stop).toHaveBeenCalledTimes(1);
});

it("restores a preferred editor window only at the first visible placement", async () => {
  const { start, owner, tab, ready, contents } = fixture();
  const app = createAppTab({ id: "code-server", name: "Editor", start, remove: async () => {} });
  const rect = { x: 0, y: 0, width: 600, height: 400 };
  ready.resolve();
  const before = windows.opened.length;
  await app.open(owner);
  app.bounds(owner, null);
  expect(windows.opened.length).toBe(before);
  app.bounds(owner, rect, true);
  expect(windows.opened.length).toBe(before + 1);
  app.setSeparate(owner, false);
  app.bounds(owner, rect, true);
  expect(tab.place).toHaveBeenLastCalledWith(expect.anything(), rect);
  expect(windows.opened.length).toBe(before + 1);
  app.setSeparate(owner, true);
  await app.close();
  expect(contents.listenerCount("before-input-event")).toBe(0);
  expect(contents.close).toHaveBeenCalledTimes(1);
});

it("asks once on quit, cancels a repeated close, then closes only the editor and reopens", async () => {
  const { owner, start, ready, contents, server } = fixture();
  const host = Object.assign(new NodeEvents.EventEmitter(), {
    getContentBounds: () => ({ x: 0, y: 0, width: 900, height: 600 }),
    isDestroyed: () => false,
    close: vi.fn(),
    webContents: {
      executeJavaScript: async () => ({ synced: true, frames: [], unsavedChatImages: true }),
    },
  });
  using _lookup = vi.spyOn(windows.Window, "fromWebContents").mockReturnValue(host);
  const stop = watchUnsavedEditors(host as unknown as Electron.BrowserWindow);
  const probe = vi.fn(async (script: string) => script.includes(".tab.dirty"));
  Object.assign(contents, { executeJavaScript: probe });
  const box = vi.fn(async () => ({ response: 0, checkboxChecked: false }));
  setUnsavedEditorsDeps({ showMessageBox: box });
  const app = createAppTab({
    id: "code-server",
    name: "VS Code (OSS)",
    start,
    remove: async () => {},
  });
  const rect = { x: 0, y: 0, width: 600, height: 400 };
  try {
    ready.resolve();
    await app.open(owner);
    app.bounds(owner, rect, true);
    const popup = windows.opened.at(-1)!;
    expect(await confirmUnsavedEditorsQuit()).toBe(false);
    expect(box).toHaveBeenCalledOnce();
    expect(box).toHaveBeenCalledWith(
      host,
      expect.objectContaining({ detail: expect.stringContaining("VS Code (OSS)") }),
    );
    popup.close();
    popup.close();
    await vi.waitFor(() => expect(box).toHaveBeenCalledTimes(2));
    expect(popup.isDestroyed()).toBe(false);
    expect(contents.close).not.toHaveBeenCalled();
    box.mockResolvedValueOnce({ response: 1, checkboxChecked: false });
    popup.close();
    await server.exited;
    expect(popup.isDestroyed()).toBe(true);
    expect(contents.close).toHaveBeenCalledOnce();
    expect(host.close).not.toHaveBeenCalled();
    expect(probe.mock.calls.some(([script]) => script.includes("BeforeUnloadEvent"))).toBe(false);
    contents.emit("destroyed");
    const next = fixture();
    start.mockResolvedValueOnce(next.server);
    next.ready.resolve();
    await app.open(owner);
    app.bounds(owner, rect, true);
    expect(windows.opened.at(-1)).not.toBe(popup);
    expect(start).toHaveBeenCalledTimes(2);
  } finally {
    stop();
    await app.close();
  }
});

it.each([
  ["window", "textupdate"],
  ["window", "beforeinput"],
  ["window", "input"],
  ["sidebar", "pointerdown"],
  ["quit", "compositionend"],
  ["quit", "keydown"],
  ["window", ""],
] as const)("respects the Auto Save deadline on %s after page event %s", async (route, event) => {
  const { owner, start, ready, contents } = fixture({ storage: "/editor", headers: {} });
  const host = Object.assign(windows.Window.fromWebContents(owner), {
    isDestroyed: () => false,
    webContents: {
      executeJavaScript: async () => ({ synced: true, frames: [], unsavedChatImages: false }),
    },
  });
  using _lookup = vi.spyOn(windows.Window, "fromWebContents").mockReturnValue(host);
  const app = createAppTab({ id: "code-server", name: "Editor", start, remove: async () => {} });
  Object.assign(contents, { executeJavaScript: async () => false });
  ready.resolve();
  await app.open(owner);
  expect(createLocalTab).toHaveBeenCalledWith(
    origin,
    expect.stringMatching(/code-server-preload\.cjs$/),
    expect.anything(),
  );
  app.setSeparate(owner, true);
  const popup = windows.opened.at(-1)!;
  vi.stubGlobal("window", page);
  vi.stubGlobal("process", Object.create(process, { isMainFrame: { value: true } }));
  try {
    await import("../code-server-preload.ts");
  } finally {
    vi.unstubAllGlobals();
  }
  send.mockImplementation((channel) => contents.ipc.emit(channel));
  vi.useFakeTimers();
  try {
    const notifySaving = vi.fn();
    setUnsavedEditorsDeps({ notifySaving });
    if (event === "textupdate") {
      const editContext = new EventTarget();
      Object.assign(page, { editContext });
      page.dispatchEvent(new Event("focusin"));
      editContext.dispatchEvent(new Event(event));
    } else if (event) page.dispatchEvent(new Event(event));
    const elapsed = 140;
    await vi.advanceTimersByTimeAsync(elapsed);
    const closing =
      route === "window"
        ? popup.close()
        : route === "sidebar"
          ? app.close({ flush: true })
          : confirmDiscardUnsavedEditors([host as unknown as Electron.BrowserWindow], "quit");
    if (event) {
      await vi.advanceTimersByTimeAsync(QUIT_SETTLE_AFTER_INPUT_MS - elapsed - 1);
      expect(contents.close).not.toHaveBeenCalled();
      expect(popup.isDestroyed()).toBe(false);
      expect(notifySaving).toHaveBeenCalledWith(host, { state: "saving" });
      expect(notifySaving).not.toHaveBeenCalledWith(host, { state: "up" });
    }
    await vi.advanceTimersByTimeAsync(event ? 1 : 0);
    const result = await closing;
    if (event) expect(notifySaving).toHaveBeenLastCalledWith(host, { state: "up" });
    else expect(notifySaving).not.toHaveBeenCalled();
    if (route === "quit") expect(result).toBe(true);
    else {
      expect(contents.close).toHaveBeenCalledOnce();
      expect(popup.isDestroyed()).toBe(true);
    }
  } finally {
    send.mockReset();
    vi.useRealTimers();
    await app.close();
    contents.emit("destroyed");
  }
});

it("routes editor and menu shortcuts by character on AZERTY and Dvorak", async () => {
  const { owner, start, ready, contents } = fixture();
  const app = createAppTab({ id: "code-server", name: "Editor", start, remove: async () => {} });
  ready.resolve();
  await app.open(owner);
  app.setSeparate(owner, true);
  try {
    for (const [key, code, ignore] of [
      ["w", "KeyZ", true],
      ["z", "KeyW", false],
      ["c", "KeyI", false],
      ["x", "KeyB", false],
      ["v", "Period", false],
      ["Q", "KeyX", false],
      ["j", "KeyC", true],
    ] as const) {
      contents.emit("before-input-event", {}, { type: "keyDown", key, code, meta: true });
      expect.soft(contents.setIgnoreMenuShortcuts, key).toHaveBeenLastCalledWith(ignore);
    }
  } finally {
    await app.close();
    contents.emit("destroyed");
  }
});

it.each(["dock", "sidebar", "crash"])(
  "cancels an unanswered close sheet on %s and releases quit and restart",
  async (route) => {
    const { owner, start, ready, contents } = fixture();
    const app = createAppTab({ id: "code-server", name: "Editor", start, remove: async () => {} });
    Object.assign(contents, {
      executeJavaScript: async (script: string) => script.includes(".tab.dirty"),
    });
    const host = Object.assign(windows.Window.fromWebContents(owner), {
      isDestroyed: () => false,
      webContents: {
        executeJavaScript: async () => ({ synced: true, frames: [], unsavedChatImages: true }),
      },
    });
    using _lookup = vi.spyOn(windows.Window, "fromWebContents").mockReturnValue(host);
    const chat = host as unknown as Electron.BrowserWindow;
    const answer = Promise.withResolvers<{ response: number; checkboxChecked: boolean }>();
    const showMessageBox = vi
      .fn(async () => ({ response: 0, checkboxChecked: false }))
      .mockReturnValueOnce(answer.promise);
    setUnsavedEditorsDeps({ showMessageBox });
    ready.resolve();
    await app.open(owner);
    app.setSeparate(owner, true);
    const popup = windows.opened.at(-1)!;
    vi.useFakeTimers();
    try {
      popup.close();
      await vi.advanceTimersByTimeAsync(0);
      expect(showMessageBox).toHaveBeenCalledOnce();
      const pendingQuit = confirmDiscardUnsavedEditors([chat], "quit");
      if (route === "dock") app.setSeparate(owner, false);
      else if (route === "sidebar") await app.close({ flush: true });
      else contents.emit("render-process-gone");
      await vi.advanceTimersByTimeAsync(0);
      expect(popup.isDestroyed()).toBe(true);
      expect(isConfirmingUnsavedEditors()).toBe(false);
      expect(await pendingQuit).toBe(false);
      expect(showMessageBox).toHaveBeenCalledOnce();
      answer.resolve({ response: 1, checkboxChecked: false });
      for (const action of ["quit", "restart"] as const) {
        expect(await confirmDiscardUnsavedEditors([chat], action)).toBe(false);
      }
      expect(showMessageBox).toHaveBeenCalledTimes(3);
      if (route === "dock") expect(contents.close).not.toHaveBeenCalled();
    } finally {
      answer.resolve({ response: 0, checkboxChecked: false });
      await vi.advanceTimersByTimeAsync(0);
      vi.useRealTimers();
      await app.close();
      contents.emit("destroyed");
    }
  },
);
