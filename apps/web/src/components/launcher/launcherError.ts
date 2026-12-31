import { msg, type useGT } from "gt-react";
import { m } from "~/i18n/messages";

// Only pass this known, localized Desktop message through the build error boundary.
export function mailCraftQuitMessage() {
  return m(msg("Quit MailCraft first so it can save your work."));
}

export function mailCraftBlocked(id: string, error: unknown) {
  return id === "mailcraft" && formatLauncherError(error, "") === mailCraftQuitMessage();
}

function handyRefusal(id: string, detail: string | undefined) {
  if (id !== "handy") return;
  if (
    detail ===
    "Quit Handy and move native-apps/handy/profile to a safe place to keep your earlier files. Then try again."
  )
    return "handyEarlier" as const;
  if (
    detail ===
    "A newer Handy used this library. Update Agent-Native or install the latest Handy from its publisher."
  )
    return "handyNewer" as const;
  if (detail === "Handy has changed. Keep your current version and update Agent-Native.")
    return "handyChanged" as const;
  if (
    detail ===
    "Agent-Native found a separate Handy library. Use the copy that created it to keep your history and settings."
  )
    return "handyLibrary" as const;
  if (detail === "Quit Handy first, then try again in Agent-Native.")
    return "handyRunning" as const;
  if (
    detail ===
    "Handy is already installed outside Agent-Native. Use that copy to keep your login settings unchanged."
  )
    return "handyPersonal" as const;
}

function handyMessage(reason: NonNullable<ReturnType<typeof handyRefusal>>) {
  if (reason === "handyEarlier")
    return m(
      msg(
        "Quit Handy and move native-apps/handy/profile to a safe place to keep your earlier files. Then try again.",
      ),
    );
  if (reason === "handyNewer")
    return m(
      msg(
        "A newer Handy used this library. Update Agent-Native or install the latest Handy from its publisher.",
      ),
    );
  if (reason === "handyChanged")
    return m(msg("Handy has changed. Keep your current version and update Agent-Native."));
  if (reason === "handyLibrary")
    return m(
      msg(
        "Agent-Native found a separate Handy library. Use the copy that created it to keep your history and settings.",
      ),
    );
  return reason === "handyRunning"
    ? m(msg("Quit Handy first, then try again in Agent-Native."))
    : m(
        msg(
          "Handy is already installed outside Agent-Native. Use that copy to keep your login settings unchanged.",
        ),
      );
}

export function nativeRemovalBlocked(app: { id: string; name: string }, error: unknown) {
  if (mailCraftBlocked(app.id, error)) return true;
  const detail = formatLauncherError(error, "");
  return (
    detail === `Quit ${app.name} before removing it.` ||
    detail === `Close ${app.name} before removing it.` ||
    detail === `Quit the other copy of ${app.name} before removing this one.` ||
    detail === `Quit the running isolated ${app.name} instance before removing it.` ||
    detail === `Quit ${app.name} first, then try again in Agent-Native.` ||
    (app.id === "openwhispr" &&
      (detail ===
        "Quit OpenWhispr first, then uninstall it from Agent-Native. Keep “Launch at login” off in OpenWhispr. Starting at login opens it without the notes you keep in Agent-Native." ||
        detail ===
          "Quit OpenWhispr first, then uninstall it from Agent-Native. Keep “Launch at login” off in OpenWhispr."))
  );
}

export function uninstallQuitMessage(app: { id: string; name: string }) {
  if (app.id === "mailcraft") return mailCraftQuitMessage();
  return app.id === "openwhispr"
    ? m(
        msg(
          "Quit OpenWhispr first, then uninstall it from Agent-Native. Keep “Launch at login” off in OpenWhispr.",
        ),
      )
    : m(msg`Quit ${{ name: app.name }}, then uninstall it.`);
}

// Only these exact host refusals are safe to show in place of a generic install failure.
export function nativeInstallRefusal(id: string, detail: string | undefined) {
  if (
    id === "compositor" &&
    detail === "Update Agent-Native. Your projects need a newer version of Compositor."
  )
    return "compositorNewer" as const;
  if (
    id === "compositor" &&
    detail === "Compositor changed. Reopen the Store to check the installed version."
  )
    return "compositorChanged" as const;
  if (
    id === "compositor" &&
    detail === "Compositor needs 40 MB of free disk space. Free up space and try again."
  )
    return "compositorSpace" as const;
  if (
    id === "yogurt" &&
    detail === "Yogurt needs 18 GB free before setup. Free up space and try again."
  )
    return "yogurtSpace" as const;
  if (id === "handy") return handyRefusal(id, detail);
  if (id === "immich" && detail === "Immich needs a computer with at least 6 GB of memory.")
    return "immichMemory" as const;
  if (
    id === "immich" &&
    detail === "Immich could not finish downloading. Check your internet connection and try again."
  )
    return "immichDownload" as const;
  if (id !== "openwhispr") return;
  if (detail === "Could not check for other copies of OpenWhispr.")
    return "openWhisprLookup" as const;
  if (
    detail ===
    "OpenWhispr’s library changed. Restore the original library and its installation records before opening it again."
  )
    return "openWhisprConflict" as const;
  if (
    detail ===
    "Quit OpenWhispr first, then open it from Agent-Native. Keep “Launch at login” off in OpenWhispr. Starting at login opens it without the notes you keep in Agent-Native."
  )
    return "openWhisprRunning" as const;
  if (
    detail ===
    "Quit OpenWhispr first, then open it from Agent-Native. Keep “Launch at login” off in OpenWhispr."
  )
    return "openWhisprRunningShared" as const;
  if (
    detail ===
    "OpenWhispr or its data is already on this Mac. Use your existing copy to keep your notes together."
  )
    return "openWhisprSeparate" as const;
  if (detail === "This profile needs a newer version of OpenWhispr. Both tools are off.")
    return "openWhisprNewer" as const;
}

