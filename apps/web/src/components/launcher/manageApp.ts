import { T3_APP_NAME } from "@agent-native/shell/appNames";
import {
  isPersonalAppRequest,
  type AppManageRequest,
  type AppManageResult,
} from "@t3tools/contracts/agentNativeApps";
import { type ScopedThreadRef } from "@t3tools/contracts/environment";
import { msg } from "gt-react";
import { m } from "~/i18n/messages";
import { readThreadShells } from "~/state/entities";
import {
  getDesktopUpdateReleaseHistoryUrl,
  hasDesktopUpdateOffer,
  resolveDesktopUpdateButtonAction,
} from "../desktopUpdate.logic";
import {
  confirmInstallWhileWorking,
  downloadLocalUpdate,
  installLocalUpdate,
} from "../sidebar/SidebarUpdatePill";
import { hasT3, hasT3Shortcut, productionBuild, source, type SourceStatus } from "./sourceClient";
import { applyMac } from "./macUpdate";
import { runT3Update } from "./t3Update";

type Request = Omit<typeof AppManageRequest.Type, "operation"> & {
  thread?: ScopedThreadRef | undefined;
  onScreen?: () => boolean;
};
type Result = typeof AppManageResult.Type;

// Tool results are read by the agent, not shown in the UI; the dialogs reuse the buttons' own text.
const say = {
  replayed: "Rebuilt T3 from verified upstream source with the saved changes.",
  modsUnavailable: "Could not read installed T3 mods.",
  modsCurrent: "No compatible updates found for the installed T3 mods. Nothing was rebuilt.",
  useUpdate: "Use update for saved T3 changes.",
  unverified: "Could not verify the latest stable T3 source.",
  noChanges: "No saved T3 changes to rebuild.",
  needsUpdate: "Update T3 with its saved changes before rebuilding.",
  unsupported: "This desktop cannot do that here.",
  noMacApp: "T3 (Custom) is not installed as a Mac app. Use action install.",
  macReady:
    "T3 (Custom) is installed and on your latest saved edition. Use action open to launch this installed Mac app.",
  macStale: "T3 (Custom) is installed but older than your saved edition. Use action update.",
  macInstalled: "T3 (Custom) is in Applications. Sign in separately on first launch.",
  queued: "Queued: it applies when running work is idle (reopenBlocked). Do not retry.",
  macOpened: "The Mac app is updated and open.",
  macStillStale: "T3 (Custom) is still older than your saved edition. Use action update to retry.",
  t3Busy: "T3 is busy or previewing changes. Try again when it is idle.",
  t3Declined: "The person did not approve the update. Do not retry unless asked.",
  t3Failed:
    "Could not update T3. Check the draft or resolve conflicting edits, then ask the person.",
  t3Done: "T3 is updated with your mods.",
  t3DoneReopen:
    "T3 is updated with your mods but still running the old edition while work is active. Use action update to reopen it.",
  t3Current: "T3 is up to date with the edition Agent-Native includes.",
  t3Reopen: "A rebuilt T3 is ready. Use action update to reopen it.",
  t3Reopened: "T3 reopened on the updated edition.",
  desktopCheckFailed: "Update check failed.",
  desktopBusy: "An update is already in progress.",
  desktopCurrent: "Agent-Native Desktop is up to date.",
  desktopDeclined:
    "The update is downloaded (updateReady) but not installed: it would stop running turns and the person declined. It installs when Desktop next quits.",
  desktopOff: "Automatic updates are not available in this build.",
  desktopRestarting: "Desktop is restarting to install the update.",
  desktopNotInstalled: "Could not install the update.",
};

const failure = (cause: unknown, fallback: string): Result => ({
  status: "failed",
  message: cause instanceof Error && cause.message ? cause.message : fallback,
});

