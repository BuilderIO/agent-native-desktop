import { EnvironmentId } from "@t3tools/contracts";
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
    if (action === "editorInstall") return build;
    if (action === "open") return { version: "0.5.2" };
    if (action === "close") return {};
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

it("builds the curated Pireel edition before opening its own tab and reuses it", async () => {
  const { library, actions } = await studio({ saved: true }, "pireel");
  expect(await library.acquireById("pireel", "get")).toMatchObject({ status: "opened" });
  expect(actions()).toEqual(["editorInstall", "open"]);
  expect(library.activeEditor()).toBe("pireel");
  library.closeEditor("pireel");
  expect(await library.acquireById("pireel", "open")).toMatchObject({ status: "opened" });
  expect(actions().slice(2)).toEqual(["close", "open"]);
});

it("keeps Pireel closed if its setup is cancelled", async () => {
  const { library, actions } = await studio({ setupIssue: "cancelled" }, "pireel");
  expect((await library.acquireById("pireel", "get")).status).not.toBe("opened");
  expect(actions()).toEqual(["editorInstall"]);
  expect(library.activeEditor()).not.toBe("pireel");
});

function session() {
  const abort = new AbortController();
  const install = {
    signal: abort.signal,
    failureCategory: undefined,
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
