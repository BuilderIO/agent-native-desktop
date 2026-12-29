import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { AppInstall } from "./installChat";
import { afterEach, expect, it, vi } from "vite-plus/test";

vi.mock("~/shortcuts/dispatcher", () => ({ dispatchMenuAction: vi.fn() }));
vi.mock("~/lib/utils", () => ({ randomUUID: () => "00000000-0000-4000-8000-000000000001" }));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

async function studio(
  build: {
    saved?: boolean;
    setupIssue?: string | undefined;
    setupError?: string;
    stockError?: string;
    installError?: string;
  },
  appId = "opendaw",
) {
  const storage = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
  });
  const source = vi.fn(async ({ action, id }: { action: string; id: string }) => {
    if (id !== appId) throw new Error("Unexpected app");
    if (action === "editorStock" && build.stockError) throw new Error(build.stockError);
    if (action === "editorInstall" && build.installError) throw new Error(build.installError);
    if (action === "editorInstall") return build;
    if (action === "open") return { version: "0.5.2" };
    if (action === "close") return { closed: true };
    throw new Error("Unexpected action " + action);
  });
  vi.stubGlobal("launcherPackages", { source, macToolsSupported: true });
  const library = await import("./library");
  const events: string[] = [];
  const failures: Record<string, unknown>[] = [];
  const { configureDesktopAnalytics } = await import("~/lib/analytics");
  configureDesktopAnalytics({
    getPrimaryEnvironmentId: () => EnvironmentId.make("test"),
    send: (_, { event, properties }) => {
      if (event.startsWith("desktop.app.install")) events.push(event);
      if (event === "desktop.app.install_failed") failures.push({ ...properties });
    },
  });
  return {
    library,
    events,
    failures,
    actions: () => source.mock.calls.map(([request]) => request.action),
  };
}

it("builds the curated openDAW edition before opening its own tab and reuses it", async () => {
  const { library, events, actions } = await studio({ saved: true });
  expect(await library.acquireById("opendaw", "get")).toMatchObject({ status: "opened" });
  expect(actions()).toEqual(["editorInstall", "open"]);
  expect(library.activeEditor()).toBe("opendaw");
  library.closeEditor("opendaw");
  expect(await library.acquireById("opendaw", "open")).toMatchObject({ status: "opened" });
  expect(actions().slice(2)).toEqual(["close", "open"]);
  expect(events).toEqual(["desktop.app.install_started", "desktop.app.installed"]);
});

it.each([
  { setupIssue: "cancelled" },
  { saved: false },
  {
    setupIssue: "failed",
    setupError:
      "openDAW needs Rust nightly through rustup with rust-src and the wasm32-unknown-unknown target.",
  },
])("keeps openDAW closed if setup ends with %j", async (build) => {
  const { library, events, actions } = await studio(build);
  const result = await library.acquireById("opendaw", "get");
  expect(result.status).not.toBe("opened");
  expect(events).toEqual([
    "desktop.app.install_started",
    build.setupIssue === "cancelled"
      ? "desktop.app.install_cancelled"
      : "desktop.app.install_failed",
  ]);
  if (build.setupError) {
    expect(result).toMatchObject({
      status: "failed",
      detail: expect.stringContaining("Rust nightly"),
    });
  }
  expect(actions()).toEqual(["editorInstall"]);
  expect(library.activeEditor()).not.toBe("opendaw");
});

it.each([
  ["Failed to fetch", "network"],
  ["connect ECONNREFUSED 127.0.0.1", "network"],
  ["EACCES: permission denied", "permission"],
  ["Request timed out", "timeout"],
])(
  "reports the real cause %j of a failed release download as %s on every Get",
  async (stockError, errorCategory) => {
    const { library, failures } = await studio({ stockError }, "squoosh");
    const app = library.editors.find((item) => item.id === "squoosh")!;
    await library.acquire(app, "get");
    await library.acquire(app, "get");
    expect(failures).toHaveLength(2);
    for (const failure of failures) expect(failure).toMatchObject({ errorCategory, action: "get" });
  },
);

it.each(["pireel", "actual-budget"])(
  "builds the curated %s edition before opening its own tab and reuses it",
  async (appId) => {
    const { library, actions } = await studio({ saved: true }, appId);
    expect(await library.acquireById(appId, "get")).toMatchObject({ status: "opened" });
    expect(actions()).toEqual(["editorInstall", "open"]);
    expect(library.activeEditor()).toBe(appId);
    library.closeEditor(appId);
    expect(await library.acquireById(appId, "open")).toMatchObject({ status: "opened" });
    expect(actions().slice(2)).toEqual(["close", "open"]);
  },
);

it("keeps Pireel closed if its setup is cancelled", async () => {
  const { library, actions } = await studio({ setupIssue: "cancelled" }, "pireel");
  expect((await library.acquireById("pireel", "get")).status).not.toBe("opened");
  expect(actions()).toEqual(["editorInstall"]);
  expect(library.activeEditor()).not.toBe("pireel");
});

