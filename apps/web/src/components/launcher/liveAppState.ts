import { currentAppCaptureTarget } from "@agent-native/shell";
import { parseScopedThreadKey } from "@t3tools/client-runtime/environment";
import { readPrimaryEnvironmentId } from "~/state/environments";
import { isInstallThread } from "./installSession";
import type {
  AppControlRequest,
  AppControlResult,
  ModPublishBlockReason,
  LiveAppJob,
  LiveAppMod,
  LiveAppState,
} from "@t3tools/contracts/agentNativeApps";
import { threadSelection, useLauncherThreads } from "~/launcherThreadTabs";
import { appRestartStartedAt, isAppRestarting, reloadApp } from "./appRestarts";
import { sourceEditor } from "./editorFeatureRequest";
import { readGetStage } from "./getProgress";
import {
  activeEditorChat,
  appModFlags,
  editors,
  isNativeApp,
  isAppInstalled,
  framePainted,
  liveTab,
  readLocalApps,
  reviewAppListing,
  isLocalApp,
  canPublishApp,
  showModListing,
  visibleChatEditor,
} from "./library";
import { changeHostMod, changeRuntimeMod } from "./hostMods";
import { hasLocalWebMods } from "./LocalWebMods";
import { localWebHealth, localWebMods, type LocalWebModState } from "./localWebClient";
import { manageApp } from "./manageApp";
import { modFailureMessage, modJobStore } from "./modJobs";
import {
  isExternalNativeApp,
  isUnavailableZenMod,
  nativeExternalPrepareEdit,
  nativeExternalStatus,
  type NativeExternalAppId,
  type NativeExternalAppStatus,
} from "./nativeExternalClient";
import {
  managedNativeApp,
  manualNativeReload,
  nativeReloadStatus,
  reloadNativeApp,
} from "./nativeReloadClient";
import { dbeaverStatus } from "./dbeaverClient";
import { appflowyStatus } from "./appflowyClient";
import { mailspringStatus } from "./mailspringClient";
import { removeCliMods } from "./useLocalApps";
import { runtimeModEnabled, runtimeMods } from "./runtimeMods";
import { hasSource, productionBuild, source, supportsProductionBuild } from "./sourceClient";
import { confirmPublication } from "./publication";
import { latestSourceTurn, preparedSourceCheckout, rememberSourceDraft } from "./sourceTurn";
import { isPending, reviewedModsForAgent, type ReviewedMod } from "./useReviewedMods";

type SourceReply = Awaited<ReturnType<typeof source>>;

export type AppControlContext = {
  readonly threadId: string;
  readonly threadKey: string;
  readonly current: () => boolean;
  /** Queues Store Gets with the launcher's own router and adaptation host. */
  readonly installReviewed: (ids: readonly string[]) => boolean | void;
};

const seconds = (since: number | undefined, now: number) =>
  since === undefined ? 0 : Math.max(0, Math.round((now - since) / 1000));

// A pending reviewed mod has no start time of its own; its running job, or the first read, gives one.
const firstSeen = new Map<string, number>();

function catalogApp(appId: string) {
  return editors.find((app) => app.id === appId);
}

function nativeId(appId: string): NativeExternalAppId | null {
  return isExternalNativeApp({ id: appId }) ? (appId as NativeExternalAppId) : null;
}

const loopback = (url: string) => {
  try {
    const parsed = new URL(url);
    return (parsed.protocol === "http:" || parsed.protocol === "https:") &&
      ["127.0.0.1", "localhost", "[::1]"].includes(parsed.hostname)
      ? parsed
      : null;
  } catch {
    return null;
  }
};

function reviewedJobs(appId: string, rows: readonly ReviewedMod[], now: number): LiveAppJob[] {
  const running = modJobStore.list().filter((job) => job.status === "running");
  const live = new Set<string>();
  const jobs = rows.flatMap((row): LiveAppJob[] => {
    const resolving = row.applying === true;
    if (!isPending(row) && !resolving) return [];
    const key = `${appId}\n${row.id}\n${row.attempt?.id ?? ""}`;
    live.add(key);
    const job = running.find((job) => job.items.some((item) => item.id === row.id));
    const started = job?.attemptStartedAt ?? job?.createdAt ?? firstSeen.get(key) ?? now;
    firstSeen.set(key, started);
    const operation = row.operation ?? row.attempt?.operation ?? "install";
    return [
      {
        kind: resolving ? "conflict" : operation === "undo" ? "remove" : operation,
        title: row.name,
        stage: resolving ? "resolving" : row.submitting ? "waiting" : row.phase,
        elapsedSeconds: seconds(started, now),
      },
    ];
  });
  for (const key of firstSeen.keys())
    if (key.startsWith(appId + "\n") && !live.has(key)) firstSeen.delete(key);
  return jobs;
}

function runtimeModRows(appId: string): LiveAppMod[] {
  const installed = isAppInstalled(appId);
  const flags = appModFlags(appId);
  return Object.values(runtimeMods)
    .filter((mod) => mod.supports(appId))
    .map((mod) => ({
      id: mod.id,
      title: mod.id,
      installed,
      enabled: installed && runtimeModEnabled(mod, flags),
    }));
}

