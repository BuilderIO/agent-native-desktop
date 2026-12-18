import { T3_APP_NAME } from "@agent-native/shell/appNames";
import type { AppManageRequest, AppManageResult } from "@t3tools/contracts";
import { msg } from "gt-react";
import { m } from "~/i18n/messages";
import { readThreadShells } from "~/state/entities";
import { resolveDesktopUpdateButtonAction } from "../desktopUpdate.logic";
import {
  confirmInstallWhileWorking,
  downloadLocalUpdate,
  installLocalUpdate,
} from "../sidebar/SidebarUpdatePill";
import { hasT3, hasT3Shortcut, source, type SourceStatus } from "./sourceClient";
import { runT3Update } from "./t3Update";

type Request = Pick<typeof AppManageRequest.Type, "target" | "action">;
type Result = typeof AppManageResult.Type;

// Tool results are read by the agent, not shown in the UI; the dialogs reuse the buttons' own text.
const say = {
  unsupported: "This desktop cannot do that here.",
  noMacApp: "T3 (Custom) is not installed as a Mac app. Use action install.",
  macReady: "T3 (Custom) is installed and on your latest saved edition.",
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
  if (action === "update" && !installed)
    return { status: "ok", ...snapshot, message: say.noMacApp };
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

async function t3Edition({ action }: Request): Promise<Result> {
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
  if (status.updatePending) {
    const outcome = await runT3Update(
      m(
        msg("Update {appName} and replay your mods? This restarts the open app.", {
          appName: T3_APP_NAME,
        }),
      ),
    );
    if (outcome.declined) return { status: "declined", ...snapshot, message: say.t3Declined };
    // The upgrade's own status is the truth: the pre-upgrade snapshot is stale by now.
    const fresh = outcome.status ? t3Snapshot(outcome.status, snapshot.version) : snapshot;
    if (
      outcome.failed ||
      !outcome.status ||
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
      message: fresh.updateReady ? say.t3DoneReopen : say.t3Done,
    };
  }
  if (status.reopenRequired) {
    const result = await source({ action: "reopenT3" });
    if (result.reopenBlocked)
      return { status: "busy", ...snapshot, reopenBlocked: true, message: say.queued };
    return { status: "ok", ...snapshot, updateReady: false, message: say.t3Reopened };
  }
  return { status: "ok", ...snapshot, message: say.t3Current + upstream };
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
  const read = async () => {
    const state = await bridge.getUpdateState();
    const snapshot = describe(state);
    const message = !state.enabled
      ? (state.message ?? say.desktopOff)
      : snapshot.updateReady
        ? `Desktop ${state.downloadedVersion} is downloaded and ready (updateReady). Use action update to restart into it.`
        : snapshot.updateAvailable
          ? `Desktop ${state.availableVersion} is available. Use action update to download and install it.`
          : say.desktopCurrent;
    return { state, snapshot, message };
  };
  if (action === "check") {
    const result = await bridge.checkForUpdate();
    if (!result.checked)
      return { status: "unavailable", message: result.state.message ?? say.desktopOff };
  }
  let current = await read();
  if (action === "status" || action === "check" || !current.state.enabled)
    return {
      status: current.state.enabled ? "ok" : "unavailable",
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
    report,
    current.state.downloadedVersion ?? undefined,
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
    return await (request.target === "mac_app"
      ? macApp(request)
      : request.target === "t3"
        ? t3Edition(request)
        : desktop(request));
  } catch (cause) {
    return failure(cause, "The update action did not finish.");
  }
}
