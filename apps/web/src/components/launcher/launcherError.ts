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

export function openWhisprRemovalBlocked(id: string, error: unknown) {
  if (id !== "openwhispr") return false;
  const detail = formatLauncherError(error, "");
  return (
    detail === "Quit the running isolated OpenWhispr instance before removing it." ||
    detail ===
      "Quit OpenWhispr first, then uninstall it from Agent-Native. Keep “Launch at login” off in OpenWhispr. Starting at login opens it without the notes you keep in Agent-Native."
  );
}

export function uninstallQuitMessage(id: string) {
  if (id === "handy") return handyMessage("handyRunning");
  return id === "openwhispr"
    ? m(
        msg(
          "Quit OpenWhispr first, then uninstall it from Agent-Native. Keep “Launch at login” off in OpenWhispr. Starting at login opens it without the notes you keep in Agent-Native.",
        ),
      )
    : mailCraftQuitMessage();
}

// Only these exact host refusals are safe to show in place of a generic install failure.
export function nativeInstallRefusal(id: string, detail: string | undefined) {
  if (id === "handy") return handyRefusal(id, detail);
  if (id !== "openwhispr") return;
  if (
    detail ===
    "Quit OpenWhispr first, then open it from Agent-Native. Keep “Launch at login” off in OpenWhispr. Starting at login opens it without the notes you keep in Agent-Native."
  )
    return "openWhisprRunning" as const;
  if (detail === "This profile needs a newer version of OpenWhispr. Both tools are off.")
    return "openWhisprNewer" as const;
}

export function nativeInstallRefusalMessage(
  reason: NonNullable<ReturnType<typeof nativeInstallRefusal>>,
) {
  if (
    reason === "handyRunning" ||
    reason === "handyPersonal" ||
    reason === "handyChanged" ||
    reason === "handyLibrary"
  )
    return handyMessage(reason);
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