async function readEditorStatus(appId: string): Promise<SourceReply | null> {
  if (!hasSource || !sourceEditor(appId)) return null;
  return source(
    appId === "t3" ? { action: "status" } : { action: "editorStatus", id: appId },
  ).catch(() => null);
}

async function readNativeProcess(appId: string, external: NativeExternalAppId | null) {
  if (external) return nativeExternalStatus(external);
  if (appId === "dbeaver") return dbeaverStatus();
  if (appId === "appflowy") return appflowyStatus();
  if (appId === "mailspring") return mailspringStatus();
  return null;
}

const rollbackHint =
  "Undo prompt edits restores the previous isolated profile after confirmation and keeps starter mods.";

/* oxlint-disable t3code/no-untranslated-copy -- Instructions sent only to the agent. */
// These are Desktop tools. Their verified switch is distinct from a guest loading a setting.
const toolControls: Readonly<Record<string, string>> = {
  "openwhispr:transcript-corrections": "Open text… and Save corrected copy…",
  "openwhispr:caption-check": "Open SRT… and Save WebVTT…",
  "anarlog:check-summary-details": "Choose export… with Summary and Transcript",
  "anarlog:find-missed-notes": "Choose export… with Memo and Summary",
  "meetily:correct-transcript": "Replace or Replace all in a transcript copy",
  "meetily:label-speakers": "Label selection in a transcript copy",
  "handy:spoken-formatting": "Format selection",
  "handy:voice-snippets": "Save phrase and Expand selection",
  "hex:batch-transcription": "Choose recordings…",
  "hex:document-vocabulary": "Find terms",
};

const openWhisprGuidance =
  "In OpenWhispr, choose local Audio Upload and a downloaded model, then Upload a local file. Open Note, choose Transcript, then Share and export plain text or subtitles locally. SRT times can be inaccurate. Check captions preserves supplied times. Only use files the user explicitly provides. Never read other notes or profiles, record, sync or share online.";

const handyGuidance =
  "In Handy’s panel, paste a transcript from History and choose Edit a copy, or choose Handy JSON. Select the words to edit. Never read History, the clipboard or other apps on the user’s behalf.";
const anarlogGuidance =
  "Use Apple Speech for Upload audio and Apple Intelligence for local summaries. Export Markdown to Anarlog’s Downloads folder. Only use explicitly attached content. Never read other meetings, record, sync or send content. Mark reviewed and Undo affect only this review window. The export stays unchanged.";

const meetilyGuidance =
  "Only use text explicitly attached from the active Meetily transcript. The user can read or rename that meeting under Mods. Never inspect the meeting database, recording files, other windows or a personal profile. Do not start recording or send content.";

function toolReadback(appId: string, status: NativeExternalAppStatus | null) {
  if (
    (appId !== "anarlog" &&
      appId !== "hex" &&
      appId !== "handy" &&
      appId !== "meetily" &&
      appId !== "openwhispr") ||
    !status ||
    status.id !== appId ||
    !managedNativeApp(status) ||
    !status.version ||
    status.version !== status.pinnedVersion ||
    !status.appPath ||
    !status.profileDir ||
    !Array.isArray(status.enabledMods)
  )
    return null;
  const switches = status.mods.flatMap((mod) => {
    const control = toolControls[appId + ":" + mod.id];
    if (!control || status.enabledMods.includes(mod.id) !== mod.enabled) return [];
    const state = mod.enabled ? "on" : "off";
    return [`${mod.name} is ${state}. When on, use ${control}.`];
  });
  if (!switches.length) return null;
  if (appId === "handy")
    return `Verified installed version ${status.version}. ${handyGuidance} ${switches.join(" ")} Report only the verified switches. Do not claim to have processed any text.`;
  if (appId === "anarlog")
    return `Verified installed version ${status.version}. With Anarlog in front, use the macOS menu bar. ${switches.join(" ")} Report switch state only. Do not claim to have read a file or verified a summary. ${anarlogGuidance}`;
  if (appId === "openwhispr")
    return `Verified installed version ${status.version}. With OpenWhispr in front, use the macOS menu bar. ${switches.join(" ")} Report switch state only. Do not claim a tool has opened or a file was processed. Save to a new file. ${openWhisprGuidance}`;
  if (appId === "meetily")
    return `Verified installed version ${status.version}. With a Meetily transcript in front, use the tool icons in the macOS menu bar. ${switches.join(" ")} These are verified Apps & Mods switches. Do not claim to have seen or used the controls. Save local copy writes a separate file. Undo restores the working copy only. ${meetilyGuidance}`;
  return `Verified installed version ${status.version}. With Hex in front, use its tool icons in the macOS menu bar. ${switches.join(" ")} Report these verified Apps & Mods switches independently of guest runtime (enabled). Do not claim to have seen or used the controls.`;
}

function nativeNextStep(
  appId: string,
  running: boolean | null,
  manual: boolean,
  pending: boolean | null,
) {
  if (appId === "openwhispr") return openWhisprGuidance;
  if (appId === "handy") return handyGuidance;
  if (appId === "anarlog") return anarlogGuidance;
  if (appId === "meetily") return meetilyGuidance;
  if (appId === "ghostty")
    return "Press ⌘⇧, in Ghostty when open to reload saved settings. Never quit, relaunch or send commands.";
  if (manual) return "Apply saved changes manually in the app.";
  if (running === null) return "Could not verify the process. Check the app before continuing.";
  if (!running) return "Open the app to load saved changes.";
  if (pending === null) return "Could not verify the running configuration.";
  if (pending) return "Changes are pending. Save your work before reloading.";
  return "No pending changes detected. Verify individual mods in the app.";
}
/* oxlint-enable t3code/no-untranslated-copy */

