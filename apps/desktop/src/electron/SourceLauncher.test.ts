import {
  simpleSidebar as sidebar,
  agentInbox as inbox,
  browserElementPicker as picker,
} from "./PackagedT3.ts";
// oxlint-disable effecttsgo/node-builtin-import -- Isolate each application in a disposable profile.
import * as NodeCrypto from "node:crypto";
import * as NodeEvents from "node:events";
import * as Schema from "effect/Schema";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { createLocalApps } from "./LocalApps.ts";
import * as HyperFrames from "./HyperFrames.ts";
import * as OpenCode from "./OpenCode.ts";
import * as Isolated from "./IsolatedEditorTab.ts";
import { localModWorkActive } from "./LocalModActivity.ts";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { editorSourceById, type EditorSourceSpec } from "@agent-native/shell/editorSources";
import { LOCAL_WEB_IDS } from "@t3tools/shared/localWebApps";
import lock from "./hyperframes.lock.json" with { type: "json" };
import { exportEnvironment } from "./HyperFramesExport.ts";
import { intelMac } from "./MacToolReleases.ts";
import pickerV1 from "../../../../agent-native/upstream/packages/mods/desktop/reviewed-t3/browser-element-picker-v1.json" with { type: "json" };
import previousInbox from "../../../../agent-native/upstream/packages/mods/desktop/reviewed-t3/inbox-v1.json" with { type: "json" };
import inboxV2 from "../../../../agent-native/upstream/packages/mods/desktop/reviewed-t3/inbox-v2.json" with { type: "json" };
import inboxV3 from "../../../../agent-native/upstream/packages/mods/desktop/reviewed-t3/inbox-v3.json" with { type: "json" };
import previousSidebar from "../../../../agent-native/upstream/packages/mods/desktop/reviewed-t3/simple-sidebar-v1.json" with { type: "json" };
import sidebarV2 from "../../../../agent-native/upstream/packages/mods/desktop/reviewed-t3/simple-sidebar-v2.json" with { type: "json" };
import sidebarV3 from "../../../../agent-native/upstream/packages/mods/desktop/reviewed-t3/simple-sidebar-v3.json" with { type: "json" };
import sidebarV4 from "../../../../agent-native/upstream/packages/mods/desktop/reviewed-t3/simple-sidebar-v4.json" with { type: "json" };
import sidebarV5 from "../../../../agent-native/upstream/packages/mods/desktop/reviewed-t3/simple-sidebar-v5.json" with { type: "json" };
import sidebarV6 from "../../../../agent-native/upstream/packages/mods/desktop/reviewed-t3/simple-sidebar-v6.json" with { type: "json" };
import sidebarV7 from "../../../../agent-native/upstream/packages/mods/desktop/reviewed-t3/simple-sidebar-v7.json" with { type: "json" };
import sidebarV8 from "../../../../agent-native/upstream/packages/mods/desktop/reviewed-t3/simple-sidebar-v8.json" with { type: "json" };
import { createSourceModStore, validate, type SourceMod } from "./SourceModStore.ts";
import { ReviewedConflict } from "./ReviewedTransaction.ts";
import { createLauncherPackages } from "./LauncherPackages.ts";
import * as EditorStock from "./EditorStock.ts";
import { checkBundledStock, writeStockManifest } from "./EditorStock.ts";
import { fetchStoreDownload } from "./StoreDownload.ts";
import { createSourceLauncher, resolveBundledEditorDir, sourceRequest } from "./SourceLauncher.ts";
import { createDirectoryTeamService, type TeamModService } from "./TeamModClient.ts";

const desktop = vi.hoisted(() => ({
  buildMac: vi.fn(
    async (_spec: { native: { clientDir?: string; canRelaunch?: () => boolean } }) => ({}),
  ),
  dataRoot: vi.fn(() => "/fixture/app-data"),
  nativeBusy: vi.fn(() => false),
  macExists: vi.fn(async () => false),
  macPending: vi.fn(async () => false),
  keychainPrompt: vi.fn(async () => false),
  check: vi.fn(async () => ({ available: null as string | null })),
  updateShortcut: vi.fn<(enabled: () => boolean) => void>(),
  syncMac: vi.fn(async () => {}),
  workActive: vi.fn(() => false),
  phoneVersion: vi.fn(async (): Promise<string | undefined> => undefined),
  closeForReopen: vi.fn(async () => true),
  openPath: vi.fn(async () => ""),
  open: vi.fn(async (dir?: string) => dir ?? "stock"),
  install: vi.fn(
    async (
      _signal: AbortSignal,
      _commit: () => void,
      _report?: (stage: import("./BackgroundGet.ts").GetStage) => void,
    ) => "fixture",
  ),
  activeVersion: vi.fn((): string | undefined => undefined),
  showOpenDialog: vi.fn(async () => ({ canceled: true, filePaths: [] as string[] })),
  showSaveDialog: vi.fn(async () => ({ canceled: true, filePath: "" })),
  showMessageBox: vi.fn(async () => ({ response: 0 })),
  removeRuntime: vi.fn(async () => {}),
  stop: vi.fn(async () => {}),
  load: vi.fn(async (_url: string, _expectedClient?: string) => {}),
  bounds: vi.fn(),
  capture: vi.fn((_owner: unknown): unknown => undefined),
  dispose: vi.fn(),
  popOut: vi.fn(),
  shortcut: vi.fn<(stillEnabled: () => boolean) => void>(),
  dock: vi.fn(),
  onOpen: vi.fn<(onDue: () => Promise<boolean>) => void>(),
  ensureTools: vi.fn(async () => {}),
  stopQueuedBuilds: vi.fn(),
  reviewNeedsTools: vi.fn(async () => false),
  status: vi.fn(
    async (): Promise<{
      saved: boolean;
      updatePending: boolean;
      skipAutomatic?: boolean;
      reopenRequired?: boolean;
    }> => ({
      saved: false,
      updatePending: false,
    }),
  ),
  installed: vi.fn(async (_mod: SourceMod) => {}),
  cached: vi.fn(async () => [] as SourceMod[]),
  navigation: vi.fn((): { nextPage?: boolean; previousPage?: boolean } => ({})),
  rebuild: vi.fn(async () => "rebuilt"),
  applyDraft: vi.fn(async (): Promise<string | undefined> => undefined),
  applyReviewed: vi.fn(async (): Promise<string | undefined> => undefined),
  reviewedUndo: vi.fn(async (): Promise<readonly string[] | undefined> => undefined),
  adapt: vi.fn(async (_request: import("./ModAdaptation.ts").AdaptationRequest) => ({})),
  installedPatches: vi.fn(async (_patches: readonly string[]) => [] as string[]),
  upgrade: vi.fn(async (): Promise<"updated" | "skipped" | void> => {}),
  rollback: vi.fn(async (_failed?: string): Promise<string | undefined> => undefined),
  diff: vi.fn(async () => ""),
  apply: vi.fn(async () => "normalized Git diff"),
  shareDiff: vi.fn(async () => ""),
  teamUpdatePatch: vi.fn(async (text: string) => text),
  proposalOnly: false,
  submit: vi.fn(async (_mod: SourceMod) => "https://github.com/BuilderIO/agent-native/pull/23"),
  list: vi.fn(async () => [] as SourceMod[]),
  current: vi.fn(async (): Promise<string | undefined> => undefined),
  prepare: vi.fn(async () => "managed"),
  preview: vi.fn(async () => "candidate"),
  save: vi.fn(async () => {}),
}));
const appleTools = vi.hoisted(() => ({ present: true }));
vi.mock("./AppleTools.ts", () => ({
  hasAppleTools: async () => appleTools.present,
  installAppleTools: async (ask: () => Promise<boolean>) => appleTools.present || ask(),
}));
vi.mock("electron", () => ({
  dialog: desktop,
  shell: { openPath: desktop.openPath },
  BrowserWindow: {
    fromWebContents: vi.fn(),
    getFocusedWindow: () => ({ isDestroyed: () => false }),
  },
}));
// Lets one test serve a synthetic proposal from disk without a managed source checkout.
const proposalOnDisk = vi.hoisted(() => ({
  read: undefined as
    | undefined
    | ((
        ...args: Parameters<typeof import("./ModProposals.ts").readModProposal>
      ) => Promise<unknown>),
}));
vi.mock("./ModProposals.ts", async (importOriginal) => {
  const real = await importOriginal<typeof import("./ModProposals.ts")>();
  return {
    ...real,
    readModProposal: (...args: Parameters<typeof real.readModProposal>) =>
      proposalOnDisk.read ? proposalOnDisk.read(...args) : real.readModProposal(...args),
  };
});
const catalogFactory = vi.hoisted(() => vi.fn(() => desktop));
vi.mock("./ModCatalog.ts", () => ({ createModCatalog: catalogFactory }));
vi.mock("./T3Host.ts", () => ({
  version: "fixture",
  createT3Host: () => desktop,
  guestWorkActive: desktop.nativeBusy,
}));
vi.mock("./T3View.ts", () => ({ createT3View: () => desktop }));
vi.mock("./T3Updates.ts", () => ({ createT3Updates: () => desktop }));
vi.mock("./T3Standalone.ts", () => ({
  buildT3Standalone: desktop.buildMac,
  isT3Standalone: desktop.macExists,
  standaloneUpdatePending: desktop.macPending,
  standaloneKeychainPrompt: desktop.keychainPrompt,
  hostElectronApp: () => "/Applications/Agent-Native.app",
  writeT3StandaloneConfig: desktop.syncMac,
}));
vi.mock("./T3Shortcut.ts", () => ({
  standaloneDataRoot: desktop.dataRoot,
  standaloneAppPath: () => "/fixture/Applications/T3 (Custom).app",
  setT3ShortcutPreference: vi.fn(),
  listenForT3Shortcut: (
    open: (stillEnabled: () => boolean) => void,
    update: (enabled: () => boolean) => void,
  ) => {
    desktop.updateShortcut.mockImplementation(update);
    desktop.shortcut.mockImplementation(open);
    return () => desktop.shortcut.mockReset();
  },
  installT3Shortcut: vi.fn(),
}));
vi.mock("./SourceEditions.ts", () => ({
  createSourceEditions: () => desktop,
}));
type EditorEditions = ReturnType<
  typeof import("./EditorSourceEditions.ts").createEditorSourceEditions
>;
// Lets a test stand in for parts of the real editor editions.
const editorHooks = vi.hoisted(() => ({
  wrap: undefined as ((editions: EditorEditions) => EditorEditions) | undefined,
  options: undefined as Parameters<
    typeof import("./EditorSourceEditions.ts").createEditorSourceEditions
  >[1],
}));
vi.mock("./EditorSourceEditions.ts", async (importOriginal) => {
  const real = await importOriginal<typeof import("./EditorSourceEditions.ts")>();
  return {
    ...real,
    createEditorSourceEditions: (...args: Parameters<typeof real.createEditorSourceEditions>) => {
      const editions = real.createEditorSourceEditions(...args);
      editorHooks.options = args[1];
      return editorHooks.wrap?.(editions) ?? editions;
    },
  };
});
const localWebHooks = vi.hoisted(() => ({
  openTab: undefined as
    | ((id: string, owner: Electron.WebContents, project?: string) => Promise<{ version: string }>)
    | undefined,
}));
vi.mock("./localWeb/index.ts", async (importOriginal) => {
  const real = await importOriginal<typeof import("./localWeb/index.ts")>();
  return {
    ...real,
    createLocalWebApps: (...args: Parameters<typeof real.createLocalWebApps>) => {
      const apps = real.createLocalWebApps(...args);
      const options = args[1];
      if (!localWebHooks.openTab) return apps;
      const openTab = localWebHooks.openTab;
      const tabs = new Map(
        [...apps.tabs].map(([id, tab]) => [
          id,
          {
            ...tab,
            open: async (owner: Electron.WebContents) =>
              openTab(id, owner, await options?.[id]?.project?.()),
          },
        ]),
      );
      return { ...apps, tabs };
    },
  };
});
beforeEach(() => {
  vi.clearAllMocks();
  editorHooks.wrap = undefined;
  localWebHooks.openTab = undefined;
});
async function fixture(
  openExternal?: (url: string) => Promise<void>,
  ensurePackage?: Parameters<typeof createSourceLauncher>[5],
) {
  const root = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "launcher-test-"));
  const launcher = createSourceLauncher(
    root.path,
    "t3code://app",
    () => undefined,
    true,
    openExternal,
    ensurePackage,
  );
  return {
    root: root.path,
    handle: launcher.handle,
    editorEdition: launcher.editorEdition,
    async [Symbol.asyncDispose]() {
      await launcher.dispose();
      await root.remove();
    },
  };
}
function windowOwner() {
  return Object.assign(new NodeEvents.EventEmitter(), {
    isDestroyed: () => false,
    send: vi.fn(),
  }) as unknown as Electron.WebContents;
}

it.each([
  ["plannotator", "plannotator"],
  ["chrome-devtools", "developer-tools/chrome-devtools"],
  ["storybook", "developer-tools/storybook"],
  ["memos", "memos"],
])("reading %s health never closes or removes its runtime", async (id, folder) => {
  await using app = await fixture();
  const marker = NodePath.join(app.root, folder, "runtime", "keep");
  await NodeFSP.mkdir(NodePath.dirname(marker), { recursive: true });
  await NodeFSP.writeFile(marker, "installed");
  for (const action of ["localWebHealth", "localWebMods"] as const)
    await app.handle({ action, id });
  expect(await app.handle({ action: "localWebHealth", id })).toEqual({
    localWebHealth: "unknown",
  });
  expect(await NodeFSP.readFile(marker, "utf8")).toBe("installed");
});

it("removes a developer tool's runtime only for an explicit removal request", async () => {
  await using app = await fixture();
  const marker = NodePath.join(app.root, "plannotator", "runtime", "keep");
  await NodeFSP.mkdir(NodePath.dirname(marker), { recursive: true });
  await NodeFSP.writeFile(marker, "installed");
  await app.handle({ action: "localWebRemove", id: "plannotator" });
  await expect(NodeFSP.stat(marker)).rejects.toThrow();
});

it("keeps a standalone T3 runtime and refuses to uninstall a reopened guest", async () => {
  await using app = await fixture();
  const remove = Schema.decodeSync(sourceRequest)({ action: "t3Remove" });
  desktop.macExists.mockResolvedValueOnce(true);
  await app.handle(remove);
  expect(desktop.removeRuntime).not.toHaveBeenCalled();
  await app.handle({ action: "open" });
  await expect(app.handle(remove)).rejects.toThrow();
  expect(desktop.removeRuntime).not.toHaveBeenCalled();
  await app.handle({ action: "close" });
  await app.handle(remove);
  expect(desktop.removeRuntime).toHaveBeenCalledOnce();
});

it("tells the window that asked for a Get which stage the setup is in", async () => {
  await using app = await fixture();
  const asker = windowOwner();
  const bystander = windowOwner();
  const decode = Schema.decodeSync(sourceRequest);
  desktop.install.mockImplementationOnce(async (_signal, _beforePublish, report) => {
    report?.("building");
    return "1.0";
  });
  expect(
    await app.handle(decode({ action: "open", background: true, requestId: "stages" }), asker),
  ).toEqual({ version: "1.0" });
  expect(
    vi.mocked(asker.send).mock.calls.map(([channel, update]) => [channel, update.stage]),
  ).toEqual([
    ["desktop:launcher-get-stage", "downloading"],
    ["desktop:launcher-get-stage", "building"],
    ["desktop:launcher-get-stage", null],
  ]);
  expect(vi.mocked(asker.send).mock.calls[0]?.[1]).toMatchObject({ app: "t3" });
  expect(bystander.send).not.toHaveBeenCalled();
});

it("does not let a rejected duplicate background Get hijack stage updates from the active requester", async () => {
  await using app = await fixture();
  const asker = windowOwner();
  const bystander = windowOwner();
  const decode = Schema.decodeSync(sourceRequest);
  const started = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  desktop.install.mockImplementationOnce(async (_signal, _beforePublish, report) => {
    started.resolve();
    await finish.promise;
    report?.("building");
    return "1.0";
  });
  const pending = app.handle(
    decode({ action: "open", background: true, requestId: "first" }),
    asker,
  );
  await started.promise;
  await expect(
    app.handle(decode({ action: "open", background: true, requestId: "second" }), bystander),
  ).rejects.toThrow(/already in progress/);
  try {
    await expect(app.handle(decode({ action: "t3Remove" }), bystander)).rejects.toThrow();
    await app.handle(decode({ action: "status" }), bystander);
  } finally {
    finish.resolve();
  }
  expect(await pending).toEqual({ version: "1.0" });
  expect(
    vi.mocked(asker.send).mock.calls.map(([channel, update]) => [channel, update.stage]),
  ).toEqual([
    ["desktop:launcher-get-stage", "downloading"],
    ["desktop:launcher-get-stage", "building"],
    ["desktop:launcher-get-stage", null],
  ]);
  expect(bystander.send).not.toHaveBeenCalled();
});

it("cancels the PhotoCraft parent download before publishing its package", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "photo-get-"));
  const id = "photocraft";
  const web = { version: "1", url: "https://example.org/photo.zip", sha256: "a".repeat(64) };
  const packages = createLauncherPackages(tmp.path, "t3code://app", [{ id, web }]);
  const launcher = createSourceLauncher(
    tmp.path,
    undefined,
    packages.version,
    true,
    undefined,
    packages,
  );
  const owner = windowOwner();
  const requestId = "photo";
  const downloading = Promise.withResolvers<AbortSignal>();
  using fetch = vi.spyOn(globalThis, "fetch").mockImplementationOnce(async (_, options) => {
    const signal = options!.signal!;
    downloading.resolve(signal);
    return new Promise((_, reject) =>
      signal.addEventListener("abort", () => reject(signal.reason)),
    );
  });
  try {
    const pending = launcher.handle({ action: "open", background: true, id, requestId }, owner);
    const signal = await downloading.promise;
    expect(await launcher.handle({ action: "cancelOpen", requestId }, owner)).toEqual({
      cancelled: true,
    });
    expect(signal.aborted).toBe(true);
    expect(await pending).toEqual({ setupIssue: "cancelled" });
    expect(await packages.status(id)).toEqual({ canRollback: false });
    expect(packages.version(id)).toBeUndefined();
    expect(fetch).toHaveBeenCalledTimes(1);
  } finally {
    await launcher.dispose();
    packages.close();
  }
});

it("prepares a background T3 Get without opening a guest and stops only the matching request", async () => {
  await using app = await fixture();
  const owner = windowOwner();
  const decode = Schema.decodeSync(sourceRequest);
  const request = decode({ action: "open", background: true, requestId: "selected" });
  const ready = Promise.withResolvers<AbortSignal>();
  desktop.install.mockImplementationOnce((signal) => {
    ready.resolve(signal);
    return new Promise((_, reject) =>
      signal.addEventListener("abort", () => reject(signal.reason), { once: true }),
    );
  });
  const job = app.handle(request, owner);
  expect(desktop.open).not.toHaveBeenCalled();
  expect(request).toMatchObject({ background: true, requestId: "selected" });
  const signal = await ready.promise;
  const cancel = decode({ action: "cancelOpen", requestId: "selected" });
  expect(await app.handle(cancel, windowOwner())).toEqual({ cancelled: false });
  expect(await app.handle({ ...cancel, requestId: "old" }, owner)).toEqual({ cancelled: false });
  expect(signal.aborted).toBe(false);
  expect(await app.handle(cancel, owner)).toEqual({ cancelled: true });
  expect(await job).toEqual({ setupIssue: "cancelled" });
  expect(signal.aborted).toBe(true);
  expect(owner.listenerCount("destroyed")).toBe(0);
  expect(await app.handle({ ...request, requestId: "retry" }, owner)).toEqual({
    version: "fixture",
  });
  expect(await app.handle(cancel, owner)).toEqual({ cancelled: false });
  expect(desktop.open).not.toHaveBeenCalled();
  expect(desktop.stop).not.toHaveBeenCalled();
});

it.each(["hyperframes", "plannotator", "opencode"])(
  "drains a background %s Get mid-transfer without touching a project or another Get",
  async (id) => {
    await using app = await fixture();
    const owner = windowOwner();
    const request = Schema.decodeSync(sourceRequest)({
      action: "open",
      id,
      requestId: "studio",
      background: true,
    });
    expect(request).toMatchObject({ background: true, requestId: "studio" });
    const root = NodePath.join(app.root, id);
    await NodeFSP.mkdir(NodePath.join(root, "project"), { recursive: true });
    await NodeFSP.writeFile(NodePath.join(root, "project", "index.html"), "draft");
    const pulling = Promise.withResolvers<void>();
    const transfer = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array([1, 2, 3]));
      },
      pull() {
        pulling.resolve();
      },
    });
    using download = vi
      .spyOn(globalThis, "fetch")
      .mockRejectedValue(new Error("unexpected fetch"))
      .mockResolvedValueOnce(new Response(transfer));
    const job = app.handle(request, owner);
    await pulling.promise;
    expect(
      await app.handle({ action: "open", background: true, requestId: "other" }, owner),
    ).toEqual({ version: "fixture" });
    expect(await app.handle({ action: "cancelOpen", requestId: "studio" }, owner)).toEqual({
      cancelled: true,
    });
    expect(await job).toEqual({ setupIssue: "cancelled" });
    expect(download.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
    expect((await NodeFSP.readdir(root)).sort()).toEqual(
      id === "hyperframes" ? ["project"] : ["project", "runtime"],
    );
    if (id === "hyperframes") {
      // A completed runtime from a separate install is reusable without starting Studio.
      const version = lock.packages[""].dependencies.hyperframes;
      const runtime = NodePath.join(root, "runtime", intelMac ? version + "-x64" : version);
      const dist = NodePath.join(runtime, "node_modules/hyperframes/dist");
      const cli = NodePath.join(dist, "cli.js");
      await NodeFSP.mkdir(dist, { recursive: true });
      await NodeFSP.writeFile(cli, "kept");
      await NodeFSP.writeFile(
        NodePath.join(dist, "chunk-F76CP67F.js"),
        "function createFileServer(options) { return { url: `http://localhost:${boundPort}` }; }",
      );
      const tools = exportEnvironment(runtime);
      for (const file of [
        tools.HYPERFRAMES_BROWSER_PATH,
        tools.HYPERFRAMES_FFMPEG_PATH,
        tools.HYPERFRAMES_FFPROBE_PATH,
      ]) {
        await NodeFSP.mkdir(NodePath.dirname(file), { recursive: true });
        await NodeFSP.writeFile(file, "tool", { mode: 0o755 });
      }
      expect(await app.handle({ ...request, requestId: "retry" }, owner)).toEqual({ version });
      expect(await app.handle({ action: "cancelOpen", requestId: "studio" }, owner)).toEqual({
        cancelled: false,
      });
      expect(await NodeFSP.readFile(cli, "utf8")).toBe("kept");
      expect(download).toHaveBeenCalledTimes(1);
    } else {
      expect(await NodeFSP.readdir(NodePath.join(root, "runtime"))).toEqual([]);
    }
    expect(await NodeFSP.readFile(NodePath.join(root, "project", "index.html"), "utf8")).toBe(
      "draft",
    );
    expect(desktop.open).not.toHaveBeenCalled();
  },
);

it("honors the background Get publish boundary and drains before acknowledging cancellation", async () => {
  await using app = await fixture();
  const owner = windowOwner();
  const request = { action: "open", background: true, requestId: "one" } as const;
  const publish = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<string>();
  desktop.install.mockImplementationOnce((_, beforePublish) => {
    beforePublish();
    publish.resolve();
    return finish.promise;
  });
  const job = app.handle(request, owner);
  await publish.promise;
  await expect(app.handle({ ...request, requestId: "two" }, owner)).rejects.toThrow(
    "already in progress",
  );
  const cancel = app.handle({ action: "cancelOpen", requestId: "one" }, owner);
  finish.resolve("complete");
  expect(await cancel).toEqual({ cancelled: false });
  expect(await job).toEqual({ version: "complete" });
  expect(desktop.open).not.toHaveBeenCalled();
});

it("discards late background Get results after the requesting page disappears", async () => {
  await using app = await fixture();
  const owner = windowOwner();
  const finish = Promise.withResolvers<string>();
  desktop.install.mockImplementationOnce(() => finish.promise);
  const job = app.handle({ action: "open", background: true, requestId: "reload" }, owner);
  owner.emit("did-navigate");
  finish.resolve("late");
  expect(await job).toEqual({ setupIssue: "cancelled" });
  expect(desktop.open).not.toHaveBeenCalled();
  expect(owner.listenerCount("render-process-gone")).toBe(0);
});

it("defers Mac agent setup only when explicitly exploring without AI", async () => {
  await using app = await fixture();
  await app.handle({ action: "open", deferMacAgents: true });
  expect(desktop.open).toHaveBeenLastCalledWith(undefined, {
    retryStartup: false,
    deferMacAgents: true,
  });
  await app.handle({ action: "close" });
  await app.handle({ action: "open" });
  expect(desktop.open).toHaveBeenLastCalledWith(undefined, {
    retryStartup: false,
    deferMacAgents: false,
  });
});
it("scopes agent guidance to each new app and preserves the managed checkout", async () => {
  await using app = await fixture();
  const managed = NodePath.join(app.root, "t3-source", "workspace");
  await NodeFSP.mkdir(managed, { recursive: true });
  await NodeFSP.writeFile(NodePath.join(managed, "AGENTS.md"), "Upstream instructions");
  desktop.prepare.mockResolvedValueOnce(managed);
  await expect(app.handle({ action: "prepare" })).resolves.toEqual({ workspace: managed });
  for (let i = 0; i < 2; i++) {
    const result = await app.handle({ action: "create" });
    if (!("workspace" in result) || typeof result.workspace !== "string")
      throw new Error("Missing app directory");
    const { workspace } = result;
    const read = (file: string) => NodeFSP.readFile(NodePath.join(workspace, file), "utf8");
    expect(await read("AGENTS.md")).toContain("https://agent-native.com/docs/getting-started");
    expect(await read("CLAUDE.md")).toBe("@AGENTS.md\n");
  }
  expect(await NodeFSP.readdir(NodePath.join(app.root, "projects"))).toHaveLength(2);
  expect(await NodeFSP.readdir(managed)).toEqual(["AGENTS.md"]);
  expect(await NodeFSP.readFile(NodePath.join(managed, "AGENTS.md"), "utf8")).toBe(
    "Upstream instructions",
  );
  expect(desktop.open).not.toHaveBeenCalled();
});
it("requires a reviewed patch before preview and an active preview before saving", async () => {
  await using app = await fixture();
  await app.handle({ action: "open" });
  expect(desktop.onOpen).toHaveBeenCalledTimes(1);
  expect(desktop.ensureTools).not.toHaveBeenCalled();
  expect(desktop.prepare).not.toHaveBeenCalled();
  await expect(app.handle({ action: "preview" })).rejects.toThrow("Review");
  await expect(app.handle({ action: "save" })).rejects.toThrow("Preview");
  await expect(app.handle({ action: "apply" })).rejects.toThrow("another version");
  expect(desktop.prepare).not.toHaveBeenCalled();
  await app.handle({ action: "preview", reviewedPatch: "diff" });
  expect(desktop.ensureTools).toHaveBeenCalledOnce();
  expect(desktop.preview).toHaveBeenCalledWith("diff");
  expect(desktop.load).toHaveBeenLastCalledWith("candidate", undefined, { preview: true });
  expect(desktop.load).toHaveBeenCalledTimes(2);
  await app.handle({ action: "save" });
  expect(desktop.save).toHaveBeenCalledTimes(1);
  expect(desktop.load).toHaveBeenCalledTimes(2);
  expect(desktop.load).toHaveBeenLastCalledWith("candidate", undefined, { preview: true });
  await app.handle({ action: "pop" });
  expect(desktop.popOut).toHaveBeenCalledOnce();
});
it("routes AppFlowy Get through owner cancellation without launching or prompting", async () => {
  await using app = await fixture();
  const owner = windowOwner();
  const request = Schema.decodeSync(sourceRequest)({
    action: "open",
    id: "appflowy",
    background: true,
    requestId: "flowy",
  });
  const pending = app.handle(request, owner);
  owner.emit("render-process-gone");
  expect(await pending).toEqual({ setupIssue: "cancelled" });
  expect(desktop.showMessageBox).not.toHaveBeenCalled();
  expect(desktop.open).not.toHaveBeenCalled();
});

it("builds AppFlowy from the pinned source with no edits, but never without a reviewed patch", async () => {
  await using app = await fixture();
  await expect(app.handle({ action: "appflowySourcePreview" })).rejects.toThrow(
    "Review the changes before building.",
  );
  // An empty reviewed patch is a build with no edits. It reaches the builder, which has no checkout here.
  await expect(app.handle({ action: "appflowySourcePreview", reviewedPatch: "" })).rejects.toThrow(
    "Set up AppFlowy source editing first.",
  );
});

it("answers a picture of the T3 view for a menu over it, without moving the view", async () => {
  await using app = await fixture();
  await app.handle({ action: "open" });
  const owner = windowOwner() as unknown as Electron.WebContents;
  const png = "data:image/png;base64,iVBORw0KGgo=";
  desktop.capture.mockReturnValue({
    capturePage: async () => ({ isEmpty: () => false, toDataURL: () => png }),
  });
  expect(await app.handle({ action: "bounds", still: true }, owner)).toEqual({ still: png });
  expect(desktop.capture).toHaveBeenCalledWith(owner);
  expect(desktop.bounds).not.toHaveBeenCalled();
  // Off screen there is nothing to show.
  desktop.capture.mockReturnValue(undefined);
  expect(await app.handle({ action: "bounds", still: true }, owner)).toEqual({});
});
it("returns T3 to the launcher without restarting the host or replacing the guest", async () => {
  await using app = await fixture();
  await app.handle({ action: "open" });
  await app.handle({ action: "pop" });
  await app.handle({ action: "dock" });
  expect(desktop.popOut).toHaveBeenCalledTimes(1);
  expect(desktop.dock).toHaveBeenCalledTimes(1);
  expect(desktop.open).toHaveBeenCalledTimes(1);
  expect(desktop.load).toHaveBeenCalledTimes(1);
  expect(desktop.stop).not.toHaveBeenCalled();
  expect(desktop.dispose).not.toHaveBeenCalled();
});
it.each(["ready", "close", "disable"] as const)(
  "handles repeated Dock requests while the tab opens (%s)",
  async (outcome) => {
    await using app = await fixture();
    const gate = Promise.withResolvers<void>();
    const entered = Promise.withResolvers<void>();
    desktop.load.mockImplementationOnce(() => {
      entered.resolve();
      return gate.promise;
    });
    const opening = app.handle({ action: "open" });
    await entered.promise;
    let enabled = true;
    desktop.shortcut(() => enabled);
    desktop.shortcut(() => enabled);
    expect(desktop.popOut).not.toHaveBeenCalled();
    if (outcome === "disable") enabled = false;
    if (outcome === "close") await app.handle({ action: "close" });
    gate.resolve();
    await opening;
    expect(desktop.open).toHaveBeenCalledTimes(1);
    expect(desktop.popOut).toHaveBeenCalledTimes(outcome === "ready" ? 1 : 0);
  },
);

it("keeps the current guest and allows retry when editor setup fails", async () => {
  await using app = await fixture();
  await app.handle({ action: "open" });
  desktop.ensureTools.mockRejectedValueOnce(new Error("offline"));
  await expect(app.handle({ action: "prepare" })).resolves.toEqual({ setupIssue: "failed" });
  expect(desktop.prepare).not.toHaveBeenCalled();
  expect(desktop.stop).not.toHaveBeenCalled();
  desktop.prepare.mockRejectedValueOnce(new Error("checkout interrupted"));
  await expect(app.handle({ action: "prepare" })).resolves.toEqual({ setupIssue: "failed" });
  expect(desktop.stop).not.toHaveBeenCalled();
  await expect(app.handle({ action: "prepare" })).resolves.toEqual({ workspace: "managed" });
});

it("can recover an interrupted checkout before checking for an unsaved draft", async () => {
  await using app = await fixture();
  desktop.reviewNeedsTools.mockResolvedValueOnce(true).mockResolvedValueOnce(true);
  desktop.ensureTools.mockRejectedValueOnce(new Error("unavailable"));
  await expect(app.handle({ action: "review" })).resolves.toEqual({ setupIssue: "failed" });
  expect(desktop.diff).not.toHaveBeenCalled();
  desktop.diff.mockResolvedValueOnce("my draft");
  await expect(app.handle({ action: "review" })).resolves.toMatchObject({ patch: "my draft" });
  expect(desktop.prepare).toHaveBeenCalledOnce();
  expect(desktop.apply).not.toHaveBeenCalled();
});

it.each([false, true])(
  "only reloads a restored browser mailbox if it never opened (served=%s)",
  async (served) => {
    using _platform = vi.spyOn(HostProcess.Platform, "defaultValue").mockReturnValue("darwin");
    const id = "mailcraft";
    const sha = "f".repeat(64);
    let web: string | undefined = "browser";
    editorHooks.wrap = (editions) => {
      if (editorHooks.options?.resolveSpec) return editions;
      return {
        ...editions,
        modVersion: async () => web,
        activeDist: async () => ({ id: "browser", dir: "fixture", preview: false }),
        ensureTools: async () => {},
        restoreCheckpoint: async () => {
          web = undefined;
          return editions.status(id);
        },
      };
    };
    await using app = await fixture();
    if (served) await app.editorEdition(id);
    await NodeFSP.writeFile(
      NodePath.join(app.root, "community-mods.json"),
      JSON.stringify({
        installed: [{ app: "mailcraft-browser", sha, title: "Layout", edition: web }],
        lastRevoked: [sha],
      }),
    );
    await expect(app.editorEdition(id)).rejects.toThrow("blocked");
    const result = await app.handle({
      action: "editorRollback",
      id,
      reviewedDigest: sha,
      checkpointId: "original",
    });
    expect(web).toBeUndefined();
    expect("blockedBeforeOpen" in result && result.blockedBeforeOpen).toBe(!served);
  },
);

it("keeps browser MailCraft protected when the Mac edition rolls back", async () => {
  using _platform = vi.spyOn(HostProcess.Platform, "defaultValue").mockReturnValue("darwin");
  const id = "mailcraft";
  let mac: string | undefined = "native";
  let web: string | undefined = "browser";
  const reads: boolean[] = [];
  editorHooks.wrap = (editions) => {
    const browser = !editorHooks.options?.resolveSpec;
    return {
      ...editions,
      modVersion: async (_id: string, _previous?: boolean, storedOnly?: boolean) => {
        reads.push(storedOnly === true);
        return browser ? web : mac;
      },
      activeDist: async () => ({
        id: browser ? "browser" : "native",
        dir: "fixture",
        preview: false,
      }),
      rollback: async () => {
        if (browser) web = undefined;
        else mac = undefined;
        return editions.status(id);
      },
    };
  };
  await using app = await fixture();
  const sha = "f".repeat(64);
  await NodeFSP.writeFile(
    NodePath.join(app.root, "community-mods.json"),
    JSON.stringify({
      installed: [{ app: id, sha, title: "Compact", edition: "browser" }],
      lastRevoked: [sha],
    }),
  );
  await app.handle({ action: "editorRollback", id });
  expect(reads.slice(0, 4)).toEqual([true, true, true, true]);
  await expect(app.editorEdition(id)).rejects.toThrow("blocked");
  await expect(app.handle({ action: "modRevoked", id })).resolves.toMatchObject({
    revoked: [{ app: id, sha, latest: true }],
  });
  await app.handle({ action: "editorRollback", id, reviewedDigest: sha });
  expect(web).toBeUndefined();
  await expect(app.handle({ action: "modRevoked", id })).resolves.toEqual({ revoked: [] });
});