async function macApp({ action }: Request): Promise<Result> {
  if (!hasT3Shortcut) return { status: "unavailable", message: say.unsupported };
  if (action === "update") return applyMac();
  const current = await source({ action: "standaloneStatus" });
  const installed = current.enabled === true;
  const updateAvailable = installed && current.updatePending === true;
  const snapshot = {
    installed,
    updateAvailable,
    ...(current.reopenBlocked ? { reopenBlocked: true } : {}),
  };
  if (action === "status" || action === "check")
    return {
      status: "ok",
      ...snapshot,
      message: !installed ? say.noMacApp : updateAvailable ? say.macStale : say.macReady,
    };
  if (action === "install" && installed)
    return {
      status: "ok",
      ...snapshot,
      message: updateAvailable ? say.macStale : say.macReady,
    };
  if (action === "open" && !installed) return { status: "ok", ...snapshot, message: say.noMacApp };
  // The menu's own calls: install, or open (which also syncs the latest edition).
  const result = await source({
    action: action === "install" ? "standaloneInstall" : "standaloneOpen",
  });
  if (result.reopenBlocked)
    return {
      status: "busy",
      installed: true,
      updateAvailable,
      reopenBlocked: true,
      message: say.queued,
    };
  // Report what the app is now, not what it was before the call.
  const after = await source({ action: "standaloneStatus" });
  if (!after.enabled) return { status: "failed", installed: false, message: say.noMacApp };
  if (after.reopenBlocked)
    return { status: "busy", installed: true, reopenBlocked: true, message: say.queued };
  const stale = after.updatePending === true;
  return {
    status: "ok",
    installed: true,
    updateAvailable: stale,
    message: stale ? say.macStillStale : action === "install" ? say.macInstalled : say.macOpened,
  };
}

const t3Snapshot = (status: Partial<SourceStatus>, fallbackVersion?: string) => {
  const version = status.activeVersion ?? fallbackVersion;
  return {
    ...(version ? { version } : {}),
    updateAvailable: status.updatePending === true,
    updateReady: status.reopenRequired === true,
  };
};

async function t3Edition({ action, thread }: Request): Promise<Result> {
  if (!hasT3) return { status: "unavailable", message: say.unsupported };
  const { available } = await source(
    action === "check" ? { action: "updates", frequency: "now" } : { action: "updates" },
  );
  const status = await source({ action: "status" });
  const snapshot = t3Snapshot(status);
  const upstream = available
    ? ` T3 ${available} is released upstream; it can be applied once Agent-Native includes it.`
    : "";
  if (action !== "update" && action !== "install")
    return {
      status: "ok",
      ...snapshot,
      message:
        (status.updatePending
          ? "A saved edition update is ready. Use action update."
          : status.reopenRequired
            ? say.t3Reopen
            : say.t3Current) + upstream,
    };
  if (status.updating || status.building || status.previewing || status.preview)
    return { status: "busy", ...snapshot, message: say.t3Busy };
  if (status.updatePending) return replayT3(snapshot, false, thread);
  if (status.reopenRequired) {
    const result = await source({ action: "reopenT3" });
    if (result.reopenBlocked)
      return { status: "busy", ...snapshot, reopenBlocked: true, message: say.queued };
    if (!result.reopened) return { status: "failed", ...snapshot, message: say.t3Reopen };
    return { status: "ok", ...snapshot, updateReady: false, message: say.t3Reopened };
  }
  return { status: "ok", ...snapshot, message: say.t3Current + upstream };
}

async function replayT3(
  snapshot: ReturnType<typeof t3Snapshot>,
  requireBuild = false,
  thread?: ScopedThreadRef,
): Promise<Result> {
  const outcome = await runT3Update(
    m(msg`Update ${{ appName: T3_APP_NAME }} and replay your mods? This restarts the open app.`),
    thread,
  );
  if (outcome.declined) return { status: "declined", ...snapshot, message: say.t3Declined };
  // The upgrade's own status is the truth: the pre-upgrade snapshot is stale by now.
  const fresh = outcome.status ? t3Snapshot(outcome.status, snapshot.version) : snapshot;
  if (
    outcome.failed ||
    !outcome.status ||
    (requireBuild && (!outcome.status.applied || !outcome.status.saved)) ||
    outcome.status.updatePending ||
    outcome.status.updateError
  )
    return {
      status: "failed",
      ...fresh,
      message: outcome.status?.updateError ?? say.t3Failed,
    };
  return {
    status: "ok",
    ...fresh,
    message: fresh.updateReady ? say.t3DoneReopen : requireBuild ? say.replayed : say.t3Done,
  };
}