function modDescription(text: string | undefined) {
  const cleaned = text?.replace(/\s+/g, " ").trim();
  if (!cleaned) return undefined;
  return cleaned.length <= 160 ? cleaned : cleaned.slice(0, 159).trimEnd() + "…";
}

type Snapshot = {
  readonly state: LiveAppState;
  readonly mods: readonly LiveAppMod[];
  readonly reviewed: readonly ReviewedMod[];
  readonly native: NativeExternalAppStatus | null;
  readonly managed: boolean;
  readonly localWeb: readonly LocalWebModState[] | null;
  readonly saved: boolean;
};

async function snapshot(appId: string, threadId?: string): Promise<Snapshot | null> {
  const app = catalogApp(appId);
  const editor = sourceEditor(appId);
  if (!app && !editor) return null;
  const native = nativeId(appId);
  const isNative = !!native || !!(app && isNativeApp(app));
  const [catalog, status, process, reload, localWeb, hostHealth] = await Promise.all([
    hasSource ? reviewedModsForAgent.read().catch(() => null) : null,
    readEditorStatus(appId),
    isNative ? readNativeProcess(appId, native).catch(() => null) : null,
    isNative && appId !== "mailspring" ? nativeReloadStatus(appId).catch(() => null) : null,
    hasSource && hasLocalWebMods(appId) ? localWebMods(appId).catch(() => null) : null,
    // The desktop asks the server it launched for this tab. The tab address proves nothing.
    hasSource && hasLocalWebMods(appId) && liveTab(appId)
      ? localWebHealth(appId).catch(() => "unknown" as const)
      : "unknown",
  ]);
  const nativeStatus = process && "mods" in process ? process : null;
  const managed = !!process && "source" in process && managedNativeApp(process);
  const tools = toolReadback(appId, nativeStatus);
  const running = process?.running ?? null;
  const manual = manualNativeReload(appId, reload);
  const changesPending =
    process && "restartNeeded" in process
      ? (process.restartNeeded ?? null)
      : reload && reload.running === running && typeof reload.changesPending === "boolean"
        ? reload.changesPending ||
          !!(process && "studioRestartRequired" in process && process.studioRestartRequired)
        : null;
  const now = Date.now();
  const reviewed = (catalog?.items ?? []).filter((row) => row.appId === appId);
  const tab = liveTab(appId);
  const restarting = isAppRestarting(appId);
  const jobs: LiveAppJob[] = [];
  const name = app?.name ?? editor?.name ?? appId;
  const setup = readGetStage(appId);
  if (setup)
    jobs.push({
      kind: "setup",
      title: name,
      stage: setup.stage,
      elapsedSeconds: seconds(setup.startedAt, now),
    });
  if (restarting)
    jobs.push({
      kind: "restart",
      title: name,
      stage: "restarting",
      elapsedSeconds: seconds(appRestartStartedAt(appId), now),
    });
  if (status?.building || status?.updating)
    jobs.push({
      kind: status.updating ? "update" : "build",
      title: name,
      stage: status.updating ? "updating" : (status.buildAction ?? "building"),
      elapsedSeconds: seconds(status.buildStartedAt, now),
    });
  jobs.push(...reviewedJobs(appId, reviewed, now));
  const mods: LiveAppMod[] = [
    ...reviewed.map((row) => {
      const description = modDescription(row.description);
      return {
        id: row.id,
        title: row.name,
        ...(description ? { description } : {}),
        installed: row.installed,
        enabled:
          row.installed &&
          !row.reopenRequired &&
          !tab?.pendingMods?.has(row.id) &&
          !tab?.loadingMods?.has(row.id),
        ...(row.updateAvailable && { updateAvailable: true }),
      };
    }),
    ...runtimeModRows(appId),
    ...(nativeStatus?.mods ?? []).map((mod) => {
      const unavailable =
        mod.unavailable ??
        (appId === "zen" && isUnavailableZenMod(appId, mod.id)
          ? "Not working. This mod isn't available in Zen yet."
          : undefined);
      const description = modDescription(unavailable ?? mod.summary);
      return {
        id: mod.id,
        title: mod.name,
        ...(description ? { description } : {}),
        // The Store installs a native mod by toggling its profile setting. A matching
        // fingerprint alone cannot establish that this process loaded that mod.
        installed: mod.enabled && !unavailable,
        configured: mod.enabled,
        enabled: unavailable ? false : running === false ? false : null,
      };
    }),
    ...(localWeb ?? []).map((mod) => {
      const description = modDescription(mod.description);
      return {
        id: mod.id,
        title: mod.name,
        ...(description ? { description } : {}),
        installed: mod.enabled,
        enabled: mod.reopenRequired ? false : (mod.active ?? mod.enabled),
      };
    }),
  ];
  const failed = reviewed.find((row) => row.phase === "failed" && !isPending(row));
  const lastBuildFailed = status?.lastBuild?.outcome === "failed";
  const stopped = hostHealth === "down" && !isNative;
  const lastError =
    status?.setupError ??
    status?.updateError ??
    (lastBuildFailed ? (status?.lastBuild?.message ?? "The last build failed.") : undefined) ??
    (failed ? modFailureMessage(failed.failure?.kind, failed.error) : undefined) ??
    reviewed.find((row) => row.undoError)?.undoError ??
    (stopped ? `${name} stopped answering. Reopen it to continue.` : null);
  const prepared = status?.prepared === true;
  const dev = isNative ? nativeStatus?.canRollbackEdit === true : prepared;
  const workspace = isNative
    ? (nativeStatus?.editableWorkspace ?? null)
    : prepared
      ? (preparedSourceCheckout(appId, threadId) ?? null)
      : null;
  const local = !isNative && tab ? loopback(tab.url) : null;
  const edition = !isNative && dev ? status?.editionUrl : undefined;
  const blocked =
    restarting || status?.building || status?.updating || lastBuildFailed || status?.setupError;
  // A tab URL is not a liveness probe. Never contact an arbitrary loopback service on send.
  const devServer =
    local || edition
      ? {
          url: local ? local.origin + "/" : edition!,
          port: local ? Number(local.port) || null : null,
          healthy: blocked
            ? false
            : local && hostHealth !== "unknown"
              ? hostHealth === "up"
              : local ||
                  !tab ||
                  tab.url !== edition ||
                  tab.pendingMods?.size ||
                  tab.loadingMods?.size ||
                  !framePainted(appId, tab.url)
                ? null
                : true,
          ...(status?.lastBuild && { lastBuild: status.lastBuild.outcome }),
        }
      : null;
  return {
    state: {
      appId,
      displayName: name,
      kind: isNative
        ? "native-external"
        : prepared || status?.saved
          ? "local-source-dev"
          : "stock-prebuilt",
      ...(!isNative && { supportsSourceEditing: !!editor }),
      running: isNative ? running : !!tab || restarting,
      ...(isNative && {
        native: {
          changesPending,
          applyMode: manual ? ("manual" as const) : (reload?.applyMode ?? null),
          autoReload: manual ? false : (reload?.autoReload ?? null),
          canRollbackEdit: nativeStatus?.canRollbackEdit ?? null,
          nextStep:
            (tools ?? nativeNextStep(appId, running, manual, changesPending)) +
            (nativeStatus?.canRollbackEdit ? " " + rollbackHint : ""),
        },
      }),
      mode: dev ? "dev" : "stock",
      devServer,
      ...(!isNative && (hostHealth === "up" || hostHealth === "down") && { health: hostHealth }),
      workspace,
      activeJobs: jobs,
      installedMods: mods
        .filter((mod) => mod.installed)
        .map(({ description: _description, ...mod }) => mod),
      availableModsCount: mods.filter((mod) => !mod.installed).length,
      lastError,
    },
    mods,
    reviewed,
    native: nativeStatus,
    managed,
    localWeb,
    saved: status?.saved === true,
  };
}