it.each(["opencode", "actual-budget"])(
  "hides withdrawn %s on tab return without destroying live work",
  async (id) => {
    using code = vi.spyOn(OpenCode, "createOpenCode");
    using isolated = vi.spyOn(Isolated, "createIsolatedEditorTab");
    await using app = await fixture();
    const tab = (
      id === "opencode" ? code.mock.results[0]!.value : isolated.mock.results[0]!.value
    ) as ReturnType<typeof OpenCode.createOpenCode>;
    using token = vi.spyOn(tab, "sessionToken").mockReturnValue(Symbol(id));
    using close = vi.spyOn(tab, "close").mockResolvedValue(true);
    using bounds = vi.spyOn(tab, "bounds").mockImplementation(() => {});
    const owner = windowOwner();
    const sha = "b".repeat(64);
    const rect = { x: 0, y: 0, width: 800, height: 600 };
    await app.handle({ action: "bounds", id, rect: null }, owner);
    await NodeFSP.writeFile(
      NodePath.join(app.root, "community-mods.json"),
      JSON.stringify({
        installed: [{ app: id, sha, title: "Compact" }],
        lastRevoked: [sha],
      }),
    );
    await expect(app.handle({ action: "bounds", id, rect }, owner)).resolves.toMatchObject({
      blocked: true,
    });
    expect(bounds).not.toHaveBeenCalledWith(owner, rect);
    await expect(app.handle({ action: "open", id }, owner)).rejects.toThrow("blocked");
    expect(close).not.toHaveBeenCalled();
    desktop.showMessageBox
      .mockResolvedValueOnce({ response: 1 })
      .mockResolvedValueOnce({ response: 1 });
    await expect(app.handle({ action: "close", id, reload: true }, owner)).resolves.toEqual({
      closed: false,
    });
    await expect(app.handle({ action: "close", ids: [id] }, owner)).resolves.toEqual({
      closed: false,
    });
    expect(close).not.toHaveBeenCalled();
    expect(token).toHaveBeenCalled();
    // Restoring Original clears the installation, not the old live process.
    await NodeFSP.writeFile(
      NodePath.join(app.root, "community-mods.json"),
      JSON.stringify({ installed: [], lastRevoked: [sha] }),
    );
    using open = vi.spyOn(tab, "open").mockResolvedValue({ version: "original" });
    desktop.showMessageBox
      .mockResolvedValueOnce({ response: 1 })
      .mockResolvedValueOnce({ response: 0 });
    await expect(app.handle({ action: "open", id }, owner)).resolves.toEqual({ cancelled: true });
    expect(close).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
    await expect(app.handle({ action: "open", id }, owner)).resolves.toEqual({
      version: "original",
    });
    expect(close).toHaveBeenCalledExactlyOnceWith({
      confirm: true,
      expectedSession: tab.sessionToken(),
    });
    expect(open).toHaveBeenCalledExactlyOnceWith(owner);
    close.mockClear();
    token.mockReturnValue(Symbol("new session"));
    await expect(app.handle({ action: "close", id }, owner)).resolves.toEqual({ closed: true });
    expect(close).toHaveBeenCalledOnce();
  },
);

it("does not reveal a tab hidden while its withdrawal check was running", async () => {
  using studio = vi.spyOn(HyperFrames, "createHyperFrames");
  await using root = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "tab-restore-"),
  );
  const id = "hyperframes";
  await NodeFSP.writeFile(
    NodePath.join(root.path, "community-mods.json"),
    JSON.stringify({
      installed: [{ app: id, sha: "b".repeat(64), title: "Compact" }],
    }),
  );
  const started = Promise.withResolvers<void>();
  const response = Promise.withResolvers<{ status: number; json: { revoked: string[] } }>();
  const app = createSourceLauncher(
    root.path,
    "t3code://app",
    undefined,
    true,
    undefined,
    undefined,
    async () => {
      started.resolve();
      return response.promise;
    },
  );
  try {
    const tab = studio.mock.results[0]!.value as ReturnType<typeof HyperFrames.createHyperFrames>;
    using _token = vi.spyOn(tab, "sessionToken").mockReturnValue(Symbol(id));
    using bounds = vi.spyOn(tab, "bounds").mockImplementation(() => {});
    const owner = windowOwner();
    const rect = { x: 0, y: 0, width: 800, height: 600 };
    const showing = app.handle({ action: "bounds", id, rect }, owner);
    await started.promise;
    await app.handle({ action: "bounds", id, rect: null }, owner);
    response.resolve({ status: 200, json: { revoked: [] } });
    await showing;
    expect(bounds).toHaveBeenCalledExactlyOnceWith(owner, null);
  } finally {
    await app.dispose();
  }
});

it.each(["opencode", "actual-budget", "hyperframes"] as const)(
  "keeps clean %s sessions alive through transient open and bounds failures and recovers",
  async (id) => {
    editorHooks.wrap = (editions) => ({
      ...editions,
      activeDist: async () => ({ dir: "fixture", id: "saved", preview: false, original: false }),
    });
    using studio = vi.spyOn(HyperFrames, "createHyperFrames");
    using code = vi.spyOn(OpenCode, "createOpenCode");
    using isolated = vi.spyOn(Isolated, "createIsolatedEditorTab");
    await using root = await NodeFSP.mkdtempDisposable(
      NodePath.join(NodeOS.tmpdir(), "tab-transient-"),
    );
    const sha = "c".repeat(64);
    const ledgerPath = NodePath.join(root.path, "community-mods.json");
    const validLedger = JSON.stringify({
      installed: [{ app: id, sha, title: "Compact" }],
    });
    await NodeFSP.writeFile(ledgerPath, validLedger);
    let mode: "down" | "captive" | "clean" | "revoked" = "down";
    const app = createSourceLauncher(
      root.path,
      "t3code://app",
      undefined,
      true,
      undefined,
      undefined,
      async () => {
        if (mode === "down") throw new Error("offline");
        if (mode === "captive") return { status: 200, json: { revoked: ["captive"] } };
        return { status: 200, json: { revoked: mode === "revoked" ? [sha] : [] } };
      },
    );
    try {
      const tab = (
        id === "hyperframes"
          ? studio.mock.results[0]!.value
          : id === "opencode"
            ? code.mock.results[0]!.value
            : isolated.mock.results[0]!.value
      ) as ReturnType<typeof OpenCode.createOpenCode>;
      const resolveActive =
        id === "hyperframes"
          ? studio.mock.calls[0]![1]!.activeFrontendDist!
          : id === "opencode"
            ? code.mock.calls[0]![1]!.activeFrontendDist!
            : isolated.mock.calls[0]![0].activeDist;
      const session = Symbol(id);
      using _token = vi.spyOn(tab, "sessionToken").mockReturnValue(session);
      using hide = vi.spyOn(tab, "hideSession");
      using open = vi.spyOn(tab, "open").mockResolvedValue({ version: "saved" });
      using close = vi.spyOn(tab, "close").mockResolvedValue(false);
      using bounds = vi.spyOn(tab, "bounds").mockImplementation(() => {});
      const owner = windowOwner();
      const rect = { x: 0, y: 0, width: 800, height: 600 };

      await expect(app.handle({ action: "bounds", id, rect }, owner)).resolves.toEqual({});
      await expect(app.handle({ action: "open", id }, owner)).rejects.toThrow("Could not check");
      await expect(resolveActive()).rejects.toThrow("Could not check");

      mode = "captive";
      await expect(app.handle({ action: "bounds", id, rect }, owner)).resolves.toEqual({});
      await expect(app.handle({ action: "open", id }, owner)).rejects.toThrow("Could not check");
      await expect(resolveActive()).rejects.toThrow("Could not check");

      mode = "clean";
      await NodeFSP.writeFile(ledgerPath, "{");
      await expect(app.handle({ action: "bounds", id, rect }, owner)).resolves.toEqual({});
      await expect(app.handle({ action: "open", id }, owner)).rejects.toThrow("Could not read");
      await expect(resolveActive()).rejects.toThrow("Could not read");

      expect(bounds).toHaveBeenCalledTimes(3);
      for (const call of bounds.mock.calls) expect(call).toEqual([owner, rect]);
      bounds.mockClear();
      expect(close).not.toHaveBeenCalled();
      expect(open).not.toHaveBeenCalled();

      await NodeFSP.writeFile(ledgerPath, validLedger);
      await expect(app.handle({ action: "bounds", id, rect }, owner)).resolves.toEqual({});
      expect(bounds).toHaveBeenCalledExactlyOnceWith(owner, rect);
      await expect(app.handle({ action: "open", id }, owner)).resolves.toEqual({
        version: "saved",
      });
      expect(open).toHaveBeenCalledExactlyOnceWith(owner);
      await expect(resolveActive()).resolves.toMatchObject({ id: "saved" });

      mode = "revoked";
      await expect(app.handle({ action: "open", id }, owner)).rejects.toThrow("A mod was blocked");
      await expect(app.handle({ action: "bounds", id, rect }, owner)).resolves.toMatchObject({
        blocked: true,
      });
      expect(hide).toHaveBeenLastCalledWith(session);
      expect(bounds).toHaveBeenCalledTimes(1);
      if (id === "hyperframes") {
        expect(close).toHaveBeenCalledExactlyOnceWith({ confirm: true, expectedSession: session });
        expect(open).toHaveBeenCalledOnce();
      } else {
        expect(close).not.toHaveBeenCalled();
      }
    } finally {
      await app.dispose();
    }
  },
);

it.each([true, false])(
  "only skips the prompt after a blocked first document (already served %s)",
  async (served) => {
    const id = "figcraft",
      sha = "b".repeat(64);
    let current: string | undefined = "blocked";
    editorHooks.wrap = (editions) => ({
      ...editions,
      activeDist: async () =>
        current ? { id: current, dir: "fixture", preview: false } : undefined,
      modVersion: async () => current,
      rollbackVersion: async () => undefined,
      rollback: async () => {
        current = undefined;
        return editions.status(id);
      },
    });
    await using app = await fixture();
    if (served) await app.editorEdition(id, "");
    await NodeFSP.writeFile(
      NodePath.join(app.root, "community-mods.json"),
      JSON.stringify({
        installed: [{ app: id, sha, title: "Shape", edition: current }],
        lastRevoked: [sha],
      }),
    );
    await expect(app.editorEdition(id, "")).rejects.toThrow("A mod was blocked");
    const result = await app.handle({ action: "editorRollback", id, reviewedDigest: sha });
    expect("blockedBeforeOpen" in result && result.blockedBeforeOpen).toBe(!served);
  },
);
it("reports offline and unverified History checks directly", async () => {
  const { ModCheckUnavailable } = await import("./CommunitySafety.ts");
  const { CheckpointUnverifiedError } = await import("./Checkpoints.ts");
  let issue: Error = new ModCheckUnavailable({ message: "Could not check", cause: undefined });
  editorHooks.wrap = (editions) => ({
    ...editions,
    ensureTools: async () => {},
    restoreCheckpoint: async () => {
      throw issue;
    },
  });
  await using app = await fixture();
  const restore = () =>
    app.handle(
      { action: "editorCheckpointRestore", id: "excalidraw", checkpointId: "a".repeat(40) },
      windowOwner(),
    );
  await expect(restore()).resolves.toEqual({ restoreIssue: "offline" });
  issue = new CheckpointUnverifiedError();
  await expect(restore()).resolves.toEqual({ restoreIssue: "unverified" });
});

it("distinguishes a blocked history version from a failed restore", async () => {
  const { BlockedModError } = await import("./CommunitySafety.ts");
  editorHooks.wrap = (editions) => ({
    ...editions,
    ensureTools: async () => {},
    restoreCheckpoint: async () => {
      throw BlockedModError.blocked();
    },
  });
  await using app = await fixture();
  await expect(
    app.handle(
      { action: "editorCheckpointRestore", id: "excalidraw", checkpointId: "b".repeat(40) },
      windowOwner(),
    ),
  ).resolves.toEqual({ restoreBlocked: true });
});
it("hides a withdrawn native preview before its pending record is cleared", async () => {
  const id = "hyperframes";
  const sha = "a".repeat(64);
  editorHooks.wrap = (editions) => ({
    ...editions,
    previewActive: () => true,
    discard: async () => editions.status(id),
  });
  using studio = vi.spyOn(HyperFrames, "createHyperFrames");
  await using app = await fixture();
  const tab = studio.mock.results[0]!.value as ReturnType<typeof HyperFrames.createHyperFrames>;
  const token = Symbol("preview");
  using session = vi.spyOn(tab, "sessionToken").mockReturnValue(token);
  using hide = vi.spyOn(tab, "hideSession");
  await NodeFSP.writeFile(
    NodePath.join(app.root, "community-mods.json"),
    JSON.stringify({
      installed: [],
      pending: { [id]: { sha, title: "Theme" } },
      lastRevoked: [sha],
    }),
  );
  await app.handle({ action: "editorDiscard", id }, windowOwner());
  expect(session).toHaveBeenCalled();
  expect(hide).toHaveBeenCalledWith(token);
});
it.each(["editorRollback", "editorCheckpointRestore"] as const)(
  "hides the running withdrawn tab on %s without closing unsaved work",
  async (action) => {
    const id = "hyperframes";
    const sha = "d".repeat(64);
    let current: string | undefined = "blocked";
    editorHooks.wrap = (editions) => ({
      ...editions,
      ensureTools: async () => {},
      modVersion: async () => current,
      rollback: async () => {
        current = undefined;
        return editions.status(id);
      },
      restoreCheckpoint: async () => {
        current = undefined;
        return editions.status(id);
      },
    });
    using studio = vi.spyOn(HyperFrames, "createHyperFrames");
    await using app = await fixture();
    const owner = windowOwner();
    const tab = studio.mock.results[0]!.value as ReturnType<typeof HyperFrames.createHyperFrames>;
    const token = Symbol("old");
    using session = vi.spyOn(tab, "sessionToken").mockReturnValue(token);
    using hide = vi.spyOn(tab, "hideSession");
    using close = vi.spyOn(tab, "close").mockResolvedValue(true);
    await NodeFSP.writeFile(
      NodePath.join(app.root, "community-mods.json"),
      JSON.stringify({
        installed: [{ app: id, sha, title: "Hidden", edition: "blocked" }],
        lastRevoked: [sha],
      }),
    );
    await app.handle({ action, id, checkpointId: "original" }, owner);
    expect(current).toBeUndefined();
    expect(hide).toHaveBeenCalledWith(token);
    expect(close).not.toHaveBeenCalled();
    expect(session).toHaveBeenCalled();
    await expect(
      app.handle({ action: "bounds", id, rect: { x: 0, y: 0, width: 400, height: 300 } }, owner),
    ).resolves.toMatchObject({ blocked: true });
  },
);
it("hides a withdrawn session before Undo replaces an adapted Store mod", async () => {
  const appId = "hyperframes";
  const digest = editorSourceById(appId)!.reviewedPatchSha256!;
  const id = appId + ":" + digest;
  let installed = true;
  using studio = vi.spyOn(HyperFrames, "createHyperFrames");
  editorHooks.wrap = (editions) => ({
    ...editions,
    reviewedIds: async () => [appId],
    batchPatch: async (app, sha) =>
      app === appId && sha === digest
        ? {
            text: "Narration",
            installed,
            prepared: true,
            drift: false,
            blocked: undefined,
            undo: installed ? [id] : undefined,
          }
        : undefined,
    prepare: async () => "workspace",
    ensureReviewed: async () => {},
    applyReviewed: async (_, change) => {
      if (change.operation === "undo") installed = false;
    },
  });
  await using app = await fixture();
  const owner = windowOwner();
  const tab = studio.mock.results[0]!.value as ReturnType<typeof HyperFrames.createHyperFrames>;
  const token = Symbol("active");
  using _session = vi.spyOn(tab, "sessionToken").mockReturnValue(token);
  using hide = vi.spyOn(tab, "hideSession");
  using close = vi.spyOn(tab, "close").mockResolvedValue(true);
  const sha = "a".repeat(64);
  await NodeFSP.writeFile(
    NodePath.join(app.root, "community-mods.json"),
    JSON.stringify({
      installed: [{ app: appId, sha, title: "Theme" }],
      lastRevoked: [sha],
    }),
  );
  await app.handle({ action: "reviewedList" }, owner);
  await app.handle({ action: "reviewedUndo", ids: [appId] }, owner);
  await vi.waitFor(() => expect(installed).toBe(false));
  expect(hide).toHaveBeenCalledExactlyOnceWith(token);
  expect(close).not.toHaveBeenCalled();
});

it("reports active trial withdrawal by commit before Keep without treating a clean trial as blocked", async () => {
  await using app = await fixture();
  const id = "excalidraw";
  const revision = "e".repeat(40);
  for (const blocked of [false, true]) {
    await NodeFSP.writeFile(
      NodePath.join(app.root, "community-mods.json"),
      JSON.stringify({
        pending: { [id]: { title: "Footer", revision, sha: "d".repeat(64) } },
        installed: [],
        lastRevoked: blocked ? [revision] : [],
      }),
    );
    await expect(
      app.handle({ action: "modTrialBlocked", id }, windowOwner()),
    ).resolves.toMatchObject({ blocked });
  }
});

it("blocks a running trial on a new document load without blocking the saved edition", async () => {
  const id = "figcraft",
    revision = "1".repeat(40);
  let preview = true;
  editorHooks.wrap = (editions) => ({
    ...editions,
    activeDist: async () => ({ id: "fixture", dir: "fixture", preview }),
  });
  await using app = await fixture();
  await NodeFSP.writeFile(
    NodePath.join(app.root, "community-mods.json"),
    JSON.stringify({
      pending: { [id]: { title: "Theme", sha: "b".repeat(64), revision } },
      installed: [],
      lastRevoked: [revision],
    }),
  );
  await expect(app.editorEdition(id)).rejects.toThrow("blocked");
  preview = false;
  await expect(app.editorEdition(id)).resolves.toMatchObject({ id: "fixture" });
});

it("checks a withdrawn commit before handing saved files to native tabs", async () => {
  let edition: "saved" | "original" | "none" = "saved";
  editorHooks.wrap = (editions) => ({
    ...editions,
    activeDist: async () =>
      edition === "none"
        ? undefined
        : { dir: "fixture", id: edition, preview: false, original: edition === "original" },
  });
  using studio = vi.spyOn(HyperFrames, "createHyperFrames");
  using code = vi.spyOn(OpenCode, "createOpenCode");
  using isolated = vi.spyOn(Isolated, "createIsolatedEditorTab");
  await using app = await fixture();
  const revision = "b".repeat(40);
  const ids = ["hyperframes", "opencode", "actual-budget", "affine", "pireel", "opendaw"];
  await NodeFSP.writeFile(
    NodePath.join(app.root, "community-mods.json"),
    JSON.stringify({
      installed: ids.map((app) => ({ app, revision, sha: "a".repeat(64), title: "Compact" })),
      lastRevoked: [revision],
    }),
  );
  const resolve = [
    studio.mock.calls[0]![1]!.activeFrontendDist!,
    code.mock.calls[0]![1]!.activeFrontendDist!,
    ...isolated.mock.calls.map(([options]) => options.activeDist),
  ];
  expect(resolve).toHaveLength(ids.length);
  for (const active of resolve) await expect(active()).rejects.toThrow("A mod was blocked");
  edition = "none";
  for (const active of resolve) await expect(active()).resolves.toBeUndefined();
  edition = "original";
  for (const active of resolve) await expect(active()).resolves.toMatchObject({ original: true });
  const tab = studio.mock.results[0]!.value as ReturnType<typeof HyperFrames.createHyperFrames>;
  const token = Symbol("stock");
  using session = vi.spyOn(tab, "sessionToken").mockReturnValue(token);
  using opened = vi.spyOn(tab, "open").mockResolvedValue({ version: "stock" });
  using close = vi.spyOn(tab, "close").mockResolvedValue(true);
  await resolve[0]!();
  const owner = windowOwner();
  const open = () => app.handle({ action: "open", id: "hyperframes" }, owner);
  await expect(open()).resolves.toMatchObject({ version: "stock" });
  expect(close).not.toHaveBeenCalled();
  const saved = Symbol("saved");
  session.mockReturnValue(saved);
  await expect(app.editorEdition("hyperframes")).resolves.toMatchObject({ id: "original" });
  edition = "saved";
  await expect(open()).rejects.toThrow("A mod was blocked");
  expect(close).toHaveBeenCalledWith({ confirm: true, expectedSession: saved });
  expect(opened).toHaveBeenCalledOnce();
});

it("blocks withdrawn kept editions on phone, MailCraft and update paths without blocking the original", async () => {
  using _platform = vi.spyOn(HostProcess.Platform, "defaultValue").mockReturnValue("darwin");
  await using root = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "withdrawn-"));
  const revision = "b".repeat(40);
  const installed = ["excalidraw", "jspaint", "t3", "mailcraft", "posthog"].map((app) => ({
    app,
    revision,
    sha: "a".repeat(64),
    title: "Compact",
    edition: "saved",
  }));
  await NodeFSP.writeFile(
    NodePath.join(root.path, "community-mods.json"),
    JSON.stringify({ installed }),
  );
  const update = vi.fn(async () => {});
  let original = false;
  const phoneAssets = vi.fn(async () => new Map<string, Buffer>());
  desktop.phoneVersion.mockResolvedValue("saved");
  editorHooks.wrap = (editions) => ({
    ...editions,
    modVersion: async () => "saved",
    activeDist: async () => ({
      dir: "fixture",
      id: original ? "stock" : "saved",
      preview: false,
      original,
    }),
    status: async (id) => ({
      ...(await editions.status(id)),
      saved: true,
      version: "2",
      updatePending: true,
    }),
    upgrade: update,
    phoneAssets,
  });
  const transport = vi.fn(async () => ({ status: 200, json: { revoked: [revision] } }));
  const app = createSourceLauncher(
    root.path,
    "t3code://app",
    undefined,
    true,
    undefined,
    undefined,
    transport,
    undefined,
    undefined,
    undefined,
    undefined,
    async () => new Response(),
  );
  try {
    const owner = windowOwner();
    await app.handle({ action: "open" }, owner);
    desktop.status.mockResolvedValueOnce({ saved: true, updatePending: true });
    await desktop.onOpen.mock.calls[0]![0]();
    desktop.status
      .mockResolvedValueOnce({ saved: true, updatePending: false })
      .mockResolvedValueOnce({ saved: true, updatePending: true });
    await expect(app.handle({ action: "upgrade", background: true }, owner)).resolves.toMatchObject(
      { applied: false },
    );
    desktop.status.mockResolvedValueOnce({ saved: true, updatePending: true });
    await expect(app.handle({ action: "upgrade" }, owner)).rejects.toThrow("A mod was blocked");
    expect(desktop.upgrade).not.toHaveBeenCalled();
    for (const id of ["excalidraw", "jspaint", "posthog", "t3"]) {
      transport.mockClear();
      await expect(
        app.phoneApps.open({
          id,
          version: "saved",
          channel: NodeCrypto.randomBytes(20).toString("hex"),
        }),
      ).rejects.toThrow("Cannot open this saved app");
      expect(transport).toHaveBeenCalledOnce();
    }
    expect(phoneAssets).not.toHaveBeenCalled();
    for (const action of [
      "mailcraftLaunch",
      "mailcraftChooseMailbox",
      "mailcraftBringMail",
      "mailcraftPreviousMailbox",
    ] as const)
      await expect(app.handle({ action, mailboxId: "a".repeat(32) }, owner)).rejects.toThrow(
        "A mod was blocked",
      );
    const id = "excalidraw";
    for (const automatic of [true, false])
      await expect(
        app.beforeEditorUpgrade({
          id,
          from: { version: "1", sha256: "a".repeat(64) },
          to: { version: "2", sha256: "b".repeat(64) },
          automatic,
        }),
      ).rejects.toThrow("A mod was blocked");
    expect(update).not.toHaveBeenCalled();
    await expect(app.editorEdition(id)).rejects.toThrow("A mod was blocked");
    original = true;
    await expect(app.editorEdition(id)).resolves.toMatchObject({ id: "stock" });
  } finally {
    desktop.phoneVersion.mockReset();
    await app.dispose();
  }
});

it("reports automatic replay failures without prompting, so the schedule can retry", async () => {
  await using app = await fixture();
  const owner = windowOwner();
  await app.handle({ action: "open" }, owner);
  const run = desktop.onOpen.mock.calls[0]![0];
  desktop.status.mockResolvedValueOnce({ saved: true, updatePending: true });
  desktop.upgrade.mockRejectedValueOnce(new Error("build failed"));
  await expect(run()).resolves.toBe(false);
  expect(desktop.upgrade).not.toHaveBeenCalled();
  expect(owner.send).toHaveBeenCalledWith("desktop:launcher-t3-update", "automatic");
  desktop.status
    .mockResolvedValueOnce({ saved: true, updatePending: false })
    .mockResolvedValueOnce({ saved: true, updatePending: true });
  await expect(app.handle({ action: "upgrade", background: true }, owner)).resolves.toMatchObject({
    applied: false,
  });
  expect(desktop.upgrade).toHaveBeenCalledWith(true);
  expect(desktop.ensureTools).not.toHaveBeenCalled();
  expect(desktop.stop).not.toHaveBeenCalled();
});

it("recovers the working guest on preview failure and does not allow saving it", async () => {
  await using app = await fixture();
  await app.handle({ action: "open" });
  desktop.load.mockRejectedValueOnce(new Error("bad preview"));
  await expect(app.handle({ action: "preview", reviewedPatch: "diff" })).rejects.toThrow(
    "bad preview",
  );
  expect(desktop.stop).toHaveBeenCalledOnce();
  expect(desktop.load).toHaveBeenLastCalledWith("stock");
  await expect(app.handle({ action: "save" })).rejects.toThrow("Preview");
});
it("honors a tab close while preparing and permits a later cold open", async () => {
  await using app = await fixture();
  await app.handle({ action: "open" });
  const gate = Promise.withResolvers<string>();
  desktop.prepare.mockReturnValueOnce(gate.promise);
  const wait = app.handle({ action: "prepare" });
  await expect(app.handle({ action: "open" })).rejects.toThrow("in progress");
  await app.handle({ action: "close" });
  expect(desktop.dispose).toHaveBeenCalledOnce();
  gate.resolve("managed");
  await wait;
  expect(desktop.stop).toHaveBeenCalledOnce();
  await app.handle({ action: "open" });
  expect(desktop.open).toHaveBeenCalledTimes(2);
});

it("requires the exact saved mod and a separate refresh to see approved changes", async () => {
  await using app = await fixture();
  const result = await app.handle({ action: "catalog" });
  if (!("mods" in result) || !Array.isArray(result.mods)) throw new Error("Missing starters");
  const starter: SourceMod = result.mods[0]!;
  const mod = {
    ...starter,
    name: "Slim sidebar",
    patch: starter.patch.replaceAll("chatRouteCommands.ts", "Changed.tsx"),
  };
  expect(desktop.list).not.toHaveBeenCalled();
  await expect(app.handle({ action: "submit", mod })).rejects.toThrow("changed");
  expect(desktop.submit).not.toHaveBeenCalled();
  desktop.shareDiff.mockResolvedValueOnce(mod.patch);
  await expect(app.handle({ action: "submit", mod })).resolves.toHaveProperty("location");
  expect(desktop.submit).toHaveBeenCalledWith(mod);
  expect(await app.handle({ action: "catalog" })).toEqual(result);
  desktop.list.mockResolvedValueOnce([
    starter,
    mod,
    { ...mod, base: "a".repeat(40), patch: "other" },
  ]);
  desktop.navigation.mockReturnValueOnce({ previousPage: true });
  expect(await app.handle({ action: "sync", page: "next" })).toEqual({
    previousPage: true,
    base: starter.base,
    mods: [...result.mods, mod],
    editorPatches: [
      "affine",
      "actual-budget",
      "opendaw",
      "figcraft",
      "photocraft",
      "pdfcraft",
      "deckcraft",
      "wordcraft",
      "designcraft",
      "cadcraft",
      "filmcraft",
      "soundcraft",
      "materialcraft",
      "effectcraft",
      "gridcraft",
      "notecraft",
      "mailcraft",
      "vectorcraft",
      "lightcraft",
      "solidcraft",
      "texturecraft",
      "excalidraw",
      "squoosh",
      "super-productivity",
      "hyperframes",
      "posthog",
      "opencode",
      "openpencil",
      "opendesign",
      "openslide",
      "presenton",
      "pireel",
      "jspaint",
      "univer",
    ],
    installedPatches: [],
  });
  expect(desktop.list).toHaveBeenCalledWith("next");
});

it("saves a public proposal, then opens the contributor's own GitHub upload", async () => {
  const opened = vi.fn(async (_url: string) => {});
  await using app = await fixture(opened);
  const starter = (await import("./SourceModStore.ts")).createSourceModStore().list()[0]!;
  const mod = { ...starter, patch: starter.patch.replaceAll("chatRouteCommands.ts", "Custom.tsx") };
  const upload = `https://github.com/BuilderIO/agent-native/upload/main/community-mods/t3/${mod.base}`;
  desktop.proposalOnly = true;
  desktop.submit.mockResolvedValueOnce(upload);
  try {
    // Cancelling the save dialog sends nothing and opens no page.
    desktop.shareDiff.mockResolvedValueOnce(mod.patch);
    await expect(app.handle({ action: "submit", mod })).resolves.toEqual({});
    expect(desktop.submit).not.toHaveBeenCalled();
    expect(opened).not.toHaveBeenCalled();

    const file = NodePath.join(app.root, "proposal.t3mod.json");
    desktop.shareDiff.mockResolvedValueOnce(mod.patch);
    desktop.showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath: file });
    await expect(app.handle({ action: "submit", mod })).resolves.toEqual({
      location: upload,
      proposal: true,
    });
    expect(JSON.parse(await NodeFSP.readFile(file, "utf8"))).toEqual(mod);
    expect(opened).toHaveBeenCalledExactlyOnceWith(upload);
  } finally {
    desktop.proposalOnly = false;
  }
});

it("checks a private import against the saved edition without publishing it in the catalog", async () => {
  await using sender = await fixture();
  await using recipient = await fixture();
  const starter = (await import("./SourceModStore.ts")).createSourceModStore().list()[0]!;
  const mod = { ...starter, patch: starter.patch.replaceAll("chatRouteCommands.ts", "Custom.tsx") };
  const file = NodePath.join(sender.root, "shared.t3mod.json");
  desktop.shareDiff.mockResolvedValueOnce(mod.patch);
  desktop.showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath: file });
  await sender.handle({ action: "export", mod });

  desktop.installedPatches.mockResolvedValueOnce([mod.patch]);
  desktop.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [file] });
  const result = await recipient.handle({ action: "import" });
  expect(result).toMatchObject({ item: mod, base: starter.base, installedPatches: [mod.patch] });
  expect(desktop.installedPatches).toHaveBeenLastCalledWith(expect.arrayContaining([mod.patch]));
  if (!("mods" in result) || !Array.isArray(result.mods)) throw new Error("Missing starters");
  expect(result.mods).not.toContainEqual(mod);
  await recipient.handle({ action: "catalog", mod });
  expect(desktop.installedPatches).toHaveBeenLastCalledWith(expect.arrayContaining([mod.patch]));
  const legacy = { ...mod, base: "0".repeat(40) };
  await NodeFSP.writeFile(file, JSON.stringify(legacy));
  desktop.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [file] });
  await expect(recipient.handle({ action: "import" })).resolves.toMatchObject({
    item: legacy,
    base: starter.base,
    installedPatches: [],
  });
  expect(desktop.installedPatches).toHaveBeenLastCalledWith(
    expect.not.arrayContaining([mod.patch]),
  );
  await expect(recipient.handle({ action: "apply", mod: legacy })).rejects.toThrow(
    "another version",
  );
  await expect(recipient.handle({ action: "import" })).resolves.toEqual({});
  expect(desktop.list).not.toHaveBeenCalled();
  expect(desktop.prepare).not.toHaveBeenCalled();
  expect(desktop.apply).not.toHaveBeenCalled();
});

it("records only a kept, exact catalog application, never a preview or edited draft", async () => {
  vi.stubEnv("AGENT_NATIVE_MOD_CATALOG_GIT_DIR", "/isolated-catalog");
  try {
    await using app = await fixture();
    const starter = (await import("./SourceModStore.ts")).createSourceModStore().list()[0]!;
    const mod = {
      ...starter,
      patch: starter.patch.replaceAll("chatRouteCommands.ts", "Other.tsx"),
    };
    desktop.list.mockResolvedValueOnce([mod]);
    await app.handle({ action: "sync" });
    async function apply(item: SourceMod, reviewedPatch = "normalized Git diff") {
      desktop.diff.mockResolvedValueOnce("").mockResolvedValueOnce("normalized Git diff");
      await app.handle({ action: "apply", mod: item });
      await app.handle({ action: "preview", reviewedPatch });
    }
    await apply(starter);
    await app.handle({ action: "save" });
    await apply(mod, "another edit");
    await app.handle({ action: "save" });
    await apply(mod);
    desktop.save.mockRejectedValueOnce(new Error("draft changed"));
    await expect(app.handle({ action: "save" })).rejects.toThrow("draft changed");
    expect(desktop.installed).not.toHaveBeenCalled();
    await app.handle({ action: "save" });
    expect(desktop.installed).toHaveBeenCalledExactlyOnceWith(mod);
  } finally {
    vi.unstubAllEnvs();
  }
});

it.each([sidebar, sidebarV2, previousSidebar])(
  "returns the saved Sidebar for a stale preview request ($name)",
  async (saved) => {
    await using app = await fixture();
    await app.handle({ action: "open" });
    desktop.installedPatches.mockImplementationOnce(async (patches) =>
      patches.filter((patch) => patch === saved.patch),
    );
    await expect(app.handle({ action: "apply", mod: validate(sidebar) })).resolves.toMatchObject({
      item: { patch: saved.patch },
      installedPatches: [saved.patch],
    });
    expect(desktop.apply).not.toHaveBeenCalled();
    expect(desktop.preview).not.toHaveBeenCalled();
    expect(desktop.open).toHaveBeenCalledTimes(1);
    expect(desktop.stop).not.toHaveBeenCalled();
  },
);

