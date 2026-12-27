import { msg, type useGT } from "gt-react";
import { m } from "~/i18n/messages";

// Only pass this known, localized Desktop message through the build error boundary.
export function mailCraftQuitMessage() {
  return m(msg("Quit MailCraft first so it can save your work."));
}

export function mailCraftBlocked(id: string, error: unknown) {
  return id === "mailcraft" && formatLauncherError(error, "") === mailCraftQuitMessage();
}

export function openWhisprRemovalBlocked(id: string, error: unknown) {
  if (id !== "openwhispr") return false;
  const detail = formatLauncherError(error, "");
  return (
    detail === "Quit the running isolated OpenWhispr instance before removing it." ||
    detail ===
      "Quit OpenWhispr first, then uninstall it from Agent-Native. Keep “Launch at login” off in OpenWhispr. Starting at login opens it without the notes you keep in Agent-Native." ||
    detail ===
      "Quit OpenWhispr first, then uninstall it from Agent-Native. Keep “Launch at login” off in OpenWhispr."
  );
}

export function uninstallQuitMessage(id: string) {
  return id === "openwhispr"
    ? m(
        msg(
          "Quit OpenWhispr first, then uninstall it from Agent-Native. Keep “Launch at login” off in OpenWhispr.",
        ),
      )
    : mailCraftQuitMessage();
}

// Only these exact host refusals are safe to show in place of a generic install failure.
export function openWhisprRefusal(id: string, detail: string | undefined) {
  if (id !== "openwhispr") return;
  if (detail === "Could not check for other copies of OpenWhispr.")
    return "openWhisprLookup" as const;
  if (
    detail ===
    "Two OpenWhispr libraries contain data. Back up both, then move the older Desktop profile’s data folder out of the profile to use your Mac’s library."
  )
    return "openWhisprRollback" as const;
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

export function openWhisprRefusalMessage(
  reason: NonNullable<ReturnType<typeof openWhisprRefusal>>,
) {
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
  if (reason === "openWhisprRollback")
    return m(
      msg(
        "Two OpenWhispr libraries contain data. Back up both, then move the older Desktop profile’s data folder out of the profile to use your Mac’s library.",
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