/** The app's live state, or null for an app this desktop does not know. */
export async function readLiveAppState(appId: string, threadId?: string) {
  return (await snapshot(appId, threadId))?.state ?? null;
}

/** Never holds a send: a slow or missing desktop answer sends the message without the state. */
export function liveAppStateForSend(appId: string, threadId: string, timeoutMs = 1000) {
  if (!hasSource) return Promise.resolve(null);
  return Promise.race([
    readLiveAppState(appId, threadId).catch(() => null),
    new Promise<null>((resolve) => setTimeout(() => resolve(null), timeoutMs)),
  ]);
}

function chatApp(threadKey: string) {
  const tab = useLauncherThreads.getState().get(threadKey)?.active;
  return tab?.startsWith("editor:") ? tab.slice("editor:".length) : null;
}

export function externalChatApp(threadKey: string) {
  const appId = chatApp(threadKey);
  if (
    !appId ||
    !isExternalNativeApp({ id: appId }) ||
    !hasSource ||
    parseScopedThreadKey(threadKey)?.environmentId !== readPrimaryEnvironmentId() ||
    activeEditorChat() !== appId ||
    !isAppInstalled(appId)
  )
    return null;
  return appId;
}

/** The state of the launcher app this chat belongs to: its attached editor, else its active app tab. */
export function launcherAppStateForSend(threadKey: string, threadId: string, editorId?: string) {
  const appId = editorId ?? chatApp(threadKey);
  return appId ? liveAppStateForSend(appId, threadId) : null;
}

const result = (
  status: AppControlResult["status"],
  message: string,
  current?: Snapshot | null,
  extra: Partial<AppControlResult> = {},
): AppControlResult => ({
  status,
  message,
  ...(current ? { state: current.state } : {}),
  ...extra,
});