it("leaves a duplicate or dirty apply untouched", async () => {
  await using app = await fixture();
  const mod = (await import("./SourceModStore.ts")).createSourceModStore().list()[0]!;
  desktop.installedPatches.mockResolvedValueOnce([mod.patch]);
  await expect(app.handle({ action: "apply", mod })).resolves.toMatchObject({
    installedPatches: [mod.patch],
  });
  desktop.diff.mockResolvedValueOnce("agent changes");
  await expect(app.handle({ action: "apply", mod })).rejects.toThrow("draft");
  expect(desktop.apply).not.toHaveBeenCalled();
  desktop.diff.mockResolvedValueOnce("").mockResolvedValueOnce("normalized Git diff");
  await expect(app.handle({ action: "apply", mod })).resolves.toEqual({
    patch: "normalized Git diff",
    matchesMod: true,
  });
  expect(desktop.apply).toHaveBeenCalledWith(mod.patch, true);
  desktop.diff.mockResolvedValueOnce("").mockResolvedValueOnce("interleaved agent edit");
  await expect(app.handle({ action: "apply", mod })).resolves.toEqual({
    patch: "interleaved agent edit",
    matchesMod: false,
  });
});
it("restores the working version if an upgrade builds but the guest cannot load", async () => {
  await using app = await fixture();
  await app.handle({ action: "open" });
  desktop.status.mockResolvedValueOnce({ saved: true, updatePending: true });
  desktop.current.mockResolvedValueOnce("replayed").mockResolvedValueOnce("previous");
  desktop.macExists.mockResolvedValueOnce(true);
  desktop.load.mockRejectedValueOnce(new Error("load failed"));
  desktop.rollback.mockResolvedValueOnce("previous");
  await app.handle({ action: "upgrade" });
  expect(desktop.rollback).toHaveBeenCalledWith("replayed");
  expect(desktop.load).toHaveBeenLastCalledWith("previous");
  expect(desktop.syncMac).toHaveBeenCalledExactlyOnceWith("/fixture/app-data", {
    clientDir: "previous",
  });
  expect(await app.handle({ action: "status" })).toHaveProperty("updateError", expect.any(String));
});
it("keeps a replayed edition and makes one attempt when the runtime download fails", async () => {
  await using app = await fixture();
  desktop.current.mockResolvedValueOnce("replayed").mockResolvedValueOnce("replayed");
  desktop.open.mockRejectedValueOnce(new Error("T3 download failed (503)."));
  await expect(app.handle({ action: "open" })).rejects.toThrow("503");
  expect(desktop.open).toHaveBeenCalledOnce();
  expect(desktop.load).not.toHaveBeenCalled();
  expect(desktop.rollback).not.toHaveBeenCalled();
  await app.handle({ action: "open" });
  expect(desktop.open).toHaveBeenLastCalledWith("replayed", expect.anything());
  expect(desktop.load).toHaveBeenCalledOnce();
});

it("leaves a kept edition in place when the profile is locked and forwards explicit retry", async () => {
  await using app = await fixture();
  desktop.current.mockResolvedValueOnce("saved").mockResolvedValueOnce("saved");
  desktop.open.mockRejectedValueOnce(
    Object.assign(new Error("profile locked"), { code: "already-running" }),
  );
  await expect(app.handle({ action: "open" })).rejects.toThrow("profile locked");
  expect(desktop.rollback).not.toHaveBeenCalled();
  await app.handle({ action: "open", retryStartup: true });
  expect(desktop.open).toHaveBeenLastCalledWith("saved", {
    retryStartup: true,
    deferMacAgents: false,
  });
});
it("falls back to stock if the saved guest cannot launch and protects the draft", async () => {
  await using app = await fixture();
  desktop.current.mockResolvedValueOnce("saved");
  desktop.load.mockRejectedValueOnce(new Error("load failed"));
  desktop.rollback.mockRejectedValueOnce(new Error("draft"));
  await app.handle({ action: "open" });
  expect(desktop.load).toHaveBeenLastCalledWith("stock");
});
it("upgrades a reviewed pin and reloads an open guest only on explicit activation", async () => {
  await using app = await fixture();
  await app.handle({ action: "open" });
  desktop.status.mockResolvedValueOnce({ saved: false, updatePending: true });
  await app.handle({ action: "upgrade" });
  expect(desktop.upgrade).toHaveBeenCalledOnce();
  expect(desktop.upgrade).toHaveBeenCalledWith(false);
  expect(desktop.load).toHaveBeenCalledTimes(2);
  desktop.status.mockResolvedValueOnce({ saved: false, updatePending: true });
  desktop.upgrade.mockRejectedValueOnce(new Error("conflict"));
  await expect(app.handle({ action: "upgrade" })).rejects.toThrow("conflict");
  expect(desktop.load).toHaveBeenCalledTimes(2);
  expect(await app.handle({ action: "status" })).toHaveProperty("updateError");
});
it("checks the matching GitHub web revision on Preview, Keep, Open and agent verification without blocking offline use or removal", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "web-withdrawal-"),
  );
  const apps = createLocalApps(NodePath.join(tmp.path, "projects"));
  const { id, workspace } = await apps.create();
  await NodeFSP.writeFile(NodePath.join(workspace, "public/index.html"), "<p>Timer</p>");
  const revision = "a".repeat(40);
  const pending = "b".repeat(40);
  const meta = { repo: "maya/timer", revision, pinned: false, isPrivate: false };
  await apps.setGithub(id, meta);
  let revoked: string[] = [];
  let online = false;
  const transport = vi.fn(async () => {
    if (!online) throw new Error("offline");
    return { status: 200, json: { revoked } };
  });
  const launch = () =>
    createSourceLauncher(
      tmp.path,
      "t3code://app",
      () => undefined,
      true,
      undefined,
      undefined,
      transport,
    );
  const app = launch();
  try {
    const preview = { action: "localPreview", id } as const;
    const open = { action: "localOpen", id } as const;
    const { url } = (await app.handle(preview)) as { url: string };
    const keep = { action: "localSave", id, reviewedUrl: url } as const;
    online = true;
    revoked = [revision];
    await expect(app.handle(keep)).rejects.toThrow("blocked");
    await expect(app.handle(preview)).rejects.toThrow("blocked");
    await expect(app.handle({ action: "localVerify", workspace })).rejects.toThrow("blocked");
    expect((await app.serve(new Request(url))).ok).toBe(false);
    revoked = [];
    await app.handle(keep);
    online = false;
    const saved = (await app.handle(open)) as { url: string };
    expect(saved.url).toContain("-saved.");
    online = true;
    await apps.setGithub(id, { ...meta, pending });
    revoked = [pending];
    await expect(app.handle(preview)).rejects.toThrow("app update was blocked");
    await expect(app.handle(keep)).rejects.toThrow("app update was blocked");
    transport.mockClear();
    await expect(app.handle(open)).resolves.toMatchObject({ url: saved.url });
    expect((await app.serve(new Request(saved.url))).ok).toBe(true);
    expect((await app.serve(new Request(new URL("/next", saved.url)))).ok).toBe(true);
    expect(transport).not.toHaveBeenCalled();
    revoked = [revision, pending];
    await expect(app.handle(preview)).rejects.toThrow("app revision was blocked");
    await apps.setGithub(id, meta);
    revoked = [revision];
    await expect(app.handle(preview)).rejects.toThrow("app revision was blocked");
    await expect(app.handle(open)).rejects.toThrow("blocked");
    expect((await app.serve(new Request(saved.url))).ok).toBe(false);
  } finally {
    await app.dispose();
  }
  online = false;
  const restarted = launch();
  try {
    await expect(restarted.handle({ action: "localOpen", id })).rejects.toThrow("blocked");
    await apps.setGithub(id, { ...meta, isPrivate: true });
    transport.mockClear();
    await restarted.handle({ action: "localOpen", id });
    expect(transport).not.toHaveBeenCalled();
    await apps.setGithub(id, meta);
    await restarted.handle({ action: "localRemove", id });
    expect(await apps.list()).toEqual([]);
    expect(await NodeFSP.readFile(NodePath.join(workspace, "public/index.html"), "utf8")).toContain(
      "Timer",
    );
  } finally {
    await restarted.dispose();
  }
});

it("opens a created app through an isolated origin and persists exactly the previewed files", async () => {
  await using app = await fixture();
  const result = await app.handle({ action: "create" });
  if (
    !("workspace" in result) ||
    !("id" in result) ||
    typeof result.workspace !== "string" ||
    typeof result.id !== "string"
  )
    throw new Error("Expected local workspace");
  const { id, workspace } = result;
  const file = NodePath.join(workspace, "public", "index.html");
  await NodeFSP.writeFile(file, "<p>Hello!</p>");
  const candidate = await app.handle({ action: "localPreview", id });
  if (!("url" in candidate) || typeof candidate.url !== "string")
    throw new Error("Expected app preview.");
  await expect(app.handle({ action: "localSave", id })).rejects.toThrow("Preview");
  await app.handle({ action: "localSave", id, reviewedUrl: candidate.url });
  await app.handle({ action: "localRename", id, displayName: "My planner" });
  expect(await app.handle({ action: "localList" })).toMatchObject({
    apps: [{ id, name: "My planner" }],
  });
  const usage = NodePath.join(app.root, "usage", id + ".json");
  await expect(NodeFSP.stat(usage)).rejects.toMatchObject({ code: "ENOENT" });
  const reopened = await app.handle({ action: "localOpen", id });
  expect(JSON.parse(await NodeFSP.readFile(usage, "utf8"))).toMatchObject({
    lastOpenedAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
  });
  expect(reopened).toHaveProperty("url", expect.stringContaining(".localapp.invalid/"));
  expect(await app.handle({ action: "localList" })).toMatchObject({ apps: [{ id }] });
  await expect(
    app.handle({ action: "styleWorkspace", id: "figcraft", version: "unmounted" }),
  ).rejects.toThrow("Reopen");
  expect(desktop.open).not.toHaveBeenCalled();
});

it("exports a saved app into a chosen folder and imports a chosen folder as a draft", async () => {
  await using app = await fixture();
  await using target = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "export "));
  const created = await app.handle({ action: "create" });
  if (!("id" in created) || typeof created.id !== "string") throw new Error("Expected app");
  const { id } = created;
  expect(await app.handle({ action: "localImport" })).toEqual({});
  expect(await app.handle({ action: "localExport", id })).toEqual({});
  desktop.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [target.path] });
  await expect(app.handle({ action: "localExport", id })).rejects.toThrow("Save");
  await NodeFSP.writeFile(NodePath.join(String(created.workspace), "public/index.html"), "hi");
  const reviewed = await app.handle({ action: "localPreview", id });
  if (!("url" in reviewed)) throw new Error("Expected preview");
  await app.handle({ action: "localSave", id, reviewedUrl: reviewed.url });
  desktop.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [target.path] });
  const exported = await app.handle({ action: "localExport", id });
  if (!("path" in exported) || typeof exported.path !== "string") throw new Error("Expected path");
  desktop.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [exported.path] });
  const imported = await app.handle({ action: "localImport" });
  expect(imported).toMatchObject({
    id: expect.stringMatching(/^app-/),
    workspace: expect.any(String),
  });
  expect(imported).not.toHaveProperty("id", id);
});

it("keeps live conversations open when replaying an approved update in the background", async () => {
  await using app = await fixture();
  const owner = windowOwner();
  desktop.status.mockResolvedValueOnce({ saved: true, updatePending: true });
  await app.handle({ action: "open" }, owner);
  const due = desktop.onOpen.mock.calls[0]?.[0];
  expect(typeof due).toBe("function");
  if (!due) throw new Error("Missing on-open replay");
  await due();
  expect(desktop.upgrade).not.toHaveBeenCalled();
  await expect(
    app.handle({ action: "upgrade", background: true }, windowOwner()),
  ).resolves.toMatchObject({ applied: false });
  desktop.status
    .mockResolvedValueOnce({ saved: true, updatePending: false })
    .mockResolvedValueOnce({ saved: true, updatePending: true });
  await expect(app.handle({ action: "upgrade", background: true }, owner)).resolves.toMatchObject({
    applied: true,
  });
  await expect(app.handle({ action: "upgrade", background: true }, owner)).resolves.toMatchObject({
    applied: false,
  });
  expect(desktop.upgrade).toHaveBeenCalledExactlyOnceWith(true);
  expect(desktop.load).toHaveBeenCalledOnce();
  expect(desktop.stop).not.toHaveBeenCalled();
});

it("retries a missed standalone replacement when the source update already finished", async () => {
  await using app = await fixture();
  const owner = windowOwner();
  await app.handle({ action: "open" }, owner);
  const due = desktop.onOpen.mock.calls[0]![0];
  desktop.status.mockResolvedValueOnce({ saved: true, updatePending: false });
  desktop.current.mockResolvedValueOnce("combined").mockResolvedValueOnce("combined");
  desktop.macExists.mockResolvedValueOnce(true).mockResolvedValueOnce(true);
  desktop.macPending.mockResolvedValueOnce(true);
  await expect(due()).resolves.toBe(false);
  expect(desktop.buildMac).not.toHaveBeenCalled();
  desktop.status
    .mockResolvedValueOnce({ saved: true, updatePending: false })
    .mockResolvedValueOnce({ saved: true, updatePending: false });
  await app.handle({ action: "upgrade", background: true }, owner);
  expect(desktop.upgrade).not.toHaveBeenCalled();
  expect(desktop.buildMac.mock.calls[0]![0].native.clientDir).toBe("combined");
  expect(desktop.load).toHaveBeenCalledOnce();
});

it("emits no T3 replay success when automatic upgrade is skipped after rollback", async () => {
  await using app = await fixture();
  const owner = windowOwner();
  await app.handle({ action: "open" }, owner);
  const due = desktop.onOpen.mock.calls[0]?.[0];
  if (!due) throw new Error("Missing on-open replay");

  desktop.status.mockResolvedValueOnce({ saved: true, updatePending: true, skipAutomatic: true });
  await due();
  expect(desktop.upgrade).not.toHaveBeenCalled();
  expect(owner.send).not.toHaveBeenCalledWith("desktop:launcher-t3-update", "succeeded");

  desktop.status.mockResolvedValueOnce({ saved: true, updatePending: true });
  desktop.upgrade.mockResolvedValueOnce("skipped");
  await due();
  desktop.status
    .mockResolvedValueOnce({ saved: true, updatePending: false })
    .mockResolvedValueOnce({ saved: true, updatePending: true });
  await app.handle({ action: "upgrade", background: true }, owner);
  expect(desktop.upgrade).toHaveBeenCalledWith(true);
  expect(owner.send).not.toHaveBeenCalledWith("desktop:launcher-t3-update", "succeeded");
});
it("allows projects on other desktop platforms but blocks T3 before starting a CLI", async () => {
  await using root = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "launcher-desktop-"),
  );
  const launcher = createSourceLauncher(root.path, "t3code://app", () => undefined, false);
  try {
    expect(await launcher.handle({ action: "create" })).toHaveProperty("workspace");
    await expect(launcher.handle({ action: "open" })).rejects.toThrow("macOS or Linux");
    expect(desktop.open).not.toHaveBeenCalled();
  } finally {
    await launcher.dispose();
  }
});

it("keeps portable Windows tabs and mod choices available across restart", async () => {
  await using root = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "windows tabs "),
  );
  using _platform = vi.spyOn(HostProcess.Platform, "defaultValue").mockReturnValue("win32");
  const start = () => createSourceLauncher(root.path, "t3code://app", () => undefined, false);
  const first = start();
  const id = "graphviz";
  const modId = "trace-branch";
  try {
    for (const app of [
      id,
      "svgedit",
      "mermaid",
      "stackedit",
      "drawdb",
      "chrome-devtools",
      "storybook",
    ])
      await expect(first.handle({ action: "close", id: app })).resolves.toEqual({ closed: true });
    await expect(first.handle({ action: "close", id: "openclaw" })).rejects.toThrow();
    await first.handle({ action: "localWebSetMod", id, modId, enabled: true });
  } finally {
    await first.dispose();
  }
  const second = start();
  try {
    expect(await second.handle({ action: "localWebMods", id })).toMatchObject({
      localWebMods: expect.arrayContaining([expect.objectContaining({ id: modId, enabled: true })]),
    });
    await second.handle({ action: "localWebRemove", id });
    expect(await second.handle({ action: "localWebMods", id })).toMatchObject({
      localWebMods: expect.arrayContaining([
        expect.objectContaining({ id: modId, enabled: false }),
      ]),
    });
  } finally {
    await second.dispose();
  }
});

it("allows Intel tab teardown without opening the unsupported T3 guest when disabled", async () => {
  await using root = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "intel-tabs-"));
  using _platform = vi.spyOn(HostProcess.Platform, "defaultValue").mockReturnValue("darwin");
  using _arch = vi.spyOn(HostProcess.Architecture, "defaultValue").mockReturnValue("x64");
  const launcher = createSourceLauncher(root.path, "t3code://app", () => undefined, false);
  try {
    for (const id of ["hyperframes", "plannotator", "opencode"])
      await expect(launcher.handle({ action: "close", id })).resolves.toEqual({ closed: true });
    for (const action of ["studioRemove", "reviewRemove", "opencodeRemove"] as const)
      await expect(launcher.handle({ action })).resolves.toEqual({});
    await expect(launcher.handle({ action: "open" })).rejects.toThrow("macOS or Linux");
    expect(desktop.open).not.toHaveBeenCalled();
  } finally {
    await launcher.dispose();
  }
});

it.each([
  { label: "Intel Mac", platform: "darwin" as const, arch: "x64" as const, macTools: true },
  { label: "Linux x64", platform: "linux" as const, arch: "x64" as const, macTools: false },
])(
  "enables T3 mods on $label without enabling Apple-silicon-only apps",
  async ({ platform, arch, macTools }) => {
    await using root = await NodeFSP.mkdtempDisposable(
      NodePath.join(NodeOS.tmpdir(), "t3-host-scope-"),
    );
    using _platform = vi.spyOn(HostProcess.Platform, "defaultValue").mockReturnValue(platform);
    using _arch = vi.spyOn(HostProcess.Architecture, "defaultValue").mockReturnValue(arch);
    const launcher = createSourceLauncher(
      root.path,
      "t3code://app",
      () => undefined,
      true,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      false,
    );
    try {
      await expect(launcher.handle({ action: "status" })).resolves.toMatchObject({
        saved: false,
      });
      await expect(launcher.handle({ action: "catalog" })).resolves.toMatchObject({
        mods: expect.any(Array),
      });
      await expect(launcher.handle({ action: "blenderStatus" })).resolves.toMatchObject({
        blender: { supported: false },
      });
      await expect(launcher.handle({ action: "appflowyStatus" })).resolves.toMatchObject({
        appflowy: { supported: false },
      });
      await expect(launcher.handle({ action: "dbeaverStatus" })).resolves.toMatchObject({
        dbeaver: { supported: false },
      });
      await expect(launcher.handle({ action: "mailspringStatus" })).resolves.toMatchObject({
        mailspring: { supported: false },
      });
      await expect(
        launcher.handle({ action: "nativeExternalStatus", id: "zed" }),
      ).resolves.toMatchObject({
        nativeExternal: { supported: false },
      });
      await expect(launcher.handle({ action: "nativeWindow" })).rejects.toThrow("Apple silicon");
      await expect(launcher.handle({ action: "nativeSelection" })).rejects.toThrow("Apple silicon");
      if (macTools) {
        await expect(launcher.handle({ action: "close", id: "hyperframes" })).resolves.toEqual({
          closed: true,
        });
      } else {
        await expect(launcher.handle({ action: "close", id: "hyperframes" })).rejects.toThrow();
      }
    } finally {
      await launcher.dispose();
    }
  },
);

it("keeps style drafts separate and refuses to apply one to a newly installed release", async () => {
  await using root = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "launcher-style-"),
  );
  let release = "1.0";
  const launcher = createSourceLauncher(root.path, "t3code://app", () => release, false);
  const call = launcher.handle;
  try {
    const v = { id: "figcraft", version: release };
    const project = await call({ ...v, action: "styleWorkspace" });
    if (!("workspace" in project) || typeof project.workspace !== "string")
      throw new Error("Missing editor workspace");
    const css = "body { color: red; }\n";
    await NodeFSP.writeFile(NodePath.join(project.workspace, "mod.css"), css);
    const result = await call({ ...v, action: "stylePreview" });
    if (!("css" in result) || typeof result.css !== "string")
      throw new Error("Missing editor preview");
    expect(result.css).toContain("red");
    await expect(call({ ...v, action: "styleSave" })).rejects.toThrow("Preview");
    await expect(
      call({ ...v, action: "styleSave", reviewedCss: result.css }),
    ).resolves.toMatchObject({ saved: true, enabled: true });
    await expect(call({ ...v, id: "photocraft", action: "styleStatus" })).resolves.toMatchObject({
      saved: false,
    });
    release = "2.0";
    await expect(call({ ...v, action: "styleStatus" })).rejects.toThrow("Reopen");
    await expect(call({ ...v, version: release, action: "styleStatus" })).resolves.toMatchObject({
      needsReview: true,
    });
  } finally {
    await launcher.dispose();
  }
});

it("reports the host's active fallback runtime version on open and updates", async () => {
  await using app = await fixture();
  desktop.activeVersion.mockReturnValue("0.1.16-nightly.20261212.6106");
  desktop.status.mockResolvedValueOnce({
    checkedAt: 1,
    available: null,
    schedule: "weekly",
  } as never);
  expect(await app.handle({ action: "open" })).toEqual({
    version: "0.1.16-nightly.20261212.6106",
  });
  expect(await app.handle({ action: "updates" })).toMatchObject({
    version: "0.1.16-nightly.20261212.6106",
  });
});

it("probes Get without downloading Super Productivity and keeps plugins local after mods", async () => {
  await using root = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "local-"));
  const id = "super-productivity";
  const downloads = EditorStock.createStockDownloads(root.path);
  using _factory = vi.spyOn(EditorStock, "createStockDownloads").mockReturnValue(downloads);
  const ensure = vi.spyOn(downloads, "ensure").mockResolvedValue(undefined);
  const plugins = { dir: root.path, verifyAsset: () => true };
  let installed = false;
  editorHooks.wrap = (editions) => ({
    ...editions,
    originalPlugins: async () => plugins,
    activeDist: async () =>
      installed
        ? { dir: root.path, id: "edited", preview: false, version: editorSourceById(id)!.version }
        : undefined,
  });
  const app = createSourceLauncher(root.path);
  try {
    const probe = await app.handle({ action: "editorStock", id });
    expect(probe).not.toHaveProperty("editionUrl");
    installed = true;
    const edition = await app.editorEdition(id);
    if (!edition || !("bundledPlugins" in edition) || !edition.bundledPlugins)
      throw new Error("Missing plugins");
    await expect(edition.bundledPlugins()).resolves.toBe(plugins);
    expect(ensure).not.toHaveBeenCalled();
  } finally {
    await app.dispose();
  }
});

it("retries a failed Super Productivity plugin download in the same open edition", async () => {
  await using root = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "retry-"));
  const id = "super-productivity";
  const spec = editorSourceById(id)!;
  const stock = { dir: root.path, verifyAsset: () => true };
  const downloads = EditorStock.createStockDownloads(root.path);
  using _factory = vi.spyOn(EditorStock, "createStockDownloads").mockReturnValue(downloads);
  const ensure = vi
    .spyOn(downloads, "ensure")
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce(stock);
  editorHooks.wrap = (editions) => ({
    ...editions,
    activeDist: async () => ({
      dir: root.path,
      id: "saved",
      preview: false,
      version: spec.version,
    }),
  });
  const app = createSourceLauncher(root.path);
  try {
    const edition = await app.editorEdition(id);
    if (!edition || !("bundledPlugins" in edition) || !edition.bundledPlugins)
      throw new Error("Missing plugins");
    await expect(edition.bundledPlugins()).rejects.toThrow("offline");
    await expect(edition.bundledPlugins()).resolves.toBe(stock);
    expect(ensure).toHaveBeenCalledTimes(2);
  } finally {
    await app.dispose();
  }
});

async function damagedEdition(root: string, id: string) {
  const dir = NodePath.join(root, "editor-source", id);
  async function seed(build: string) {
    const hash = NodeCrypto.createHash("sha256");
    const dist = NodePath.join(dir, build, "dist");
    await NodeFSP.mkdir(dist, { recursive: true });
    for (const file of ["app.css", "app.js", "index.html"]) {
      const data = build + "/" + file;
      await NodeFSP.writeFile(NodePath.join(dist, file), data);
      hash.update(NodePath.join("dist", file)).update("\0").update(NodeCrypto.hash("sha256", data));
    }
    return { id: build, digest: hash.digest("hex"), sourceDigest: "0".repeat(64) };
  }
  const active = { id: "workspace", revision: "a".repeat(40), basePatchDigest: "0".repeat(64) };
  const previous = await seed("edition-before");
  const saved = await seed("edition-latest");
  const entry = NodePath.join(dir, saved.id, "dist", "index.html");
  const state = JSON.stringify({ active, previous, saved });
  const file = NodePath.join(dir, "editions.json");
  await NodeFSP.writeFile(file, state);
  await NodeFSP.rename(entry, NodePath.join(dir, "held"));
  return { dir, file, state, entry };
}

it("warns once and serves the verified earlier build across status, document and asset reads", async () => {
  await using root = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "fallback-"));
  const app = createSourceLauncher(root.path);
  const resolveEdition = vi.fn(app.editorEdition);
  const packages = createLauncherPackages(root.path, "t3code://app", [], Date.now, {
    resolveEdition,
  });
  const read = async (id: string, file = "") => {
    const response = await packages.serve(
      new Request("t3code://" + id + ".artcraft.invalid/" + file),
    );
    await vi.dynamicImportSettled();
    return response.text();
  };
  const id = "excalidraw";
  try {
    const { dir, file, state, entry } = await damagedEdition(root.path, id);
    await app.handle({ action: "editorStatus", id });
    await vi.dynamicImportSettled();
    expect(desktop.showMessageBox).not.toHaveBeenCalled();
    expect(await read(id)).toContain("edition-before/index.html");
    expect(await read(id, "app.js")).toBe("edition-before/app.js");
    expect(await read(id, "app.css")).toBe("edition-before/app.css");
    await app.handle({ action: "editorStatus", id });
    await vi.dynamicImportSettled();
    expect(desktop.showMessageBox).toHaveBeenCalledExactlyOnceWith(
      expect.anything(),
      expect.objectContaining({
        type: "warning",
        message: expect.stringContaining("Excalidraw"),
        detail: expect.stringContaining("Mods"),
      }),
    );
    expect(resolveEdition).toHaveBeenCalledOnce();
    expect(await NodeFSP.readFile(file, "utf8")).toBe(state);

    await damagedEdition(root.path, "figcraft");
    expect(await read("figcraft")).toContain("edition-before/index.html");
    expect(desktop.showMessageBox).toHaveBeenCalledTimes(2);

    await NodeFSP.rename(NodePath.join(dir, "held"), entry);
    expect(await read(id, "app.js")).toBe("edition-before/app.js");
    await NodeFSP.writeFile(NodePath.join(dir, "edition-before", "dist", "app.js"), "changed");
    expect(
      (await packages.serve(new Request("t3code://excalidraw.artcraft.invalid/app.js"))).status,
    ).toBe(404);
    expect(await read(id)).toContain("edition-latest/index.html");
    expect(await read(id, "app.js")).toBe("edition-latest/app.js");
    await NodeFSP.writeFile(
      NodePath.join(dir, "edition-before", "dist", "app.js"),
      "edition-before/app.js",
    );
    await NodeFSP.unlink(entry);
    expect(await read(id)).toContain("edition-before/index.html");
    expect(desktop.showMessageBox).toHaveBeenCalledTimes(3);
    expect(await NodeFSP.readFile(file, "utf8")).toBe(state);
  } finally {
    packages.close();
    await app.dispose();
  }
});

it.each(["src/electron", "dist-electron"])(
  "finds editor mods and stock builds from %s",
  async (layout) => {
    await using repo = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "editors-"));
    const desktopDir = NodePath.join(repo.path, "apps/desktop");
    const moduleDir = NodePath.join(desktopDir, layout);
    const mods = NodePath.join(repo.path, "agent-native/upstream/mods/squoosh");
    const stock = NodePath.join(desktopDir, "prod-resources/editor-defaults/squoosh");
    await NodeFSP.mkdir(mods, { recursive: true });
    await NodeFSP.mkdir(stock, { recursive: true });

    expect(resolveBundledEditorDir("editor-mods", "squoosh", moduleDir)).toBe(mods);
    expect(resolveBundledEditorDir("editor-defaults", "squoosh", moduleDir)).toBe(stock);
  },
);

it("opens a verified release build before any source setup and refuses a mismatched one", async () => {
  await using root = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "stock-"));
  const id = "squoosh";
  const dir = NodePath.join(root.path, "resources", "editor-defaults", id);
  const files = { "index.html": "<p>stock</p>", "app.js": "stock()", "c/d e.js": "nested()" };
  await NodeFSP.mkdir(NodePath.join(dir, "c"), { recursive: true });
  for (const [name, text] of Object.entries(files))
    await NodeFSP.writeFile(NodePath.join(dir, name), text);
  const spec = editorSourceById(id)!;
  const manifest = (version: string) => writeStockManifest(dir, { ...spec, version });
  manifest(spec.version);
  expect(checkBundledStock(dir, spec)).toBe(3);
  const resources = Object.getOwnPropertyDescriptor(process, "resourcesPath");
  Object.defineProperty(process, "resourcesPath", {
    value: NodePath.join(root.path, "resources"),
    configurable: true,
  });
  const app = createSourceLauncher(NodePath.join(root.path, "profile"));
  const packages = createLauncherPackages(root.path, "t3code://app", [], Date.now, {
    resolveEdition: app.editorEdition,
  });
  const read = (file = "") =>
    packages.serve(new Request("t3code://" + id + ".artcraft.invalid/" + file));
  try {
    await expect(app.handle({ action: "editorStatus", id })).resolves.toMatchObject({
      prepared: false,
      saved: false,
      editionUrl: "t3code://squoosh.artcraft.invalid/",
    });
    expect(await (await read()).text()).toContain("stock");
    expect(await (await read("app.js")).text()).toBe("stock()");
    expect(await (await read("c/d%20e.js")).text()).toBe("nested()");
    await NodeFSP.writeFile(NodePath.join(dir, "app.js"), "tampered()");
    expect((await read("app.js")).status).toBe(404);
    expect((await read("stock.json")).status).toBe(404);
    expect(() => checkBundledStock(dir, spec)).toThrow("app.js");
    await NodeFSP.rm(NodePath.join(dir, "stock.json"));
    manifest("0.0.0-other");
    const status = await app.handle({ action: "editorStatus", id });
    expect(status).not.toHaveProperty("editionUrl");
    expect(await app.editorEdition(id)).toBeUndefined();
    await expect(
      NodeFSP.access(NodePath.join(root.path, "profile", "editor-source", id)),
    ).rejects.toThrow();
  } finally {
    packages.close();
    await app.dispose();
    if (resources) Object.defineProperty(process, "resourcesPath", resources);
    else Reflect.deleteProperty(process, "resourcesPath");
  }
});

it("can quit while the fallback warning is open", async () => {
  await using root = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "quit-"));
  await damagedEdition(root.path, "excalidraw");
  const app = createSourceLauncher(root.path);
  const dismissed = Promise.withResolvers<{ response: number }>();
  desktop.showMessageBox.mockReturnValueOnce(dismissed.promise);
  try {
    expect((await app.editorEdition("excalidraw"))?.id).toBe("edition-before");
    await vi.dynamicImportSettled();
    expect(desktop.showMessageBox).toHaveBeenCalledOnce();
  } finally {
    await app.dispose();
    dismissed.resolve({ response: 0 });
  }
  expect(desktop.showMessageBox).toHaveBeenCalledWith(
    expect.anything(),
    expect.objectContaining({ signal: expect.objectContaining({ aborted: true }) }),
  );
});

it("exposes editor source status for supported editors and rejects unknown editor ids", async () => {
  await using app = await fixture();
  await expect(app.handle({ action: "editorStatus", id: "figcraft" })).resolves.toMatchObject({
    prepared: false,
    saved: false,
    canRollback: false,
    previewing: false,
    version: "0.20.0",
  });
  await expect(app.handle({ action: "editorStatus", id: "photocraft" })).resolves.toMatchObject({
    prepared: false,
    saved: false,
    canRollback: false,
    previewing: false,
    version: "0.24.6",
  });
  await expect(app.handle({ action: "editorStatus", id: "unknown-app" })).rejects.toThrow(
    "Source editing is not available",
  );
  await expect(app.handle({ action: "editorPreview", id: "figcraft" })).rejects.toThrow("Review");
});

it("carries the author's intent in exported files and never exports an unsaved editor draft", async () => {
  await using app = await fixture();
  const starter = (await import("./SourceModStore.ts")).createSourceModStore().list()[0]!;
  const mod = {
    ...starter,
    patch: starter.patch.replaceAll("chatRouteCommands.ts", "Custom.tsx"),
    goal: "Make the sidebar calmer for first-time users",
    preservedBehaviors: ["Keyboard navigation keeps working"],
    acceptanceChecks: ["The sidebar opens at the same width"],
  };
  const file = NodePath.join(app.root, "intent.t3mod.json");
  desktop.shareDiff.mockResolvedValueOnce(mod.patch);
  desktop.showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath: file });
  await app.handle({ action: "export", mod });
  expect(JSON.parse(await NodeFSP.readFile(file, "utf8"))).toMatchObject({
    goal: mod.goal,
    preservedBehaviors: mod.preservedBehaviors,
    acceptanceChecks: mod.acceptanceChecks,
  });

  // A managed editor with no kept edition has nothing to share or export.
  const editorMod = { ...mod, app: "figcraft", base: "a".repeat(40) };
  await expect(app.handle({ action: "editorShare", id: "figcraft" })).resolves.toEqual({
    share: null,
  });
  await expect(
    app.handle({ action: "editorExport", id: "figcraft", mod: editorMod }),
  ).rejects.toThrow("Open Share mod again");
  expect(desktop.showSaveDialog).toHaveBeenCalledTimes(1);
  await expect(app.handle({ action: "editorShare", id: "unknown-app" })).rejects.toThrow(
    "Source editing is not available",
  );
});

it("uses the advertised picker capability for catalog discovery", async () => {
  await using app = await fixture();
  const status = await app.handle({ action: "status" });
  expect(catalogFactory).toHaveBeenCalledWith(
    expect.any(String),
    undefined,
    fetchStoreDownload,
    expect.arrayContaining(["guest-preview-picker-v1"]),
  );
  expect(status).toMatchObject({
    hostCapabilities: expect.arrayContaining(["guest-preview-picker-v1"]),
  });
});

it("skips a reload for an unchanged edition and reports a denied setup", async () => {
  await using app = await fixture();
  await app.handle({ action: "open" });
  desktop.load.mockClear();
  const request = {
    action: "applyDraft",
    id: "t3",
    workspace: "managed",
    reviewedPatch: "exact diff",
  } as const;
  await expect(app.handle({ ...request, reviewedPatch: "" })).rejects.toThrow("Review");
  desktop.ensureTools.mockRejectedValueOnce(new Error("denied"));
  expect(await app.handle(request)).toEqual({ setupIssue: "failed" });
  expect(desktop.applyDraft).not.toHaveBeenCalled();
  expect(await app.handle(request)).toEqual({ applied: true });
  expect(desktop.applyDraft).toHaveBeenCalledExactlyOnceWith("managed", "exact diff");
  expect(desktop.load).not.toHaveBeenCalled();
  expect(desktop.stop).not.toHaveBeenCalled();
});

it("routes a mod listing to update when bundled patches changed at the same revision", async () => {
  const diff = vi.fn(async () => "work in progress");
  editorHooks.wrap = (editions) => ({
    ...editions,
    diff,
    base: async () => ({
      base: "a".repeat(40),
      specRevision: "a".repeat(40),
      matchesSpec: false,
      hasSavedEdition: true,
    }),
  });
  await using app = await fixture();
  await expect(
    app.handle({ action: "modProposal", id: "squoosh", workspace: app.root }),
  ).resolves.toEqual({ updatePending: true });
  expect(diff).toHaveBeenCalledExactlyOnceWith("squoosh", app.root);
});

