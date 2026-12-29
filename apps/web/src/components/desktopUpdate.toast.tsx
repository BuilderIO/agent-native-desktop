import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import type { DesktopBridge, DesktopUpdateState } from "@t3tools/contracts/ipc";
import { type M, getMessages, msg, T } from "gt-react";
import { ArrowRightIcon } from "lucide-react";
import { createRef, type ReactNode } from "react";
import { createRoot } from "react-dom/client";

import { requestConfirmDialog } from "../confirmDialog";

import {
  getDesktopUpdateButtonTooltip,
  getDesktopUpdateDisabledReason,
  getDesktopUpdateReleaseUrl,
  hasDesktopUpdateOffer,
} from "./desktopUpdate.logic";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "./ui/alert-dialog";
import { RefreshIcon } from "./ui/refresh-icon";
import { Button } from "./ui/button";
import { m, type MessageResolver } from "../i18n/messages";
import { stackedThreadToast, toastManager } from "./ui/toast";

export async function checkLocalUpdate(
  bridge: Pick<DesktopBridge, "checkForUpdate">,
  denial?: string,
): Promise<void> {
  const m = await getMessages();
  let description: string | undefined;
  let retry = !denial;
  try {
    const { checked, state } = await bridge.checkForUpdate();
    // checked means the updater ran, including when the feed request failed.
    if ((checked && state.status !== "error") || hasDesktopUpdateOffer(state)) return;
    const disabled = getDesktopUpdateDisabledReason(state, denial, m);
    if (!disabled && (state.status === "checking" || state.status === "downloading")) {
      toastManager.add({
        type: "info",
        title:
          state.status === "checking"
            ? m(msg("Checking for updates…"))
            : getDesktopUpdateButtonTooltip(state, m),
      });
      return;
    }
    description =
      disabled ??
      (state.status === "error"
        ? getDesktopUpdateButtonTooltip(state, m)
        : (state.message ?? undefined));
    retry =
      !disabled &&
      !state.trackMismatch &&
      !state.channelBlockedByPolicy &&
      (!checked || state.canRetry);
  } catch (error) {
    description = denial ?? thrownErrorMessage(error, m) ?? undefined;
  }
  const id = toastManager.add(
    stackedThreadToast({
      type: "error",
      title: m(msg("Could not check for updates")),
      description: description || m(msg("Update check failed.")),
      ...(retry
        ? {
            actionProps: {
              children: m(msg("Retry")),
              onClick: () => {
                toastManager.close(id);
                void checkLocalUpdate(bridge, denial);
              },
            },
          }
        : {}),
    }),
  );
}

type DesktopUpdateShell = Pick<DesktopBridge, "openExternal">;

export async function openDesktopUpdateReleaseNotes(
  shell: DesktopUpdateShell | undefined,
  releaseUrl: string,
): Promise<void> {
  try {
    if (shell && (await shell.openExternal(releaseUrl))) return;
  } catch {}
  toastManager.add({
    type: "error",
    title: (await getMessages())(msg("Unable to open release notes")),
  });
}

function ReleaseNotesLink({
  shell,
  releaseUrl,
}: {
  shell: DesktopUpdateShell;
  releaseUrl: string;
}) {
  return (
    <button
      className="inline cursor-pointer text-muted-foreground underline decoration-dotted underline-offset-4 transition-colors hover:text-foreground"
      onClick={() => {
        void openDesktopUpdateReleaseNotes(shell, releaseUrl);
      }}
      type="button"
    >
      <T>Read more</T>
      <ArrowRightIcon
        aria-hidden
        className="ml-1 inline size-3 -rotate-45 align-[-0.125em]"
        strokeWidth={2.25}
      />
    </button>
  );
}

export function readyWhenIdle(state: DesktopUpdateState) {
  return (
    state.enabled &&
    state.status === "downloaded" &&
    !!state.downloadedVersion &&
    !state.errorContext &&
    state.downloadedVersion !== state.notAppliedVersion &&
    !state.channelBlockedByPolicy &&
    !state.trackMismatch
  );
}