async function setMods(
  current: Snapshot,
  ids: readonly string[],
  install: boolean,
  context: AppControlContext,
): Promise<AppControlResult> {
  const { appId } = current.state;
  const unknown = ids.filter((id) => !current.mods.some((mod) => mod.id === id));
  if (unknown.length)
    return result(
      "failed",
      `No mod ${unknown.join(", ")} for ${current.state.displayName}. Use app_list_mods for ids.`,
      current,
    );
  const queued: string[] = [];
  const done: string[] = [];
  const pending: string[] = [];
  const refused: string[] = [];
  for (const id of ids) {
    if (!install && !context.current()) return staleRequest();
    const runtime = Object.values(runtimeMods).find((mod) => mod.id === id && mod.supports(appId));
    if (runtime) {
      ((await changeRuntimeMod(appId, id, install)) ? done : refused).push(id);
      continue;
    }
    if (
      current.native?.mods.some((mod) => mod.id === id) ||
      current.localWeb?.some((mod) => mod.id === id)
    ) {
      const outcome = await changeHostMod(appId, id, install);
      if (outcome === "cancelled") return result("failed", "Mod installation cancelled.", current);
      (outcome === "reload" ? pending : done).push(id);
      continue;
    }
    const row = current.reviewed.find((item) => item.id === id)!;
    if (isPending(row)) refused.push(id);
    else if (row.installed === install) {
      const active = current.mods.find((mod) => mod.id === id)?.enabled;
      (install && !active ? pending : done).push(id);
    } else if (install && row.disabledReason && !row.canAdapt) refused.push(id);
    else if (install) queued.push(id);
    else {
      await reviewedModsForAgent.remove(id, appId);
      done.push(id);
    }
  }
  if (queued.length && context.installReviewed(queued) === false)
    return result("unavailable", "This installation is no longer pending.", current);
  const after = await snapshot(appId, context.threadId);
  if (done.length && done.every((id) => toolControls[appId + ":" + id])) {
    const fresh = after?.native;
    const readback = toolReadback(appId, fresh ?? null);
    if (
      !readback ||
      !fresh ||
      !done.every(
        (id) =>
          fresh.enabledMods.includes(id) === install &&
          fresh.mods.some((mod) => mod.id === id && mod.enabled === install),
      )
    )
      return result(
        "failed",
        "Could not verify the requested switches. Check app_get_state before retrying.",
        after,
      );
    if (done.length === ids.length) return result("ok", readback, after);
  }
  if (
    !install &&
    done.some((id) => after?.mods.some((mod) => mod.id === id && (mod.configured ?? mod.enabled)))
  )
    return result(
      "failed",
      "The app still reports an enabled mod. Check its state before retrying.",
      after,
    );
  const parts = [
    queued.length
      ? `Installing ${queued.join(", ")} in the background, like Get in Apps & Mods; check app_get_state for progress.`
      : "",
    done.length ? `${install ? "Installed" : "Removed"}: ${done.join(", ")}.` : "",
    pending.length
      ? `Saved: ${pending.join(", ")}. The changes are not active yet. Save your work and choose Reopen. Do not repeat the change.`
      : "",
    refused.length
      ? `Not changed: ${refused.join(", ")} (busy, unavailable here, or the app is not installed).`
      : "",
  ].filter(Boolean);
  return result(refused.length ? "busy" : "ok", parts.join(" "), after ?? current);
}

const staleRequest = () =>
  result(
    "unavailable",
    "The original app or turn is no longer available. Stop and check its state before making further changes.",
  );

async function rebuild(
  current: Snapshot,
  context: AppControlContext,
  sameTab: () => boolean,
): Promise<AppControlResult> {
  const { threadId } = context;
  const { appId, displayName } = current.state;
  if (appId === "t3") {
    // Publication already reloads the embedded guest when idle and syncs the saved Mac app.
    const build = await manageApp({ target: "t3_build", action: "update" });
    return result(
      build.status === "declined" ? "failed" : build.status,
      build.message,
      await snapshot(appId, threadId),
    );
  }
  const policy = current.state.native;
  if (policy) {
    if (policy.applyMode === "manual") return result("busy", policy.nextStep, current);
    if (!current.managed || !policy.applyMode || policy.changesPending === null)
      return result(
        "unavailable",
        "Could not verify the managed app and its reload status.",
        current,
      );
    if (current.native && current.state.running && !policy.changesPending)
      return result(
        "unavailable",
        "Already running with no pending changes detected. Left the window untouched.",
        current,
      );
    const status = await reloadNativeApp(appId).catch(() => null);
    if (!context.current() || !sameTab()) return staleRequest();
    const after = await snapshot(appId, threadId);
    if (!context.current() || !sameTab()) return staleRequest();
    if (!status)
      return result(
        "failed",
        "Reload failed or its reply was lost. Check the app. Do not retry automatically.",
        after,
      );
    if (status.reload === "blocked")
      return result(
        "busy",
        "Reload was blocked. Check the app and save your work. Do not retry automatically.",
        after,
      );
    if (status.reload === "pending" || after?.state.native?.changesPending)
      return result(
        "busy",
        "Changes are still pending. Save your work. Do not retry automatically.",
        after,
      );
    if (
      status.running !== true ||
      status.changesPending !== false ||
      !after?.managed ||
      after.state.running !== true ||
      after.state.native?.changesPending !== false ||
      after.state.native.applyMode !== policy.applyMode ||
      after.state.workspace !== current.state.workspace ||
      (status.reload !== "reloaded" && status.reload !== "opened" && status.reload !== "applied")
    )
      return result(
        "busy",
        `Could not confirm the change in ${displayName}. Keep the session open. Do not retry automatically.`,
        after,
      );
    return result(
      "ok",
      status.reload === "applied"
        ? `Applied the changes in ${displayName}.`
        : status.reload === "opened"
          ? `Opened ${displayName}.`
          : `Reloaded ${displayName}.`,
      after,
    );
  }
  let built = false;
  if (supportsProductionBuild(appId)) {
    const status = await productionBuild(appId, "status").catch(() => null);
    if (!status) return result("failed", `Could not check the build for ${displayName}.`, current);
    if (!context.current() || !sameTab()) return staleRequest();
    if (status.building)
      return result("busy", `${displayName} is already building. Check again shortly.`, current);
    if (status.rebuildable) {
      try {
        await productionBuild(appId, "rebuild");
        built = true;
      } catch (error) {
        return result(
          "failed",
          error instanceof Error ? error.message : `${displayName} could not rebuild.`,
          await snapshot(appId, threadId),
        );
      }
    }
  }
  const outcome =
    current.state.running && context.current() && sameTab()
      ? await reloadApp(appId, context.current)
      : "blocked";
  const reopened = currentAppCaptureTarget("editor:" + appId);
  const after = await snapshot(appId, threadId);
  if (
    outcome === "reopened" &&
    after?.state.running &&
    context.current() &&
    currentAppCaptureTarget("editor:" + appId) === reopened
  )
    return result(
      "ok",
      built ? `Rebuilt ${displayName} and reloaded it.` : `Reloaded ${displayName}.`,
      after,
    );
  const saved = built ? `Rebuilt ${displayName}. ` : "";
  const reason =
    outcome === "declined"
      ? "Reopen was declined."
      : outcome === "failed"
        ? "Reopen failed."
        : outcome === "blocked"
          ? "Reopen was blocked. Save your changes before reopening."
          : "Could not verify that the new version opened.";
  return result(
    outcome === "failed" ? "failed" : outcome === "declined" ? "unavailable" : "busy",
    saved + reason + " Do not retry automatically.",
    after,
  );
}