it("checks a Squoosh follow-up through the read-only editor diff and returns only its digest", async () => {
  const diff = vi.fn(async () => "private WebP change");
  editorHooks.wrap = (editions) => ({ ...editions, diff });
  await using app = await fixture();
  const request = { action: "sourceDraft", id: "squoosh", workspace: app.root } as const;
  await expect(app.handle(request)).resolves.toEqual({
    draftDigest: expect.stringMatching(/^[a-f0-9]{64}$/),
  });
  expect(diff).toHaveBeenCalledExactlyOnceWith("squoosh", app.root);
});

it("passes the same chat through a Squoosh recovery check and save without exposing its patch", async () => {
  const draft = vi.fn(async () => ({ patch: "private change", interruptedSave: true }));
  const applyDraft = vi.fn(async () => ({ editionId: "edition", distDir: "dist" }));
  editorHooks.wrap = (editions) => ({
    ...editions,
    draft,
    applyDraft,
    ensureTools: async () => {},
  });
  await using app = await fixture();
  const input = { id: "squoosh", workspace: app.root, chatSave: { thread: "env:chat" } };
  await expect(app.handle({ ...input, action: "sourceDraft" })).resolves.toEqual({
    draftDigest: expect.stringMatching(/^[a-f0-9]{64}$/),
    interruptedSave: true,
  });
  expect(draft).toHaveBeenCalledExactlyOnceWith(input.id, app.root, input.chatSave.thread);
  const chatSave = { ...input.chatSave, resume: true };
  await expect(
    app.handle({ ...input, action: "editorApplyDraft", reviewedPatch: "private change", chatSave }),
  ).resolves.toEqual({ applied: true });
  expect(applyDraft).toHaveBeenCalledExactlyOnceWith(
    input.id,
    app.root,
    "private change",
    chatSave,
  );
});

it("checks source drafts without setup, approval, or preview and never returns file contents", async () => {
  await using app = await fixture();
  const request = { action: "sourceDraft", id: "t3", workspace: "managed" } as const;
  await expect(app.handle(request)).resolves.toEqual({ draftDigest: "" });
  expect(desktop.diff).toHaveBeenCalledWith("managed");
  const folder = NodePath.join(app.root, ".agent-native-proposal");
  await NodeFSP.mkdir(folder);
  await NodeFSP.writeFile(NodePath.join(folder, "mod.json"), "private contents");
  await expect(app.handle({ ...request, workspace: app.root })).resolves.toEqual({
    draftDigest: "",
    hasProposal: true,
    proposalIncomplete: true,
    proposalStamp: expect.any(String),
  });
  await NodeFSP.rename(NodePath.join(folder, "mod.json"), NodePath.join(folder, "listing.json"));
  const listing = await app.handle({ ...request, workspace: app.root });
  expect(listing).toMatchObject({ hasProposal: true, proposalStamp: expect.any(String) });
  await NodeFSP.writeFile(NodePath.join(folder, "tile-2.png"), "another tile");
  expect(await app.handle({ ...request, workspace: app.root })).not.toEqual(listing);
  expect(await app.handle({ ...request, workspace: app.root })).toMatchObject({
    proposalIncomplete: true,
  });
  await NodeFSP.writeFile(NodePath.join(folder, "tile-1.png"), "first tile");
  expect(await app.handle({ ...request, workspace: app.root })).not.toHaveProperty(
    "proposalIncomplete",
  );
  desktop.diff
    .mockResolvedValueOnce("earlier edit")
    .mockResolvedValueOnce("earlier edit")
    .mockResolvedValueOnce("later edit");
  const first = await app.handle(request);
  expect(first).toEqual({ draftDigest: expect.stringMatching(/^[a-f0-9]{64}$/) });
  expect(await app.handle(request)).toEqual(first);
  expect(await app.handle(request)).not.toEqual(first);
  desktop.diff.mockRejectedValueOnce(new Error("Invalid edit"));
  await expect(app.handle(request)).rejects.toThrow("Invalid edit");
  await expect(app.handle({ ...request, id: "unknown" })).rejects.toThrow("workspace unavailable");
  await expect(app.handle({ ...request, id: "figcraft" })).rejects.toThrow("workspace unavailable");
  expect(desktop.prepare).not.toHaveBeenCalled();
  expect(desktop.ensureTools).not.toHaveBeenCalled();
  expect(desktop.preview).not.toHaveBeenCalled();
});

async function clickUpdate() {
  const { BrowserWindow } = await import("electron");
  vi.mocked(BrowserWindow.fromWebContents).mockReturnValueOnce({
    isDestroyed: () => false,
  } as Electron.BrowserWindow);
  desktop.updateShortcut(() => true);
}

it("returns status without a runnable URL for a blocked fallback", async () => {
  await using data = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "blocked-fallback-"),
  );
  const { BlockedModError } = await import("./CommunitySafety.ts");
  editorHooks.wrap = (editions) => ({
    ...editions,
    activeDist: async () => {
      throw BlockedModError.blocked();
    },
  });
  desktop.dataRoot.mockReturnValueOnce(data.path);
  await using app = await fixture();
  await expect(
    app.handle({ action: "editorStatus", id: "excalidraw" }),
  ).resolves.not.toHaveProperty("editionUrl");
  await app.handle({ action: "shortcutPreference", enabled: true }, windowOwner());
  desktop.macExists.mockResolvedValueOnce(true);
  desktop.current.mockRejectedValueOnce(BlockedModError.blocked());
  await expect(app.handle({ action: "standaloneStatus" })).resolves.toMatchObject({
    enabled: true,
    reopenBlocked: true,
  });
});

it("mentions the Keychain prompt only for a rebuilt Mac copy with saved storage", async () => {
  await using app = await fixture();
  desktop.macExists.mockResolvedValueOnce(true).mockResolvedValueOnce(true);
  desktop.current.mockResolvedValueOnce(undefined).mockResolvedValueOnce("saved");
  desktop.keychainPrompt.mockResolvedValueOnce(true);
  await expect(app.handle({ action: "standaloneStatus" })).resolves.not.toHaveProperty(
    "keychainNotice",
  );
  expect(desktop.keychainPrompt).not.toHaveBeenCalled();
  await expect(app.handle({ action: "standaloneStatus" })).resolves.toMatchObject({
    keychainNotice: expect.stringContaining("Mac login password"),
  });
});

it("repairs a stale native edition without its sidecar and does not double-open the replacement", async () => {
  await using data = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "missing-config-"),
  );
  desktop.dataRoot.mockReturnValueOnce(data.path);
  await using app = await fixture();
  const owner = windowOwner();
  await app.handle({ action: "shortcutPreference", enabled: true }, owner);
  desktop.macExists
    .mockResolvedValueOnce(true)
    .mockResolvedValueOnce(true)
    .mockResolvedValueOnce(true);
  desktop.macPending.mockResolvedValueOnce(true).mockResolvedValueOnce(true);
  desktop.current
    .mockResolvedValueOnce("saved")
    .mockResolvedValueOnce("saved")
    .mockResolvedValueOnce("saved");
  expect(await app.handle({ action: "standaloneStatus" })).toMatchObject({
    enabled: true,
    updatePending: true,
  });
  desktop.buildMac.mockResolvedValueOnce({ relaunched: true });
  await clickUpdate();
  await vi.waitFor(() =>
    expect(owner.send).toHaveBeenCalledWith("desktop:launcher-t3-update", "mac"),
  );
  expect(desktop.buildMac).not.toHaveBeenCalled();
  await app.handle({ action: "standaloneOpen", background: true }, owner);
  await vi.waitFor(() =>
    expect(desktop.syncMac).toHaveBeenCalledWith(data.path, { clientDir: "saved" }),
  );
  expect(desktop.check).not.toHaveBeenCalled();
  expect(desktop.openPath).not.toHaveBeenCalled();
  expect(desktop.open).not.toHaveBeenCalled();
  expect(desktop.buildMac.mock.calls[0]![0].native.canRelaunch?.()).toBe(true);
});

it("uses the approved upgrade flow from the sidebar and defers a newly active conversation", async () => {
  await using app = await fixture();
  const owner = windowOwner();
  await app.handle({ action: "open" }, owner);
  desktop.status
    .mockResolvedValueOnce({ saved: true, updatePending: true })
    .mockResolvedValueOnce({ saved: true, updatePending: true });
  desktop.macExists.mockResolvedValueOnce(true).mockResolvedValueOnce(true);
  desktop.upgrade.mockImplementationOnce(async () => {
    desktop.workActive.mockReturnValue(true);
    desktop.current.mockResolvedValue("next");
  });
  try {
    await clickUpdate();
    await vi.waitFor(() =>
      expect(owner.send).toHaveBeenCalledWith("desktop:launcher-t3-update", "confirmed"),
    );
    expect(desktop.upgrade).not.toHaveBeenCalled();
    await app.handle({ action: "upgrade" }, owner);
    await vi.waitFor(() => expect(desktop.syncMac).toHaveBeenCalledOnce());
    expect(desktop.upgrade).toHaveBeenCalledExactlyOnceWith(false);
    expect(desktop.buildMac.mock.calls[0]![0].native.canRelaunch?.()).toBe(true);
    expect(desktop.closeForReopen).not.toHaveBeenCalled();
    desktop.workActive.mockReturnValue(false);
    await app.handle({ action: "reopenT3" }, owner);
    expect(desktop.load.mock.calls).toEqual([["stock"], ["next", "next"]]);
  } finally {
    desktop.current.mockResolvedValue(undefined);
    desktop.workActive.mockReturnValue(false);
  }
});

it("activates a completed background update from the sidebar without rebuilding it again", async () => {
  await using app = await fixture();
  const owner = windowOwner();
  desktop.current.mockResolvedValueOnce("first");
  await app.handle({ action: "open" }, owner);
  desktop.status.mockResolvedValueOnce({ saved: true, updatePending: false, reopenRequired: true });
  desktop.current.mockResolvedValueOnce("combined");
  await clickUpdate();
  await vi.waitFor(() => expect(desktop.load).toHaveBeenLastCalledWith("combined"));
  expect(desktop.check).not.toHaveBeenCalled();
  expect(desktop.upgrade).not.toHaveBeenCalled();
});

it("keeps an offline release check distinct from a failed build", async () => {
  await using app = await fixture();
  const owner = windowOwner();
  await app.handle({ action: "shortcutPreference", enabled: true }, owner);
  desktop.check.mockRejectedValueOnce(new Error("offline"));
  await clickUpdate();
  await vi.waitFor(() => expect(desktop.showMessageBox).toHaveBeenCalledOnce());
  expect(desktop.showMessageBox).toHaveBeenCalledWith(
    expect.anything(),
    expect.objectContaining({ message: "Could not check for T3 updates" }),
  );
  expect(desktop.upgrade).not.toHaveBeenCalled();
  expect(desktop.buildMac).not.toHaveBeenCalled();
});

it("checks release metadata without installing an unreviewed release or opening a guest", async () => {
  await using app = await fixture();
  const owner = windowOwner();
  await app.handle({ action: "shortcutPreference", enabled: true }, owner);
  desktop.check.mockResolvedValueOnce({ available: "9.9.9" });
  await clickUpdate();
  await vi.waitFor(() =>
    expect(desktop.showMessageBox).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ message: "T3 9.9.9 has been released" }),
    ),
  );
  expect(desktop.upgrade).not.toHaveBeenCalled();
  expect(desktop.buildMac).not.toHaveBeenCalled();
  expect(desktop.open).not.toHaveBeenCalled();
});

it("installs the kept edition separately and never replaces a missing app on Open", async () => {
  await using app = await fixture();
  desktop.current.mockResolvedValueOnce("kept");
  await app.handle({ action: "standaloneInstall" });
  expect(desktop.buildMac).toHaveBeenCalledWith(
    expect.objectContaining({ native: { clientDir: "kept" } }),
  );
  expect(desktop.syncMac).toHaveBeenCalledWith("/fixture/app-data", {
    clientDir: "kept",
  });
  expect(desktop.openPath).not.toHaveBeenCalled();
  await expect(app.handle({ action: "standaloneOpen" })).rejects.toThrow("Install");
  desktop.macExists.mockResolvedValueOnce(true);
  await app.handle({ action: "standaloneOpen" });
  expect(desktop.openPath).toHaveBeenCalledWith("/fixture/Applications/T3 (Custom).app");
  expect(desktop.buildMac).toHaveBeenCalledTimes(2);
  expect(desktop.popOut).not.toHaveBeenCalled();
});

it.each([false, true])(
  "shows one Inbox and preserves the installed removal patch (old=%s)",
  async (old) => {
    desktop.cached.mockResolvedValueOnce([validate(previousInbox), validate(inbox)]);
    const saved = old ? [previousInbox.patch] : [];
    desktop.installedPatches.mockResolvedValueOnce(saved).mockResolvedValueOnce(saved);
    await using app = await fixture();
    const owner = { isDestroyed: () => false } as Electron.WebContents;
    const result = await app.handle({ action: "reviewedList" }, owner);
    if (!("reviewedStatus" in result)) throw Error("Expected reviewed mods");
    const catalog = await app.handle({ action: "catalog" });
    if (!("mods" in catalog)) throw Error("Expected catalog");
    expect(
      catalog.mods.filter((item) => item.name === inbox.name).map((item) => item.patch),
    ).toEqual([old ? previousInbox.patch : inbox.patch]);
    const rows = result.reviewedStatus.items.filter((item) => item.name === inbox.name);
    expect(rows).toHaveLength(1);
    expect(!!rows[0]?.updateAvailable).toBe(old);
    expect(rows[0]).not.toHaveProperty("replacement");
    expect(rows[0]).toMatchObject({
      installed: old,
      id: old
        ? "t3:dc35d30fe5ef2fc18b3c6039b8ca224edc5ae21f58c09d5cc1add6c3829aba2b"
        : "t3:e414efec6ab3ff0022750ddadf931df1277d75e6597d541c4a1ec8af1cdb804c",
    });
  },
);

it.each([
  { cached: [previousSidebar], previous: previousSidebar, installed: false, undo: false },
  { cached: [sidebar], previous: previousSidebar, installed: true, undo: false },
  {
    cached: [previousSidebar, sidebarV2, sidebar],
    previous: sidebarV2,
    installed: true,
    undo: true,
  },
  { cached: [sidebarV2], previous: sidebarV2, installed: false, undo: true },
  { cached: [previousSidebar, sidebar], previous: previousSidebar, installed: false, undo: true },
  { cached: [sidebarV7, sidebar], previous: sidebarV7, installed: true, undo: false },
  { cached: [sidebarV8, sidebar], previous: sidebarV8, installed: true, undo: false },
  { cached: [sidebarV7, sidebarV8, sidebar], previous: sidebarV8, installed: true, undo: true },
])(
  "keeps a single reviewed sidebar through catalog updates (installed=$installed, undo=$undo)",
  async ({ cached, previous, installed, undo }) => {
    const oldId =
      previous === sidebarV8
        ? "t3:b7aff61ae760dd7f48dd74d313e4b6fafa6a615e53dbf4de93a029f6ef1b1a35"
        : previous === sidebarV7
          ? "t3:623903d11baca80b1fc1acdb049c0db9ea7070af897854a8fe101dc93b21bd32"
          : previous === sidebarV2
            ? "t3:878d7507a9f958ad1d98c7b4e3b11baba91004f1d6bf306e889c6f1b3c44d60e"
            : "t3:4a3008eb62bf76e4f0ca95a1c4abf3e26062bbca679b81e6251fa34243dca5e6";
    const newId = "t3:be90bec3a1795df7456d3c71f2774bd137957e8051fe113863488d247c6c8e71";
    desktop.cached.mockResolvedValueOnce(cached.map((item) => validate(item)));
    await using app = await fixture();
    const owner = { isDestroyed: () => false } as Electron.WebContents;
    const saved = (patches: readonly string[]) =>
      Promise.resolve(patches.filter((p) => installed && p === previous.patch));
    desktop.installedPatches.mockImplementationOnce(saved).mockImplementationOnce(saved);
    desktop.reviewedUndo.mockResolvedValueOnce(undo ? [oldId] : undefined);
    const catalog = await app.handle({ action: "catalog" });
    if (!("mods" in catalog)) throw Error("Expected catalog");
    expect(
      catalog.mods.filter((item) => item.name === sidebar.name).map((item) => item.patch),
    ).toEqual([installed ? previous.patch : sidebar.patch]);
    const result = await app.handle({ action: "reviewedList" }, owner);
    if (!("reviewedStatus" in result)) throw Error("Expected reviewed mods");
    expect(result.reviewedStatus.items.filter((item) => item.name === sidebar.name)).toMatchObject([
      {
        id: installed ? oldId : newId,
        installed,
        canUndo: undo,
        ...(installed ? { updateAvailable: true } : {}),
      },
    ]);
  },
);

it.each(["reviewedRemove", "reviewedUndo"] as const)(
  "allows %s on NoteCraft 0.0.34 but still requires an update for Get",
  async (action) => {
    const appId = "notecraft";
    const spec = editorSourceById(appId)!;
    expect(spec.version).toBe("0.0.42");
    const digest = spec.additionalReviewedPatches![0]!.sha256;
    const id = appId + ":" + digest;
    const backlinks = appId + ":" + spec.reviewedPatchSha256;
    let installed = true;
    editorHooks.wrap = (editions) => ({
      ...editions,
      reviewedIds: async () => [appId],
      batchPatch: async (app, sha) =>
        app === appId && (sha === digest || sha === spec.reviewedPatchSha256)
          ? {
              text: sha === digest ? "Find broken links" : "Show backlinks",
              installed: sha === digest && installed,
              prepared: true,
              drift: false,
              blocked: undefined,
              undo: installed ? [id] : undefined,
            }
          : undefined,
      ensureReviewed: async () => {},
      prepare: async () => "workspace",
      applyReviewed: async (_, change) => {
        installed = change.operation === "install";
      },
    });
    const ensurePackage = vi.fn(async () => ({ version: "0.0.34", url: "", checkedAt: 0 }));
    await using app = await fixture(undefined, {
      ensure: ensurePackage,
      rollback: vi.fn(),
      installedVersion: vi.fn(),
      holdPage: vi.fn(),
      servingEdition: vi.fn(),
    });
    const owner = windowOwner();
    const settled = async () => {
      const result = await app.handle({ action: "reviewedList" }, owner);
      if (!("reviewedStatus" in result)) throw new Error("Missing catalog");
      expect(result.reviewedStatus.busy).toBe(false);
      return result.reviewedStatus.items.find((row) => row.id === id);
    };
    expect(await settled()).toMatchObject({ installed: true });
    await app.handle({ action, ids: [action === "reviewedUndo" ? appId : id] }, owner);
    expect(await vi.waitFor(settled)).toMatchObject({ installed: false, phase: "idle" });
    expect(ensurePackage).toHaveBeenCalledOnce();

    await app.handle({ action: "reviewedInstall", ids: [id, backlinks], authorized: true }, owner);
    await vi.waitFor(settled);
    const result = await app.handle({ action: "reviewedList" }, owner);
    if (!("reviewedStatus" in result)) throw new Error("Missing catalog");
    for (const key of [id, backlinks]) {
      const row = result.reviewedStatus.items.find((item) => item.id === key);
      expect(row).toMatchObject({
        installed: false,
        phase: "failed",
        failure: { kind: "app-update-required" },
        canAdapt: false,
      });
      expect(row).not.toHaveProperty("needsSetup");
    }
    expect(ensurePackage).toHaveBeenCalledTimes(2);
  },
);

it("preserves active T3 work and removes two blocked versions without loading the older blocked one", async () => {
  const older = "a".repeat(64);
  const newer = "b".repeat(64);
  let edition: string | undefined = newer;
  desktop.phoneVersion.mockImplementation(async () => edition);
  desktop.rollback.mockImplementation(async () => {
    edition = edition === newer ? older : undefined;
    return edition;
  });
  await using app = await fixture();
  const owner = windowOwner();
  try {
    await NodeFSP.writeFile(
      NodePath.join(app.root, "community-mods.json"),
      JSON.stringify({
        lastRevoked: [older, newer],
        installed: [older, newer].map((sha) => ({
          app: "t3",
          sha,
          title: "Blocked",
          edition: sha,
        })),
      }),
    );
    const remove = (reviewedDigest: string) =>
      app.handle({ action: "rollback", reviewedDigest }, owner);
    desktop.workActive.mockReturnValueOnce(true);
    await expect(remove(newer)).resolves.toMatchObject({ reopenBlocked: true });
    expect(edition).toBe(newer);
    await remove(newer);
    await expect(app.handle({ action: "modRevoked" })).resolves.toMatchObject({
      revoked: [{ sha: older, latest: true }],
    });
    expect(desktop.open).not.toHaveBeenCalled();
    await remove(older);
    await expect(app.handle({ action: "modRevoked" })).resolves.toEqual({ revoked: [] });
  } finally {
    desktop.phoneVersion.mockReset();
    desktop.rollback.mockReset();
  }
});

it.each(["rollback", "uninstall"])(
  "clears stale stacked withdrawals on FigCraft %s and keeps other apps protected",
  async (operation) => {
    const sha = "a".repeat(64);
    const id = "figcraft";
    let edition: string | undefined = "store-on-top";
    editorHooks.wrap = (editions) => ({
      ...editions,
      modVersion: async () => edition,
      remove: async () => {
        edition = undefined;
      },
      rollback: async () => {
        edition = undefined;
        return editions.status(id);
      },
    });
    await using root = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "removed-"));
    const file = NodePath.join(root.path, "community-mods.json");
    const other = { app: "pdfcraft", sha, title: "Other", edition: "other" };
    await NodeFSP.writeFile(
      file,
      JSON.stringify({
        lastRevoked: [sha],
        installed: [
          other,
          ...["theme", "shortcuts"].map((edition) => ({ app: id, sha, title: edition, edition })),
        ],
      }),
    );
    const launcher = createSourceLauncher(root.path, "t3code://app");
    try {
      if (operation === "rollback") await launcher.handle({ action: "editorRollback", id });
      else await launcher.beforeEditorRemove(id);
      expect(JSON.parse(await NodeFSP.readFile(file, "utf8")).installed).toEqual([other]);
    } finally {
      await launcher.dispose();
    }
  },
);

it("clears only the blocked edition after a packaged editor rolls back across versions", async () => {
  const id = "notecraft";
  const sha = "a".repeat(64);
  let edition = "blocked";
  editorHooks.wrap = (editions) => ({
    ...editions,
    modVersion: async () => edition,
    rollbackVersion: async () => "previous",
  });
  const rollback = vi
    .fn()
    .mockRejectedValueOnce(new Error("No previous package"))
    .mockImplementation(async () => {
      edition = "older";
    });
  await using app = await fixture(undefined, {
    rollback,
    ensure: vi.fn(),
    installedVersion: async () => "current",
    holdPage: vi.fn(),
    servingEdition: vi.fn(),
  });
  await NodeFSP.writeFile(
    NodePath.join(app.root, "community-mods.json"),
    JSON.stringify({
      lastRevoked: [sha],
      installed: [{ app: id, sha, title: "Blocked", edition }],
    }),
  );
  const status = { action: "modRevoked", id } as const;
  const remove = { action: "editorRollback", id, reviewedDigest: sha } as const;
  await expect(app.handle(remove)).rejects.toThrow("No previous package");
  await expect(app.handle(status)).resolves.toMatchObject({ revoked: [{ sha, latest: true }] });
  await app.handle(remove);
  expect(rollback).toHaveBeenCalledWith(id, "previous");
  await expect(app.handle(status)).resolves.toEqual({ revoked: [] });
});

describe("progress of a reviewed Get", () => {
  const apps = ["figcraft", "pdfcraft"] as const;
  async function standIn(realSetup = false) {
    const emit = (app: string, stage: "downloading" | "building" | null) =>
      editorHooks.options!.onStage!(app, stage, 1);
    const gates = new Map(apps.map((app) => [app, Promise.withResolvers<void>()]));
    editorHooks.wrap = (editions) => ({
      ...editions,
      reviewedIds: async () => [...apps],
      batchPatch: async (id: string) =>
        (apps as readonly string[]).includes(id)
          ? ({ text: "patch " + id, drift: false, installed: false, prepared: false } as never)
          : undefined,
      ensureReviewed: async () => {},
      ensureTools: realSetup ? editions.ensureTools : async () => {},
      prepare: (async (id: string) => {
        emit(id, "downloading");
        await gates.get(id as (typeof apps)[number])!.promise;
        emit(id, "building");
        emit(id, null);
      }) as never,
      applyReviewed: async () => {},
    });
    // Both setups reserve their full download, so a small disk would fail the second.
    const disk = vi
      .spyOn((await import("node:fs")).promises, "statfs")
      .mockResolvedValue({ bavail: 1e9, bsize: 1e3 } as never);
    const app = await fixture();
    return {
      app,
      emit,
      gates,
      [Symbol.asyncDispose]: async () => {
        await app[Symbol.asyncDispose]();
        disk.mockRestore();
      },
    };
  }
  const stagesOf = (owner: Electron.WebContents) =>
    vi
      .mocked(owner.send)
      .mock.calls.filter(([channel]) => channel === "desktop:launcher-get-stage")
      .map(([, update]) => [update.app, update.stage]);
  async function ids(
    app: { handle: (request: never, owner: Electron.WebContents) => Promise<unknown> },
    owner: Electron.WebContents,
  ) {
    const list = (await app.handle({ action: "reviewedList" } as never, owner)) as {
      reviewedStatus: { items: { id: string; appId: string }[] };
    };
    return Object.fromEntries(
      apps.map((id) => [id, list.reviewedStatus.items.find((row) => row.appId === id)!.id]),
    );
  }

  it("reaches the window that asked for a Get of another app, with no T3 shortcut or tab", async () => {
    await using stand = await standIn();
    const { app, gates } = stand;
    const asker = windowOwner();
    const key = await ids(app, asker);
    gates.get("figcraft")!.resolve();
    await app.handle({ action: "reviewedInstall", ids: [key.figcraft!] } as never, asker);
    await vi.waitFor(() => expect(stagesOf(asker)).toContainEqual(["figcraft", "building"]));
    expect(stagesOf(asker)).toEqual([
      ["figcraft", "downloading"],
      ["figcraft", "building"],
      ["figcraft", null],
    ]);
  });

  it.each([false, true])(
    "asks for Apple's tools before a Get downloads anything and says why it stopped (agent=%s)",
    async (authorized) => {
      using _platform = vi.spyOn(HostProcess.Platform, "defaultValue").mockReturnValue("darwin");
      await using stand = await standIn();
      const { app } = stand;
      const owner = windowOwner();
      const key = await ids(app, owner);
      appleTools.present = false;
      desktop.showMessageBox.mockClear().mockResolvedValueOnce({ response: 1 });
      try {
        await app.handle(
          { action: "reviewedInstall", ids: [key.pdfcraft!], authorized } as never,
          owner,
        );
        await vi.waitFor(async () => {
          const list = (await app.handle({ action: "reviewedList" } as never, owner)) as {
            reviewedStatus: { items: { id: string }[] };
          };
          expect(list.reviewedStatus.items.find((row) => row.id === key.pdfcraft)).toMatchObject({
            phase: "failed",
            error: "This needs Apple’s developer tools.",
          });
        });
        expect(desktop.showMessageBox).toHaveBeenCalledOnce();
        // The card waits for the answer instead of claiming to download.
        expect(stagesOf(owner)).toEqual([
          ["pdfcraft", "approval"],
          ["pdfcraft", null],
        ]);
      } finally {
        appleTools.present = true;
      }
    },
  );

  it("keeps the Apple tools question cancellable during a quiet check for the same app", async () => {
    using _platform = vi.spyOn(HostProcess.Platform, "defaultValue").mockReturnValue("darwin");
    await using stand = await standIn(true);
    const owner = windowOwner();
    const dialog = Promise.withResolvers<{ response: number }>();
    appleTools.present = false;
    desktop.showMessageBox.mockClear().mockReturnValueOnce(dialog.promise);
    const prepare = stand.app.handle(
      { action: "editorPrepare", id: "pdfcraft", background: true },
      owner,
    );
    try {
      await vi.waitFor(() => expect(desktop.showMessageBox).toHaveBeenCalledOnce());
      const preview = await stand.app.handle(
        { action: "editorPreview", id: "pdfcraft", reviewedPatch: "patch", background: true },
        windowOwner(),
      );
      expect(preview).toMatchObject({
        setupIssue: "failed",
        setupError: "This needs Apple’s developer tools.",
      });
      expect(desktop.showMessageBox).toHaveBeenCalledOnce();
      await expect(
        stand.app.handle({ action: "cancelApproval", id: "pdfcraft" }, owner),
      ).resolves.toEqual({ cancelled: true });
      await expect(prepare).resolves.toMatchObject({ setupIssue: "cancelled" });
    } finally {
      dialog.resolve({ response: 1 });
      appleTools.present = true;
      // An earlier assertion can fail while the native question is still open.
      await prepare;
    }
  });

  it("sends each window only the progress of the app it asked for", async () => {
    await using stand = await standIn();
    const { app, gates } = stand;
    const a = windowOwner();
    const b = windowOwner();
    const key = await ids(app, a);
    await app.handle({ action: "reviewedInstall", ids: [key.figcraft!] } as never, a);
    await app.handle({ action: "reviewedInstall", ids: [key.pdfcraft!] } as never, b);
    await vi.waitFor(() => expect(stagesOf(b)).toContainEqual(["pdfcraft", "downloading"]));
    gates.get("figcraft")!.resolve();
    gates.get("pdfcraft")!.resolve();
    await vi.waitFor(() => expect(stagesOf(b)).toContainEqual(["pdfcraft", null]));
    expect(stagesOf(a).every(([appId]) => appId === "figcraft")).toBe(true);
    expect(stagesOf(b).every(([appId]) => appId === "pdfcraft")).toBe(true);
    expect(stagesOf(a)).toContainEqual(["figcraft", "downloading"]);
  });

  it("queues a chat's source prepare behind the app's in-flight Get, then prepares", async () => {
    await using stand = await standIn();
    const { app, gates } = stand;
    const owner = windowOwner();
    const key = await ids(app, owner);
    await app.handle({ action: "reviewedInstall", ids: [key.figcraft!] } as never, owner);
    await vi.waitFor(() => expect(stagesOf(owner)).toContainEqual(["figcraft", "downloading"]));
    let settled = false;
    const prepare = app
      .handle({ action: "editorPrepare", id: "figcraft", authorized: true } as never, owner)
      .finally(() => {
        settled = true;
      });
    // A later request through the same launcher settles after an immediate refusal would have.
    expect((await ids(app, owner)).figcraft).toBe(key.figcraft);
    expect(settled).toBe(false);
    gates.get("figcraft")!.resolve();
    await expect(prepare).resolves.not.toHaveProperty("setupIssue");
  });

  it("sends one window the progress of every app in its request", async () => {
    await using stand = await standIn();
    const { app, gates } = stand;
    const asker = windowOwner();
    const bystander = windowOwner();
    const key = await ids(app, asker);
    await app.handle(
      { action: "reviewedInstall", ids: [key.figcraft!, key.pdfcraft!] } as never,
      asker,
    );
    await vi.waitFor(() => expect(stagesOf(asker)).toContainEqual(["pdfcraft", "downloading"]));
    gates.get("figcraft")!.resolve();
    gates.get("pdfcraft")!.resolve();
    await vi.waitFor(() => expect(stagesOf(asker)).toContainEqual(["pdfcraft", null]));
    expect(stagesOf(asker)).toContainEqual(["figcraft", "downloading"]);
    expect(bystander.send).not.toHaveBeenCalled();
  });
});

it("deduplicates a reviewed Get during first open and retries a failed download without setup", async () => {
  await using app = await fixture();
  const owner = { isDestroyed: () => false } as Electron.WebContents;
  const list = await app.handle({ action: "reviewedList" }, owner);
  if (!("reviewedStatus" in list)) throw new Error("Missing reviewed mods");
  const { id } = list.reviewedStatus.items.find((row) => row.appId === "t3" && !row.installed)!;
  const opening = Promise.withResolvers<string>();
  desktop.open.mockReturnValueOnce(opening.promise);
  const download = Promise.withResolvers<string>();
  desktop.prepare.mockReturnValueOnce(download.promise);
  const launch = app.handle({ action: "open" });
  try {
    await vi.waitFor(() => expect(desktop.open).toHaveBeenCalledOnce());
    const get = () => app.handle({ action: "reviewedInstall", ids: [id] }, owner);
    await get();
    await vi.waitFor(() => expect(desktop.prepare).toHaveBeenCalledOnce());
    await expect(get()).resolves.toMatchObject({
      reviewedStatus: {
        busy: true,
        items: expect.arrayContaining([expect.objectContaining({ id, phase: "preparing" })]),
      },
    });
    expect(desktop.applyReviewed).not.toHaveBeenCalled();
    download.reject(new Error("Source download failed (503)."));
    await vi.waitFor(async () => {
      expect(await app.handle({ action: "reviewedList" }, owner)).toMatchObject({
        reviewedStatus: {
          busy: false,
          canRetry: true,
          items: expect.arrayContaining([
            expect.objectContaining({ id, phase: "failed", operation: "install" }),
          ]),
        },
      });
    });
    expect(desktop.prepare).toHaveBeenCalledOnce();
    expect(desktop.applyReviewed).not.toHaveBeenCalled();
    await app.handle({ action: "reviewedRetry", ids: [id] }, owner);
    await vi.waitFor(() => expect(desktop.applyReviewed).toHaveBeenCalledOnce());
    expect(desktop.prepare).toHaveBeenCalledTimes(2);
    expect(desktop.showMessageBox).not.toHaveBeenCalled();
  } finally {
    download.resolve("managed");
    opening.resolve("stock");
    await launch;
  }
  expect(desktop.open).toHaveBeenCalledOnce();
});

it("keeps a reviewed Get out of a concurrent T3 edit", async () => {
  await using app = await fixture();
  const owner = { isDestroyed: () => false } as Electron.WebContents;
  const list = await app.handle({ action: "reviewedList" }, owner);
  if (!("reviewedStatus" in list)) throw new Error("Missing reviewed mods");
  const { id } = list.reviewedStatus.items.find((row) => row.appId === "t3" && !row.installed)!;
  const hold = Promise.withResolvers<string>();
  desktop.prepare.mockReturnValueOnce(hold.promise);
  const edit = app.handle({ action: "prepare" });
  try {
    await vi.waitFor(() => expect(desktop.prepare).toHaveBeenCalledOnce());
    await app.handle({ action: "reviewedInstall", ids: [id] }, owner);
    await vi.waitFor(async () => {
      expect(await app.handle({ action: "reviewedList" }, owner)).toMatchObject({
        reviewedStatus: {
          busy: false,
          items: expect.arrayContaining([
            expect.objectContaining({
              id,
              phase: "failed",
              error: "Finish the current T3 change first.",
            }),
          ]),
        },
      });
    });
    expect(desktop.prepare).toHaveBeenCalledOnce();
    expect(desktop.applyReviewed).not.toHaveBeenCalled();
  } finally {
    hold.resolve("managed");
    await edit;
  }
});