async function t3Mods(action: Request["action"]): Promise<Result> {
  const { reviewedStatus } = await source({ action: "reviewedList" });
  if (!reviewedStatus || reviewedStatus.error)
    return { status: "failed", message: say.modsUnavailable };
  const installed = reviewedStatus.items.filter((row) => row.appId === "t3" && row.installed);
  const pending = installed.filter((row) => row.updateAvailable);
  if (reviewedStatus.items.some((row) => row.appId === "t3" && row.attempt?.phase === "pending"))
    return { status: "busy", message: say.t3Busy };
  if (!pending.length || action !== "update")
    return {
      status: "ok",
      updateAvailable: pending.length > 0,
      message: pending.length
        ? "Available T3 mod updates: " + pending.map((row) => row.name).join(", ")
        : say.modsCurrent,
    };
  const updated: string[] = [];
  for (const row of pending) {
    const { reviewedStatus: after } = await source({
      action: "reviewedUpdate",
      ids: [row.id],
      waitForCommit: true,
    });
    const result = after?.items.find(
      (item) =>
        item.appId === "t3" &&
        item.attempt?.operation === "update" &&
        item.attempt.requestedId === row.id,
    );
    if (
      !result?.installed ||
      result.updateAvailable ||
      (result.attempt?.phase !== "committed" && result.attempt?.phase !== "activated")
    )
      return {
        status: "failed",
        message: [
          updated.length ? "Updated " + updated.join(", ") + "." : "",
          "Could not update " + row.name + ".",
          result?.failure?.kind === "conflict"
            ? "The changes conflict with the saved edition."
            : "No completed replacement was verified.",
        ]
          .filter(Boolean)
          .join(" "),
      };
    updated.push(row.name);
  }
  return {
    status: "ok",
    updateAvailable: false,
    message:
      "Updated T3 mods: " +
      updated.join(", ") +
      ". If a separate saved rebuild was requested, run t3_build now.",
  };
}

async function savedBuild(message: string): Promise<Result> {
  if (!hasT3Shortcut) return { status: "ok", message };
  const mac = await source({ action: "standaloneStatus" });
  if (mac.reopenBlocked)
    return {
      status: "busy",
      installed: true,
      reopenBlocked: true,
      message: message + " " + say.queued,
    };
  if (!mac.enabled)
    return { status: "ok", installed: false, message: message + " " + say.noMacApp };
  if (mac.updatePending !== false)
    return {
      status: "failed",
      installed: true,
      updateAvailable: true,
      message: message + " " + say.macStillStale,
    };
  return {
    status: "ok",
    installed: true,
    updateAvailable: false,
    message: message + " " + say.macReady,
  };
}

async function customT3(request: Request): Promise<Result> {
  if (!hasT3) return { status: "unavailable", message: say.unsupported };
  const { action, target } = request;
  if (action === "install") return { status: "unavailable", message: say.useUpdate };
  const upstream = target === "t3_upstream";
  const verified =
    upstream && action !== "status" ? await source({ action: "verifyT3Stable" }) : undefined;
  if (verified && !verified.version) return { status: "failed", message: say.unverified };
  const status = await source({ action: "status" });
  if (status.building || status.updating || status.preview || status.previewing)
    return { status: "busy", message: say.t3Busy };
  if (target === "t3_mods") {
    if (status.updatePending) return { status: "unavailable", message: say.needsUpdate };
    return t3Mods(action);
  }
  if (!status.saved) return { status: "unavailable", message: say.noChanges };
  if (action !== "update")
    return {
      status: "ok",
      ...t3Snapshot(status, verified?.version),
      message:
        (verified ? "Verified the source for stable T3 " + verified.version + ". " : "") +
        (status.updatePending
          ? "The saved edition needs an update."
          : "A saved T3 edition is available.") +
        " Nothing was rebuilt.",
    };
  if (status.updatePending) {
    if (!upstream)
      return {
        status: "unavailable",
        message: say.needsUpdate,
      };
    const result = await replayT3(t3Snapshot(status, verified?.version), true, request.thread);
    if (result.status !== "ok" || result.updateReady || result.updateAvailable) return result;
    return savedBuild(result.message);
  }
  const build = await productionBuild("t3", "status");
  if (build.building) return { status: "busy", message: say.t3Busy };
  if (!build.rebuildable) return { status: "unavailable", message: say.noChanges };
  await productionBuild("t3", "rebuild");
  return savedBuild(
    verified
      ? "Rebuilt saved changes on verified source including stable T3 " + verified.version + "."
      : "Rebuilt the saved T3 edition.",
  );
}