function session(failureCategory?: "timeout") {
  const abort = new AbortController();
  const install = {
    signal: abort.signal,
    failureCategory,
    firstRecovery: undefined,
    cancel: () => abort.abort(),
    finish: vi.fn(),
    current: () => true,
    connect: async () => undefined,
    thread: Promise.resolve(null),
    run: vi.fn<AppInstall["run"]>(async () => false),
  } satisfies AppInstall;
  return { current: install.current, install };
}

it("retains the selection until a scoped tool claims it and verifies a dependency repair", async () => {
  const build = {
    saved: false,
    setupError: "Missing Rust nightly with rust-src",
    setupIssue: "failed" as string | undefined,
  };
  const { library, actions } = await studio(build);
  const app = library.editors.find((item) => item.id === "opendaw")!;
  const request = session();
  const connected = Promise.withResolvers<void>();
  const results: string[] = [];
  request.install.run.mockImplementation(async (resume) => {
    await connected.promise;
    const failed = await resume!(request.current);
    results.push(failed.status);
    build.saved = true;
    build.setupIssue = undefined;
    const repaired = await resume!(request.current);
    results.push(repaired.status);
    return true;
  });
  const job = library.acquire(app, request);
  expect(actions()).toEqual([]);
  connected.resolve();
  await job;
  expect(results).toEqual(["failed", "opened"]);
  expect(request.install.run).toHaveBeenCalledOnce();
  expect(actions()).toEqual(["editorInstall", "editorInstall", "open"]);
  expect(request.install.finish).toHaveBeenCalledWith("installed");
});

it("does not start setup when connection is dismissed or a cancelled turn calls back", async () => {
  const { library, actions } = await studio({ saved: true });
  const request = session();
  request.install.run.mockImplementation(async (resume) => {
    request.install.cancel();
    await resume!(request.current);
    return false;
  });
  await library.acquire(
    library.editors.find((item) => item.id === "opendaw")!,
    request,
  );
  expect(actions()).toEqual([]);
  expect(request.install.finish).toHaveBeenCalledWith("cancelled");
});

it.each([
  ["Rust nightly missing rust-src", "rust"],
  ["pnpm failed resolving missing dependencies", "dependencies"],
  ["ENOSPC: disk is full", "space"],
  ["unexpected detail", "unknown"],
])(
  "keeps the Get failure category for %s without sharing diagnostics",
  async (message, category) => {
    const build = {
      saved: false,
      setupIssue: "failed" as string | undefined,
      setupError: message + " at /private/fixture",
    };
    const { library, failures, events } = await studio(build);
    for (let attempt = 0; attempt < 2; attempt++) {
      expect((await library.acquireById("opendaw", "get")).status).toBe("failed");
    }
    expect(failures.map((f) => f.errorCategory)).toEqual([category, category]);
    expect(JSON.stringify(failures)).not.toContain("/private");
    build.saved = true;
    build.setupIssue = undefined;
    expect((await library.acquireById("opendaw", "get")).status).toBe("opened");
    expect(events).toEqual([
      "desktop.app.install_started",
      "desktop.app.install_failed",
      "desktop.app.install_started",
      "desktop.app.install_failed",
      "desktop.app.install_started",
      "desktop.app.installed",
    ]);
  },
);

it.each([undefined, "timeout"] as const)(
  "keeps the host failure when Store Get ends with %s",
  async (failureCategory) => {
    const { library, failures } = await studio({
      saved: false,
      setupIssue: "failed",
      setupError: "Missing Rust nightly at /private/fixture",
    });
    const request = session(failureCategory);
    request.install.run.mockImplementation(async (resume) => {
      expect((await resume!(request.current)).status).toBe("failed");
      return false;
    });
    await library.acquire(
      library.editors.find((item) => item.id === "opendaw")!,
      request,
    );
    expect(failures.map((f) => f.errorCategory)).toEqual(["rust"]);
    expect(failures[0]?.stage).toBe(failureCategory ? "agent_timeout" : undefined);
    expect(JSON.stringify(failures)).not.toContain("/private");
  },
);

it.each([
  [
    "npm failed. FATAL ERROR: Reached heap limit Allocation failed - JavaScript heap out of memory",
    "memory",
    "heap",
  ],
  [
    "npm failed. Cannot find module 'vite' (MODULE_NOT_FOUND)",
    "dependencies",
    "missing dependencies",
  ],
  ["npm failed. ERROR command exited (134)", "unknown", "did not finish"],
] as const)("reports %s privately as %s in the install thread", async (message, category, hint) => {
  const { library, failures, actions } = await studio({
    installError: message + " at /private/fixture",
  });
  const request = session();
  let result: unknown;
  request.install.run.mockImplementation(async (resume) => {
    result = await resume!(request.current);
    return false;
  });
  await library.acquire(
    library.editors.find((app) => app.id === "opendaw")!,
    request,
  );
  expect(actions()).toEqual(["editorInstall"]);
  expect(result).toMatchObject({ status: "failed", detail: expect.stringContaining(hint) });
  expect(JSON.stringify(result)).not.toContain("/private");
  expect(failures.map((f) => f.errorCategory)).toEqual([category]);
  expect(JSON.stringify(failures)).not.toContain("/private");
});