it.each([
  [sidebarV6, sidebar],
  [sidebarV5, sidebar],
  [sidebarV4, sidebar],
  [sidebarV3, sidebar],
  [previousSidebar, sidebar],
  [sidebarV2, sidebar],
  [inboxV3, inbox],
  [inboxV2, inbox],
  [previousInbox, inbox],
  [pickerV1, picker],
])("updates the installed $0.name using only the bundled reviewed target", async (old, current) => {
  desktop.cached.mockResolvedValueOnce([validate(old)]);
  desktop.installedPatches.mockResolvedValueOnce([old.patch]).mockResolvedValueOnce([old.patch]);
  desktop.macExists.mockResolvedValueOnce(true);
  desktop.applyReviewed.mockResolvedValueOnce("updated");
  desktop.current.mockResolvedValueOnce("updated");
  await using app = await fixture();
  const owner = { isDestroyed: () => false } as Electron.WebContents;
  const result = await app.handle({ action: "reviewedList" }, owner);
  if (!("reviewedStatus" in result)) throw Error("Expected reviewed mods");
  const row = result.reviewedStatus.items.find((item) => item.name === current.name)!;
  expect(row.updateAvailable).toBe(true);
  expect(desktop.applyReviewed).not.toHaveBeenCalled();
  await app.handle({ action: "reviewedUpdate", ids: [row.id] }, owner);
  await vi.waitFor(() =>
    expect(desktop.applyReviewed).toHaveBeenCalledWith(
      expect.objectContaining({
        operation: "update",
        patches: [
          expect.objectContaining({
            id: row.id,
            patch: old.patch,
            replacement: expect.objectContaining({ patch: current.patch }),
          }),
        ],
      }),
    ),
  );
  expect(desktop.applyReviewed).toHaveBeenCalledTimes(1);
  await vi.waitFor(() =>
    expect(desktop.syncMac).toHaveBeenCalledExactlyOnceWith("/fixture/app-data", {
      clientDir: "updated",
    }),
  );
  expect(desktop.buildMac.mock.calls[0]![0].native.canRelaunch?.()).toBe(true);
  expect(desktop.openPath).not.toHaveBeenCalled();
});

it("waits for the requested T3 replacement and verifies the installed revision", async () => {
  desktop.cached.mockResolvedValueOnce([validate(sidebar)]);
  desktop.installedPatches
    .mockResolvedValueOnce([sidebarV6.patch])
    .mockResolvedValueOnce([sidebarV6.patch])
    .mockResolvedValueOnce([sidebar.patch]);
  desktop.applyReviewed.mockResolvedValueOnce("updated");
  await using app = await fixture();
  const owner = windowOwner();
  const list = await app.handle({ action: "reviewedList" }, owner);
  if (!("reviewedStatus" in list)) throw Error("Expected reviewed mods");
  const old = list.reviewedStatus.items.find((row) => row.updateAvailable)!;
  const completed = await app.handle(
    Schema.decodeSync(sourceRequest)({
      action: "reviewedUpdate",
      ids: [old.id],
      waitForCommit: true,
    }),
    owner,
  );
  if (!("reviewedStatus" in completed)) throw Error("Expected an update receipt");
  expect(
    completed.reviewedStatus.items.find((row) => row.attempt?.requestedId === old.id),
  ).toMatchObject({
    installed: true,
    attempt: { operation: "update", phase: "committed" },
  });
});

it("serves T3 progress and the last verified patches while the saved workspace is locked", async () => {
  desktop.cached.mockResolvedValueOnce([validate(sidebar)]);
  await using app = await fixture();
  const owner = { isDestroyed: () => false } as Electron.WebContents;
  const started = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  desktop.applyReviewed.mockImplementationOnce(async () => {
    started.resolve();
    await finish.promise;
    return undefined;
  });
  const initial = await app.handle({ action: "catalog" });
  if (!("mods" in initial)) throw new Error("Missing T3 patches");
  const kept = initial.mods[0]!;
  desktop.installedPatches.mockResolvedValueOnce([kept.patch]);
  const list = await app.handle({ action: "reviewedList" }, owner);
  if (!("reviewedStatus" in list)) throw new Error("Missing reviewed mods");
  expect(list.reviewedStatus.items.filter((row) => row.appId === "t3")).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ name: "New Chat in Last Project", installed: true }),
      expect.objectContaining({ name: sidebar.name, installed: false }),
    ]),
  );
  const next = list.reviewedStatus.items.find((row) => row.appId === "t3" && !row.installed)!;
  try {
    await app.handle({ action: "reviewedInstall", ids: [next.id] }, owner);
    await started.promise;
    // The real saved-patch reader shares the serial build queue. Reject any
    // attempt to enqueue another read before the build can release it.
    desktop.installedPatches.mockRejectedValue(new Error("T3 build owns the workspace"));
    await expect(app.handle({ action: "catalog" })).resolves.toMatchObject({
      mods: initial.mods,
      installedPatches: [kept.patch],
    });
    await expect(app.handle({ action: "reviewedList" }, owner)).resolves.toMatchObject({
      reviewedStatus: {
        busy: true,
        items: expect.arrayContaining([
          expect.objectContaining({ id: next.id, phase: "building" }),
        ]),
      },
    });
  } finally {
    desktop.installedPatches.mockResolvedValue([kept.patch, "newly verified"]);
    finish.resolve();
    await vi.waitFor(async () => {
      const result = await app.handle({ action: "reviewedList" }, owner);
      expect(result).toMatchObject({ reviewedStatus: { busy: false } });
    });
    desktop.installedPatches.mockResolvedValue([]);
  }
  await expect(app.handle({ action: "catalog" })).resolves.toMatchObject({ installedPatches: [] });
});

it("keeps Picker pending through busy work, a close veto and a failed load until its client runs", async () => {
  await using app = await fixture();
  const owner = { isDestroyed: () => false } as Electron.WebContents;
  desktop.cached.mockResolvedValueOnce([validate(sidebar), validate(picker)]);
  desktop.current.mockResolvedValueOnce("sidebar");
  await app.handle({ action: "open" }, owner);
  const list = async () => {
    const result = await app.handle({ action: "reviewedList" }, owner);
    if (!("reviewedStatus" in result)) throw new Error("Missing catalog");
    return result.reviewedStatus;
  };
  const reopen = () => app.handle({ action: "reopenT3" }, owner);
  desktop.installedPatches.mockResolvedValueOnce([sidebar.patch]);
  const id = (await list()).items.find((item) => item.name === picker.name)!.id;
  desktop.applyReviewed.mockResolvedValueOnce("combined");
  desktop.current.mockResolvedValueOnce("combined");
  desktop.workActive.mockReturnValueOnce(true);
  desktop.installedPatches.mockResolvedValue([sidebar.patch, picker.patch]);
  // Exercise manual reopen without racing the two-second automatic retry.
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    await app.handle({ action: "reviewedInstall", ids: [id] }, owner);
    await vi.waitFor(async () => expect((await list()).busy).toBe(false));
    const pending = async () =>
      (await list()).items.filter((item) => "reopenRequired" in item).map((item) => item.id);
    expect(await pending()).toEqual([id]);
    const attempt = async () => (await list()).items.find((row) => row.id === id)?.attempt;
    const saved = await attempt();
    expect(saved).toMatchObject({ requestedId: id, operation: "install", phase: "committed" });
    desktop.status.mockResolvedValueOnce({
      saved: true,
      updatePending: false,
      reopenRequired: true,
    });
    await expect(reopen()).rejects.toThrow("saved T3 edition is unavailable");
    desktop.current.mockResolvedValue("combined");
    desktop.workActive.mockReturnValueOnce(true);
    await expect(reopen()).resolves.toMatchObject({ reopenBlocked: true });
    expect(desktop.closeForReopen).not.toHaveBeenCalled();
    desktop.closeForReopen.mockResolvedValueOnce(false);
    await expect(reopen()).resolves.toMatchObject({ reopened: false });
    expect(desktop.load.mock.calls).toEqual([["sidebar"]]);
    desktop.load.mockRejectedValueOnce(new Error("Client failed"));
    await expect(reopen()).rejects.toThrow("Client failed");
    expect(desktop.load.mock.calls).toEqual([["sidebar"], ["combined", "combined"], ["sidebar"]]);
    expect(desktop.rollback).not.toHaveBeenCalled();
    expect(await pending()).toEqual([id]);
    expect(await list()).not.toMatchObject({ t3Current: true });
    expect(await attempt()).toEqual(saved);
    await expect(reopen()).resolves.toMatchObject({ reopened: true });
    expect(desktop.load).toHaveBeenLastCalledWith("combined", "combined");
    expect(await pending()).toEqual([]);
    expect(await list()).toMatchObject({ t3Current: true });
    expect(await attempt()).toEqual({ ...saved, phase: "activated" });
  } finally {
    vi.useRealTimers();
    desktop.current.mockResolvedValue(undefined);
    desktop.installedPatches.mockResolvedValue([]);
  }
});

it("limits drift proposals to exact trusted packages and the workspace returned for this item", async () => {
  await using app = await fixture();
  const owner = { isDestroyed: () => false } as Electron.WebContents;
  const catalog = await app.handle({ action: "catalog" });
  if (!("mods" in catalog) || !Array.isArray(catalog.mods)) throw new Error("Missing starters");
  const first: SourceMod = catalog.mods[0]!;
  const changed = {
    ...first,
    name: "Inbox",
    patch: first.patch.replaceAll("chatRouteCommands.ts", "Changed.tsx") + "\n",
  };
  desktop.list.mockResolvedValueOnce([changed]);
  await app.handle({ action: "sync" });
  desktop.status.mockResolvedValue({ saved: true, updatePending: true });
  try {
    const result = await app.handle({ action: "reviewedList" }, owner);
    if (!("reviewedStatus" in result)) throw new Error("No reviewed catalog");
    const rows = result.reviewedStatus.items.filter((row) => row.appId === "t3");
    expect(rows).toHaveLength(catalog.mods.length);
    expect(rows.every((row) => row.canAdapt)).toBe(true);
    const id = rows[0]!.id;
    const workspace = NodePath.join(app.root, "copy");
    desktop.adapt.mockResolvedValueOnce({ candidate: { workspace }, prompt: "Adapt" });
    await expect(app.handle({ action: "reviewedAdapt", id: "t3:unknown" }, owner)).rejects.toThrow(
      "Refresh",
    );
    expect(await app.handle({ action: "reviewedAdapt", id }, owner)).toEqual({
      workspace,
      prompt: "Adapt",
    });
    expect(desktop.adapt.mock.calls[0]![0].mods[0]?.instructions).toBe(rows[0]?.description);
    desktop.adapt.mockResolvedValueOnce({ patch: "exact drift patch" });
    expect(await app.handle({ action: "reviewedInspect", id, workspace }, owner)).toEqual({
      patch: "exact drift patch",
      staged: undefined,
      workspace: undefined,
    });
    await expect(
      app.handle({ action: "reviewedApply", id, workspace, reviewedPatch: "tampered" }, owner),
    ).rejects.toThrow("suggestion changed");
    desktop.adapt.mockResolvedValueOnce({ applied: true, clientDir: "drifted-edition" });
    expect(
      await app.handle(
        { action: "reviewedApply", id, workspace, reviewedPatch: "exact drift patch" },
        owner,
      ),
    ).toEqual({ applied: true });
    desktop.adapt.mockResolvedValueOnce({ candidate: { workspace }, prompt: "Adapt" });
    expect(await app.handle({ action: "reviewedAdapt", id }, owner)).toEqual({
      workspace,
      prompt: "Adapt",
    });
    await expect(
      app.handle({ action: "reviewedDiscard", id, workspace: "wrong" }, owner),
    ).rejects.toThrow("no longer");
    expect(await app.handle({ action: "reviewedDiscard", id, workspace }, owner)).toEqual({});
    await expect(app.handle({ action: "reviewedInspect", id, workspace }, owner)).rejects.toThrow(
      "no longer",
    );
  } finally {
    desktop.status.mockResolvedValue({ saved: false, updatePending: false });
  }
});

it.each(["AGENT_NATIVE_ISOLATED", "AGENT_NATIVE_TEAM_MODS_DIR", "AGENT_NATIVE_TEAM_MODS_AS"])(
  "never resolves live Team with only %s set",
  async (key) => {
    await using root = await NodeFSP.mkdtempDisposable(
      NodePath.join(NodeOS.tmpdir(), "team-proof-"),
    );
    const resolveTeam = vi.fn(() => undefined);
    vi.stubEnv(key, "1");
    try {
      const launcher = createSourceLauncher(
        root.path,
        "t3code://app",
        () => undefined,
        true,
        undefined,
        undefined,
        undefined,
        resolveTeam,
      );
      try {
        const request = { id: "figcraft", teamEnv: "primary" };
        await expect(launcher.handle({ action: "teamList", ...request })).resolves.toMatchObject({
          team: { available: false },
        });
        await expect(
          launcher.handle({ action: "editorStageTeam", ...request, teamKey: "a".repeat(64) }),
        ).rejects.toThrow("not available");
        expect(resolveTeam).not.toHaveBeenCalled();
      } finally {
        await launcher.dispose();
      }
    } finally {
      vi.unstubAllEnvs();
    }
  },
);

function launchWithDirectoryTeam(root: string, service: TeamModService) {
  // The launcher snapshots these flags at construction. Exercise the injected directory
  // service even when the test runner itself was started in an isolated profile.
  vi.stubEnv("AGENT_NATIVE_ISOLATED", undefined);
  vi.stubEnv("AGENT_NATIVE_TEAM_MODS_DIR", undefined);
  vi.stubEnv("AGENT_NATIVE_TEAM_MODS_AS", undefined);
  try {
    return createSourceLauncher(
      root,
      "t3code://app",
      () => undefined,
      true,
      undefined,
      undefined,
      async () => ({ status: 200, json: { revoked: [] } }),
      () => service,
    );
  } finally {
    vi.unstubAllEnvs();
  }
}

it.each([
  ["withdrawn", "not-found"],
  ["replaced", "not-found"],
  ["closed", "Launcher closed."],
  ["wrong key", "invalid"],
  ["wrong revision", "not-found"],
  ["lost connection", "offline"],
])("rejects a late Team publish reply when %s", async (change, failure) => {
  const { createSourceModStore } = await import("./SourceModStore.ts");
  await using dir = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "team-publish-"),
  );
  const service = createDirectoryTeamService({
    root: NodePath.join(dir.path, "team"),
    identity: { email: "publisher@example.test", name: "Publisher" },
  });
  const mod = createSourceModStore().list()[0]!;
  const listing = { title: mod.name, summary: "Local changes." };
  desktop.shareDiff.mockResolvedValue(mod.patch);
  const list = vi.fn(service.list);
  const submit = vi.fn(async (input: Parameters<typeof service.submit>[0]) => {
    const sent = await service.submit(input);
    // The write committed, but another publisher session acts before this one sees its reply.
    if (change === "withdrawn") await service.withdraw(sent.key);
    if (change === "replaced") {
      await service.submit({
        ...input,
        package: {
          ...input.package,
          patch: mod.patch.replaceAll("chatRouteCommands.ts", "NewSidebar.tsx"),
        },
      });
    }
    if (change === "closed") await launcher.dispose();
    if (change === "lost connection") list.mockRejectedValueOnce(new Error("offline"));
    if (change === "wrong key") return { ...sent, key: "f".repeat(64) };
    if (change === "wrong revision") return { ...sent, revision: sent.revision + 1 };
    return sent;
  });
  const launcher = launchWithDirectoryTeam(dir.path, { ...service, list, submit });
  try {
    await expect(
      launcher.handle({ action: "teamSubmit", teamEnv: "primary", mod, listing }),
    ).rejects.toThrow(failure);
    if (change === "lost connection") {
      await expect(
        launcher.handle({ action: "teamList", teamEnv: "primary" }),
      ).resolves.toMatchObject({
        team: { items: [{ isAuthor: true, revision: 1 }] },
      });
    }
    expect(submit).toHaveBeenCalledTimes(1);
  } finally {
    if (change !== "closed") await launcher.dispose();
  }
});

it("installs only the current team revision through the private review path and never marks it reviewed", async () => {
  const { createSourceModStore } = await import("./SourceModStore.ts");
  const starter = createSourceModStore().list()[0]!;
  const pkg = (patch: string) => ({
    version: 1 as const,
    app: "t3" as const,
    base: starter.base,
    name: "Team sidebar",
    instructions: "Shared by a teammate.",
    patch,
  });
  const v1 = pkg(starter.patch);
  const v2 = pkg(starter.patch.replaceAll("chatRouteCommands.ts", "TeamSidebar.tsx"));
  const dir = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "team-install-"));
  const services = (email: string) =>
    createDirectoryTeamService({ root: dir.path, identity: { email, name: email } });
  const launch = async (email: string) => {
    const root = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "launcher-test-"));
    const launcher = launchWithDirectoryTeam(root.path, services(email));
    return {
      handle: launcher.handle,
      dispose: async () => (await launcher.dispose(), root.remove()),
    };
  };
  const listing = { title: "Team sidebar", summary: "A teammate's sidebar." };
  const a = await launch("a@example.test");
  let b = await launch("b@example.test");
  try {
    desktop.shareDiff.mockResolvedValue(v1.patch);
    const proposals = await import("./ModProposals.ts");
    const { proposalHash } = await import("./CommunityModReview.ts");
    const proposal = { mod: v1, listing: { ...listing, tags: [], screenshots: [], extras: {} } };
    using _proposal = vi.spyOn(proposals, "readModProposal").mockResolvedValue(proposal);
    const owner = { isDestroyed: () => false } as Electron.WebContents;
    const request = {
      action: "teamSubmit" as const,
      teamEnv: "env",
      id: "t3",
      workspace: "managed",
      reviewedDigest: proposalHash(proposal),
    };
    await expect(a.handle({ ...request, reviewedDigest: "a".repeat(64) }, owner)).rejects.toThrow(
      "changed",
    );
    const first = await a.handle(request, owner);
    const firstKey = (first as { team: { submitted: { key: string } } }).team.submitted.key;

    // A draft that differs from the saved mod, or a resubmission of the same changes, is refused.
    await expect(
      a.handle({ action: "teamSubmit", teamEnv: "env", mod: v2, listing }),
    ).rejects.toThrow("changed");
    await expect(
      a.handle({ action: "teamSubmit", teamEnv: "env", mod: v1, listing }),
    ).rejects.toThrow("duplicate-key");

    // B installs the exact patch the author saved, and nothing is applied by listing or installing.
    const installed = await b.handle({ action: "teamInstall", teamEnv: "env", teamKey: firstKey });
    expect(installed).toMatchObject({ source: "team", item: { patch: v1.patch } });
    expect(installed).not.toHaveProperty("item.reviewed");
    expect(desktop.apply).not.toHaveBeenCalled();
    // Applying goes through the same review path as a private file import.
    desktop.diff.mockResolvedValueOnce("").mockResolvedValueOnce("normalized Git diff");
    await b.handle({ action: "apply", mod: (installed as { item: SourceMod }).item }, owner);
    expect(desktop.apply).toHaveBeenCalledExactlyOnceWith(v1.patch, true);

    // After a cold reopen of B, the author updates. Only the new revision lists and installs.
    await b.dispose();
    b = await launch("b@example.test");
    desktop.shareDiff.mockResolvedValue(v2.patch);
    const second = await a.handle({ action: "teamSubmit", teamEnv: "env", mod: v2, listing });
    const secondKey = (second as { team: { submitted: { key: string } } }).team.submitted.key;
    const listed = await b.handle({ action: "teamList", teamEnv: "env" });
    expect((listed as { team: { items: { key: string }[] } }).team.items.map((i) => i.key)).toEqual(
      [secondKey],
    );
    await expect(
      b.handle({ action: "teamInstall", teamEnv: "env", teamKey: firstKey }),
    ).rejects.toThrow("not-found");
    await expect(
      b.handle({ action: "teamInstall", teamEnv: "env", teamKey: secondKey }),
    ).resolves.toMatchObject({ item: { patch: v2.patch } });

    expect(desktop.teamUpdatePatch).toHaveBeenLastCalledWith(v2.patch, {
      lineage: expect.stringContaining("a@example.test\n"),
      supersedesKey: firstKey,
    });

    // Withdrawing the current key removes it for B at once.
    await a.handle({ action: "teamWithdraw", teamEnv: "env", teamKey: secondKey });
    await expect(
      b.handle({ action: "teamInstall", teamEnv: "env", teamKey: secondKey }),
    ).rejects.toThrow("not-found");
  } finally {
    await a.dispose();
    await b.dispose();
    await dir.remove();
  }
});

async function squooshTestSource(tmp: { path: string }) {
  const { execFile } = await import("node:child_process");
  const { promisify } = await import("node:util");
  const runFile = promisify(execFile);

  const upstreamDir = NodePath.join(tmp.path, "squoosh-upstream");
  const patchesDir = NodePath.join(tmp.path, "patches");
  const teamDir = NodePath.join(tmp.path, "team");
  const binDir = NodePath.join(tmp.path, "bin");
  const npmDir = NodePath.join(tmp.path, "lib/node_modules/npm/bin");
  await NodeFSP.mkdir(upstreamDir, { recursive: true });
  await NodeFSP.mkdir(patchesDir, { recursive: true });
  await NodeFSP.mkdir(teamDir, { recursive: true });
  await NodeFSP.mkdir(binDir, { recursive: true });
  await NodeFSP.mkdir(npmDir, { recursive: true });
  await NodeFSP.writeFile(NodePath.join(npmDir, "npm-cli.js"), "");
  const realGit = (await runFile("which", ["git"])).stdout.trim();
  await NodeFSP.writeFile(NodePath.join(binDir, "git"), `#!/bin/sh\nexec "${realGit}" "$@"\n`, {
    mode: 0o755,
  });
  await NodeFSP.writeFile(
    NodePath.join(binDir, "node"),
    `#!/bin/sh
set -eu
case "$1" in
-v) echo v22.24.0 ;;
*/npm-cli.js) echo installed > installed ;;
node_modules/rollup/dist/bin/rollup)
  mkdir -p .tmp/build/static/c
  cp src/client/lazy-app/Compress/index.tsx .tmp/build/static/squoosh.js
  echo '<title>Squoosh</title><script src="squoosh.js"></script>' > .tmp/build/static/index.html ;;
*) exit 1 ;;
esac
`,
    { mode: 0o755 },
  );

  const gitEnv = {
    PATH: process.env.PATH,
    GIT_AUTHOR_NAME: "Test",
    GIT_AUTHOR_EMAIL: "test@localhost",
    GIT_COMMITTER_NAME: "Test",
    GIT_COMMITTER_EMAIL: "test@localhost",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
  };
  await runFile("git", ["init", "--quiet"], { cwd: upstreamDir, env: gitEnv });
  await NodeFSP.mkdir(NodePath.join(upstreamDir, "src/client/lazy-app/Compress"), {
    recursive: true,
  });
  await NodeFSP.writeFile(NodePath.join(upstreamDir, "package.json"), '{"name":"squoosh"}\n');
  await NodeFSP.writeFile(NodePath.join(upstreamDir, "rollup.config.js"), "export default {};\n");
  await NodeFSP.writeFile(NodePath.join(upstreamDir, ".gitignore"), ".tmp/\nnode_modules/\n");
  await NodeFSP.writeFile(
    NodePath.join(upstreamDir, "src/client/lazy-app/Compress/index.tsx"),
    'export const LABEL = "Stock Squoosh";\n',
  );
  await runFile("git", ["add", "."], { cwd: upstreamDir, env: gitEnv });
  await runFile("git", ["commit", "--quiet", "-m", "initial"], { cwd: upstreamDir, env: gitEnv });
  const rev = (
    await runFile("git", ["rev-parse", "HEAD"], { cwd: upstreamDir, env: gitEnv })
  ).stdout.trim();

  const spec: EditorSourceSpec = {
    kind: "node-rollup",
    id: "squoosh",
    name: "Squoosh",
    source: upstreamDir,
    version: "2.0.0-test",
    revision: rev,
    webDir: ".",
    nodeMajor: 22,
    entryMarker: "squoosh",
    editableRoots: ["src/client/"],
  };
  const editorOpts = {
    resolveSpec: (id: string) => (id === "squoosh" ? spec : undefined),
    basePatchesDir: () => patchesDir,
    env: { PATH: `${binDir}${NodePath.delimiter}/usr/bin:/bin` },
  };
  return { editorOpts, rev, teamDir, upstreamDir, runFile, gitEnv };
}

it("refuses a direct editor setup without room before asking, with an actionable message, then sets up", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "source-disk-"));
  const { editorOpts } = await squooshTestSource(tmp);
  let free = 2.5 * 1024 ** 3;
  const app = createSourceLauncher(
    NodePath.join(tmp.path, "progress"),
    "t3code://app",
    () => undefined,
    true,
    undefined,
    undefined,
    undefined,
    undefined,
    { ...editorOpts, freeBytes: async () => free },
  );
  const owner = windowOwner();
  try {
    desktop.showMessageBox.mockClear();
    await expect(
      app.handle({ action: "editorPrepare", id: "squoosh" }, owner),
    ).resolves.toMatchObject({
      setupIssue: "failed",
      setupError:
        "Not enough free space to set up Squoosh. Free at least 4 GB and try again. Your current version and edits are unchanged.",
    });
    expect(desktop.showMessageBox).not.toHaveBeenCalled();
    await expect(
      app.handle({ action: "editorStatus", id: "squoosh" }, owner),
    ).resolves.toMatchObject({ prepared: false });

    free = 64 * 1024 ** 3;
    const ready = await app.handle({ action: "editorPrepare", id: "squoosh" }, owner);
    expect(ready).toMatchObject({ workspace: expect.any(String) });
    expect(ready).not.toHaveProperty("setupError");
    expect(desktop.showMessageBox).toHaveBeenCalledOnce();
  } finally {
    await app.dispose();
  }
});

it("reports source preparation only after approval and only to the requesting window", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "source-consent-"),
  );
  const { editorOpts } = await squooshTestSource(tmp);
  const app = createSourceLauncher(
    NodePath.join(tmp.path, "progress"),
    "t3code://app",
    () => undefined,
    true,
    undefined,
    undefined,
    undefined,
    undefined,
    editorOpts,
  );
  const owner = windowOwner();
  const request = { action: "editorPrepare", id: "squoosh", requestId: "cancelled" } as const;
  const channel = "desktop:launcher-source-preparing";
  const reports = () => vi.mocked(owner.send).mock.calls.filter(([name]) => name === channel);
  try {
    const stages = () =>
      vi
        .mocked(owner.send)
        .mock.calls.filter(([name]) => name === "desktop:launcher-get-stage")
        .map(([, update]) => update);
    let atPrompt: unknown;
    desktop.showMessageBox.mockImplementationOnce(async () => {
      atPrompt = stages();
      return { response: 1 };
    });
    expect(await app.handle({ action: "editorInstall", id: request.id }, owner)).toMatchObject({
      setupIssue: "cancelled",
    });
    expect(atPrompt).toEqual([
      { app: request.id, stage: "approval", startedAt: expect.any(Number) },
    ]);
    expect(reports()).toEqual([]);
    expect(stages()).toEqual([
      expect.objectContaining({ app: request.id, stage: "approval" }),
      expect.objectContaining({ app: request.id, stage: null }),
    ]);

    desktop.showMessageBox.mockImplementationOnce(async () => {
      expect(reports()).toEqual([]);
      return { response: 1 };
    });
    expect(await app.handle(request, owner)).toMatchObject({ setupIssue: "cancelled" });
    expect(reports()).toEqual([]);
    const other = windowOwner();
    let status: Promise<unknown> | undefined;
    desktop.showMessageBox.mockImplementationOnce(async () => {
      status = app.handle({ action: "editorStatus", id: request.id }, other);
      expect(reports()).toEqual([]);
      return { response: 0 };
    });
    expect(await app.handle({ ...request, requestId: "retry" }, owner)).toMatchObject({
      workspace: expect.any(String),
    });
    await status;
    expect(reports()).toEqual([[channel, "retry"]]);
    expect(other.send).not.toHaveBeenCalledWith(channel, "retry");
  } finally {
    await app.dispose();
  }
});

it("brings the window forward for setup approval and lets the card cancel a prompt that never answers", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "source-approval-"),
  );
  const { editorOpts } = await squooshTestSource(tmp);
  const app = createSourceLauncher(
    NodePath.join(tmp.path, "progress"),
    "t3code://app",
    () => undefined,
    true,
    undefined,
    undefined,
    undefined,
    undefined,
    editorOpts,
  );
  const owner = windowOwner();
  const { BrowserWindow } = await import("electron");
  const parent = {
    isDestroyed: () => false,
    isFocusable: () => true,
    isVisible: () => false,
    isMinimized: vi.fn(() => true),
    restore: vi.fn(),
    show: vi.fn(),
    focus: vi.fn(),
  };
  vi.mocked(BrowserWindow.fromWebContents).mockReturnValueOnce(
    parent as unknown as Electron.BrowserWindow,
  );
  desktop.showMessageBox.mockImplementationOnce(() => new Promise(() => {}));
  try {
    const pending = app.handle({ action: "editorInstall", id: "squoosh" }, owner);
    await vi.waitFor(() => expect(desktop.showMessageBox).toHaveBeenCalled());
    expect(parent.restore).toHaveBeenCalledOnce();
    expect(parent.show).toHaveBeenCalledOnce();
    expect(parent.focus).toHaveBeenCalledOnce();
    expect(desktop.showMessageBox).toHaveBeenLastCalledWith(
      parent,
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    await app.handle({ action: "cancelApproval", id: "squoosh" }, owner);
    expect(await pending).toMatchObject({ setupIssue: "cancelled" });
    const stages = vi
      .mocked(owner.send)
      .mock.calls.filter(([name]) => name === "desktop:launcher-get-stage")
      .map(([, update]) => update);
    expect(stages.at(-1)).toMatchObject({ app: "squoosh", stage: null });
    expect(await app.handle({ action: "cancelApproval", id: "squoosh" }, owner)).toEqual({
      cancelled: false,
    });
  } finally {
    await app.dispose();
  }
});

it("declines setup for a non-focusable window without showing, focusing, or prompting", async () => {
  const state = { focusable: false, visible: true, minimized: false };
  await using tmp = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "source-approval-hidden-"),
  );
  const { editorOpts } = await squooshTestSource(tmp);
  const app = createSourceLauncher(
    NodePath.join(tmp.path, "progress"),
    "t3code://app",
    () => undefined,
    true,
    undefined,
    undefined,
    undefined,
    undefined,
    editorOpts,
  );
  const owner = windowOwner();
  const { BrowserWindow } = await import("electron");
  const parent = {
    isDestroyed: () => false,
    isFocusable: () => state.focusable,
    isVisible: () => state.visible,
    isMinimized: () => state.minimized,
    restore: vi.fn(),
    show: vi.fn(),
    focus: vi.fn(),
  };
  vi.mocked(BrowserWindow.fromWebContents).mockReturnValueOnce(
    parent as unknown as Electron.BrowserWindow,
  );
  desktop.showMessageBox.mockClear();
  try {
    expect(await app.handle({ action: "editorInstall", id: "squoosh" }, owner)).toMatchObject({
      setupIssue: "cancelled",
    });
    expect(parent.restore).not.toHaveBeenCalled();
    expect(parent.show).not.toHaveBeenCalled();
    expect(parent.focus).not.toHaveBeenCalled();
    expect(desktop.showMessageBox).not.toHaveBeenCalled();
  } finally {
    await app.dispose();
  }
});

describe("setup for a window the user hid", () => {
  async function hidden() {
    const tmp = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "source-approval-held-"));
    const { editorOpts } = await squooshTestSource({ path: tmp });
    const app = createSourceLauncher(
      NodePath.join(tmp, "progress"),
      "t3code://app",
      () => undefined,
      true,
      undefined,
      undefined,
      undefined,
      undefined,
      editorOpts,
    );
    const owner = windowOwner();
    const { BrowserWindow } = await import("electron");
    const events = new NodeEvents.EventEmitter();
    const state = { visible: false };
    const parent = Object.assign(events, {
      isDestroyed: () => false,
      isFocusable: () => true,
      isVisible: () => state.visible,
      isMinimized: () => false,
      restore: vi.fn(),
      show: vi.fn(() => {
        state.visible = true;
      }),
      focus: vi.fn(),
    });
    vi.mocked(BrowserWindow.fromWebContents).mockReturnValueOnce(
      parent as unknown as Electron.BrowserWindow,
    );
    desktop.showMessageBox.mockClear();
    return {
      app,
      owner,
      parent,
      state,
      dispose: async () => {
        await app.dispose();
        await NodeFSP.rm(tmp, { recursive: true, force: true });
      },
    };
  }
  const listeners = (parent: NodeEvents.EventEmitter) =>
    parent.listenerCount("show") + parent.listenerCount("closed");

  it("holds the prompt until the window is shown, then asks", async () => {
    const { app, owner, parent, state, dispose } = await hidden();
    desktop.showMessageBox.mockImplementationOnce(async () => ({ response: 1 }));
    try {
      const pending = app.handle({ action: "editorInstall", id: "squoosh" }, owner);
      await vi.waitFor(() => expect(parent.listenerCount("show")).toBe(1));
      expect(desktop.showMessageBox).not.toHaveBeenCalled();
      expect(parent.show).not.toHaveBeenCalled();
      expect(parent.focus).not.toHaveBeenCalled();
      state.visible = true;
      parent.emit("show");
      expect(await pending).toMatchObject({ setupIssue: "cancelled" });
      expect(desktop.showMessageBox).toHaveBeenCalledOnce();
      expect(listeners(parent)).toBe(0);
    } finally {
      await dispose();
    }
  });

  it("ends the wait when the request is cancelled, and never asks afterwards", async () => {
    const { app, owner, parent, dispose } = await hidden();
    try {
      const pending = app.handle({ action: "editorInstall", id: "squoosh" }, owner);
      await vi.waitFor(() => expect(parent.listenerCount("show")).toBe(1));
      await app.handle({ action: "cancelApproval", id: "squoosh" }, owner);
      expect(await pending).toMatchObject({ setupIssue: "cancelled" });
      expect(listeners(parent)).toBe(0);
      parent.emit("show");
      expect(desktop.showMessageBox).not.toHaveBeenCalled();
      expect(parent.show).not.toHaveBeenCalled();
    } finally {
      await dispose();
    }
  });

  it("ends the wait when the window closes", async () => {
    const { app, owner, parent, dispose } = await hidden();
    try {
      const pending = app.handle({ action: "editorInstall", id: "squoosh" }, owner);
      await vi.waitFor(() => expect(parent.listenerCount("closed")).toBe(1));
      parent.emit("closed");
      expect(await pending).toMatchObject({ setupIssue: "cancelled" });
      expect(listeners(parent)).toBe(0);
      expect(desktop.showMessageBox).not.toHaveBeenCalled();
    } finally {
      await dispose();
    }
  });

  it("holds T3 confirmSetup until a hidden window is shown and declines non-focusable windows", async () => {
    const { app, owner, parent, state, dispose } = await hidden();
    desktop.ensureTools.mockImplementationOnce(
      async (confirm?: (plan: unknown) => Promise<boolean>) => {
        const ok = await confirm?.({
          tools: ["Node"],
          downloadBytes: 10_000_000,
          dependencies: true,
        });
        if (!ok) throw new Error("cancelled");
      },
    );
    desktop.showMessageBox.mockImplementationOnce(async () => ({ response: 1 }));
    try {
      const pending = app.handle({ action: "prepare" }, owner);
      await vi.waitFor(() => expect(parent.listenerCount("show")).toBe(1));
      expect(desktop.showMessageBox).not.toHaveBeenCalled();
      expect(parent.show).not.toHaveBeenCalled();
      expect(parent.focus).not.toHaveBeenCalled();
      state.visible = true;
      parent.emit("show");
      expect(await pending).toMatchObject({ setupIssue: "cancelled" });
      expect(desktop.showMessageBox).toHaveBeenCalledOnce();
      expect(listeners(parent)).toBe(0);

      const { BrowserWindow } = await import("electron");
      const unfocusable = Object.assign(new NodeEvents.EventEmitter(), {
        isDestroyed: () => false,
        isFocusable: () => false,
        isVisible: () => true,
        isMinimized: () => false,
        restore: vi.fn(),
        show: vi.fn(),
        focus: vi.fn(),
      });
      vi.mocked(BrowserWindow.fromWebContents).mockReturnValueOnce(
        unfocusable as unknown as Electron.BrowserWindow,
      );
      desktop.ensureTools.mockImplementationOnce(
        async (confirm?: (plan: unknown) => Promise<boolean>) => {
          const ok = await confirm?.({
            tools: ["Node"],
            downloadBytes: 10_000_000,
            dependencies: true,
          });
          if (!ok) throw new Error("cancelled");
        },
      );
      desktop.showMessageBox.mockClear();
      expect(await app.handle({ action: "prepare" }, owner)).toMatchObject({
        setupIssue: "cancelled",
      });
      expect(desktop.showMessageBox).not.toHaveBeenCalled();
      expect(unfocusable.show).not.toHaveBeenCalled();
      expect(unfocusable.focus).not.toHaveBeenCalled();
    } finally {
      await dispose();
    }
  });
});