function publishBlock(
  publishBlockReason: ModPublishBlockReason,
  message: string,
  current?: Snapshot,
  workspace?: string,
) {
  const needsListing =
    publishBlockReason === "listing_missing" ||
    publishBlockReason === "listing_invalid" ||
    publishBlockReason === "screenshots_missing" ||
    publishBlockReason === "app_update" ||
    publishBlockReason === "preview_missing";
  return result(needsListing ? "needs_listing" : "unavailable", message, current, {
    publishBlockReason,
    ...(workspace ? { workspace } : {}),
  });
}

async function publish(current: Snapshot, threadId: string): Promise<AppControlResult> {
  const { appId, displayName } = current.state;
  if (current.native)
    return publishBlock(
      "profile_only",
      `${displayName} profile edits cannot be published as a mod. Keep them local or select a saved source change in a source-enabled app's History.`,
      current,
    );
  if (!sourceEditor(appId))
    return publishBlock(
      "unsupported_app",
      `${displayName} does not support publishing source mods. Choose a saved change in a source-enabled app's History.`,
      current,
    );
  let workspace = preparedSourceCheckout(appId, threadId);
  if (!workspace && current.saved) {
    const prepared = await source(
      appId === "t3"
        ? { action: "prepare" }
        : { action: "editorPrepare", id: appId, authorized: true },
    ).catch(() => null);
    if (prepared?.setupIssue === "cancelled")
      return publishBlock(
        "workspace_cancelled",
        "Setup was cancelled. Stop here. The person can reopen History and choose Publish mod when ready.",
        current,
      );
    if (prepared?.workspace && !prepared.setupIssue) {
      workspace = prepared.workspace;
      await rememberSourceDraft(
        workspace,
        `publish:${Date.now()}`,
        appId,
        undefined,
        threadId,
        true,
      );
    }
  }
  if (!workspace)
    return publishBlock(
      current.saved ? "workspace_unavailable" : "no_change",
      current.saved
        ? `Could not open ${displayName}'s saved source workspace. Open ${displayName} in dev mode, resolve any setup errors, then retry from History.`
        : `No source change of ${displayName} in this chat. Switch to dev mode, make and apply the change, then publish.`,
      current,
    );
  const draft = await source({ action: "sourceDraft", id: appId, workspace });
  const turn = latestSourceTurn(appId, workspace, threadId);
  // History pins a saved change even if the status read failed. Never ask to apply unrelated edits.
  if (!current.saved && draft.draftDigest && !turn?.selectedChange)
    return publishBlock(
      "unsaved_edits",
      "There are unsaved source edits in this workspace and no saved change yet. Call agent_native_apply_source to build and save the change first, then call app_open_publish_mod again.",
      current,
      workspace,
    );
  if (!draft.hasProposal && !draft.proposalStamp)
    return publishBlock(
      "listing_missing",
      "Read .agent-native-mod-guide.md and .git/agent-native/history/INDEX.json, then write listing.json (specific 2-3 sentence description, concrete title, distinct non-generic emoji icon, selected history entries) plus two real legible before/result screenshots (tile-1.png and tile-2.png, synthetic data only, no fake images, <= 200 KB, metadata stripped) in .agent-native-proposal/, then call app_open_publish_mod again to preview. Never submit or upload it yourself.",
      current,
      workspace,
    );
  const checked = await source({
    action: "modProposal",
    id: appId,
    workspace,
    includeDestination: true,
    ...(turn?.selectedChange ? { selectedChange: turn.selectedChange } : {}),
  }).catch((error: unknown) => ({
    problem: error instanceof Error ? error.message : "Check the listing.",
  }));
  if ("problem" in checked)
    return publishBlock(
      "listing_invalid",
      checked.problem +
        " Read .agent-native-mod-guide.md, resolve the issue for the selected saved change and retry app_open_publish_mod. Ask first if the change is missing or ambiguous. Never upload.",
      current,
      workspace,
    );
  if (checked.updatePending) {
    showModListing(workspace, turn?.messageId ?? `publish:${Date.now()}`, appId);
    return publishBlock(
      "app_update",
      `Ask the person to open ${displayName}'s listing, choose Update ${displayName} and review how to keep their changes. After updating, reopen History and choose Publish mod. Do not rewrite the listing or upload anything.`,
      current,
      workspace,
    );
  }
  if (checked.incompleteMod)
    return publishBlock(
      "screenshots_missing",
      `Keep the saved listing and existing images. With the app visible beside chat, use agent_native_screenshot to capture only ${checked.incompleteMod.missingScreenshots.map((n) => `tile-${n}.png`).join(" and ")} in .agent-native-proposal/ using sample data. Then call app_open_publish_mod again.`,
      current,
      workspace,
    );
  if (!checked.modDraft || !checked.proposalDigest)
    return publishBlock(
      "preview_missing",
      "No verified listing preview. Check listing.json and both screenshots against .agent-native-mod-guide.md, then retry app_open_publish_mod. If still missing, update Desktop and reopen History. Do not upload.",
      current,
      workspace,
    );
  showModListing(workspace, turn?.messageId ?? `publish:${Date.now()}`, appId);
  return (
    listingStatus(checked, workspace, current) ??
    result(
      "ok",
      visibleChatEditor() === appId
        ? "Opened the mod listing for review. Only the person can export a ZIP or publish it."
        : `The listing is ready. Tell the person to open ${displayName}'s chat and choose Review mod listing; only they can export a ZIP or publish it.`,
      current,
      { workspace },
    )
  );
}

