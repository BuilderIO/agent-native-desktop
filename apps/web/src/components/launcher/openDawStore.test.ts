import { afterEach, expect, it, vi } from "vite-plus/test";

vi.mock("~/shortcuts/dispatcher", () => ({ dispatchMenuAction: vi.fn() }));
vi.mock("~/lib/utils", () => ({ randomUUID: () => "00000000-0000-4000-8000-000000000001" }));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

async function studio(
  build: { saved?: boolean; setupIssue?: string; setupError?: string },
  appId = "opendaw",
) {
  const storage = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
  });
  const source = vi.fn(async ({ action, id }: { action: string; id: string }) => {
    if (id !== appId) throw new Error("Unexpected app");
    if (action === "editorInstall") return build;
    if (action === "open") return { version: "0.5.2" };
    if (action === "close") return {};
    throw new Error("Unexpected action " + action);
  });
  vi.stubGlobal("launcherPackages", { source, macToolsSupported: true });
  const library = await import("./library");
  return { library, actions: () => source.mock.calls.map(([request]) => request.action) };
}

it("builds the curated openDAW edition before opening its own tab and reuses it", async () => {
  const { library, actions } = await studio({ saved: true });
  expect(await library.acquireById("opendaw", "get")).toMatchObject({ status: "opened" });
  expect(actions()).toEqual(["editorInstall", "open"]);
  expect(library.activeEditor()).toBe("opendaw");
  library.closeEditor("opendaw");
  expect(await library.acquireById("opendaw", "open")).toMatchObject({ status: "opened" });
  expect(actions().slice(2)).toEqual(["close", "open"]);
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
  const { library, actions } = await studio(build);
  const result = await library.acquireById("opendaw", "get");
  expect(result.status).not.toBe("opened");
  if (build.setupError) {
    expect(result).toMatchObject({
      status: "failed",
      detail: expect.stringContaining("Rust nightly"),
    });
  }
  expect(actions()).toEqual(["editorInstall"]);
  expect(library.activeEditor()).not.toBe("opendaw");
});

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

it("starts one Store install chat before a long build and never recurses on tool failure", async () => {
  const { library, actions } = await studio({
    setupIssue: "failed",
    setupError:
      "openDAW needs Rust nightly through rustup with rust-src and the wasm32-unknown-unknown target.",
  });
  const app = library.editors.find((item) => item.id === "opendaw")!;
  const startInstallChat = vi.fn(async () => true);
  await library.acquire(app, { startInstallChat, current: () => true });
  expect(startInstallChat).toHaveBeenCalledOnce();
  expect(actions()).toEqual([]);
  expect(await library.acquireById(app.id, "get")).toMatchObject({ status: "failed" });
  expect(startInstallChat).toHaveBeenCalledOnce();
  expect(actions()).toEqual(["editorInstall"]);
});

it.each([{ saved: true }, { setupIssue: "cancelled" }])(
  "respects Explore without AI with %j",
  async (build) => {
    const { library } = await studio(build);
    const { setExploringWithoutAI } = await import("../../lib/appLauncher");
    setExploringWithoutAI(true);
    const startInstallChat = vi.fn(async () => true);
    await library.acquire(
      library.editors.find((item) => item.id === "opendaw")!,
      { startInstallChat, current: () => true },
    );
    expect(startInstallChat).not.toHaveBeenCalled();
  },
);