it("stages the selected Store revision for review without a file and refuses stale or duplicate requests", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "squoosh-public-"),
  );
  const { editorOpts, rev, upstreamDir, runFile, gitEnv } = await squooshTestSource(tmp);

  const file = "src/client/lazy-app/Compress/index.tsx";
  await NodeFSP.writeFile(NodePath.join(upstreamDir, file), 'export const LABEL = "Compact";\n');
  const patch = (
    await runFile("git", ["diff", "--full-index", "--", file], { cwd: upstreamDir, env: gitEnv })
  ).stdout;
  const modV1 = {
    version: 1,
    app: "squoosh",
    base: rev,
    name: "Compact",
    instructions: "Shorten the label.",
    patch,
  };
  const listing = { title: "Compact", summary: "Shorten label", tags: ["squoosh"] };
  // A Store Get stages the current revision directly for review in a fresh profile.
  const directory = [
    {
      repo: "example/compact",
      revision: "b".repeat(40),
      mod: modV1,
      listing: { ...listing, screenshots: [], extras: {} },
    },
  ];
  const basePatchesDir = vi.fn(editorOpts.basePatchesDir);
  let withdrawn = false;
  const launch = () =>
    createSourceLauncher(
      NodePath.join(tmp.path, "community"),
      "t3code://app",
      () => undefined,
      true,
      undefined,
      undefined,
      async () => ({ status: 200, json: { mods: withdrawn ? [] : directory, revoked: [] } }),
      undefined,
      { ...editorOpts, basePatchesDir },
    );
  let community = launch();
  try {
    const recipient = { isDestroyed: () => false } as Electron.WebContents;
    const { publicMods } = (await community.handle({ action: "modDirectory" }, recipient)) as {
      publicMods: { digest: string }[];
    };
    const request = {
      action: "editorStageCommunity" as const,
      id: "squoosh",
      reviewedDigest: publicMods[0]!.digest,
    };
    directory[0]!.revision = "c".repeat(40);
    await expect(community.handle(request, recipient)).rejects.toThrow("Refresh Apps & Mods");
    directory[0]!.revision = "b".repeat(40);
    await expect(
      community.handle(request, { isDestroyed: () => true } as Electron.WebContents),
    ).rejects.toThrow("Refresh Apps & Mods");
    // The author withdraws the listing while the editor prepares its source.
    basePatchesDir.mockImplementationOnce(() => {
      withdrawn = true;
      return editorOpts.basePatchesDir();
    });
    await expect(community.handle(request, recipient)).rejects.toThrow("Refresh Apps & Mods");
    await expect(community.handle(request, recipient)).rejects.toThrow("Refresh Apps & Mods");
    await expect(
      community.handle({ action: "editorReview", id: "squoosh" }, recipient),
    ).resolves.toMatchObject({ patch: "" });
    withdrawn = false;
    await expect(community.handle(request, recipient)).resolves.toMatchObject({
      patch: modV1.patch,
    });
    await expect(community.handle(request, recipient)).rejects.toThrow("Discard or keep");
    expect(desktop.showSaveDialog).not.toHaveBeenCalled();
    await expect(
      community.handle({ action: "editorReview", id: "squoosh" }, recipient),
    ).resolves.toMatchObject({ patch: modV1.patch });
    await community.handle(
      { action: "editorPreview", id: "squoosh", reviewedPatch: modV1.patch },
      recipient,
    );
    await community.handle({ action: "editorSave", id: "squoosh" }, recipient);
    await community.dispose();
    community = launch();
    await expect(
      community.handle({ action: "editorStatus", id: "squoosh" }, recipient),
    ).resolves.toMatchObject({ saved: true, canRollback: true });
    await community.handle({ action: "editorRollback", id: "squoosh" }, recipient);
    await expect(
      community.handle({ action: "editorStatus", id: "squoosh" }, recipient),
    ).resolves.toMatchObject({ saved: false });
    const { workspace } = (await community.handle(
      { action: "editorPrepare", id: "squoosh" },
      recipient,
    )) as { workspace: string };
    expect(await NodeFSP.readFile(NodePath.join(workspace, file), "utf8")).toBe(
      'export const LABEL = "Stock Squoosh";\n',
    );
  } finally {
    await community.dispose();
  }
});

it("previews a mod from a GitHub link and stages exactly the reviewed bytes", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "squoosh-github-"),
  );
  const { editorOpts, rev, upstreamDir, runFile, gitEnv } = await squooshTestSource(tmp);
  const file = "src/client/lazy-app/Compress/index.tsx";
  await NodeFSP.writeFile(NodePath.join(upstreamDir, file), 'export const LABEL = "Linked";\n');
  const patch = (
    await runFile("git", ["diff", "--full-index", "--", file], { cwd: upstreamDir, env: gitEnv })
  ).stdout;
  const hosted = {
    version: 1,
    app: "squoosh",
    base: rev,
    name: "Linked",
    instructions: "Shorten the label.",
    patch,
  };
  let body = JSON.stringify(hosted);
  const revoked: string[] = [];
  const revision = "c".repeat(40);
  let head = revision;
  vi.stubGlobal("fetch", async (url: string) =>
    url === "https://api.github.com/repos/example/linked/commits/HEAD"
      ? new Response(head)
      : url === "https://raw.githubusercontent.com/example/linked/" + head + "/mod.t3mod.json"
        ? new Response(body)
        : new Response("", { status: 404 }),
  );
  const launch = () =>
    createSourceLauncher(
      NodePath.join(tmp.path, "linked"),
      "t3code://app",
      () => undefined,
      true,
      undefined,
      undefined,
      async () => ({ status: 200, json: { revoked } }),
      undefined,
      editorOpts,
    );
  let linked = launch();
  try {
    const owner = { isDestroyed: () => false } as Electron.WebContents;
    const preview = {
      action: "modUrlPreview",
      modUrl: "https://github.com/example/linked",
    } as const;
    revoked.push(revision);
    await expect(linked.handle(preview, owner)).rejects.toThrow("was blocked");
    revoked.length = 0;
    const { modUrl } = (await linked.handle(preview, owner)) as {
      modUrl: { digest: string; title: string };
    };
    expect(modUrl.title).toBe("Linked");
    revoked.push("c".repeat(40));
    await expect(
      linked.handle(
        { action: "modUrlPreview", modUrl: "https://github.com/example/linked" },
        owner,
      ),
    ).rejects.toThrow("blocked");
    revoked.pop();
    const request = {
      action: "editorStageUrl" as const,
      id: "squoosh",
      modUrl: "https://github.com/example/linked",
      reviewedDigest: modUrl.digest,
    };
    body = JSON.stringify({ ...hosted, instructions: "Something else now." });
    await expect(linked.handle(request, owner)).rejects.toThrow("changed on GitHub");
    await expect(linked.handle({ ...request, id: "t3" }, owner)).rejects.toThrow();
    body = JSON.stringify(hosted);
    // The branch can move while keeping exactly the same package bytes.
    head = "d".repeat(40);
    await expect(linked.handle(request, owner)).rejects.toThrow("changed on GitHub");
    head = revision;
    await expect(
      linked.handle(request, { isDestroyed: () => true } as Electron.WebContents),
    ).rejects.toThrow("Review the mod");
    revoked.push(revision);
    await expect(linked.handle(request, owner)).rejects.toThrow("was blocked");
    revoked.length = 0;
    await expect(linked.handle(request, owner)).resolves.toMatchObject({ patch: hosted.patch });
    // A blocked patch is refused before the draft changes, whatever the person approved.
    revoked.push(NodeCrypto.hash("sha256", hosted.patch));
    await expect(linked.handle(request, owner)).rejects.toThrow("was blocked");
    revoked[0] = revision;
    const trial = { action: "editorPreview", id: "squoosh", reviewedPatch: hosted.patch } as const;
    await expect(linked.handle(trial, owner)).rejects.toThrow("was blocked");
    revoked.length = 0;
    await linked.handle(trial, owner);
    revoked.push(revision);
    await expect(
      linked.handle({ action: "modTrialBlocked", id: "squoosh" }, owner),
    ).resolves.toMatchObject({ blocked: true });
    await expect(linked.handle({ action: "editorSave", id: "squoosh" }, owner)).rejects.toThrow(
      "was blocked",
    );
    await expect(
      linked.handle({ action: "editorDiscard", id: "squoosh", reviewedPatch: hosted.patch }, owner),
    ).resolves.toMatchObject({ previewing: false });
    await expect(
      linked.handle({ action: "modTrialBlocked", id: "squoosh" }, owner),
    ).resolves.toMatchObject({ blocked: false });
    revoked.length = 0;
    await linked.handle(request, owner);
    await linked.handle(trial, owner);
    await linked.handle({ action: "editorSave", id: "squoosh" }, owner);
    await linked.dispose();
    linked = launch();
    revoked.push(revision);
    await expect(linked.editorEdition("squoosh")).rejects.toThrow("A mod was blocked");
    await expect(
      linked.handle({ action: "modRevoked", id: "squoosh" }, owner),
    ).resolves.toMatchObject({
      revoked: [{ title: "Linked", latest: true }],
    });
  } finally {
    vi.unstubAllGlobals();
    await linked.dispose();
  }
});

it("sends a mod for an app the editor cannot take to the full-source review", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "full-source-github-"),
  );
  const { editorOpts } = await squooshTestSource(tmp);
  const commit = "c".repeat(40);
  const manifest = {
    schemaVersion: 2,
    kind: "source",
    defaultOn: false,
    app: "other-editor",
    id: "server-change",
    version: 1,
    title: "Server change",
    summary: "Changes the server.",
    description: "Changes the server.",
    author: "example",
    base: "a".repeat(40),
    target: { repo: "someone/other-editor", subdir: "." },
    metadata: { intent: "Changes the server.", networkHosts: [], checks: [] },
  };
  const hosted: Record<string, string> = {
    "mod.json": JSON.stringify(manifest),
    "README.md": "# Server change\n",
    "changes.patch":
      "diff --git a/server/main.ts b/server/main.ts\n--- a/server/main.ts\n+++ b/server/main.ts\n@@ -1 +1 @@\n-a\n+b\n",
  };
  vi.stubGlobal("fetch", async (url: string) => {
    if (url === "https://api.github.com/repos/someone/other-editor/commits/HEAD")
      return new Response("a".repeat(40));
    if (url === "https://api.github.com/repos/example/linked/commits/HEAD")
      return new Response(commit);
    const [, name] =
      /^https:\/\/raw\.githubusercontent\.com\/example\/linked\/(?:HEAD|c{40})\/(.+)$/.exec(url) ??
      [];
    const body = name ? hosted[name] : undefined;
    return body === undefined ? new Response("", { status: 404 }) : new Response(body);
  });
  {
    using _windows = vi.spyOn(HostProcess.Platform, "defaultValue").mockReturnValue("win32");
    const windowsLauncher = createSourceLauncher(
      NodePath.join(tmp.path, "windows"),
      "t3code://app",
      () => undefined,
      true,
      undefined,
      undefined,
      async () => ({ status: 200, json: { revoked: [] } }),
      undefined,
      editorOpts,
    );
    try {
      await expect(
        windowsLauncher.handle(
          { action: "modUrlPreview", modUrl: "https://github.com/example/linked" },
          windowOwner(),
        ),
      ).rejects.toThrow("isn’t available on Windows yet");
      await expect(
        windowsLauncher.handle(
          { action: "modFullSourceRun", requestId: "test-windows", reviewedDigest: "a".repeat(64) },
          windowOwner(),
        ),
      ).rejects.toThrow("isn’t available on Windows yet");
    } finally {
      await windowsLauncher.dispose();
    }
  }
  const linked = createSourceLauncher(
    NodePath.join(tmp.path, "linked"),
    "t3code://app",
    () => undefined,
    true,
    undefined,
    undefined,
    async () => ({ status: 200, json: { revoked: [] } }),
    undefined,
    editorOpts,
  );
  try {
    const owner = windowOwner();
    const reply = (await linked.handle(
      { action: "modUrlPreview", modUrl: "https://github.com/example/linked" },
      owner,
    )) as { modUrl?: unknown; fullSource?: { reviewId: string; repo: string; files: string[] } };
    expect(reply.modUrl).toBeUndefined();
    expect(reply.fullSource).toMatchObject({
      repo: "someone/other-editor",
      appRevision: "a".repeat(40),
      files: ["server/main.ts"],
      source: { url: `https://github.com/example/linked/tree/${commit}` },
    });
    // Nothing runs without the window that asked, or for a review Desktop never made.
    const request = {
      action: "modFullSourceRun" as const,
      requestId: "run-confirmed",
      reviewedDigest: reply.fullSource!.reviewId,
    };
    await expect(
      linked.handle(request, { isDestroyed: () => true } as Electron.WebContents),
    ).rejects.toThrow("Review this mod again");
    await expect(
      linked.handle({ ...request, reviewedDigest: "0".repeat(32) }, owner),
    ).rejects.toThrow("Review this mod again");
    const { BrowserWindow } = await import("electron");
    const parent = {
      isDestroyed: () => false,
      isFocusable: () => true,
      isVisible: () => true,
      isMinimized: () => false,
      show: vi.fn(),
      focus: vi.fn(),
    };
    vi.mocked(BrowserWindow.fromWebContents).mockReturnValueOnce(
      parent as unknown as Electron.BrowserWindow,
    );
    const dialog = Promise.withResolvers<{ response: number }>();
    desktop.showMessageBox.mockClear().mockReturnValueOnce(dialog.promise);
    const pending = linked.handle(request, owner);
    try {
      await vi.waitFor(() => expect(desktop.showMessageBox).toHaveBeenCalledOnce());
      await expect(
        linked.handle({ action: "cancelOpen", requestId: request.requestId }, owner),
      ).resolves.toMatchObject({ cancelled: true });
      await expect(pending).resolves.toMatchObject({ setupIssue: "cancelled" });
      expect(desktop.showMessageBox).toHaveBeenCalledWith(
        parent,
        expect.objectContaining({ signal: expect.objectContaining({ aborted: true }) }),
      );
    } finally {
      dialog.resolve({ response: 1 });
    }
  } finally {
    vi.unstubAllGlobals();
    await linked.dispose();
  }
});

it("shares, discovers, stages, keeps, rolls back, updates, and withdraws a Squoosh team mod through real editor editions", async () => {
  const tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "squoosh-team-"));
  const { editorOpts, rev, teamDir } = await squooshTestSource(tmp);
  const launch = (profileDir: string, email: string) => {
    vi.stubEnv("AGENT_NATIVE_TEAM_MODS_DIR", teamDir);
    vi.stubEnv("AGENT_NATIVE_TEAM_MODS_AS", email);
    try {
      return createSourceLauncher(
        profileDir,
        "t3code://app",
        () => undefined,
        true,
        undefined,
        undefined,
        async () => ({ status: 200, json: { revoked: [] } }),
        () => {
          throw new Error("An explicit preview must never contact live Team.");
        },
        editorOpts,
      );
    } finally {
      vi.unstubAllEnvs();
    }
  };

  const profileA = NodePath.join(tmp.path, "alice");
  const profileB = NodePath.join(tmp.path, "bob");
  const a = launch(profileA, "author@example.test");
  let b = launch(profileB, "recipient@example.test");
  const listing = {
    title: "Compact Squoosh Label",
    summary: "Shortens the Squoosh compress header label.",
    tags: ["squoosh"],
  };
  try {
    // Unsupported editors fail closed on team actions.
    await expect(
      a.handle({ action: "teamList", id: "unknown-editor", teamEnv: "env" }),
    ).rejects.toThrow("Source editing is not available");

    // Author A edits, previews, and keeps Squoosh v1.
    const preparedA = (await a.handle({ action: "editorPrepare", id: "squoosh" })) as {
      workspace: string;
    };
    const fileA = NodePath.join(preparedA.workspace, "src/client/lazy-app/Compress/index.tsx");
    await NodeFSP.writeFile(fileA, 'export const LABEL = "Team Squoosh V1";\n');
    const reviewA = (await a.handle({ action: "editorReview", id: "squoosh" })) as {
      patch: string;
    };
    await a.handle({ action: "editorPreview", id: "squoosh", reviewedPatch: reviewA.patch });
    await a.handle({ action: "editorSave", id: "squoosh" });
    const sharedV1 = (
      (await a.handle({ action: "editorShare", id: "squoosh" })) as {
        share: { patch: string; base: string };
      }
    ).share;
    expect(sharedV1.base).toBe(rev);

    const modV1 = {
      version: 1 as const,
      app: "squoosh" as const,
      base: sharedV1.base,
      name: "Compact Squoosh Label",
      instructions: "Shorten the Squoosh compress label.",
      intent: "Shorten the Squoosh compress label.",
      goal: "Fit narrow panes cleanly.",
      acceptanceChecks: ["Header shows Team Squoosh V1"],
      patch: sharedV1.patch,
    };
    // Cancelling the Save dialog reports saved: false without writing a file; choosing a path reports saved: true.
    desktop.showSaveDialog.mockResolvedValueOnce({ canceled: true, filePath: "" });
    await expect(a.handle({ action: "editorExport", id: "squoosh", mod: modV1 })).resolves.toEqual({
      saved: false,
    });
    const exportedFile = NodePath.join(tmp.path, "compact-squoosh.t3mod.json");
    desktop.showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath: exportedFile });
    await expect(a.handle({ action: "editorExport", id: "squoosh", mod: modV1 })).resolves.toEqual({
      saved: true,
    });
    expect(JSON.parse(await NodeFSP.readFile(exportedFile, "utf8"))).toMatchObject({
      app: "squoosh",
      name: modV1.name,
    });

    const sub1 = await a.handle({
      action: "teamSubmit",
      id: "squoosh",
      teamEnv: "env",
      mod: modV1,
      listing,
    });
    expect(sub1).toMatchObject({ team: { preview: true } });
    const key1 = (sub1 as { team: { submitted: { key: string; revision: number } } }).team.submitted
      .key;

    // Resubmitting identical changes or wrong base is refused.
    await expect(
      a.handle({ action: "teamSubmit", id: "squoosh", teamEnv: "env", mod: modV1, listing }),
    ).rejects.toThrow("duplicate-key");
    await expect(
      a.handle({
        action: "teamSubmit",
        id: "squoosh",
        teamEnv: "env",
        mod: { ...modV1, base: "0".repeat(40) },
        listing,
      }),
    ).rejects.toThrow("Open Share mod again");

    // Recipient B discovers v1 via authoritative editor base and cannot use teamInstall directly.
    const listedB = (await b.handle({
      action: "teamList",
      id: "squoosh",
      teamEnv: "env",
    })) as { team: { items: Array<{ key: string; revision: number }> } };
    expect(listedB.team.items).toMatchObject([{ key: key1, isAuthor: false }]);
    await expect(
      b.handle({ action: "teamInstall", id: "squoosh", teamEnv: "env", teamKey: key1 }),
    ).rejects.toThrow("editor install action");

    // Recipient B's unsaved local draft is preserved fail-closed.
    const preparedB = (await b.handle({ action: "editorPrepare", id: "squoosh" })) as {
      workspace: string;
    };
    const fileB = NodePath.join(preparedB.workspace, "src/client/lazy-app/Compress/index.tsx");
    const stockB = await NodeFSP.readFile(fileB, "utf8");
    const draftB = 'export const LABEL = "Bob Local Draft";\n';
    await NodeFSP.writeFile(fileB, draftB);
    await expect(
      b.handle(
        { action: "editorStageTeam", id: "squoosh", teamEnv: "env", teamKey: key1 },
        windowOwner(),
      ),
    ).rejects.toThrow("Discard or keep your Squoosh draft");
    expect(await NodeFSP.readFile(fileB, "utf8")).toBe(draftB);

    // Clear draft -> stage team mod -> carries intent/checks, never marked reviewed -> preview -> keep.
    await NodeFSP.writeFile(fileB, stockB);
    const staged = (await b.handle(
      {
        action: "editorStageTeam",
        id: "squoosh",
        teamEnv: "env",
        teamKey: key1,
      },
      windowOwner(),
    )) as { item: { goal?: string; acceptanceChecks?: string[] }; patch: string; source: string };
    expect(staged.source).toBe("team");
    expect(staged.item.goal).toBe("Fit narrow panes cleanly.");
    expect(staged.item.acceptanceChecks).toEqual(["Header shows Team Squoosh V1"]);
    expect(staged.item).not.toHaveProperty("reviewed");

    await b.handle({ action: "editorPreview", id: "squoosh", reviewedPatch: staged.patch });
    await b.handle({ action: "editorSave", id: "squoosh" });

    // Keep v1 installed across a cold restart and the next publication.
    await b.dispose();
    b = launch(profileB, "recipient@example.test");
    const coldStatus = (await b.handle({ action: "editorStatus", id: "squoosh" })) as {
      saved: boolean;
      canRollback: boolean;
      editionUrl?: string;
    };
    expect(coldStatus.saved).toBe(true);
    expect(coldStatus.canRollback).toBe(true);
    expect(coldStatus.editionUrl).toContain("squoosh");
    const keptB = await NodeFSP.readFile(fileB, "utf8");
    expect(keptB).toContain("Team Squoosh V1");

    // Author A publishes v2 via the reviewed proposal path -> supersedes v1 -> stale v1 key rejected -> withdraw hides v2.
    await NodeFSP.writeFile(fileA, 'export const LABEL = "Team Squoosh V2";\n');
    const reviewV2 = (await a.handle({ action: "editorReview", id: "squoosh" })) as {
      patch: string;
    };
    await a.handle({ action: "editorPreview", id: "squoosh", reviewedPatch: reviewV2.patch });
    await a.handle({ action: "editorSave", id: "squoosh" });
    const sharedV2 = (
      (await a.handle({ action: "editorShare", id: "squoosh" })) as {
        share: { patch: string; base: string };
      }
    ).share;
    const proposals = await import("./ModProposals.ts");
    const { proposalHash } = await import("./CommunityModReview.ts");
    const proposalV2 = {
      mod: { ...modV1, patch: sharedV2.patch },
      listing: { ...listing, screenshots: [], extras: {} },
    };
    using _proposal = vi.spyOn(proposals, "readModProposal").mockResolvedValue(proposalV2);
    const owner = { isDestroyed: () => false } as Electron.WebContents;
    await expect(
      a.handle(
        {
          action: "teamSubmit",
          id: "squoosh",
          workspace: preparedA.workspace,
          reviewedDigest: "f".repeat(64),
          teamEnv: "env",
        },
        owner,
      ),
    ).rejects.toThrow("changed");
    const sub2 = await a.handle(
      {
        action: "teamSubmit",
        id: "squoosh",
        workspace: preparedA.workspace,
        reviewedDigest: proposalHash(proposalV2),
        teamEnv: "env",
      },
      owner,
    );
    const key2 = (sub2 as { team: { submitted: { key: string; revision: number } } }).team.submitted
      .key;
    expect((sub2 as { team: { submitted: { revision: number } } }).team.submitted.revision).toBe(2);

    await expect(
      b.handle(
        { action: "editorStageTeam", id: "squoosh", teamEnv: "env", teamKey: key1 },
        windowOwner(),
      ),
    ).rejects.toThrow("not-found");
    const update = {
      action: "editorStageTeam",
      id: "squoosh",
      teamEnv: "env",
      teamKey: key2,
    } as const;
    await NodeFSP.writeFile(fileB, draftB);
    await expect(b.handle(update, windowOwner())).rejects.toThrow(
      "Discard or keep your Squoosh draft",
    );
    expect(await NodeFSP.readFile(fileB, "utf8")).toBe(draftB);
    await NodeFSP.writeFile(fileB, keptB);
    const next = (await b.handle(update, windowOwner())) as { patch: string };
    expect(next.patch).toContain('-export const LABEL = "Team Squoosh V1"');
    expect(next.patch).toContain('+export const LABEL = "Team Squoosh V2"');
    await b.handle({ action: "editorPreview", id: "squoosh", reviewedPatch: next.patch });
    await b.handle({ action: "editorSave", id: "squoosh" });
    expect(await NodeFSP.readFile(fileB, "utf8")).toContain("Team Squoosh V2");
    await b.handle({ action: "editorRollback", id: "squoosh" });
    expect(await NodeFSP.readFile(fileB, "utf8")).toBe(keptB);
    await a.handle({ action: "teamWithdraw", id: "squoosh", teamEnv: "env", teamKey: key2 });
    await expect(
      b.handle({ action: "editorStageTeam", id: "squoosh", teamEnv: "env", teamKey: key2 }),
    ).rejects.toThrow("not-found");
  } finally {
    await a.dispose();
    await b.dispose();
    await tmp.remove();
  }
});

it("resumes a failed team revision rename before reviewing a later release and refuses withdrawals", async () => {
  const tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "squoosh-skip-"));
  const { editorOpts, teamDir } = await squooshTestSource(tmp);
  const launch = (name: string) => {
    vi.stubEnv("AGENT_NATIVE_TEAM_MODS_DIR", teamDir);
    vi.stubEnv("AGENT_NATIVE_TEAM_MODS_AS", `${name}@example.test`);
    try {
      return createSourceLauncher(
        NodePath.join(tmp.path, name),
        "t3code://app",
        () => undefined,
        true,
        undefined,
        undefined,
        async () => ({ status: 200, json: { revoked: [] } }),
        undefined,
        editorOpts,
      );
    } finally {
      vi.unstubAllEnvs();
    }
  };
  const author = launch("author");
  let recipient = launch("recipient");
  const late = launch("late");
  const directory = createDirectoryTeamService({
    root: teamDir,
    identity: { email: "author@example.test", name: "Author" },
  });
  const file = "src/client/lazy-app/Compress/index.tsx";
  const label = (value: string) => `export const LABEL = "${value}";\n`;
  try {
    const { workspace } = (await author.handle({ action: "editorPrepare", id: "squoosh" })) as {
      workspace: string;
    };
    const publish = async (value: string) => {
      await NodeFSP.writeFile(NodePath.join(workspace, file), label(value));
      const { patch } = (await author.handle({ action: "editorReview", id: "squoosh" })) as {
        patch: string;
      };
      await author.handle({ action: "editorPreview", id: "squoosh", reviewedPatch: patch });
      await author.handle({ action: "editorSave", id: "squoosh" });
      const { share } = (await author.handle({ action: "editorShare", id: "squoosh" })) as {
        share: { patch: string; base: string };
      };
      const submitted = await directory.submit({
        package: {
          version: 1,
          app: "squoosh",
          base: share.base,
          id: "label",
          name: "Label",
          instructions: "Rename the label.",
          patch: share.patch,
        },
        listing: { title: "Label", summary: "Renames the label." },
      });
      return submitted.key;
    };
    const stage = (launcher: typeof recipient, teamKey: string) =>
      launcher.handle(
        { action: "editorStageTeam", id: "squoosh", teamKey },
        windowOwner(),
      ) as Promise<{
        patch: string;
      }>;
    const keep = async (teamKey: string) => {
      const { patch } = await stage(recipient, teamKey);
      await recipient.handle({ action: "editorPreview", id: "squoosh", reviewedPatch: patch });
      await recipient.handle({ action: "editorSave", id: "squoosh" });
      return patch;
    };

    const first = await publish("V1");
    const appDir = NodePath.join(tmp.path, "recipient", "editor-source", "squoosh");
    const ledger = NodePath.join(appDir, "team-revisions.json");
    const draft = NodePath.join(appDir, "workspace", file);
    await NodeFSP.mkdir(ledger, { recursive: true });
    const pending = await stage(recipient, first);
    expect(pending).toMatchObject({ recordPending: true });
    expect(await NodeFSP.readFile(draft, "utf8")).toBe(label("V1"));
    await recipient.dispose();
    await NodeFSP.rmdir(ledger);
    recipient = launch("recipient");
    await NodeFSP.writeFile(draft, label("Local work"));
    await expect(stage(recipient, first)).rejects.toThrow("Discard or keep");
    expect(await NodeFSP.readFile(draft, "utf8")).toBe(label("Local work"));
    await expect(NodeFSP.stat(ledger)).rejects.toThrow("ENOENT");
    await NodeFSP.writeFile(draft, label("V1"));
    expect(await keep(first)).toBe(pending.patch);
    expect(JSON.parse(await NodeFSP.readFile(ledger, "utf8"))).toHaveLength(1);
    await publish("V2");
    const third = await publish("V3");
    const review = await keep(third);
    expect(review).toContain(`-${label("V1")}`);
    expect(review).toContain(`+${label("V3")}`);

    // First-time setup waits on the person. The author can withdraw while it does.
    desktop.showMessageBox.mockImplementationOnce(async () => {
      await directory.withdraw(third);
      return { response: 0 };
    });
    await expect(stage(late, third)).rejects.toThrow("not-found");
    const { workspace: untouched } = (await late.handle({
      action: "editorPrepare",
      id: "squoosh",
    })) as { workspace: string };
    expect(await NodeFSP.readFile(NodePath.join(untouched, file), "utf8")).toBe(
      label("Stock Squoosh"),
    );
  } finally {
    await author.dispose();
    await recipient.dispose();
    await late.dispose();
    await tmp.remove();
  }
});

it("cancels editorStageTeam without staging if the launcher quits or window closes during recheck", async () => {
  const tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "squoosh-recheck-"));
  const { editorOpts, teamDir } = await squooshTestSource(tmp);
  const directory = createDirectoryTeamService({
    root: teamDir,
    identity: { email: "author@example.test", name: "Author" },
  });
  const file = "src/client/lazy-app/Compress/index.tsx";
  const label = (value: string) => `export const LABEL = "${value}";\n`;
  vi.stubEnv("AGENT_NATIVE_TEAM_MODS_DIR", teamDir);
  vi.stubEnv("AGENT_NATIVE_TEAM_MODS_AS", "author@example.test");
  const author = createSourceLauncher(
    NodePath.join(tmp.path, "author"),
    "t3code://app",
    () => undefined,
    true,
    undefined,
    undefined,
    undefined,
    undefined,
    editorOpts,
  );
  vi.unstubAllEnvs();

  let listCalls = 0;
  let onList: ((call: number) => Promise<void>) | undefined;
  const recipientService = (): TeamModService => ({
    submit: (input) => directory.submit(input),
    get: (key) => directory.get(key),
    withdraw: (key) => directory.withdraw(key),
    async list(query) {
      listCalls += 1;
      await onList?.(listCalls);
      return directory.list(query);
    },
  });
  const makeRecipient = (name: string) => {
    vi.stubEnv("AGENT_NATIVE_ISOLATED", undefined);
    vi.stubEnv("AGENT_NATIVE_TEAM_MODS_DIR", undefined);
    vi.stubEnv("AGENT_NATIVE_TEAM_MODS_AS", undefined);
    try {
      return createSourceLauncher(
        NodePath.join(tmp.path, name),
        "t3code://app",
        () => undefined,
        true,
        undefined,
        undefined,
        undefined,
        recipientService,
        editorOpts,
      );
    } finally {
      vi.unstubAllEnvs();
    }
  };

  const bob = makeRecipient("bob");
  const carol = makeRecipient("carol");
  try {
    const { workspace } = (await author.handle({ action: "editorPrepare", id: "squoosh" })) as {
      workspace: string;
    };
    await NodeFSP.writeFile(NodePath.join(workspace, file), label("V1"));
    const { patch } = (await author.handle({ action: "editorReview", id: "squoosh" })) as {
      patch: string;
    };
    await author.handle({ action: "editorPreview", id: "squoosh", reviewedPatch: patch });
    await author.handle({ action: "editorSave", id: "squoosh" });
    const { share } = (await author.handle({ action: "editorShare", id: "squoosh" })) as {
      share: { patch: string; base: string };
    };
    const { key } = await directory.submit({
      package: {
        version: 1,
        app: "squoosh",
        base: share.base,
        id: "label",
        name: "Label",
        instructions: "Rename the label.",
        patch: share.patch,
      },
      listing: { title: "Label", summary: "Renames the label." },
    });

    const reached = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    onList = async (call) => {
      if (call !== 2) return;
      reached.resolve();
      await release.promise;
    };
    const inflight = bob.handle({ action: "editorStageTeam", id: "squoosh", teamKey: key });
    await reached.promise;
    const quitting = bob.dispose();
    release.resolve();
    await expect(inflight).resolves.toMatchObject({ setupIssue: "cancelled" });
    await quitting;
    const bobApp = NodePath.join(tmp.path, "bob", "editor-source", "squoosh");
    expect(await NodeFSP.readFile(NodePath.join(bobApp, "workspace", file), "utf8")).toBe(
      label("Stock Squoosh"),
    );
    await expect(NodeFSP.stat(NodePath.join(bobApp, "team-revisions.json"))).rejects.toThrow(
      "ENOENT",
    );

    let destroyed = false;
    listCalls = 0;
    onList = async (call) => {
      if (call === 2) destroyed = true;
    };
    await expect(
      carol.handle({ action: "editorStageTeam", id: "squoosh", teamKey: key }, {
        isDestroyed: () => destroyed,
      } as never),
    ).resolves.toMatchObject({ setupIssue: "cancelled" });
    const carolApp = NodePath.join(tmp.path, "carol", "editor-source", "squoosh");
    expect(await NodeFSP.readFile(NodePath.join(carolApp, "workspace", file), "utf8")).toBe(
      label("Stock Squoosh"),
    );
    await expect(NodeFSP.stat(NodePath.join(carolApp, "team-revisions.json"))).rejects.toThrow(
      "ENOENT",
    );
  } finally {
    await author.dispose();
    await bob.dispose();
    await carol.dispose();
    await tmp.remove();
  }
});