function listingStatus(
  checked: Awaited<ReturnType<typeof source>>,
  workspace: string,
  current?: Snapshot,
) {
  if (checked.signInRequired) {
    const service = checked.signInRequired === "store" ? "Agent Native" : "GitHub CLI";
    return result(
      "ok",
      `The listing is ready locally. Tell the person to sign in to ${service} and refresh the listing to publish on GitHub (Export ZIP works locally). No confirmation button is available. Do not sign in, submit or publish for them.`,
      current,
      { workspace },
    );
  }
  if (checked.receiptError)
    return result(
      "ok",
      "The listing is ready locally. Publication status is unavailable. Tell the person to refresh the listing (Export ZIP still works locally). No public submission is available.",
      current,
      { workspace },
    );
  if (checked.receipt?.repo && checked.receipt.revision)
    return result(
      "ok",
      "Verified https://github.com/" +
        checked.receipt.repo +
        "/tree/" +
        checked.receipt.revision +
        (checked.receipt.path ? "/" + checked.receipt.path : ""),
      current,
    );
  if (checked.receipt?.repo)
    return result(
      "ok",
      checked.receipt.status === "approved"
        ? "Published and listed in Apps & Mods. Repository: https://github.com/" +
            checked.receipt.repo
        : "Submitted for review. Do not resubmit. Repository: https://github.com/" +
            checked.receipt.repo,
      current,
    );
  if (checked.receipt && checked.receipt.status !== "withdrawn")
    return result(
      "ok",
      "Listing status: " +
        checked.receipt.status +
        ". Do not resubmit or publish. Only the person can authorize a public release.",
      current,
    );
}

async function publishApp(threadKey: string, confirmation?: string) {
  const id = visibleChatEditor();
  const app = id && liveTab(id)?.app;
  const active = () =>
    threadSelection.current === threadKey &&
    visibleChatEditor() === id &&
    (chatApp(threadKey) ?? id) === id;
  if (!id || !app || !isLocalApp(app) || !canPublishApp(app) || !active())
    return result("unavailable", "Open this saved app’s chat. Private imports cannot be listed.");
  if (confirmation !== undefined) return confirmPublication(threadKey, id, confirmation);
  const { workspace, prompt } = await source({ action: "communityGenerate", id: app.localId });
  if (!workspace || !prompt || !active())
    return result("unavailable", "The saved app is no longer available.");
  const checked = await source({
    action: "communityPreview",
    id: app.localId,
    includeDestination: true,
  }).catch((error: unknown) => ({
    problem: error instanceof Error ? error.message : "Check the listing files.",
  }));
  if (!active()) return result("unavailable", "The active chat changed. Stop here.");
  if ("problem" in checked || !checked.listing || !checked.proposalDigest)
    return result(
      "needs_listing",
      ("problem" in checked ? checked.problem + " " : "") + prompt,
      null,
      { workspace },
    );
  reviewAppListing(id, checked.proposalDigest);
  return (
    listingStatus(checked, workspace) ??
    result(
      "ok",
      "Opened the app listing. Ask the person to inspect the files and destination. Only they can publish it. Do not upload or publish.",
      null,
      { workspace },
    )
  );
}

/** One agent entry point onto the launcher's own Store, edition, build and listing actions. */
export function appControl(
  input: Omit<AppControlRequest, "operation">,
  context: AppControlContext,
): Promise<AppControlResult> {
  return control(input, context).catch((error: unknown) =>
    result(
      "failed",
      error instanceof Error && error.message ? error.message : "The desktop could not finish.",
    ),
  );
}

