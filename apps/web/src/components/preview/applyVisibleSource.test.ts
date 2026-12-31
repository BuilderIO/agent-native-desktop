import * as Hex from "effect/encoding/Hex";
import {
  EnvironmentId,
  MessageId,
  ProjectId,
  RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { applyVisibleSource } from "./applyVisibleSource";

const host = vi.hoisted(() => ({
  app: "figcraft",
  digest: "",
  message: "message",
  stopping: false,
  generation: 0,
  workspace: "/figcraft",
  target: { appId: "figcraft" },
  tab: { url: "app" },
  source: vi.fn(),
  painted: vi.fn(),
  framePainted: vi.fn(),
  capture: vi.fn(),
  note: vi.fn(),
  settle: vi.fn(),
  baseline: vi.fn(),
}));
vi.mock("@agent-native/shell", () => ({ currentAppCaptureTarget: () => host.target }));
vi.mock("~/state/entities", () => ({
  readThreadShell: () => ({
    projectId: "project",
    source: { latestRunStopRequested: host.stopping },
    runtime: { activeRunId: "run" },
    interactionMode: "default",
    runtimeMode: "auto",
  }),
}));
vi.mock("~/launcherThreadTabs", () => ({ useLauncherThreads: { getState: () => new Map() } }));
vi.mock("../launcher/library", () => ({
  liveTab: () => host.tab,
  framePainted: host.framePainted,
  tabGeneration: () => host.generation,
  visibleChatEditor: () => host.app,
  visibleSourceWorkspace: () => host.workspace,
  waitForModLoaded: host.painted,
  noteModChanges: host.note,
}));
vi.mock("../launcher/sourceTurn", () => ({
  sourceBaseline: host.baseline,
  latestSourceTurn: () => ({ messageId: host.message, digest: host.digest }),
  settledSourceTurns: host.settle,
  readSourceDigest: async () => ({
    digest: Hex.encode(
      new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode("patch"))),
    ),
  }),
  noteSourceOutcome: vi.fn(),
}));
vi.mock("../launcher/sourceClient", () => ({ source: host.source }));
vi.mock("../launcher/appCapture", () => ({ captureAppTarget: host.capture }));
vi.mock("~/lib/starPromptFriction", () => ({}));
vi.mock("../ui/toast", () => ({}));

const apply = () =>
  applyVisibleSource(
    { environmentId: EnvironmentId.make("local"), threadId: ThreadId.make("chat") },
    {
      operation: "applySource",
      projectId: ProjectId.make("project"),
      runId: RunId.make("run"),
      appId: "figcraft",
      messageId: MessageId.make("message"),
    },
    () => true,
  );
const captured = {
  ok: true,
  screen: { dataUrl: "data:image/png;base64,image", width: 1, height: 1 },
};
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("window", new EventTarget());
  vi.stubGlobal("document", { visibilityState: "visible" });
  Object.assign(host, {
    app: "figcraft",
    digest: "",
    message: "message",
    stopping: false,
    generation: 0,
    workspace: "/figcraft",
    target: { appId: "figcraft" },
    tab: { url: "app" },
  });
  host.baseline.mockReturnValue({ document: new WeakRef(host.target) });
  host.source.mockImplementation(async ({ action }) =>
    action === "editorReview" ? { patch: "patch" } : { applied: true },
  );
  host.painted.mockImplementation(async () => {
    host.target = { appId: host.app };
    return true;
  });
  host.framePainted.mockReturnValue(true);
  host.capture.mockResolvedValue(captured);
});
afterEach(() => vi.unstubAllGlobals());

it("requires the exact interrupted patch from this chat and rechecks it at save", async () => {
  host.digest = "changed";
  host.baseline.mockReturnValue({ digest: host.digest, thread: "chat" });
  expect(await apply()).toEqual({ applied: false, reason: "baseline" });
  host.baseline.mockReturnValue({ digest: host.digest, thread: "chat", interruptedSave: true });
  expect(await apply()).toEqual({ applied: false, reason: "baseline" });
  expect(host.source).not.toHaveBeenCalled();
  host.digest = Hex.encode(
    new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode("patch"))),
  );
  host.baseline.mockReturnValue({ digest: host.digest, thread: "chat", interruptedSave: true });
  expect(await apply()).toMatchObject({ applied: true });
  expect(host.source).toHaveBeenCalledWith(
    expect.objectContaining({
      action: "editorApplyDraft",
      chatSave: { thread: expect.any(String), resume: true },
    }),
  );
});