it("protects an in-flight launcher import and releases on cancel or rejection", async () => {
  await using app = await fixture();
  const dialog = Promise.withResolvers<{ canceled: boolean; filePaths: string[] }>();
  desktop.showOpenDialog.mockReturnValueOnce(dialog.promise);
  const importing = app.handle({ action: "localImport" });
  const busy = localModWorkActive();
  dialog.resolve({ canceled: true, filePaths: [] });
  await importing;
  expect(busy).toBe(true);
  expect(localModWorkActive()).toBe(false);
  desktop.showOpenDialog.mockRejectedValueOnce(new Error("cancelled"));
  await expect(app.handle({ action: "localImport" })).rejects.toThrow("cancelled");
  expect(localModWorkActive()).toBe(false);
});

it("keeps a private mod draft through an offline Refresh and reconnect", async () => {
  await using dir = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "offline-"));
  const workspace = NodePath.join(dir.path, "workspace");
  const folder = NodePath.join(workspace, ".agent-native-proposal");
  await NodeFSP.mkdir(folder, { recursive: true });
  const listing = NodePath.join(folder, "listing.json");
  const write = (summary: string) =>
    NodeFSP.writeFile(listing, JSON.stringify({ title: "Synthetic mod", summary }));
  await write("First synthetic summary.");
  await NodeFSP.writeFile(NodePath.join(folder, "tile-1.png"), "one");
  await NodeFSP.writeFile(NodePath.join(folder, "tile-2.png"), "two");
  proposalOnDisk.read = async () => ({
    mod: createSourceModStore().list()[0]!,
    listing: {
      ...JSON.parse(await NodeFSP.readFile(listing, "utf8")),
      tags: [],
      screenshots: await Promise.all(
        ["tile-1.png", "tile-2.png"].map(
          async (name) =>
            `data:image/png;base64,${await NodeFSP.readFile(NodePath.join(folder, name), "base64")}`,
        ),
      ),
      extras: { icon: "x" },
    },
  });
  const bytes = () =>
    Promise.all(
      ["listing.json", "tile-1.png", "tile-2.png"].map((name) =>
        NodeFSP.readFile(NodePath.join(folder, name), "base64"),
      ),
    );

  let online = true;
  let signedIn = false;
  const calls: string[] = [];
  const launcher = createSourceLauncher(
    dir.path,
    "t3code://app",
    () => undefined,
    true,
    undefined,
    undefined,
    async ({ method, path }) => {
      if (!signedIn) return { status: 401, json: {} };
      if (path.endsWith("?account=1"))
        return { status: 200, json: { account: "b".repeat(64), name: "Designer" } };
      calls.push(`${method} ${online ? "online" : "offline"}`);
      if (!online) throw new Error("net::ERR_INTERNET_DISCONNECTED");
      return { status: 200, json: { id: "one", status: "pending" } };
    },
  );
  const owner = { isDestroyed: () => false } as Parameters<typeof launcher.handle>[1];
  const open = () => launcher.handle({ action: "modProposal", id: "t3", workspace });
  const submit = (reviewedDigest: string) =>
    launcher.handle(
      { action: "modSubmit", id: "t3", workspace, reviewedDigest, account: "b".repeat(64) },
      owner,
    );
  try {
    const complete = proposalOnDisk.read;
    const partial = {
      listing: { title: "Synthetic mod", screenshots: ["one"] },
      missingScreenshots: [2],
    };
    proposalOnDisk.read = async (...args) => {
      if (args[5] !== "preview") throw new Error("Missing screenshot");
      return { ...partial, mod: createSourceModStore().list()[0]! };
    };
    await expect(open()).resolves.toEqual({
      proposalStamp: expect.any(String),
      incompleteMod: partial,
    });
    await expect(submit("a".repeat(64))).rejects.toThrow("Missing screenshot");
    expect(calls).toEqual([]);
    proposalOnDisk.read = complete;
    const first = (await open()) as { proposalDigest: string };
    const includedChanges = [
      { id: "canvas", savedAt: "2026-01-01T12:01:00Z", files: ["Canvas.tsx"] },
      { id: "palette", savedAt: "2026-01-01T12:02:00Z", files: ["Palette.tsx"] },
    ];
    proposalOnDisk.read = async (...args) => ({
      ...((await complete(...args)) as object),
      includedChanges,
    });
    await expect(open()).resolves.toMatchObject({
      includedChanges,
      proposalDigest: first.proposalDigest,
      modDraft: expect.not.objectContaining({ includedChanges }),
    });
    proposalOnDisk.read = complete;
    const listingEdit = { title: "New name", icon: "✨", summary: "Synthetic edit" };
    await expect(
      launcher.handle({
        action: "modProposal",
        id: "t3",
        workspace,
        listingEdit,
        reviewedDigest: first.proposalDigest,
      }),
    ).rejects.toThrow("Open the listing");
    await expect(
      launcher.handle(
        {
          action: "modSubmit",
          id: "t3",
          workspace,
          listingEdit,
          reviewedDigest: first.proposalDigest,
        },
        owner,
      ),
    ).rejects.toThrow("Open the listing");
    expect(calls).toEqual([]);
    await expect(
      launcher.handle({ action: "modProposal", includeDestination: true, id: "t3", workspace }),
    ).resolves.toMatchObject({
      proposalDigest: first.proposalDigest,
      signInRequired: "store",
      receiptError: expect.stringContaining("Sign in to Agent Native"),
    });
    signedIn = true;
    await expect(
      launcher.handle({ action: "modProposal", includeDestination: true, id: "t3", workspace }),
    ).resolves.toMatchObject({ destination: { name: "Designer", account: "b".repeat(64) } });
    await expect(
      launcher.handle(
        {
          action: "modSubmit",
          id: "t3",
          workspace,
          reviewedDigest: first.proposalDigest,
          account: "a".repeat(64),
        },
        owner,
      ),
    ).rejects.toThrow("account changed");
    expect(calls).toEqual([]);
    await submit(first.proposalDigest);
    expect(calls).toEqual(["POST online"]);
    const submitted = await bytes();

    // Offline Refresh of the submitted draft. Soft, so the unsent edit is exercised either way.
    online = false;
    const offline = await open().then(
      (value) => value as Record<string, unknown>,
      (error: Error) => ({ rejected: error.message }),
    );
    expect.soft(offline).toMatchObject({
      modDraft: { listing: { summary: "First synthetic summary." } },
      proposalDigest: first.proposalDigest,
      receiptError: "net::ERR_INTERNET_DISCONNECTED",
    });
    expect.soft(offline).not.toHaveProperty("receipt");
    expect(await bytes()).toEqual(submitted);

    // An unsent edit has no receipt, so offline it needs no request at all.
    await write("Edited while offline.");
    const edited = await bytes();
    const before = calls.length;
    const draft = (await open()) as { proposalDigest: string; receipt?: unknown };
    expect(draft).toMatchObject({ modDraft: { listing: { summary: "Edited while offline." } } });
    expect(draft.receipt).toBeUndefined();
    expect(calls).toHaveLength(before);
    await expect(submit(draft.proposalDigest)).rejects.toThrow("ERR_INTERNET_DISCONNECTED");
    await expect(open()).resolves.toMatchObject({ proposalDigest: draft.proposalDigest });
    expect(await bytes()).toEqual(edited);

    // Reconnect: looking again sends nothing new, and the submitted draft reads its receipt.
    online = true;
    const after = calls.length;
    await expect(open()).resolves.toMatchObject({ proposalDigest: draft.proposalDigest });
    expect(calls).toHaveLength(after);
    await write("First synthetic summary.");
    await expect(open()).resolves.toMatchObject({
      proposalDigest: first.proposalDigest,
      receipt: { id: "one", status: "pending" },
    });
    expect(calls.slice(after)).toEqual(["GET online"]);
    expect(calls.filter((call) => call === "POST online")).toHaveLength(1);
    const original = await open();
    proposalOnDisk.read = async (...args) => {
      if (args[3]) await write(args[3].summary);
      return complete(...args);
    };
    const saved = await launcher.handle(
      {
        action: "modProposal",
        id: "t3",
        workspace,
        listingEdit,
        reviewedDigest: first.proposalDigest,
      },
      owner,
    );
    expect(saved).toMatchObject({
      proposalStamp: expect.any(String),
      modDraft: { listing: { summary: listingEdit.summary } },
    });
    expect(saved).not.toMatchObject({
      proposalStamp: (original as { proposalStamp: string }).proposalStamp,
    });
    await expect(open()).resolves.toMatchObject({
      proposalStamp: (saved as { proposalStamp: string }).proposalStamp,
    });
  } finally {
    proposalOnDisk.read = undefined;
    await launcher.dispose();
  }
});

it("rechecks a public T3 revision after setup and before staging the reviewed patch", async () => {
  await using root = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "t3-public-"));
  const mod = validate(inbox);
  const entry = {
    repo: "example/compact",
    revision: "a".repeat(40),
    listing: { title: "Compact", summary: "Shorter labels", screenshots: [], extras: {} },
    mod,
  };
  let mods = [entry];
  const owner = { isDestroyed: () => false } as Electron.WebContents;
  const launch = () =>
    createSourceLauncher(
      root.path,
      "t3code://app",
      () => undefined,
      true,
      undefined,
      undefined,
      async () => ({ status: 200, json: { mods, revoked: [] } }),
    );
  let app = launch();
  try {
    const { publicMods } = (await app.handle({ action: "modDirectory" }, owner)) as {
      publicMods: { digest: string }[];
    };
    const request = { action: "apply" as const, reviewedDigest: publicMods[0]!.digest };
    await app.dispose();
    app = launch();
    const changed = { ...mod, patch: previousInbox.patch };
    expect(changed.patch).not.toBe(mod.patch);
    mods = [{ ...entry, mod: changed }];
    await expect(app.handle({ action: "modDirectory" }, owner)).resolves.toMatchObject({
      publicMods: [{ mod: { patch: changed.patch } }],
    });
    await expect(app.handle(request, owner)).rejects.toThrow("Refresh Apps & Mods");
    expect(desktop.prepare).not.toHaveBeenCalled();
    expect(desktop.apply).not.toHaveBeenCalled();
    mods = [];
    await expect(app.handle({ ...request, mod }, owner)).rejects.toThrow("Refresh Apps & Mods");
    expect(desktop.prepare).not.toHaveBeenCalled();
    mods = [entry];
    desktop.prepare.mockImplementationOnce(async () => {
      mods = [{ ...entry, revision: "b".repeat(40) }];
      return "managed";
    });
    await expect(app.handle(request, owner)).rejects.toThrow("Refresh Apps & Mods");
    expect(desktop.apply).not.toHaveBeenCalled();
    expect(desktop.preview).not.toHaveBeenCalled();
    mods = [entry];
    desktop.diff.mockResolvedValueOnce("").mockResolvedValueOnce("normalized Git diff");
    await expect(app.handle(request, owner)).resolves.toMatchObject({ matchesMod: true });
    expect(desktop.apply).toHaveBeenCalledTimes(1);
    expect(desktop.apply).toHaveBeenCalledWith(
      mod.patch,
      true,
      false,
      expect.objectContaining({ repo: entry.repo, revision: entry.revision }),
    );
    expect(desktop.preview).not.toHaveBeenCalled();
    expect(desktop.save).not.toHaveBeenCalled();
  } finally {
    await app.dispose();
  }
});

it("reserves the filtered Excalidraw setup cost for either stock mod without changing sibling plans", async () => {
  await using app = await fixture();
  const result = await app.handle({ action: "reviewedList" }, windowOwner());
  const items = "reviewedStatus" in result && result.reviewedStatus?.items;
  if (!items) throw new Error("Missing catalog");
  const costs = (appId: string) =>
    items.filter((row) => row.appId === appId).map((row) => row.setupGB);
  expect(new Set(costs("excalidraw"))).toEqual(new Set([4]));
  expect(new Set(costs("squoosh"))).toEqual(new Set([5]));
  // The 10 GiB cold Rust build start, in the decimal GB the reservation uses.
  const photo = editorSourceById("photocraft");
  if (!photo?.reviewedPatchSha256) throw new Error("Missing primary PhotoCraft mod");
  const photoCosts = costs("photocraft");
  expect(photoCosts).toHaveLength(1 + (photo.additionalReviewedPatches?.length ?? 0));
  expect(new Set(photoCosts)).toEqual(new Set([11]));
  expect(11 * 1_000_000_000).toBeGreaterThanOrEqual(10 * 1024 ** 3);
});

it("admits a warm Get without rescanning and waits for siblings before copying the saved edition", async () => {
  await using app = await fixture();
  const owner = windowOwner();
  desktop.cached.mockResolvedValueOnce([validate(sidebar), validate(picker)]);
  const list = await app.handle({ action: "reviewedList" }, owner);
  if (!("reviewedStatus" in list)) throw new Error("Missing catalog");
  const rows = list.reviewedStatus.items.filter((row) => row.appId === "t3" && row.canBatch);
  const first = rows.find((row) => row.name === sidebar.name)!;
  const [second, repair] = rows.filter((row) => row !== first);
  const release = Promise.withResolvers<string>();
  desktop.prepare.mockReturnValueOnce(release.promise);
  const scans = desktop.installedPatches.mock.calls.length;
  try {
    await app.handle({ action: "reviewedInstall", ids: [first.id] }, owner);
    await app.handle({ action: "reviewedInstall", ids: [second!.id] }, owner);
    const adapting = app.handle({ action: "reviewedAdapt", id: repair!.id }, owner);
    expect(desktop.installedPatches).toHaveBeenCalledTimes(scans);
    expect(desktop.adapt).not.toHaveBeenCalled();
    desktop.installedPatches.mockResolvedValueOnce([sidebar.patch]);
    release.resolve("managed");
    await adapting;
    expect(desktop.applyReviewed).toHaveBeenCalledTimes(1);
    expect(desktop.adapt.mock.calls[0]?.[0].mods.map((m) => m.name)).toContain(first.name);
  } finally {
    release.resolve("managed");
  }
});

it("resumes only the exact copy and requires a new inspection after reload, no change or compiler failure", async () => {
  await using app = await fixture();
  const owner = windowOwner();
  const list = await app.handle({ action: "reviewedList" }, owner);
  if (!("reviewedStatus" in list)) throw new Error("Missing catalog");
  const id = list.reviewedStatus.items.find((row) => row.appId === "t3")!.id;
  const workspace = NodePath.join(app.root, "held");
  const resume = { action: "reviewedResume" as const, id, requestId: "new-copy" };
  const inspect = () => app.handle({ action: "reviewedInspect", id, workspace }, owner);
  const apply = () =>
    app.handle({ action: "reviewedApply", id, workspace, reviewedPatch: "exact" }, owner);
  const repair = "Fix the syntax error at excalidraw-app/app.ts:2:4.";
  desktop.adapt
    .mockResolvedValueOnce({ candidate: { workspace }, prompt: "Adapt" })
    .mockResolvedValueOnce({ patch: "exact" })
    .mockResolvedValueOnce({ patch: "exact" })
    .mockResolvedValueOnce({ patch: "" })
    .mockResolvedValueOnce({ patch: "exact" })
    .mockRejectedValueOnce(
      new ReviewedConflict({ sourceBuild: true, message: repair, cause: new Error("private") }),
    )
    .mockResolvedValueOnce({ patch: "exact" })
    .mockRejectedValueOnce(new Error("base changed"));
  await app.handle({ ...resume, action: "reviewedAdapt" }, owner);
  await inspect();
  await expect(app.handle({ ...resume, requestId: "old-copy" }, owner)).rejects.toThrow(
    "no longer",
  );
  await expect(app.handle(resume, windowOwner())).rejects.toThrow("no longer");
  await expect(app.handle({ ...resume, ids: [id, "t3:other"] }, owner)).rejects.toThrow(
    "no longer",
  );
  expect(await app.handle(resume, owner)).toEqual({ workspace, prompt: "Adapt" });
  await expect(apply()).rejects.toThrow("suggestion changed");
  await inspect();
  expect(await inspect()).toEqual({ patch: "" });
  await expect(apply()).rejects.toThrow("suggestion changed");
  await inspect();
  expect(await apply()).toEqual({ applied: false, repair });
  await expect(apply()).rejects.toThrow("suggestion changed");
  await inspect();
  await expect(apply()).rejects.toThrow("base changed");
  await app.handle({ action: "reviewedDiscard", id, workspace }, owner);
  expect(await app.handle(resume, owner)).toEqual({});
});

it("automatic adaptation prepares a cold trusted Get and binds Apply to the requesting window and inspected result", async () => {
  await using app = await fixture();
  const owner = { isDestroyed: () => false } as Electron.WebContents;
  const result = await app.handle({ action: "reviewedList" }, owner);
  if (!("reviewedStatus" in result)) throw new Error("Missing catalog");
  const id = result.reviewedStatus.items.find((row) => row.appId === "t3")!.id;
  const workspace = NodePath.join(app.root, "adapted");
  desktop.adapt
    .mockResolvedValueOnce({ candidate: { workspace }, prompt: "Adapt" })
    .mockResolvedValueOnce({ patch: "exact" })
    .mockResolvedValueOnce({ applied: true, clientDir: "edition" });
  await app.handle({ action: "reviewedAdapt", id }, owner);
  expect(desktop.prepare).toHaveBeenCalled();
  const apply = { action: "reviewedApply" as const, id, workspace, reviewedPatch: "exact" };
  await expect(app.handle(apply, owner)).rejects.toThrow("suggestion changed");
  await app.handle({ action: "reviewedInspect", id, workspace }, owner);
  await expect(
    app.handle(apply, { isDestroyed: () => false } as Electron.WebContents),
  ).rejects.toThrow("no longer");
  await expect(app.handle({ ...apply, reviewedPatch: "stale" }, owner)).rejects.toThrow(
    "suggestion changed",
  );
  expect(await app.handle(apply, owner)).toEqual({ applied: true });
  await expect(app.handle(apply, owner)).rejects.toThrow("no longer");
});

it("drives missing app listing generation, malformed recovery, delayed previews and entered-draft protection without uploading", async () => {
  await using dir = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "listing-gen-recovery-"),
  );
  const pngSig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const pngEnd = Buffer.from("0000000049454e44ae426082", "hex");
  const synthPng = (size = 48, fill = 7) =>
    Buffer.concat([pngSig, Buffer.alloc(size, fill), pngEnd]);

  const requests: Array<{ method: string; path: string; body?: unknown }> = [];
  const delayed = Promise.withResolvers<{ status: number; json: unknown }>();
  let transportTurn = 0;
  const launcher = createSourceLauncher(
    dir.path,
    "t3code://app",
    () => undefined,
    true,
    undefined,
    undefined,
    async (req) => {
      if (req.path.endsWith("?account=1"))
        return { status: 200, json: { account: "b".repeat(64) } };
      if (req.method === "POST")
        expect(req.headers?.["X-Agent-Native-Store-Account"]).toBe("b".repeat(64));
      requests.push({ method: req.method, path: req.path, body: req.body });
      transportTurn++;
      if (transportTurn === 1) return { status: 200, json: { id: "", status: "pending" } };
      return delayed.promise;
    },
  );
  const owner = { isDestroyed: () => false } as Electron.WebContents;
  try {
    const created = (await launcher.handle({ action: "create" })) as {
      id: string;
      workspace: string;
    };
    const { id, workspace } = created;
    await NodeFSP.writeFile(NodePath.join(workspace, "app.json"), '{"name":"Focus Timer"}');
    await NodeFSP.mkdir(NodePath.join(workspace, "public"), { recursive: true });
    await NodeFSP.writeFile(NodePath.join(workspace, "public/index.html"), "<h1>Saved v1</h1>");
    const preview = (await launcher.handle({ action: "localPreview", id })) as { url: string };
    await launcher.handle({ action: "localSave", id, reviewedUrl: preview.url });

    // User enters unsaved work in the workspace; listing generation and recovery must never alter or upload it.
    const enteredDraft = "<h1>Entered unsaved v2</h1>";
    await NodeFSP.writeFile(NodePath.join(workspace, "public/index.html"), enteredDraft);

    // 1. Missing listing: empty stamp, preview rejects, generate returns local prompt, zero uploads.
    await NodeFSP.writeFile(NodePath.join(workspace, "icon.png"), synthPng(48, 1));
    expect(await launcher.handle({ action: "communityStamp", id })).toEqual({ proposalStamp: "" });
    await expect(launcher.handle({ action: "communityPreview", id })).rejects.toThrow(
      "listing.json",
    );
    const gen = (await launcher.handle({ action: "communityGenerate", id })) as {
      workspace: string;
      prompt: string;
    };
    expect(gen.workspace).toBe(workspace);
    expect(gen.prompt).toContain("Do not push, deploy or change the app.");
    expect(requests).toEqual([]);

    // 2. Synthetic model writes malformed JSON (`null`), then partial truncated tile.
    await NodeFSP.writeFile(NodePath.join(workspace, "listing.json"), "null");
    await expect(launcher.handle({ action: "communityPreview", id })).rejects.toThrow(
      "listing.json must be a JSON object.",
    );

    await NodeFSP.writeFile(
      NodePath.join(workspace, "listing.json"),
      JSON.stringify({ name: "Focus Timer", description: "Track focus sessions locally." }),
    );
    await NodeFSP.writeFile(NodePath.join(workspace, "app.yaml"), "output: public\n");
    await NodeFSP.writeFile(NodePath.join(workspace, "tile-1.png"), synthPng(64, 2));
    await NodeFSP.writeFile(
      NodePath.join(workspace, "tile-2.png"),
      synthPng(64, 3).subarray(0, 40),
    );
    const stampMalformed = (
      (await launcher.handle({ action: "communityStamp", id })) as { proposalStamp: string }
    ).proposalStamp;
    expect(stampMalformed).not.toBe("");
    await expect(launcher.handle({ action: "communityPreview", id })).rejects.toThrow(
      "tile-2.png must be a complete PNG.",
    );
    expect(requests).toEqual([]);

    // 3. Recovery: synthetic model repairs ONLY tile-2.png without touching listing.json.
    await NodeFSP.writeFile(NodePath.join(workspace, "tile-2.png"), synthPng(64, 3));
    const stampRecovered = (
      (await launcher.handle({ action: "communityStamp", id })) as { proposalStamp: string }
    ).proposalStamp;
    expect(stampRecovered).not.toBe(stampMalformed);
    const first = (await launcher.handle({ action: "communityPreview", id })) as {
      listing: { name: string; tiles: [string, string] };
      proposalDigest: string;
    };
    expect(first.listing.name).toBe("Focus Timer");

    // 4. Refinement: synthetic model replaces ONLY tile-1.png without touching listing.json.
    await NodeFSP.writeFile(NodePath.join(workspace, "tile-1.png"), synthPng(72, 9));
    const stampReplaced = (
      (await launcher.handle({ action: "communityStamp", id })) as { proposalStamp: string }
    ).proposalStamp;
    expect(stampReplaced).not.toBe(stampRecovered);
    const openPreview = async () =>
      (await launcher.handle({ action: "communityPreview", id })) as { proposalDigest: string };
    const [concurrentA, concurrentB] = await Promise.all([openPreview(), openPreview()]);
    expect(concurrentA.proposalDigest).toBe(concurrentB.proposalDigest);
    expect(concurrentA.proposalDigest).not.toBe(first.proposalDigest);
    expect(requests).toEqual([]);

    // 5. Stale digest rejected with zero uploads; entered unsaved workspace changes remain intact.
    await expect(
      launcher.handle(
        {
          action: "communityDraft",
          id,
          account: "b".repeat(64),
          reviewedDigest: first.proposalDigest,
        },
        owner,
      ),
    ).rejects.toThrow("Your app changed");
    expect(requests).toEqual([]);
    expect(await NodeFSP.readFile(NodePath.join(workspace, "public/index.html"), "utf8")).toBe(
      enteredDraft,
    );

    // 6. Explicit draft review rejects malformed empty receipt and recovers on delayed valid receipt,
    // sending only the saved edition (never the entered unsaved draft).
    await expect(
      launcher.handle(
        {
          action: "communityDraft",
          id,
          account: "b".repeat(64),
          reviewedDigest: concurrentA.proposalDigest,
        },
        owner,
      ),
    ).rejects.toThrow("Could not confirm review");
    const submitted = launcher.handle(
      {
        action: "communityDraft",
        id,
        account: "b".repeat(64),
        reviewedDigest: concurrentA.proposalDigest,
      },
      owner,
    );
    delayed.resolve({ status: 200, json: { id: "review-1", status: "pending" } });
    await expect(submitted).resolves.toEqual({
      receipt: { id: "review-1", status: "pending", reason: undefined },
    });
    const payload = requests[1]?.body as { files: Array<{ path: string; base64: string }> };
    const sentHtml = payload.files.find((f) => f.path === "public/index.html")?.base64;
    expect(Buffer.from(sentHtml ?? "", "base64").toString("utf8")).toBe("<h1>Saved v1</h1>");
    expect(await NodeFSP.readFile(NodePath.join(workspace, "public/index.html"), "utf8")).toBe(
      enteredDraft,
    );

    await expect(launcher.handle({ action: "communityPreview", id })).resolves.toMatchObject({
      receipt: { id: "review-1", status: "pending" },
      proposalDigest: concurrentA.proposalDigest,
    });
    expect(requests[2]).toEqual({
      method: "GET",
      path: "/_agent-native/community-apps?id=review-1",
      body: undefined,
    });

    // An imported app can rewrite these same files during an ordinary edit.
    const apps = createLocalApps(NodePath.join(dir.path, "projects"));
    const repo = "example/counter";
    const revision = "a".repeat(40);
    await apps.setGithub(id, { repo, revision, pinned: false, isPrivate: false });
    const before = await launcher.handle({ action: "communityStamp", id });
    await NodeFSP.writeFile(
      NodePath.join(workspace, "public/index.html"),
      "<h1>Orbit Counter</h1>",
    );
    await NodeFSP.writeFile(NodePath.join(workspace, "app.yaml"), "build: npm run build\n");
    expect(await launcher.handle({ action: "communityStamp", id })).toEqual(before);
    expect(await launcher.handle({ action: "communityPreview", id })).toMatchObject({
      listing: { repo, revision, recipe: "build: npm run build\n" },
    });
    expect(requests).toHaveLength(3);
  } finally {
    await launcher.dispose();
  }
});

it("clears a failed Mac sync once reopening syncs the saved T3 edition", async () => {
  await using app = await fixture();
  const owner = windowOwner();
  desktop.macExists.mockResolvedValueOnce(true).mockResolvedValueOnce(true);
  desktop.current.mockResolvedValueOnce("saved").mockResolvedValueOnce("saved");
  desktop.buildMac.mockRejectedValueOnce(
    new Error("Quit T3 (Custom) before updating its Mac app."),
  );
  desktop.applyDraft.mockResolvedValueOnce("saved");
  await app.handle(
    { action: "applyDraft", id: "t3", workspace: "managed", reviewedPatch: "exact diff" },
    owner,
  );
  expect(await app.handle({ action: "status" })).toMatchObject({
    updateError: expect.stringContaining("Could not sync"),
  });
  await app.handle({ action: "standaloneOpen", background: true }, owner);
  expect(desktop.syncMac).toHaveBeenCalledWith(expect.any(String), { clientDir: "saved" });
  expect(await app.handle({ action: "status" })).toMatchObject({ updateError: undefined });
});

it("activates a committed T3 edition once, even if the renderer requests Reopen too", async () => {
  await using data = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "native-data-"),
  );
  await NodeFSP.writeFile(NodePath.join(data.path, "standalone.json"), "{}");
  desktop.dataRoot.mockReturnValueOnce(data.path);
  desktop.macExists.mockResolvedValueOnce(true);
  await using app = await fixture();
  const owner = windowOwner();
  desktop.current.mockResolvedValueOnce("sidebar");
  await app.handle({ action: "open" }, owner);
  const apply = () =>
    app.handle(
      { action: "applyDraft", id: "t3", workspace: "managed", reviewedPatch: "exact diff" },
      owner,
    );
  desktop.applyDraft.mockRejectedValueOnce(new Error("build failed"));
  await expect(apply()).rejects.toThrow("build failed");
  expect(desktop.buildMac).not.toHaveBeenCalled();
  expect(desktop.closeForReopen).not.toHaveBeenCalled();
  desktop.current.mockResolvedValue("combined");
  desktop.applyDraft.mockResolvedValueOnce("combined");
  try {
    await expect(apply()).resolves.toEqual({ applied: true });
    expect(desktop.load.mock.calls).toEqual([["sidebar"], ["combined", "combined"]]);
    expect(desktop.buildMac).toHaveBeenCalledTimes(1);
    const native = desktop.buildMac.mock.calls[0]![0].native;
    expect(native.clientDir).toBe("combined");
    expect(native.canRelaunch?.()).toBe(true);
    expect(desktop.nativeBusy).toHaveBeenCalledWith(data.path);
    expect(desktop.syncMac).toHaveBeenCalledWith(data.path, { clientDir: "combined" });
    await expect(app.handle({ action: "reopenT3" }, owner)).resolves.toMatchObject({
      reopened: true,
    });
    expect(desktop.closeForReopen).toHaveBeenCalledTimes(1);
    expect(desktop.open).toHaveBeenCalledTimes(2);
  } finally {
    desktop.current.mockResolvedValue(undefined);
  }
});

it("waits for a busy guest and switches only to the last saved edition, unless the tab closed", async () => {
  await using app = await fixture();
  const owner = { isDestroyed: () => false } as Electron.WebContents;
  await app.handle({ action: "open" }, owner);
  const apply = async (dir: string) => {
    desktop.current.mockResolvedValue(dir);
    desktop.applyDraft.mockResolvedValueOnce(dir);
    await app.handle(
      { action: "applyDraft", id: "t3", workspace: "managed", reviewedPatch: "patch" },
      owner,
    );
  };
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    desktop.workActive.mockReturnValue(true);
    await apply("first");
    await apply("last");
    expect(desktop.closeForReopen).not.toHaveBeenCalled();
    const closing = Promise.withResolvers<boolean>();
    desktop.closeForReopen.mockImplementationOnce(() => closing.promise);
    const loaded = Promise.withResolvers<boolean>();
    desktop.load.mockImplementationOnce(async () => loaded.resolve(localModWorkActive()));
    desktop.workActive.mockReturnValue(false);
    expect(localModWorkActive()).toBe(false);
    await vi.advanceTimersByTimeAsync(2000);
    const protectedClose = localModWorkActive();
    closing.resolve(true);
    expect(protectedClose).toBe(true);
    expect(await loaded.promise).toBe(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(localModWorkActive()).toBe(false);
    expect(desktop.load.mock.calls).toEqual([["stock"], ["last", "last"]]);
    expect(desktop.closeForReopen).toHaveBeenCalledTimes(1);
    desktop.workActive.mockReturnValue(true);
    await apply("next");
    await app.handle({ action: "close" }, owner);
    desktop.workActive.mockReturnValue(false);
    await vi.advanceTimersByTimeAsync(2000);
    expect(desktop.open).toHaveBeenCalledTimes(2);
  } finally {
    vi.useRealTimers();
    desktop.current.mockResolvedValue(undefined);
    desktop.workActive.mockReturnValue(false);
  }
});
it("retries only the latest saved native edition when standalone work finishes", async () => {
  await using data = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "native-busy-"),
  );
  await NodeFSP.writeFile(NodePath.join(data.path, "standalone.json"), "{}");
  desktop.dataRoot.mockReturnValueOnce(data.path);
  await using app = await fixture();
  desktop.macExists.mockResolvedValue(true);
  desktop.nativeBusy.mockReturnValue(true);
  const applied = Promise.withResolvers<boolean>();
  const stage = async (spec: { native: { canRelaunch?: () => boolean } }) => {
    if (!spec.native.canRelaunch?.()) throw new Error("busy");
    return {};
  };
  desktop.buildMac
    .mockImplementationOnce(stage)
    .mockImplementationOnce(stage)
    .mockImplementationOnce(stage);
  desktop.syncMac.mockImplementationOnce(async () => applied.resolve(localModWorkActive()));
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    for (const dir of ["first", "last"]) {
      desktop.current.mockResolvedValue(dir);
      desktop.applyDraft.mockResolvedValueOnce(dir);
      await app.handle(
        { action: "applyDraft", id: "t3", workspace: "managed", reviewedPatch: "patch" },
        windowOwner(),
      );
    }
    await vi.advanceTimersByTimeAsync(2000);
    expect(desktop.syncMac).not.toHaveBeenCalled();
    desktop.nativeBusy.mockReturnValue(false);
    await vi.advanceTimersByTimeAsync(2000);
    expect(await applied.promise).toBe(true);
    expect(desktop.syncMac).toHaveBeenCalledExactlyOnceWith(data.path, { clientDir: "last" });
    expect(desktop.open).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
    desktop.macExists.mockResolvedValue(false);
    desktop.current.mockResolvedValue(undefined);
    desktop.nativeBusy.mockReturnValue(false);
  }
});

it("activates reviewed T3 mods and syncs the installed app even when its sidecar is missing", async () => {
  await using data = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "native-get-"));
  desktop.dataRoot.mockReturnValueOnce(data.path);
  desktop.macExists.mockResolvedValueOnce(true).mockResolvedValueOnce(true);
  await using app = await fixture();
  const owner = { isDestroyed: () => false } as Electron.WebContents;
  desktop.cached.mockResolvedValueOnce([validate(sidebar), validate(picker)]);
  await app.handle({ action: "open" }, owner);
  const list = async () => {
    const result = await app.handle({ action: "reviewedList" }, owner);
    if (!("reviewedStatus" in result)) throw new Error("Missing catalog");
    return result.reviewedStatus;
  };
  const id = (await list()).items.find((item) => item.name === sidebar.name)!.id;
  desktop.applyReviewed.mockResolvedValueOnce("edition");
  desktop.current.mockResolvedValue("edition");
  const finish = Promise.withResolvers<string>();
  try {
    await app.handle({ action: "reviewedInstall", ids: [id] }, owner);
    await vi.waitFor(async () => expect((await list()).busy).toBe(false));
    expect(desktop.load.mock.calls).toEqual([["stock"], ["edition", "edition"]]);
    expect(desktop.syncMac).toHaveBeenCalledExactlyOnceWith(data.path, { clientDir: "edition" });
    expect(desktop.buildMac.mock.calls[0]![0].native.canRelaunch?.()).toBe(true);
    expect(await list()).toMatchObject({ t3Current: true });
    expect(desktop.closeForReopen).toHaveBeenCalledTimes(1);
    await app.handle({ action: "reopenT3" }, owner);
    expect(desktop.open).toHaveBeenCalledTimes(2);
    desktop.installedPatches.mockResolvedValue([sidebar.patch]);
    const next = (await list()).items.find((item) => item.name === picker.name)!;
    desktop.applyReviewed.mockImplementationOnce(() => finish.promise);
    await app.handle({ action: "reviewedInstall", ids: [next.id] }, owner);
    await vi.waitFor(() => expect(desktop.applyReviewed).toHaveBeenCalledTimes(2));
    const reads = desktop.status.mock.calls.length;
    expect(await app.handle({ action: "status" }, owner)).toMatchObject({ building: true });
    expect(desktop.status.mock.calls).toHaveLength(reads);
    expect(await list()).toMatchObject({
      busy: true,
      t3Current: true,
      items: expect.arrayContaining([
        expect.objectContaining({ id, installed: true }),
        expect.objectContaining({ id: next.id, phase: "building" }),
      ]),
    });
  } finally {
    desktop.current.mockResolvedValue("combined");
    finish.resolve("combined");
    await vi.waitFor(async () => expect((await list()).busy).toBe(false));
    desktop.installedPatches.mockResolvedValue([]);
    desktop.current.mockResolvedValue(undefined);
  }
  expect(await app.handle({ action: "status" }, owner)).toHaveProperty("saved");
});