async function control(
  input: Omit<AppControlRequest, "operation">,
  context: AppControlContext,
): Promise<AppControlResult> {
  // Scoped selections must be claimed by the registered tool before reaching general chat.
  if (input.action === "installMod") {
    const thread = parseScopedThreadKey(context.threadKey);
    if (thread && isInstallThread(thread))
      return result("unavailable", "This installation is no longer pending.");
  }
  if (!hasSource && input.action === "publish")
    return publishBlock(
      "desktop_required",
      "Open the app in Agent-Native Desktop and choose Publish mod in History.",
    );
  if (!hasSource) return result("unavailable", "Apps are managed only in Agent-Native Desktop.");
  if (input.action === "publishApp") return publishApp(context.threadKey, input.confirmation);
  const guarded = input.action === "removeMod" || input.action === "rebuild";
  if (guarded && (!input.app || !context.current())) return staleRequest();
  const app = input.app?.toLowerCase() === "t3" ? "t3" : (input.app ?? chatApp(context.threadKey));
  if (!app) return result("failed", "This chat belongs to no app. Pass app.");
  if (/^cli-[a-f0-9]{64}$/.test(app)) {
    const project = (await readLocalApps()).find(
      (item) => item.localId === app && item.saved && item.cliMods,
    );
    if (input.action === "publish")
      return publishBlock(
        project?.cliMods ? "cli_only" : "cli_missing",
        project?.cliMods
          ? "This an-mod installation cannot publish from Desktop. Open the source app in Desktop and select a saved change in History."
          : "This an-mod installation is gone. Open the installed source app in Desktop and choose Publish mod in History.",
      );
    if (!project?.cliMods)
      return result("unavailable", "This an-mod installation is no longer available.");
    const mods = project.cliMods.map(({ id, name }) => ({
      id,
      title: name,
      installed: true,
      enabled: true,
    }));
    if (input.action === "listMods" || input.action === "state")
      return result("ok", "Installed with an-mod. Running status is unknown.", null, { mods });
    if (input.action !== "removeMod")
      return result("unavailable", "Manage this installation with an-mod.");
    if (!input.mods?.length || input.mods.some((id) => !mods.some((mod) => mod.id === id)))
      return result("failed", "Choose installed mod ids from app_list_mods.");
    if (!context.current()) return staleRequest();
    return (await removeCliMods(app, input.mods))
      ? result("ok", "Removed the selected mods with an-mod.")
      : result("unavailable", "Removal was declined. Do not retry unless asked.");
  }
  if (input.action === "publish" && input.confirmation !== undefined)
    return confirmPublication(context.threadKey, app, input.confirmation);
  const tab = input.action === "rebuild" ? liveTab(app) : undefined;
  const target = () => currentAppCaptureTarget("editor:" + app);
  const original = tab && target();
  const sameTab = () => liveTab(app) === tab && (!tab || target() === original);
  const current = await snapshot(app, context.threadId);
  if (guarded && !context.current()) return staleRequest();
  if (!current && input.action === "publish")
    return publishBlock(
      "app_missing",
      "Open the intended app in Apps & Mods, then choose Publish mod in its History.",
    );
  if (!current) return result("unavailable", `No app "${app}" on this desktop.`);
  switch (input.action) {
    case "state":
      return result("ok", "Live state read now.", current);
    case "listMods":
      if (nativeId(app) && !current.native)
        return result("unavailable", "Could not read this app's saved mods.", current);
      return result(
        "ok",
        app === "t3"
          ? "Use agent_native_manage_app with target t3_mods to check or apply installed T3 mod updates."
          : `${current.mods.length} mods.`,
        current,
        { mods: current.mods },
      );
    case "installMod":
    case "removeMod":
      if (!input.mods?.length) return result("failed", "Name at least one mod id.", current);
      return setMods(current, input.mods, input.action === "installMod", context);
    case "rebuild":
      if (!sameTab()) return staleRequest();
      return rebuild(current, context, sameTab);
    case "publish":
      return publish(current, context.threadId);
    case "dev": {
      if (!current.native)
        return result(
          "unavailable",
          "Source setup for this app runs through its side chat.",
          current,
        );
      if (!current.native.installed)
        return result(
          "unavailable",
          `${current.state.displayName} is not installed. Get it first.`,
          current,
        );
      if (!current.native.editableWorkspace)
        return result("unavailable", "This app has no editable profile.", current);
      const prepared = await nativeExternalPrepareEdit(current.native.id);
      const after = await snapshot(app, context.threadId);
      if (
        !after?.native?.canRollbackEdit ||
        !prepared.status.profileEditId ||
        after.native.profileEditId !== prepared.status.profileEditId ||
        after.native.editableWorkspace !== prepared.workspace
      )
        return result(
          "unavailable",
          "Could not verify the profile backup. Stop before editing.",
          after,
        );
      return result(
        "ok",
        `Edit only this profile. Skip source builds. After edits, check app_get_state. ${after.state.native?.applyMode === "manual" ? after.state.native.nextStep : rollbackHint} ${prepared.prompt}`.slice(
          0,
          2000,
        ),
        after,
        { workspace: prepared.workspace },
      );
    }
  }
}