it("rejects a replacement document even when it opened before the request reached the renderer", async () => {
  host.target = { appId: host.app };
  expect(await apply()).toEqual({ applied: false, reason: "stale" });
  expect(host.source).not.toHaveBeenCalled();
});

it.each(["tab", "message", "checkout", "document", "stop"])(
  "rejects the delayed build after a change to %s",
  async (change) => {
    const gate = Promise.withResolvers<void>();
    host.settle.mockReturnValueOnce(gate.promise);
    const pending = apply();
    if (change === "stop") host.stopping = true;
    if (change === "tab") host.app = "brave";
    if (change === "message") host.message = "new";
    if (change === "checkout") host.workspace = "/other";
    if (change === "document") host.target = { appId: host.app };
    gate.resolve();
    expect(await pending).toEqual({ applied: false, reason: "stale" });
    expect(host.source).not.toHaveBeenCalled();
  },
);

it("checks again after reading the patch and before sending it to the compiler", async () => {
  host.source.mockImplementationOnce(async () => {
    host.app = "brave";
    return { patch: "patch" };
  });
  expect(await apply()).toEqual({ applied: false, reason: "stale" });
  expect(host.source).toHaveBeenCalledOnce();
});

it.each(["build", "paint", "capture", "new document"])(
  "keeps the save without returning pixels after a switch during %s",
  async (phase) => {
    const gate = Promise.withResolvers<void>();
    const started = Promise.withResolvers<void>();
    const hold = async () => {
      started.resolve();
      await gate.promise;
    };
    if (phase === "build")
      host.source.mockResolvedValueOnce({ patch: "patch" }).mockImplementationOnce(async () => {
        await hold();
        return { applied: true };
      });
    else if (phase === "paint")
      host.painted.mockImplementationOnce(async () => {
        await hold();
        return true;
      });
    else
      host.capture.mockImplementationOnce(async () => {
        await hold();
        return captured;
      });
    const pending = apply();
    await started.promise;
    if (phase !== "new document") host.app = "brave";
    host.target = { appId: host.app };
    gate.resolve();
    expect(await pending).toEqual({ applied: true, loaded: false });
    expect(host.source).toHaveBeenCalledTimes(2);
    expect(host.capture).toHaveBeenCalledTimes(phase === "build" || phase === "paint" ? 0 : 1);
  },
);

it.each(["silent", "verified", "replaced"])(
  "checks the packaged editor's paint receipt through capture (%s)",
  async (state) => {
    host.tab.url = "t3code://figcraft.artcraft.invalid/";
    host.painted.mockImplementationOnce(async () => {
      host.target = {
        appId: host.app,
        kind: "editor-frame",
        url: host.tab.url,
      } as typeof host.target;
      return true;
    });
    host.framePainted.mockReturnValue(state !== "silent");
    if (state === "replaced")
      host.capture.mockImplementationOnce(async () => {
        host.framePainted.mockReturnValue(false);
        return captured;
      });
    const result = await apply();
    expect(result).toMatchObject({ applied: true, loaded: state === "verified" });
    expect(host.framePainted).toHaveBeenCalledWith(host.app, host.tab.url);
    expect(host.capture).toHaveBeenCalledTimes(state === "silent" ? 0 : 1);
    if (state !== "verified") expect(result).not.toHaveProperty("screenshot");
  },
);

it("captures the document that painted this turn's change once", async () => {
  expect(await apply()).toEqual({
    applied: true,
    loaded: true,
    screenshot: { data: "image", width: 1, height: 1 },
  });
  const [change] = host.note.mock.calls[0]![0];
  expect(host.painted).toHaveBeenCalledWith(change.id, 15_000);
  expect(host.capture).toHaveBeenCalledExactlyOnceWith(host.target);
});

it.each([
  [
    "never reports the new build as loaded",
    () => host.painted.mockImplementationOnce(async () => false),
  ],
  [
    "is still loading a mod",
    () => {
      host.tab = { url: "app", loadingMods: new Set(["mod"]) } as typeof host.tab;
    },
  ],
  [
    "painted a similarly named app instead",
    () =>
      host.painted.mockImplementationOnce(async () => {
        host.target = { appId: "figcraft-2" };
        return true;
      }),
  ],
  [
    "painted at another address",
    () =>
      host.painted.mockImplementationOnce(async () => {
        host.target = { appId: host.app, url: "other" } as typeof host.target;
        return true;
      }),
  ],
])("keeps the save and claims no reload when the pane %s", async (_name, arrange) => {
  arrange();
  expect(await apply()).toEqual({ applied: true, loaded: false });
  expect(host.source).toHaveBeenCalledTimes(2);
  expect(host.capture).not.toHaveBeenCalled();
});
