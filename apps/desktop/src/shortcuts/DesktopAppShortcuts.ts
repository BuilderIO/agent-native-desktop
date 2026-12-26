// oxlint-disable effecttsgo/node-builtin-import -- Main-owned settings and legacy-file boundary.
import * as NodeFSP from "node:fs/promises";
import * as NodeCrypto from "node:crypto";
import * as NodePath from "node:path";
import * as Electron from "electron";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import {
  AppShortcutAckSchema,
  AppShortcutBindingSchema,
  AppShortcutSelectionSchema,
  AppShortcutStateSchema,
  type AppShortcutState,
} from "@t3tools/contracts/appShortcuts";
import { AppShortcutController, type ShortcutApp } from "@agent-native/shell/appShortcuts";
import {
  DESKTOP_WORKSPACES,
  DESKTOP_ORIGIN_ALLOWLIST,
  resolveWorkspaceApps,
  shellAppKey,
} from "@agent-native/shell/appProfile";
import { privateFileStorage } from "@agent-native/workspaces/host";
import type { WorkspaceService } from "@agent-native/workspaces/service";
import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as DesktopWindow from "../window/DesktopWindow.ts";
import * as ElectronWindow from "../electron/ElectronWindow.ts";
import * as DesktopIpc from "../ipc/DesktopIpc.ts";
import * as Channels from "../ipc/channels.ts";

function recorderLease(expire: () => void) {
  // oxlint-disable-next-line effecttsgo/global-timers -- A main-owned native recorder lease also expires after renderer teardown.
  return setTimeout(expire, 30_000);
}

async function readLegacy(file: string): Promise<unknown> {
  try {
    const stat = await NodeFSP.lstat(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 65_536) return null;
    return JSON.parse(await NodeFSP.readFile(file, "utf8"));
  } catch {
    return null;
  }
}

function catalog(workspaces: WorkspaceService): ShortcutApp[] {
  const defaults = resolveWorkspaceApps(DESKTOP_WORKSPACES, DESKTOP_ORIGIN_ALLOWLIST).entries.map(
    (entry) => ({
      appKey: shellAppKey(entry),
      appId: entry.appId,
      name: entry.appId === "content" ? "Docs" : entry.displayName,
      workspaceName: entry.workspaceName,
    }),
  );
  return [
    ...defaults,
    ...workspaces.list().flatMap((metadata) => {
      if (metadata.connection.kind !== "local-private") return [];
      const snapshot = workspaces.snapshot(metadata.connection);
      if (snapshot.status !== "ok") return [];
      return snapshot.apps
        .filter((app) => app.profileId)
        .map((app) => ({
          appKey: JSON.stringify([metadata.connection.workspaceId, app.id]),
          appId: app.id,
          name: app.name ?? app.id,
          workspaceName: metadata.label,
        }));
    }),
  ];
}

type Pending = {
  owner: Electron.BrowserWindow;
  appKey: string | null;
  sent: boolean;
  finish: (opened: boolean) => void;
};

type ProofOwner = {
  attachAppShortcuts?: (driver: {
    inspect: () => unknown;
    invoke: (accelerator: string) => Promise<string>;
    prepare: (state: {
      visible: boolean;
      frontmost: boolean;
      appKey: string | null;
    }) => Promise<void>;
  }) => void;
};