export function nativeInstallRefusalMessage(
  reason: NonNullable<ReturnType<typeof nativeInstallRefusal>>,
) {
  if (reason === "yogurtSpace")
    return m(msg("Yogurt needs 18 GB free before setup. Free up space and try again."));
  if (reason === "compositorSpace")
    return m(msg("Compositor needs 40 MB of free disk space. Free up space and try again."));
  if (reason === "compositorChanged")
    return m(msg("Compositor changed. Reopen the Store to check the installed version."));
  if (reason === "compositorNewer")
    return m(msg("Update Agent-Native. Your projects need a newer version of Compositor."));
  if (
    reason === "handyRunning" ||
    reason === "handyPersonal" ||
    reason === "handyEarlier" ||
    reason === "handyNewer" ||
    reason === "handyChanged" ||
    reason === "handyLibrary"
  )
    return handyMessage(reason);
  if (reason === "immichMemory")
    return m(msg("Immich needs a computer with at least 6 GB of memory."));
  if (reason === "immichDownload")
    return m(
      msg("Immich could not finish downloading. Check your internet connection and try again."),
    );
  if (reason === "openWhisprRunningShared")
    return m(
      msg(
        "Quit OpenWhispr first, then open it from Agent-Native. Keep “Launch at login” off in OpenWhispr.",
      ),
    );
  if (reason === "openWhisprConflict")
    return m(
      msg(
        "OpenWhispr’s library changed. Restore the original library and its installation records before opening it again.",
      ),
    );
  if (reason === "openWhisprLookup")
    return m(msg("Could not check for other copies of OpenWhispr."));
  if (reason === "openWhisprSeparate")
    return m(
      msg(
        "OpenWhispr or its data is already on this Mac. Use your existing copy to keep your notes together.",
      ),
    );
  return reason === "openWhisprRunning"
    ? m(
        msg(
          "Quit OpenWhispr first, then open it from Agent-Native. Keep “Launch at login” off in OpenWhispr. Starting at login opens it without the notes you keep in Agent-Native.",
        ),
      )
    : m(msg("This profile needs a newer version of OpenWhispr. Both tools are off."));
}

const launcherErrorPrefix =
  /^(?:Error invoking remote method 'desktop:launcher-[^']+':\s*|(?:LauncherPackageError|Error):\s*)+/;

export function formatLauncherError(error: unknown, fallback: string): string {
  if (!(error instanceof Error)) return fallback;
  const cleaned = error.message.trim().replace(launcherErrorPrefix, "").trim();
  if (cleaned === "This mod was blocked and can’t be installed.")
    return m(msg("This mod was blocked and can’t be installed."));
  if (cleaned === "A mod was blocked. Remove it in Apps & Mods before opening this app.")
    return m(msg("A mod was blocked. Remove it in Apps & Mods before opening this app."));
  return cleaned || fallback;
}

// Only the managed checkout validator names the rejected file. Don't surface
// arbitrary compiler output or a native error in the chat.
export function unsupportedSourceChange(detail: string, gt: ReturnType<typeof useGT>) {
  const file = /^Only regular source files in .+ can be edited \((.+) is not allowed\)\.$/.exec(
    detail,
  )?.[1];
  return file
    ? gt`Preview can’t include ${{ file }}. Ask the agent to undo only its changes to this file, then review again.`
    : undefined;
}

const detailMarker = "\n\nDetails:\n";
// Only the T3 host's own failures carry a sanitized detail block; any other native error stays summary-only.
const t3LaunchSummary =
  /^(?:A T3 session from earlier|T3 stopped before|T3 took too long|Another T3 server)/;

export function isT3StartFailure(summary: string): boolean {
  return t3LaunchSummary.test(summary);
}

/** Splits a launcher error into its short summary and the host's already-scrubbed detail, if any. */
export function splitLauncherError(message: string): { summary: string; detail: string } {
  const at = message.indexOf(detailMarker);
  if (at < 0) return { summary: message, detail: "" };
  const summary = message.slice(0, at).trim();
  return isT3StartFailure(summary)
    ? { summary, detail: message.slice(at + detailMarker.length).trim() }
    : { summary: message, detail: "" };
}