async function desktop({ action }: Request): Promise<Result> {
  const bridge = window.desktopBridge;
  if (!bridge?.getUpdateState) return { status: "unavailable", message: say.unsupported };
  const describe = (state: Awaited<ReturnType<typeof bridge.getUpdateState>>) => {
    const version = state.downloadedVersion ?? state.availableVersion;
    return {
      version: state.currentVersion,
      updateAvailable: version !== null,
      updateReady: resolveDesktopUpdateButtonAction(state) === "install",
    };
  };
  const reasons: string[] = [];
  const report = (title: string, description: string) =>
    void reasons.push(`${title}: ${description}`);
  const read = async (checkedState?: Awaited<ReturnType<typeof bridge.getUpdateState>>) => {
    const state = checkedState ?? (await bridge.getUpdateState());
    const snapshot = describe(state);
    const message =
      state.status === "manual" && state.availableVersion
        ? `Desktop ${state.availableVersion} is available, but this copy can't install updates itself. Download it from ${getDesktopUpdateReleaseHistoryUrl()}.`
        : !state.enabled
          ? (state.message ?? say.desktopOff)
          : snapshot.updateReady
            ? `Desktop ${state.downloadedVersion} is downloaded and ready (updateReady). Use action update to restart into it.`
            : snapshot.updateAvailable
              ? `Desktop ${state.availableVersion} is available. Use action update to download and install it.`
              : say.desktopCurrent;
    return { state, snapshot, message };
  };
  const check = action === "check" ? await bridge.checkForUpdate() : undefined;
  let current = await read(check?.state);
  if (current.state.status === "error" && (action === "check" || action === "status")) {
    return {
      status: "failed",
      ...current.snapshot,
      message: current.state.message || say.desktopCheckFailed,
    };
  }
  if (
    (check && !check.checked && !hasDesktopUpdateOffer(check.state)) ||
    (action === "status" && current.state.status === "checking")
  ) {
    return {
      status: current.state.enabled ? "busy" : "unavailable",
      ...current.snapshot,
      message: current.state.message ?? (current.state.enabled ? say.desktopBusy : say.desktopOff),
    };
  }
  if (action === "status" || action === "check" || !current.state.enabled)
    return {
      // A manual install can be read (version and downloads page are known); only installing is refused.
      status:
        current.state.enabled ||
        (current.state.status === "manual" && (action === "status" || action === "check"))
          ? "ok"
          : "unavailable",
      ...current.snapshot,
      message: current.message,
    };
  let step = resolveDesktopUpdateButtonAction(current.state);
  if (step === "download") {
    await downloadLocalUpdate(bridge, { notifyDownloaded: false, reportError: report });
    current = await read();
    step = resolveDesktopUpdateButtonAction(current.state);
  }
  if (step !== "install")
    return {
      status: reasons.length ? "failed" : "ok",
      ...current.snapshot,
      message: reasons.join(" ") || current.message,
    };
  const approved = await confirmInstallWhileWorking(
    readThreadShells(),
    m(msg("A turn is still running. Stop it and start the update now?")),
  );
  if (!approved) return { status: "declined", ...current.snapshot, message: say.desktopDeclined };
  // A successful install quits Desktop, so only a refusal returns here.
  const installed = await installLocalUpdate(
    bridge,
    current.state.downloadedVersion ?? undefined,
    report,
  );
  return {
    status: installed ? "ok" : "failed",
    ...current.snapshot,
    message: installed ? say.desktopRestarting : reasons.join(" ") || say.desktopNotInstalled,
  };
}

/** The Mac app, T3 edition and Desktop update buttons, run for the agent with their own dialogs. */
export async function manageApp(request: Request): Promise<Result> {
  try {
    if (request.target === "personal") {
      const { onScreen } = request;
      if (!isPersonalAppRequest(request))
        return { status: "unavailable", message: say.unsupported };
      const { managePersonalApp } = await import("./personalLibrary");
      if (!onScreen?.()) return { status: "unavailable", message: say.unsupported };
      return await managePersonalApp(request.app, request.action);
    }
    if (
      request.target === "installed" ||
      request.action === "uninstall" ||
      request.action === "restore" ||
      (request.action === "open" && request.target !== "mac_app")
    )
      return { status: "unavailable", message: say.unsupported };
    if (
      request.target === "t3_build" ||
      request.target === "t3_upstream" ||
      request.target === "t3_mods"
    )
      return await customT3(request);
    return await (request.target === "mac_app"
      ? macApp(request)
      : request.target === "t3"
        ? t3Edition(request)
        : desktop(request));
  } catch (cause) {
    return failure(cause, "The update action did not finish.");
  }
}
