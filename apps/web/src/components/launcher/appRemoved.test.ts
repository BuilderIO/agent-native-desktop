import { afterEach, expect, it, vi } from "vite-plus/test";
import type { TelemetryTrackInput } from "@t3tools/contracts/telemetry";

const tracked: Array<[string, Record<string, unknown> | undefined]> = [];
vi.mock("~/shortcuts/dispatcher", () => ({ dispatchMenuAction: vi.fn() }));
vi.mock("~/lib/analytics", async (importOriginal) => {
  const real = await importOriginal<typeof import("~/lib/analytics")>();
  return {
    ...real,
    trackDesktopEvent: (event: string, properties?: Record<string, unknown>) => {
      tracked.push([event, properties]);
    },
  };
});

const removed = () => tracked.filter(([event]) => event === "desktop.app.removed");

afterEach(() => {
  tracked.length = 0;
  vi.unstubAllGlobals();
  vi.resetModules();
});

function setup(remove: () => Promise<void> = async () => {}) {
  const store = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => store.set(k, v),
  });
  vi.stubGlobal("window", new EventTarget());
  vi.stubGlobal("launcherPackages", {
    ensure: vi.fn(),
    remove: vi.fn(remove),
    appOpened: vi.fn(async () => {}),
  });
}

it("reports one removal after the host confirmed it, never for a failed or repeated one", async () => {
  setup();
  const library = await import("./library");
  const app = library.editors.find((a) => a.id === "figcraft")!;
  library.rememberNativeInstall(app.id, "1");
  expect(await library.removeEditor(app)).toBe(true);
  expect(removed()).toEqual([
    [
      "desktop.app.removed",
      { appId: "figcraft", appKind: expect.any(String), outcome: "succeeded" },
    ],
  ]);
  // Already gone: the repeat has nothing to remove and sends nothing.
  await library.removeEditor(app);
  expect(removed()).toHaveLength(1);
});

it("sends nothing when the host refuses the removal or it is cancelled", async () => {
  setup(async () => {
    throw new Error("EBUSY /Users/someone/private");
  });
  const library = await import("./library");
  const app = library.editors.find((a) => a.id === "figcraft")!;
  library.rememberNativeInstall(app.id, "1");
  expect(await library.removeEditor(app)).toBe(false);
  expect(removed()).toEqual([]);
  expect(library.isAppInstalled(app.id)).toBe(true);
  // A verify step that rejects (the user changed mods mid-removal) is a failure too.
  expect(await library.removeEditor(app, async () => false)).toBe(false);
  expect(removed()).toEqual([]);
});

it("reports a workspace app removal once, with the bundled catalog ID only", async () => {
  setup();
  const { encodeAppProfileId } = await import("@agent-native/shell/appProfile");
  const profileId = encodeAppProfileId("privslug", "mail");
  const library = await import("./library");
  expect(library.setWorkspaceInstalled({ profileId }, true)).toBe(true);
  expect(removed()).toEqual([]);
  expect(library.setWorkspaceInstalled({ profileId }, false)).toBe(true);
  expect(library.setWorkspaceInstalled({ profileId }, false)).toBe(true);
  expect(removed()).toHaveLength(1);
  expect(removed()[0]![1]).toEqual({ appKind: "workspace", outcome: "succeeded" });
  expect(JSON.stringify(tracked)).not.toContain("privslug");
});

it("keeps custom and private app IDs out of removal events", async () => {
  const { trackDesktopEvent, setDesktopEventTransportForTest } =
    await vi.importActual<typeof import("~/lib/analytics")>("~/lib/analytics");
  const sent: TelemetryTrackInput[] = [];
  setDesktopEventTransportForTest((_environmentId, input) => sent.push(input));
  const env = "environment-1" as never;
  for (const appId of [
    "figcraft",
    "dispatch",
    "my-private-client-app",
    "local:x",
    "anapp-1-secret",
  ]) {
    trackDesktopEvent("desktop.app.removed", { appId, appKind: "web", outcome: "succeeded" }, env);
  }
  expect(sent.map((input) => input.properties?.appId)).toEqual([
    "figcraft",
    "dispatch",
    undefined,
    undefined,
    undefined,
  ]);
  expect(JSON.stringify(sent)).not.toMatch(/private|secret/);
});

it("removes an app that is built from source and opens in its own tab", async () => {
  setup();
  const library = await import("./library");
  const app = library.editors.find((a) => a.id === "affine")!;
  library.rememberNativeInstall(app.id, "1");
  expect(await library.removeEditor(app)).toBe(true);
  expect(
    (globalThis as unknown as { launcherPackages: { remove: unknown } }).launcherPackages.remove,
  ).toHaveBeenCalledWith("affine");
});