export function desktopUpdateTooltip(state: DesktopUpdateState, resolve: MessageResolver) {
  return readyWhenIdle(state)
    ? resolve(msg("Ready to install when idle. Restart now"))
    : getDesktopUpdateButtonTooltip(state, resolve);
}

export function RestartActionLabel({ label, pending }: { label: ReactNode; pending: boolean }) {
  return (
    <span className="inline-grid place-items-center">
      <span className={pending ? "invisible col-start-1 row-start-1" : undefined}>{label}</span>
      {pending && (
        <span className="col-start-1 row-start-1">
          <RefreshIcon refreshing size="sm" />
        </span>
      )}
    </span>
  );
}

export function showDesktopUpdateDownloadedToast(
  shell: DesktopUpdateShell,
  state: DesktopUpdateState,
  restart: () => Promise<boolean>,
  m: M,
): void {
  if (!readyWhenIdle(state)) return;
  const releaseUrl = getDesktopUpdateReleaseUrl(state.downloadedVersion);
  const label = m(msg("Restart now"));
  const preparing = m(msg("Preparing to restart..."));
  const onClick = async () => {
    toastManager.update(id, {
      timeout: 0,
      actionProps: {
        disabled: true,
        "aria-busy": true,
        "aria-label": preparing,
        title: preparing,
        children: <RestartActionLabel label={label} pending />,
      },
    });
    try {
      await restart();
    } finally {
      toastManager.close(id);
    }
  };
  const id = toastManager.add({
    type: "success",
    title: m(msg("Ready to install when idle")),
    description: releaseUrl ? (
      <ReleaseNotesLink releaseUrl={releaseUrl} shell={shell} />
    ) : undefined,
    actionProps: { children: <RestartActionLabel label={label} pending={false} />, onClick },
  });
}

// Both actions can originate outside React, and the text-only confirm host cannot
// show a disclosure or name the safe action.
export function confirmDesktopAction(options: {
  title: string;
  description: string;
  warning?: string | undefined;
  items?: readonly string[] | undefined;
  summary?: string | undefined;
  cancel?: string;
  confirm: string;
}): Promise<boolean> {
  if (!options.items?.length) {
    const message = [options.title, options.description, options.warning, options.summary]
      .filter(Boolean)
      .join("\n");
    return (
      requestConfirmDialog(message, { variant: "destructive", confirmLabel: options.confirm }) ??
      Promise.resolve(false)
    );
  }
  const root = createRoot(document.createDocumentFragment());
  const cancel = createRef<HTMLButtonElement>();
  const occurrences = new Map<string, number>();
  const list = (
    <ul className="list-disc space-y-1 ps-5 text-sm wrap-anywhere">
      {options.items.map((name) => {
        const count = (occurrences.get(name) ?? 0) + 1;
        occurrences.set(name, count);
        return <li key={JSON.stringify([name, count])}>{name}</li>;
      })}
    </ul>
  );
  return new Promise((resolve) => {
    let confirmed = false;
    root.render(
      <AlertDialog
        defaultOpen
        onOpenChangeComplete={(open) => {
          if (open) return;
          queueMicrotask(() => root.unmount());
          resolve(confirmed);
        }}
      >
        <AlertDialogPopup initialFocus={cancel}>
          <AlertDialogHeader>
            <AlertDialogTitle>{options.title}</AlertDialogTitle>
            <AlertDialogDescription>{options.description}</AlertDialogDescription>
            {options.warning && (
              <p className="text-sm font-medium text-destructive">{options.warning}</p>
            )}
            <div className="min-h-0 overflow-y-auto text-left text-sm">
              {options.summary ? (
                <details>
                  <summary className="cursor-pointer font-medium">{options.summary}</summary>
                  <div className="mt-2 text-muted-foreground">{list}</div>
                </details>
              ) : (
                list
              )}
            </div>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button ref={cancel} variant="outline" />}>
              {options.cancel ?? m(msg("Cancel"))}
            </AlertDialogClose>
            <AlertDialogClose
              render={<Button variant="destructive" />}
              onClick={() => {
                confirmed = true;
              }}
            >
              {options.confirm}
            </AlertDialogClose>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>,
    );
  });
}