it("persists the production build pause per app and publishes a manual rebuild once while paused", async () => {
  await using app = await fixture();
  const decode = Schema.decodeUnknownSync(sourceRequest);
  const request = (command: string, id = "t3") =>
    decode({ action: "productionBuild", id, command });
  expect(() => request("typo")).toThrow();
  await expect(app.handle(request("pause", "../other"))).rejects.toThrow("supported");
  await expect(app.handle(request("pause"))).resolves.toEqual({
    paused: true,
    building: false,
    rebuildable: false,
  });
  await expect(app.handle(request("status", "excalidraw"))).resolves.toEqual({
    paused: false,
    building: false,
    rebuildable: false,
  });
  const cold = createSourceLauncher(app.root);
  try {
    const owner = { isDestroyed: () => false } as Electron.WebContents;
    await cold.handle({ action: "open" }, owner);
    await expect(desktop.onOpen.mock.calls[0]![0]()).resolves.toBe(false);
    expect(desktop.upgrade).not.toHaveBeenCalled();
    expect(desktop.rebuild).not.toHaveBeenCalled();
    expect(desktop.ensureTools).not.toHaveBeenCalled();
    // The rebuild is allowed, then dispatched, then reported: three reads of the saved edition.
    for (let read = 0; read < 3; read++)
      desktop.status.mockResolvedValueOnce({ saved: true, updatePending: false });
    const start = Promise.withResolvers<void>();
    const release = Promise.withResolvers<string>();
    desktop.rebuild.mockImplementationOnce(() => {
      start.resolve();
      return release.promise;
    });
    const first = cold.handle(request("rebuild"), owner);
    const second = cold.handle(request("rebuild"), owner);
    await start.promise;
    await expect(cold.handle(request("status"))).resolves.toMatchObject({
      paused: true,
      building: true,
    });
    expect(desktop.load).toHaveBeenCalledTimes(1);
    desktop.current.mockResolvedValueOnce("rebuilt");
    release.resolve("rebuilt");
    await expect(Promise.all([first, second])).resolves.toMatchObject(
      Array.from({ length: 2 }, () => ({ paused: true, building: false })),
    );
    expect(desktop.rebuild).toHaveBeenCalledOnce();
    expect(desktop.load).toHaveBeenCalledTimes(2);
    expect(desktop.load).toHaveBeenLastCalledWith("rebuilt", "rebuilt");
    await expect(cold.handle(request("resume"))).resolves.toMatchObject({
      paused: false,
      building: false,
    });
    await expect(app.handle(request("status"))).resolves.toMatchObject({
      paused: false,
      building: false,
    });
  } finally {
    await cold.dispose();
  }
});

// An Excalidraw kept on an older bundled native patch. Records the automatic update and each
// original build, with the base the original would be built on.
function keptOnOldNativePatch(due: boolean, update: () => Promise<void>) {
  const id = "excalidraw";
  const events: string[] = [];
  let base = "old";
  editorHooks.wrap = (editions) => ({
    ...editions,
    ensureTools: async () => {},
    nativeBaseChanged: async (app) =>
      app === id ? due && base === "old" : editions.nativeBaseChanged(app),
    upgrade: async (app, automatic) => {
      if (app !== id) return editions.upgrade(app, automatic);
      events.push(`update ${automatic ? "automatic" : "manual"}`);
      await update();
      base = "new";
    },
    ensureOriginal: async (app) => {
      if (app === id) events.push(`original on ${base} base`);
      else await editions.ensureOriginal(app);
    },
  });
  return { id, events };
}

it.each([true, false])(
  "leaves status polls passive with a pending native update: %s",
  async (due) => {
    const kept = keptOnOldNativePatch(due, async () => {});
    await using app = await fixture();
    for (let i = 0; i < 3; i++) await app.handle({ action: "editorStatus", id: kept.id });
    expect(kept.events).toEqual([]);
    await app.handle({ action: "editorEnsureOriginal", id: kept.id });
    expect(kept.events).toEqual(["original on old base"]);
  },
);

it("reports whether T3 has a saved edition that a rebuild could republish", async () => {
  await using app = await fixture();
  const status = Schema.decodeSync(sourceRequest)({
    action: "productionBuild",
    id: "t3",
    command: "status",
  });
  desktop.status.mockResolvedValueOnce({ saved: true, updatePending: false });
  await expect(app.handle(status)).resolves.toMatchObject({ rebuildable: true });
  desktop.status.mockResolvedValueOnce({ saved: false, updatePending: false });
  await expect(app.handle(status)).resolves.toMatchObject({ rebuildable: false });
});

it("reports a T3 rebuild without waiting behind the saved checkout and clears it when done", async () => {
  await using app = await fixture();
  const started = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<string>();
  desktop.status
    .mockResolvedValueOnce({ saved: true, updatePending: false })
    .mockResolvedValueOnce({ saved: true, updatePending: false });
  desktop.rebuild.mockImplementationOnce(() => {
    started.resolve();
    return resume.promise;
  });
  const task = app.handle({ action: "productionBuild", id: "t3", command: "rebuild" });
  await Promise.race([task, started.promise]);
  try {
    await expect(app.handle({ action: "status" })).resolves.toMatchObject({ building: true });
  } finally {
    resume.resolve("rebuilt");
    await task;
  }
  expect(await app.handle({ action: "status" })).not.toHaveProperty("building", true);
});

it("refuses a T3 rebuild with nothing saved without failing", async () => {
  await using app = await fixture();
  desktop.status.mockResolvedValueOnce({ saved: false, updatePending: false });
  const rebuild = Schema.decodeSync(sourceRequest)({
    action: "productionBuild",
    id: "t3",
    command: "rebuild",
  });
  await expect(app.handle(rebuild)).resolves.toMatchObject({
    rebuildable: false,
    building: false,
  });
  expect(desktop.rebuild).not.toHaveBeenCalled();
});

it("counts an editor app as rebuildable only when its saved edition has changes", async () => {
  const saved = {
    value: { saved: true } as {
      saved: boolean;
      rebuildable?: boolean;
      updatePending?: boolean;
      preview?: boolean;
    },
  };
  editorHooks.wrap = (editions) => ({
    ...editions,
    status: async (id: string) => ({ ...(await editions.status(id)), ...saved.value }),
  });
  await using app = await fixture();
  const status = Schema.decodeSync(sourceRequest)({
    action: "productionBuild",
    id: "figcraft",
    command: "status",
  });
  // A stock install or a rollback to stock is saved, but has nothing to republish.
  await expect(app.handle(status)).resolves.toMatchObject({ rebuildable: false });
  saved.value = { saved: true, rebuildable: true };
  await expect(app.handle(status)).resolves.toMatchObject({ rebuildable: true });
  saved.value = { saved: true, rebuildable: true, updatePending: true };
  await expect(app.handle(status)).resolves.toMatchObject({
    rebuildable: false,
    updatePending: true,
  });
  saved.value = { saved: true, rebuildable: true, preview: true };
  await expect(app.handle(status)).resolves.toMatchObject({ rebuildable: false });
});

it("waits for an explicit native patch update even after the former startup timer", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const kept = keptOnOldNativePatch(true, async () => {});
    await using app = await fixture();
    await vi.advanceTimersByTimeAsync(60_000);
    await app.handle({ action: "editorStatus", id: kept.id });
    expect(kept.events).toEqual([]);
    await app.handle({ action: "editorUpgrade", id: kept.id });
    expect(kept.events).toEqual(["update manual"]);
  } finally {
    vi.useRealTimers();
  }
});

describe("source setup the user already authorized", () => {
  async function launcher() {
    const tmp = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "source-auto-"));
    const { editorOpts } = await squooshTestSource({ path: tmp });
    const app = createSourceLauncher(
      NodePath.join(tmp, "progress"),
      "t3code://app",
      () => undefined,
      true,
      undefined,
      undefined,
      undefined,
      undefined,
      editorOpts,
    );
    const { BrowserWindow } = await import("electron");
    vi.mocked(BrowserWindow.fromWebContents).mockReturnValue({
      isDestroyed: () => false,
      isFocusable: () => true,
      isVisible: () => true,
      isMinimized: () => false,
      restore: vi.fn(),
      show: vi.fn(),
      focus: vi.fn(),
    } as unknown as Electron.BrowserWindow);
    desktop.showMessageBox.mockClear();
    desktop.showMessageBox.mockImplementation(async () => ({ response: 1 }));
    return {
      app,
      owner: windowOwner(),
      tmp,
      dispose: async () => {
        vi.mocked(BrowserWindow.fromWebContents).mockReset();
        desktop.showMessageBox.mockReset();
        await app.dispose();
        await NodeFSP.rm(tmp, { recursive: true, force: true });
      },
    };
  }

  it.each([
    {
      name: "a chat edit in Auto mode",
      request: { action: "editorPrepare" as const, authorized: true },
    },
    { name: "a Store Get", request: { action: "editorInstall" as const, authorized: true } },
  ])("sets up a built-in editor for $name without a prompt", async ({ request }) => {
    const { app, owner, dispose } = await launcher();
    try {
      const reply = await app.handle({ ...request, id: "squoosh" }, owner);
      expect(desktop.showMessageBox).not.toHaveBeenCalled();
      expect(reply).not.toHaveProperty("setupIssue");
    } finally {
      await dispose();
    }
  });

  it.each([
    ["git", "fetch"],
    ["node", "*/npm-cli.js"],
  ])("drains an ordinary Get during %s, leaves no edition and retries", async (tool, command) => {
    const { app, owner, tmp, dispose } = await launcher();
    const id = "squoosh";
    const request = { action: "editorInstall", id, authorized: true, requestId: "first" } as const;
    const cancel = { action: "cancelOpen", requestId: request.requestId } as const;
    try {
      const executable = NodePath.join(tmp, "bin", tool);
      const original = await NodeFSP.readFile(executable, "utf8");
      const pidFile = NodePath.join(tmp, "pending");
      await NodeFSP.writeFile(
        executable,
        `#!/bin/sh
case "$1" in
  ${command})
    /bin/sleep 60 &
    echo "$$ $!" > "${pidFile}"
    wait ;;
esac
${original}`,
      );
      const pending = app.handle(request, owner);
      await vi.waitFor(
        async () => expect(await NodeFSP.readFile(pidFile, "utf8")).toMatch(/^\d+ \d+/),
        { timeout: 10000 },
      );
      expect(await app.handle(cancel, windowOwner())).toEqual({ cancelled: false });
      expect(await app.handle(cancel, owner)).toEqual({ cancelled: true });
      await expect(pending).resolves.toMatchObject({ setupIssue: "cancelled" });
      for (const pid of (await NodeFSP.readFile(pidFile, "utf8")).trim().split(" ")) {
        await vi.waitFor(() => expect(() => process.kill(Number(pid), 0)).toThrow());
      }
      const status = await app.handle({ action: "editorStatus", id }, owner);
      expect(status).toMatchObject({ saved: false });
      expect(status).not.toHaveProperty("editionUrl");
      await NodeFSP.writeFile(executable, original);
      await expect(app.handle({ ...request, requestId: "retry" }, owner)).resolves.toMatchObject({
        saved: true,
        editionUrl: expect.any(String),
      });
    } finally {
      await dispose();
    }
  });

  it("stops a background repair before setup that would foreground a consent dialog", async () => {
    const { app, owner, dispose } = await launcher();
    try {
      const reply = await app.handle(
        { action: "editorPreview", id: "squoosh", reviewedPatch: "pending", background: true },
        owner,
      );
      expect(reply).toMatchObject({ setupIssue: "failed" });
      expect(desktop.showMessageBox).not.toHaveBeenCalled();
    } finally {
      await dispose();
    }
  });

  it("still asks before a prepare nobody authorized", async () => {
    const { app, owner, dispose } = await launcher();
    try {
      const reply = await app.handle({ action: "editorPrepare", id: "squoosh" }, owner);
      expect(desktop.showMessageBox).toHaveBeenCalledOnce();
      expect(reply).toMatchObject({ setupIssue: "cancelled" });
    } finally {
      await dispose();
    }
  });

  it.each(["editorPrepare", "editorInstall"] as const)(
    "still asks before a background %s, even one marked authorized",
    async (action) => {
      const { app, owner, dispose } = await launcher();
      try {
        const reply = await app.handle(
          { action, id: "squoosh", authorized: true, background: true },
          owner,
        );
        expect(desktop.showMessageBox).toHaveBeenCalledOnce();
        expect(reply).toMatchObject({ setupIssue: "cancelled" });
      } finally {
        await dispose();
      }
    },
  );

  it("dispatches localWeb actions instead of shadowing them in the local* switch", async () => {
    const { app, dispose } = await launcher();
    try {
      const mods = await app.handle({ action: "localWebMods", id: "memos" });
      expect(mods).toHaveProperty("localWebMods");
      const editStatus = await app.handle({ action: "localWebEditStatus", id: "memos" });
      expect(editStatus).toHaveProperty("localWebEdit");
      // Nothing is open here, so there is no launched server to ask: unknown, never a probe.
      expect(await app.handle({ action: "localWebHealth", id: "memos" })).toEqual({
        localWebHealth: "unknown",
      });
    } finally {
      await dispose();
    }
  });

  it("returns capability flags on localPreview/localOpen and binds localVerify strictly to workspace", async () => {
    const { app, dispose } = await launcher();
    try {
      const created = (await app.handle({ action: "create" })) as { id: string; workspace: string };
      await NodeFSP.writeFile(
        NodePath.join(created.workspace, "app.json"),
        JSON.stringify({
          name: "AudioLab",
          capabilities: { crossOriginIsolated: true, downloads: true },
        }),
      );
      await NodeFSP.writeFile(
        NodePath.join(created.workspace, "public/index.html"),
        "<main>ok</main>",
      );
      const preview = (await app.handle({ action: "localPreview", id: created.id })) as {
        url: string;
        crossOriginIsolated?: boolean;
        downloads?: boolean;
      };
      expect(preview.crossOriginIsolated).toBe(true);
      expect(preview.downloads).toBe(true);
      await app.handle({ action: "localSave", id: created.id, reviewedUrl: preview.url });
      const opened = (await app.handle({ action: "localOpen", id: created.id })) as {
        url: string;
        crossOriginIsolated?: boolean;
        downloads?: boolean;
      };
      expect(opened.crossOriginIsolated).toBe(true);
      expect(opened.downloads).toBe(true);
      await expect(
        app.handle({
          action: "localVerify",
          workspace: created.workspace,
          id: "other",
          background: true,
        }),
      ).rejects.toThrow("No local app matches this workspace.");
      await expect(
        app.handle({ action: "localVerify", workspace: "/nonexistent/unrelated/workspace" }),
      ).rejects.toThrow("No local app matches this workspace.");
    } finally {
      await dispose();
    }
  });

  it("opens VS Code (OSS) and every localWeb app without forcing a folder picker, while keeping explicit Open folder working", async () => {
    const opened: Array<{ id: string; project: string | undefined }> = [];
    localWebHooks.openTab = async (id, _owner, project) => {
      opened.push({ id, project });
      return { version: "4.150.0" };
    };
    const { app, owner, dispose } = await launcher();
    const projectDir = await NodeFSP.mkdtempDisposable(
      NodePath.join(NodeOS.tmpdir(), "code-oss-explicit-folder-"),
    );
    try {
      // Generic open for code-server and every macOS localWeb app must never trigger an OS folder picker.
      const macLocalWebIds = LOCAL_WEB_IDS.filter((id) => id !== "immich");
      for (const id of macLocalWebIds) {
        const reply = await app.handle({ action: "open", id }, owner);
        expect(reply).toEqual({ version: "4.150.0" });
      }
      expect(desktop.showOpenDialog).not.toHaveBeenCalled();
      expect(opened.find((entry) => entry.id === "code-server")).toEqual({
        id: "code-server",
        project: undefined,
      });
      expect(await app.handle({ action: "codeServerStatus" })).toEqual({ path: undefined });

      // Explicit Open folder uses the OS picker with the VS Code (OSS) label and validates the folder.
      desktop.showOpenDialog.mockResolvedValueOnce({ canceled: true, filePaths: [] });
      expect(await app.handle({ action: "codeServerPickProject" }, owner)).toEqual({
        cancelled: true,
        path: undefined,
      });
      expect(desktop.showOpenDialog).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          title: "Choose a project folder for VS Code (OSS)",
          buttonLabel: "Open Folder",
        }),
      );
      expect(await app.handle({ action: "codeServerStatus" })).toEqual({ path: undefined });

      // Selecting the home directory is still rejected.
      desktop.showOpenDialog.mockResolvedValueOnce({
        canceled: false,
        filePaths: [NodeOS.homedir()],
      });
      await expect(app.handle({ action: "codeServerPickProject" }, owner)).rejects.toThrow(
        /specific project folder/i,
      );
      expect(await app.handle({ action: "codeServerStatus" })).toEqual({ path: undefined });

      // Picking a valid project folder persists it for subsequent opens without re-prompting.
      const realProject = await NodeFSP.realpath(projectDir.path);
      desktop.showOpenDialog.mockResolvedValueOnce({
        canceled: false,
        filePaths: [projectDir.path],
      });
      expect(await app.handle({ action: "codeServerPickProject" }, owner)).toEqual({
        cancelled: false,
        path: realProject,
      });
      expect(await app.handle({ action: "codeServerStatus" })).toEqual({ path: realProject });

      desktop.showOpenDialog.mockClear();
      expect(await app.handle({ action: "open", id: "code-server" }, owner)).toEqual({
        version: "4.150.0",
      });
      expect(desktop.showOpenDialog).not.toHaveBeenCalled();
      expect(opened.at(-1)).toEqual({ id: "code-server", project: realProject });

      // Clearing the chosen folder returns to no-folder open without forcing a picker.
      await app.handle({ action: "codeServerClearProject" });
      expect(await app.handle({ action: "codeServerStatus" })).toEqual({ path: undefined });
      expect(await app.handle({ action: "open", id: "code-server" }, owner)).toEqual({
        version: "4.150.0",
      });
      expect(desktop.showOpenDialog).not.toHaveBeenCalled();
      expect(opened.at(-1)).toEqual({ id: "code-server", project: undefined });
    } finally {
      await projectDir.remove();
      await dispose();
    }
  });
});

it("leaves terminals and recording apps open and keeps other native apps restartable", async () => {
  await using app = await fixture();
  expect(await app.handle({ action: "nativeReloadStatus", id: "openwhispr" })).toMatchObject({
    nativeReload: { running: false, applyMode: "manual" },
  });
  expect(await app.handle({ action: "nativeReloadStatus", id: "ghostty" })).toMatchObject({
    nativeReload: { running: false, applyMode: "manual" },
  });
  expect(await app.handle({ action: "nativeReloadStatus", id: "zed" })).toMatchObject({
    nativeReload: { applyMode: "restart" },
  });
});

it("offers a mod reviewed after this app shipped only while the open Store's index lists it", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "live-store-"));
  const { editorOpts } = await squooshTestSource(tmp);
  const revision = editorSourceById("squoosh")!.revision;
  const digest = "d".repeat(64);
  const patches = editorOpts.basePatchesDir();
  const recipe = await Promise.all(
    (await NodeFSP.readdir(patches))
      .filter((name) => name.endsWith(".patch"))
      .map(async (file) => ({
        file,
        digest: NodeCrypto.hash(
          "sha256",
          await NodeFSP.readFile(NodePath.join(patches, file), "utf8"),
        ),
      })),
  );
  const listing = {
    id: "new-mod",
    app: "squoosh",
    title: "New mod",
    summary: "Does a new thing.",
    status: "source",
    source: { id: "squoosh-new", base: revision, version: 1, manifest: digest, patch: digest },
  };
  let mods = [listing];
  const request = vi.fn(async (url: string | URL | Request) => {
    if (url !== "https://www.agent-native.com/mods/index.json") throw new Error("offline");
    return Response.json({
      schemaVersion: 1,
      repository: "BuilderIO/agent-native",
      apps: [{ id: "squoosh", recipe }],
      mods,
    });
  });
  vi.stubGlobal("fetch", request);
  const launch = () =>
    createSourceLauncher(
      NodePath.join(tmp.path, "store"),
      "t3code://app",
      () => undefined,
      false,
      undefined,
      undefined,
      async () => ({ status: 200, json: { mods: [] } }),
      undefined,
      // The Store lists the real apps, so keep their own specs.
      { basePatchesDir: editorOpts.basePatchesDir, env: editorOpts.env },
    );
  let app = launch();
  const id = "squoosh:" + digest;
  const read = async () => {
    const reply = (await app.handle({ action: "reviewedList" }, windowOwner())) as {
      reviewedStatus: { items: { id: string }[] };
    };
    return reply.reviewedStatus.items.find((item) => item.id === id);
  };
  const indexReads = () =>
    request.mock.calls.filter(([url]) => String(url).endsWith("/mods/index.json")).length;
  try {
    // Listing mods, or starting Desktop, never contacts the website.
    expect(await read()).toBeUndefined();
    expect(indexReads()).toBe(0);
    await expect(app.handle({ action: "modRefresh" }, windowOwner())).resolves.toEqual({
      modsChanged: true,
    });
    expect(await read()).toMatchObject({
      name: "New mod",
      description: "Does a new thing.",
      installed: false,
      phase: "idle",
    });
    await app.dispose();
    mods = [];
    app = launch();
    expect(await read()).toBeDefined();
    await app.handle({ action: "modRefresh" }, windowOwner());
    expect(await read()).toBeUndefined();
    expect(indexReads()).toBe(2);
  } finally {
    vi.unstubAllGlobals();
    await app.dispose();
  }
});

it("rolls back to a downloaded mod after its replacement fails to download, or after it is withdrawn", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "live-undo-"));
  const { editorOpts } = await squooshTestSource(tmp);
  const file = "src/client/lazy-app/Compress/index.tsx";
  const release = (version: number) => {
    const patch = [
      `diff --git a/${file} b/${file}`,
      `--- a/${file}`,
      `+++ b/${file}`,
      "@@ -1 +1 @@",
      '-export const LABEL = "Stock Squoosh";',
      `+export const LABEL = "Live ${version}";`,
      "",
    ].join("\n");
    const text = { title: "New mod", summary: "Does a new thing." };
    const source = {
      id: "squoosh-new",
      base: editorSourceById("squoosh")!.revision,
      version,
    };
    const manifest = JSON.stringify({
      schemaVersion: 1,
      kind: "source",
      app: "squoosh",
      ...source,
      ...text,
    });
    const digests = {
      manifest: NodeCrypto.hash("sha256", manifest),
      patch: NodeCrypto.hash("sha256", patch),
    };
    return {
      id: "squoosh:" + digests.patch,
      files: { "mod.json": manifest, "changes.patch": patch } as Record<string, string>,
      listing: {
        id: "new-mod",
        app: "squoosh",
        ...text,
        status: "source",
        source: { ...source, ...digests },
      },
    };
  };
  const one = release(1);
  const two = release(2);
  let listed: (typeof one)[] = [one];
  let files: Record<string, string> = one.files;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string | URL | Request) => {
      if (url === "https://www.agent-native.com/mods/index.json")
        return Response.json({
          schemaVersion: 1,
          repository: "BuilderIO/agent-native",
          apps: [{ id: "squoosh", recipe: [] }],
          mods: listed.map((mod) => mod.listing),
        });
      const text = files[NodePath.basename(String(url))];
      return text ? new Response(text) : new Response(null, { status: 503 });
    }),
  );
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  const owner = windowOwner();
  const open = async () => {
    const next = createSourceLauncher(
      NodePath.join(tmp.path, "store"),
      "t3code://app",
      () => undefined,
      false,
      undefined,
      undefined,
      async () => ({ status: 200, json: { mods: [] } }),
      undefined,
      {
        ...editorOpts,
        // The Store lists every app. Only Squoosh is built here.
        resolveSpec: (id) => editorOpts.resolveSpec(id) ?? editorSourceById(id),
        freeBytes: async () => 64 * 1024 ** 3,
      },
    );
    await next.handle({ action: "modRefresh" }, owner);
    return next;
  };
  type Status = { busy: boolean; items: { id: string; appId: string }[] };
  let app = await open();
  const cards = () =>
    vi.waitFor(
      async () => {
        const reply = (await app.handle({ action: "reviewedList" }, owner)) as {
          reviewedStatus: Status;
        };
        expect(reply.reviewedStatus.busy).toBe(false);
        return reply.reviewedStatus.items.filter((item) => item.appId === "squoosh");
      },
      { timeout: 20_000, interval: 50 },
    );
  const run = async (action: "reviewedInstall" | "reviewedRemove" | "reviewedUndo", id: string) => {
    await app.handle({ action, ids: [id] }, owner);
    return cards();
  };
  const installed = expect.objectContaining({ id: one.id, installed: true });
  try {
    expect(await run("reviewedInstall", one.id)).toEqual([installed]);
    await app.dispose();

    // The Store replaces it, and the new version cannot be downloaded.
    listed = [two];
    files = {};
    app = await open();
    expect(await cards()).toEqual([
      expect.objectContaining({ id: one.id, installed: true, removeToUpdate: true }),
    ]);
    const next = { id: two.id, installed: false, canUndo: true };
    expect(await run("reviewedRemove", one.id)).toEqual([expect.objectContaining(next)]);
    expect(await run("reviewedInstall", two.id)).toEqual([
      expect.objectContaining({ ...next, phase: "failed", failure: { kind: "network" } }),
    ]);
    expect(await run("reviewedUndo", "squoosh")).toEqual([installed]);
    expect(await run("reviewedRemove", one.id)).toEqual([expect.objectContaining(next)]);
    await app.dispose();

    // Withdrawn with nothing new: its own card offers only the way back.
    listed = [];
    app = await open();
    expect(await cards()).toEqual([
      expect.objectContaining({ id: one.id, installed: false, canUndo: true, undoOnly: true }),
    ]);
    await expect(app.handle({ action: "reviewedInstall", ids: [one.id] }, owner)).rejects.toThrow();
    expect(await run("reviewedUndo", "squoosh")).toEqual([installed]);
  } finally {
    log.mockRestore();
    vi.unstubAllGlobals();
    await app.dispose();
  }
});

it("says a Get waits for an answer while it asks to build MailCraft for Mac", async () => {
  using _platform = vi.spyOn(HostProcess.Platform, "defaultValue").mockReturnValue("darwin");
  await using root = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "mail-ask-"));
  const app = createSourceLauncher(root.path);
  const owner = windowOwner();
  const stages = () =>
    vi
      .mocked(owner.send)
      .mock.calls.filter(([name]) => name === "desktop:launcher-get-stage")
      .map(([, update]) => update);
  let atPrompt: unknown;
  desktop.showMessageBox.mockClear().mockImplementationOnce(async () => {
    atPrompt = stages();
    return { response: 1 };
  });
  try {
    await expect(
      app.handle({ action: "editorInstall", id: "mailcraft" }, owner),
    ).resolves.toMatchObject({ setupIssue: "cancelled" });
    expect(desktop.showMessageBox).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ message: "Build MailCraft for Mac?" }),
    );
    expect(atPrompt).toEqual([
      { app: "mailcraft", stage: "approval", startedAt: expect.any(Number) },
    ]);
    expect(stages().at(-1)).toMatchObject({ app: "mailcraft", stage: null });
  } finally {
    await app.dispose();
  }
});

it("serves a saved browser MailCraft mod independently of the Mac edition", async () => {
  using _platform = vi.spyOn(HostProcess.Platform, "defaultValue").mockReturnValue("darwin");
  await using root = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "mail-mod-"));
  const { dir, entry } = await damagedEdition(root.path, "mailcraft");
  await NodeFSP.rename(NodePath.join(dir, "held"), entry);
  const app = createSourceLauncher(root.path);
  try {
    const browser = await app.editorEdition("mailcraft", "0.17.1");
    expect(browser?.id).toBe("edition-latest");
    expect(await NodeFSP.readFile(NodePath.join(browser!.dir, "app.js"), "utf8")).toBe(
      "edition-latest/app.js",
    );
    expect(await app.handle({ action: "editorStatus", id: "mailcraft" })).toMatchObject({
      nativeReady: false,
      mailcraftHasMail: false,
    });
    // Restore can remove the last Mac build without removing its current mailbox.
    const folder = NodePath.join(root.path, "mailcraft/MailCraft/mailboxes/default");
    await NodeFSP.mkdir(folder, { recursive: true });
    await NodeFSP.writeFile(NodePath.join(folder, "mailbox.mailcraft"), "{}");
    expect(await app.handle({ action: "editorStatus", id: "mailcraft" })).toMatchObject({
      saved: false,
      mailcraftHasMail: true,
      mailcraftPrevious: false,
    });
  } finally {
    await app.dispose();
  }
});

it("leaves the browser build alone when Mac MailCraft removal is refused", async () => {
  using _platform = vi.spyOn(HostProcess.Platform, "defaultValue").mockReturnValue("darwin");
  await using root = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "mail-remove-"),
  );
  await damagedEdition(root.path, "mailcraft-mac");
  const browser = NodePath.join(root.path, "editor-source/mailcraft/.uninstall-abc123");
  await NodeFSP.mkdir(browser, { recursive: true });
  const app = createSourceLauncher(root.path);
  try {
    await expect(app.beforeEditorRemove("mailcraft")).rejects.toThrow();
    expect(await NodeFSP.readdir(browser)).toEqual([]);
  } finally {
    await app.dispose();
  }
});

it("keeps unfinished browser MailCraft work outside the active installation", async () => {
  using _platform = vi.spyOn(HostProcess.Platform, "defaultValue").mockReturnValue("darwin");
  await using root = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "mail-remove-"),
  );
  const { dir } = await damagedEdition(root.path, "mailcraft");
  await NodeFSP.mkdir(NodePath.join(dir, "workspace"));
  await NodeFSP.writeFile(NodePath.join(dir, "workspace/edit"), "unfinished");
  const app = createSourceLauncher(root.path);
  try {
    await app.beforeEditorRemove("mailcraft");
    const source = NodePath.dirname(dir);
    const entries = await NodeFSP.readdir(source);
    expect(entries).not.toContain("mailcraft");
    const kept = entries.find((name) => name.startsWith(".kept-mailcraft-"));
    expect(await NodeFSP.readFile(NodePath.join(source, kept!, "workspace/edit"), "utf8")).toBe(
      "unfinished",
    );
  } finally {
    await app.dispose();
  }
});

it("runs uninstall cleanup for both MailCraft source directories", async () => {
  using _platform = vi.spyOn(HostProcess.Platform, "defaultValue").mockReturnValue("darwin");
  await using root = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "mail-remove-"),
  );
  const source = NodePath.join(root.path, "editor-source");
  for (const id of ["mailcraft", "mailcraft-mac"])
    await NodeFSP.mkdir(NodePath.join(source, id, ".uninstall-abc123"), { recursive: true });
  const app = createSourceLauncher(root.path);
  try {
    await app.beforeEditorRemove("mailcraft");
    expect(await NodeFSP.readdir(source)).not.toContain("mailcraft-mac");
    expect(await NodeFSP.readdir(source)).not.toContain("mailcraft");
  } finally {
    await app.dispose();
  }
});

it("passes the MailCraft quit request through source setup", async () => {
  using _platform = vi.spyOn(HostProcess.Platform, "defaultValue").mockReturnValue("darwin");
  await using root = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "mail-setup-"));
  const runners = await import("./AppFlowyApp.ts");
  const runner = runners.defaultAppFlowyRunner();
  using _runner = vi
    .spyOn(runners, "defaultAppFlowyRunner")
    .mockReturnValue({ ...runner, execFile: async () => ({ stdout: "MailCraft", stderr: "" }) });
  await NodeFSP.mkdir(NodePath.join(root.path, "mailcraft"));
  await NodeFSP.writeFile(NodePath.join(root.path, "mailcraft/running"), "123");
  const app = createSourceLauncher(root.path);
  try {
    await expect(
      app.handle({ action: "editorPreview", id: "mailcraft", reviewedPatch: "edit" }),
    ).resolves.toMatchObject({
      setupIssue: "failed",
      setupError: "Quit MailCraft first so it can save your work.",
    });
  } finally {
    await app.dispose();
  }
});

it("brings a native app forward only for Open, while Agent-Native is still in front", async () => {
  const native = await import("./NativeExternalApp.ts");
  const { BrowserWindow } = await import("electron");
  const create = native.createNativeExternalApps;
  const raised = vi.fn<(id: string, wanted: boolean) => void>();
  using _native = vi
    .spyOn(native, "createNativeExternalApps")
    .mockImplementation((...args: Parameters<typeof create>) => ({
      ...create(...args),
      launch: async (id) => ({ id, installed: true }) as never,
      runningPid: async () => undefined,
      bringToFront: async (id, wanted) => raised(id, wanted()),
    }));
  let focused = true;
  vi.mocked(BrowserWindow.fromWebContents).mockReturnValue({
    isFocused: () => focused,
  } as unknown as Electron.BrowserWindow);
  try {
    await using app = await fixture();
    const owner = windowOwner();
    const open = { action: "nativeExternalLaunch", id: "drawio" } as const;
    await app.handle(open, owner);
    await app.handle({ ...open, front: true }, owner);
    await vi.waitFor(() => expect(raised.mock.calls).toEqual([["drawio", true]]));
    focused = false;
    await app.handle({ ...open, front: true }, owner);
    await vi.waitFor(() => expect(raised).toHaveBeenLastCalledWith("drawio", false));
  } finally {
    vi.mocked(BrowserWindow.fromWebContents).mockReset();
  }
});

it("marks an installed retired mod as retired in reviewedList and omits it when not installed", async () => {
  const spec = editorSourceById("excalidraw")!;
  const retired = spec.retiredReviewedPatches![0]!;
  const retiredId = `excalidraw:${retired.sha256}`;
  let installed = true;
  editorHooks.wrap = (editions) => ({
    ...editions,
    reviewedIds: async () => ["excalidraw"],
    batchPatch: async (app, sha) =>
      app === "excalidraw" && sha === retired.sha256
        ? {
            text: "retired patch",
            installed,
            prepared: true,
            drift: false,
            blocked: undefined,
            undo: undefined,
          }
        : undefined,
  });
  await using app = await fixture();
  const owner = windowOwner();
  const withInstalled = await app.handle({ action: "reviewedList" }, owner);
  if (!("reviewedStatus" in withInstalled)) throw Error("Expected reviewed mods");
  expect(withInstalled.reviewedStatus.items).toContainEqual(
    expect.objectContaining({
      id: retiredId,
      appId: "excalidraw",
      name: "Fixed Dark Mode",
      installed: true,
      retired: true,
    }),
  );
  installed = false;
  const withoutInstalled = await app.handle({ action: "reviewedList" }, owner);
  if (!("reviewedStatus" in withoutInstalled)) throw Error("Expected reviewed mods");
  expect(
    withoutInstalled.reviewedStatus.items.find((item) => item.id === retiredId),
  ).toBeUndefined();
});