/** All targets and window actions are chosen by the main process. */
export const installAppShortcuts = Effect.fn("desktop.installAppShortcuts")(function* (
  workspaces: WorkspaceService,
  activateClips?: () => Promise<boolean>,
) {
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const windows = yield* ElectronWindow.ElectronWindow;
  const desktopWindow = yield* DesktopWindow.DesktopWindow;
  const ipc = yield* DesktopIpc.DesktopIpc;
  const runPromise = Effect.runPromiseWith(yield* Effect.context<never>());
  const runSync = Effect.runSyncWith(yield* Effect.context<never>());
  const currentWindow = () => Option.getOrNull(runSync(windows.main));
  const backgroundProof = ElectronWindow.isBackgroundProof();
  let proofVisibilityPrepared = false;
  let proofFrontmost = false;
  let focusRequests = 0;
  let readyOwner: Electron.BrowserWindow | null = null;
  let selected: string | null = null;
  let legacyReads = 0;
  let controller: AppShortcutController | null = null;
  const pending = new Map<string, Pending>();
  const attached = new WeakSet<Electron.BrowserWindow>();
  let recordingTimer: ReturnType<typeof setTimeout> | undefined;

  const publish = () => {
    const owner = currentWindow();
    if (owner && !owner.isDestroyed())
      owner.webContents.send(Channels.APP_SHORTCUTS_CHANGED_CHANNEL);
  };
  const endRecording = () => {
    clearTimeout(recordingTimer);
    recordingTimer = undefined;
    // The controller owns only these registrations; unrelated global keys stay intact.
    controller?.setRecording(false);
  };
  const attach = (owner: Electron.BrowserWindow) => {
    if (attached.has(owner)) return;
    attached.add(owner);
    owner.on("blur", endRecording);
    owner.webContents.on("did-navigate", () => {
      if (readyOwner === owner) {
        readyOwner = null;
        selected = null;
      }
      // Initial navigation must retain opens queued before the new shell is ready.
      for (const request of pending.values())
        if (request.owner === owner && request.sent) request.finish(false);
      endRecording();
    });
    owner.once("closed", () => {
      if (readyOwner === owner) {
        readyOwner = null;
        selected = null;
      }
      for (const request of pending.values()) if (request.owner === owner) request.finish(false);
      endRecording();
    });
  };
  const ensureWindow = async () => {
    const existing = currentWindow();
    const owner =
      existing && !existing.isDestroyed() ? existing : await runPromise(desktopWindow.ensureMain);
    attach(owner);
    return owner;
  };
  const send = (id: string, request: Pending) => {
    if (request.sent || readyOwner !== request.owner || request.owner.isDestroyed()) return;
    request.sent = true;
    request.owner.webContents.send(Channels.APP_SHORTCUTS_OPEN_CHANNEL, {
      requestId: id,
      appKey: request.appKey,
    });
  };
  const open = async (appKey: string | null) => {
    if (appKey !== null && !catalog(workspaces).some((app) => app.appKey === appKey)) return false;
    const owner = await ensureWindow();
    return new Promise<boolean>((resolve) => {
      const id = NodeCrypto.randomUUID();
      const finish = (opened: boolean) => {
        clearTimeout(timer);
        pending.delete(id);
        resolve(opened);
      };
      // oxlint-disable-next-line effecttsgo/global-timers -- Bound an acknowledgement from the native renderer.
      const timer = setTimeout(() => finish(false), 15_000);
      const request: Pending = { owner, appKey, finish, sent: false };
      pending.set(id, request);
      send(id, request);
    });
  };
  const snapshot = () => {
    const owner = currentWindow();
    const visible =
      !!owner &&
      !owner.isDestroyed() &&
      owner.isVisible() &&
      !owner.isMinimized() &&
      !Electron.app.isHidden();
    return {
      visible,
      frontmost: visible && (backgroundProof ? proofFrontmost : owner!.isFocused()),
      appKey: readyOwner === owner ? selected : null,
    };
  };
  controller = yield* Effect.promise(() =>
    AppShortcutController.open({
      catalog: catalog(workspaces),
      platform:
        environment.platform === "darwin"
          ? "darwin"
          : environment.platform === "win32"
            ? "win32"
            : "linux",
      storage: privateFileStorage(NodePath.join(environment.stateDir, "app-shortcuts.json")),
      registrar: Electron.globalShortcut,
      port: {
        activateNative: async (appKey) => {
          const clips = catalog(workspaces).find(
            (entry) => entry.appId === "clips" && entry.appKey === appKey,
          );
          return clips && activateClips ? activateClips() : false;
        },
        snapshot,
        open: (appKey) => open(appKey),
        reveal: async () => {
          const owner = await ensureWindow();
          // Only the explicit shortcut fixture exercises real visibility in background proofs.
          if (proofVisibilityPrepared) owner.showInactive();
          else await runPromise(windows.reveal(owner));
          if (backgroundProof) {
            proofFrontmost = true;
            focusRequests++;
          }
        },
        hide: () => {
          const owner = currentWindow();
          if (!owner || owner.isDestroyed()) return;
          if (backgroundProof || environment.platform !== "darwin") owner.hide();
          else Electron.app.hide();
          proofFrontmost = false;
        },
      },
      loadLegacy: async () => {
        legacyReads++;
        const dir = NodePath.join(
          environment.homeDirectory,
          "Library",
          "Application Support",
          "Agent Native",
        );
        const [current, backup] = await Promise.all([
          readLegacy(NodePath.join(dir, "shortcut-config.json")),
          readLegacy(NodePath.join(dir, "shortcut-config.json.backup-20261030")),
        ]);
        return { current, backup };
      },
      onChanged: publish,
    }),
  ).pipe(Effect.catchCause(() => Effect.succeed(null)));
  const state = (): AppShortcutState =>
    controller?.getState() ?? {
      rows: catalog(workspaces).map((app) => ({
        ...app,
        accelerator: null,
        status: "unavailable",
        error: "Couldn't load shortcut settings.",
      })),
    };
  const trusted = (event: DesktopIpc.DesktopIpcInvokeEvent | undefined) => {
    const owner = currentWindow();
    if (
      !owner ||
      owner.isDestroyed() ||
      !event ||
      event.sender.id !== owner.webContents.id ||
      event.senderFrame !== owner.webContents.mainFrame
    )
      throw new Error("Untrusted shortcut settings sender");
    attach(owner);
    return owner;
  };
  yield* ipc.handle(
    DesktopIpc.makeIpcMethod({
      channel: Channels.APP_SHORTCUTS_STATE_CHANNEL,
      payload: Schema.Undefined,
      result: AppShortcutStateSchema,
      handler: (_input, event) =>
        Effect.sync(() => {
          trusted(event);
          return state();
        }),
    }),
  );
  yield* ipc.handle(
    DesktopIpc.makeIpcMethod({
      channel: Channels.APP_SHORTCUTS_SET_CHANNEL,
      payload: AppShortcutBindingSchema,
      result: AppShortcutStateSchema,
      handler: (input, event) =>
        Effect.promise(async () => {
          trusted(event);
          if (!controller) throw new Error("Shortcut settings unavailable");
          return controller.setBinding(input);
        }),
    }),
  );
  yield* ipc.handle(
    DesktopIpc.makeIpcMethod({
      channel: Channels.APP_SHORTCUTS_SELECTION_CHANNEL,
      payload: AppShortcutSelectionSchema,
      result: Schema.Void,
      handler: (input, event) =>
        Effect.sync(() => {
          const owner = trusted(event);
          readyOwner = owner;
          selected =
            input.appKey !== null && catalog(workspaces).some((app) => app.appKey === input.appKey)
              ? input.appKey
              : null;
          for (const [id, request] of pending) send(id, request);
        }),
    }),
  );
  yield* ipc.handle(
    DesktopIpc.makeIpcMethod({
      channel: Channels.APP_SHORTCUTS_ACK_CHANNEL,
      payload: AppShortcutAckSchema,
      result: Schema.Void,
      handler: (input, event) =>
        Effect.sync(() => {
          const owner = trusted(event);
          const request = pending.get(input.requestId);
          if (!request || request.owner !== owner || input.appKey !== request.appKey) return;
          if (input.opened) {
            readyOwner = owner;
            selected = request.appKey;
          }
          request.finish(input.opened);
        }),
    }),
  );
  yield* ipc.handle(
    DesktopIpc.makeIpcMethod({
      channel: Channels.APP_SHORTCUTS_RECORDING_CHANNEL,
      payload: Schema.Boolean,
      result: Schema.Void,
      handler: (active, event) =>
        Effect.sync(() => {
          trusted(event);
          endRecording();
          if (!active || !controller) return;
          controller.setRecording(true);
          recordingTimer = recorderLease(endRecording);
        }),
    }),
  );
  const stopCatalog = workspaces.subscribe(() => controller?.setCatalog(catalog(workspaces)));
  const dispose = () => {
    clearTimeout(recordingTimer);
    controller?.dispose();
    for (const request of pending.values()) request.finish(false);
  };
  Electron.app.once("will-quit", dispose);
  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      stopCatalog();
      Electron.app.off("will-quit", dispose);
      dispose();
    }),
  );
  if (backgroundProof) {
    const proof = (globalThis as typeof globalThis & { __agentNativeProof?: ProofOwner })
      .__agentNativeProof;
    proof?.attachAppShortcuts?.({
      inspect: () => ({
        state: state(),
        snapshot: snapshot(),
        legacyReads,
        focusRequests,
        actualFocused: currentWindow()?.isFocused() ?? false,
      }),
      invoke: async (accelerator) => {
        if (!controller) throw new Error("Shortcuts unavailable");
        return controller.invokeRegistered(accelerator);
      },
      prepare: async (input) => {
        if (!(await open(input.appKey))) throw new Error("Unable to prepare real app selection");
        const owner = await ensureWindow();
        proofVisibilityPrepared = true;
        if (input.visible) owner.showInactive();
        else owner.hide();
        proofFrontmost = input.frontmost;
      },
    });
  }
});
