import * as Atom from "effect/reactivity/Atom";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { managedUpdatesDenial } from "@t3tools/client-runtime/contract-labels";
import { type DesktopBridge, type DesktopUpdateState } from "@t3tools/contracts/ipc";
import { isThreadWorking } from "@t3tools/client-runtime/state/thread-inbox";
import { desktopDownloadPage } from "@t3tools/shared/cliRelease";
import * as Schema from "effect/Schema";
import { ArrowUpCircleIcon, TriangleAlertIcon } from "lucide-react";
import { getMessages, msg, T, useGT, useMessages } from "gt-react";
import { type ComponentProps, type ReactNode, useId, useRef, useState } from "react";

import { readThreadShells } from "../../state/entities";
import { flushSync } from "react-dom";
import { settlePromise, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { ensureLocalApi } from "../../localApi";
import { isElectron } from "../../env";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { useMediaQuery } from "../../hooks/useMediaQuery";
import { cn } from "../../lib/utils";
import { useDesktopUpdateState } from "../../state/desktopUpdate";
import { usePrimaryManagedPolicy } from "../../state/managedPolicy";
import { stackedThreadToast, toastManager } from "../ui/toast";
import {
  canCheckForUpdate,
  getArm64IntelBuildWarningDescription,
  getDesktopUpdateActionError,
  getDesktopUpdateDisabledReason,
  getDesktopUpdateDownloadedVersion,
  getDesktopUpdateIdleTooltip,
  installDesktopUpdate,
  isDesktopUpdateButtonDisabled,
  manualUpdateGuidance,
  resolveDesktopUpdateButtonAction,
  shouldShowArm64IntelBuildWarning,
} from "../desktopUpdate.logic";
import {
  checkLocalUpdate,
  confirmDesktopAction,
  desktopUpdateTooltip,
  showDesktopUpdateDownloadedToast,
} from "../desktopUpdate.toast";
import { providerUpdateCheckFailedAtom, useCheckProviderUpdates } from "../ProviderUpdatesAction";
import { Alert, AlertDescription, AlertTitle } from "../ui/alert";
import { Button } from "../ui/button";
import {
  Popover,
  PopoverCreateHandle,
  PopoverPopup,
  PopoverTitle,
  PopoverTrigger,
} from "../ui/popover";
import { SidebarMenuItem } from "../ui/sidebar";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import {
  DesktopUpdateStatusIcon,
  type DesktopUpdateStatusIconState,
  shouldContinueDesktopUpdateCheckAnimation,
  shouldShowDesktopUpdateCheckIcon,
} from "./DesktopUpdateStatusIcon";
import { SidebarUpdateReleaseNotes } from "./SidebarUpdateReleaseNotes";
import { UpdateEverythingDialog } from "./UpdateEverythingDialog";
import { SidebarUpdateCapsule } from "./SidebarUpdateCapsule";
import { readDownloadRing } from "./downloadRing";
import type { UpdateEverythingRun, UpdateRunLocalState } from "./updateEverything.logic";
import {
  clearSavedUpdateEverythingResult,
  saveUpdateEverythingResult,
  useUpdateEverythingRun,
} from "./updateEverythingRun";
import { type ReportLocalUpdateError, useUpdateEverything } from "./useUpdateEverything";

type SidebarUpdatePopoverChangeDetails = Parameters<
  NonNullable<ComponentProps<typeof Popover>["onOpenChange"]>
>[1];
type SidebarUpdatePopoverHandle = ReturnType<typeof PopoverCreateHandle>;

function shouldUseSidebarUpdateReleaseNotesPopover(
  showUpdateDetails: boolean,
  state: DesktopUpdateState | null,
): boolean {
  return showUpdateDetails && (state?.releaseNotes.length ?? 0) > 0;
}

function handleSidebarUpdateReleaseNotesPopoverOpenChange(
  _open: boolean,
  details: Pick<SidebarUpdatePopoverChangeDetails, "reason" | "cancel">,
): void {
  if (details.reason === "trigger-press") details.cancel();
}

function openSidebarUpdateReleaseNotesPopoverOnForwardTab(
  event: { readonly key: string; readonly shiftKey: boolean },
  handle: Pick<SidebarUpdatePopoverHandle, "open">,
  triggerId: string,
): void {
  if (event.key !== "Tab" || event.shiftKey) return;
  // Hover-open popovers do not manage focus. Promote this one before native Tab runs.
  flushSync(() => handle.open(triggerId));
}

function resolveSidebarUpdatePresentation({
  action,
  showsEverything,
  run,
  isDownloading,
  showCheckIcon,
}: {
  readonly action: ReturnType<typeof resolveDesktopUpdateButtonAction>;
  readonly showsEverything: boolean;
  readonly run: UpdateEverythingRun | null;
  readonly isDownloading: boolean;
  readonly showCheckIcon: boolean;
}) {
  const showUpdateDetails = action !== "none" || showsEverything || run !== null || isDownloading;
  const iconStatus: DesktopUpdateStatusIconState = showCheckIcon
    ? "checking"
    : isDownloading
      ? "downloading"
      : run !== null
        ? run.localVersion !== null && action === "install"
          ? "downloaded"
          : "everything"
        : showsEverything
          ? "everything"
          : action === "install"
            ? "downloaded"
            : action === "download"
              ? "available"
              : "idle";

  return {
    iconStatus,
    showUpdateDetails,
    showUpdateIconState: showUpdateDetails && !showCheckIcon,
  } as const;
}

export function SidebarUpdateArchitectureWarning() {
  return isElectron ? <SidebarUpdateArchitectureWarningContent /> : null;
}

function SidebarUpdateArchitectureWarningContent() {
  const state = useDesktopUpdateState();
  const messages = useMessages();
  const visible = shouldShowArm64IntelBuildWarning(state);
  const description =
    state && visible ? getArm64IntelBuildWarningDescription(state, messages) : null;

  if (!visible || !description) return null;

  return (
    <Alert variant="warning">
      <TriangleAlertIcon />
      <AlertTitle>
        <T>Intel build on Apple Silicon</T>
      </AlertTitle>
      <AlertDescription>{description}</AlertDescription>
    </Alert>
  );
}

const toastUpdateError: ReportLocalUpdateError = (title, description) => {
  toastManager.add(stackedThreadToast({ type: "error", title, description }));
};

export async function downloadLocalUpdate(
  bridge: DesktopBridge,
  {
    notifyDownloaded,
    reportError = toastUpdateError,
  }: { readonly notifyDownloaded: boolean; readonly reportError?: ReportLocalUpdateError },
): Promise<string | null> {
  try {
    const result = await bridge.downloadUpdate();
    if (result.accepted && result.completed && notifyDownloaded) {
      showDesktopUpdateDownloadedToast(
        bridge,
        result.state,
        () => restartLocalUpdate(bridge, result.state.downloadedVersion),
        await getMessages(),
      );
    }
    const actionError = getDesktopUpdateActionError(result);
    if (actionError)
      reportError((await getMessages())(msg("Could not download update")), actionError);
    return result.completed ? getDesktopUpdateDownloadedVersion(result.state) : null;
  } catch (error) {
    const m = await getMessages();
    reportError(
      m(msg("Could not start update download")),
      thrownErrorMessage(error, m) ?? m(msg("An unexpected error occurred.")),
    );
    return null;
  }
}

export async function installLocalUpdate(
  bridge: DesktopBridge,
  expectedVersion?: string,
  reportError: ReportLocalUpdateError = toastUpdateError,
): Promise<boolean> {
  try {
    const result = await installDesktopUpdate(bridge, expectedVersion);
    if (result.completed && result.accepted) return true;
    const m = await getMessages();
    const actionError = getDesktopUpdateActionError(result, expectedVersion, m);
    if (actionError) {
      // Desktop owns the retry dialog for a failed handoff, including late native errors.
      if (result.state.errorContext !== "install" || reportError !== toastUpdateError) {
        reportError(m(msg("Could not install update")), actionError);
      }
      return false;
    }
    return result.accepted;
  } catch {
    const m = await getMessages();
    const title = m(msg("Could not install update"));
    if (reportError === toastUpdateError) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title,
          actionProps: {
            children: m(msg("Try again")),
            onClick: () => void restartLocalUpdate(bridge, expectedVersion ?? null),
          },
        }),
      );
    } else {
      reportError(title, m(msg("Install failed.")));
    }
    return false;
  }
}

/** Installing stops the backends, which kills a working turn: only the person may allow that. */
export async function confirmInstallWhileWorking(
  threads: ReturnType<typeof readThreadShells>,
  _message?: string,
): Promise<boolean> {
  const running = threads.filter(isThreadWorking);
  if (!running.length) return true;
  const m = await getMessages();
  return confirmDesktopAction({
    title: m(msg("Restart to install the update?")),
    description:
      running.length === 1
        ? m(msg("Restarting will stop this task."))
        : m(msg("Restarting will stop these tasks.")),
    items: running.map((thread) => thread.title.trim() || m(msg("Untitled thread"))),
    cancel: m(msg("Keep working")),
    confirm: m(msg("Stop and restart")),
  });
}

const preparingRestartAtom = Atom.make(false).pipe(
  Atom.keepAlive,
  Atom.withLabel("desktop:preparing-restart"),
);

export async function restartLocalUpdate(
  bridge: DesktopBridge,
  version: string | null,
  reportError?: ReportLocalUpdateError,
) {
  if (appAtomRegistry.get(preparingRestartAtom)) return false;
  appAtomRegistry.set(preparingRestartAtom, true);
  try {
    if (!(await confirmInstallWhileWorking(readThreadShells()))) return false;
    return await installLocalUpdate(bridge, version ?? undefined, reportError);
  } finally {
    appAtomRegistry.set(preparingRestartAtom, false);
  }
}

function ManualUpdateNotice({
  version,
  channel,
}: {
  version: string;
  channel: DesktopUpdateState["channel"];
}) {
  const gt = useGT();
  const messages = useMessages();
  const [dismissed, dismiss] = useLocalStorage("t3code:dismissed-manual-update", "", Schema.String);
  if (dismissed === version) return null;
  const title = gt`Update ${{ version }} available`;
  return (
    <SidebarMenuItem data-sidebar-update="" className="ms-auto shrink-0">
      <Popover>
        <PopoverTrigger
          render={
            <Button
              variant="warning-outline"
              size="icon-sm-pill"
              aria-label={gt`Manual update required`}
            />
          }
        >
          <ArrowUpCircleIcon />
        </PopoverTrigger>
        <PopoverPopup side="top" align="end" width="md">
          <PopoverTitle>{title}</PopoverTitle>
          <p className="mt-2 text-sm text-muted-foreground">{messages(manualUpdateGuidance)}</p>
          <div className="mt-3 flex justify-end gap-2">
            <Button size="sm" variant="ghost" onClick={() => dismiss(version)}>
              <T>Dismiss</T>
            </Button>
            <Button
              size="sm"
              onClick={() => void ensureLocalApi().shell.openExternal(desktopDownloadPage(channel))}
            >
              <T>Open downloads</T>
            </Button>
          </div>
        </PopoverPopup>
      </Popover>
    </SidebarMenuItem>
  );
}

export function SidebarUpdatePill() {
  return <SidebarUpdateControl />;
}

function SidebarUpdateControl() {
  const state = useDesktopUpdateState();
  const gt = useGT();
  const messages = useMessages();
  // The desktop updates this machine, whose policy the primary environment reports.
  const updatesDenial = managedUpdatesDenial(usePrimaryManagedPolicy(), messages);
  const preparingRestart = useAtomValue(preparingRestartAtom);
  const [isActionPending, setIsActionPending] = useState(false);
  const [providerCheck, setProviderCheck] = useState<"button" | null>(null);
  const isCheckingProviders = providerCheck === "button";
  const [checkAnimationKey, setCheckAnimationKey] = useState(0);
  const [releaseNotesPopoverHandle] = useState(() => PopoverCreateHandle());
  const suppressReleaseNotesFocusOpen = useRef(false);
  const releaseNotesPopupRef = useRef<HTMLDivElement>(null);
  const releaseNotesTriggerId = useId();
  const prefersReducedMotion = useMediaQuery("(prefers-reduced-motion: reduce)");

  const updateStatus = state?.enabled ? state.status : undefined;
  const [isCheckAnimationLatched, setIsCheckAnimationLatched] = useState(
    () => !prefersReducedMotion && updateStatus === "checking",
  );
  const [latchInputs, setLatchInputs] = useState({ prefersReducedMotion, updateStatus });
  if (
    latchInputs.prefersReducedMotion !== prefersReducedMotion ||
    latchInputs.updateStatus !== updateStatus
  ) {
    setLatchInputs({ prefersReducedMotion, updateStatus });
    if (prefersReducedMotion) {
      setIsCheckAnimationLatched(false);
    } else if (updateStatus === "checking") {
      setIsCheckAnimationLatched(true);
    }
  }

  const action = state ? resolveDesktopUpdateButtonAction(state) : "none";
  const isDownloading = state?.status === "downloading";
  const localUpdateVersion =
    state && action !== "none" ? getDesktopUpdateDownloadedVersion(state) : null;
  const [releaseNotesOpen, setReleaseNotesOpen] = useState(false);
  // A ready installer stays on the version the user confirmed. Only a download refreshes the feed.
  const everything = useUpdateEverything(
    localUpdateVersion,
    undefined,
    releaseNotesOpen && action === "download",
  );
  const checkProviderUpdates = useCheckProviderUpdates();
  const providerCheckFailed = useAtomValue(providerUpdateCheckFailedAtom);
  // A refused release is informational. Only actionable updates start a run.
  const [refusalRows, setRefusalRows] = useState<typeof everything.rows | null>(null);
  const showsRefusalOnly =
    everything.hasRefusedServer && !everything.hasUpdates && action === "none" && !isDownloading;
  const runsEverything = everything.hasUpdates && !isDownloading;
  const showsEverything = runsEverything || showsRefusalOnly;
  const run = useUpdateEverythingRun();
  const isRunningEverything = run !== null;
  const showCheckIcon = shouldShowDesktopUpdateCheckIcon({
    isAnimationLatched: isCheckAnimationLatched,
    isChecking: updateStatus === "checking" || isCheckingProviders,
    prefersReducedMotion,
  });
  const { iconStatus, showUpdateDetails, showUpdateIconState } = resolveSidebarUpdatePresentation({
    action,
    showsEverything,
    run,
    isDownloading,
    showCheckIcon,
  });
  const ring = readDownloadRing({
    active: isDownloading,
    realPercent: state?.downloadPercent ?? null,
  });
  const idleTooltip =
    !showUpdateDetails && !showCheckIcon
      ? getDesktopUpdateIdleTooltip(state, updatesDenial, messages)
      : null;
  const tooltip = preparingRestart
    ? gt`Preparing to restart...`
    : showsEverything
      ? showsRefusalOnly
        ? gt`Update available`
        : everything.summary
      : showUpdateDetails
        ? state
          ? desktopUpdateTooltip(
              // No percentage until real bytes arrive: "Downloading update", never a made-up "(0%)".
              isDownloading
                ? { ...state, downloadPercent: ring.indeterminate ? null : ring.percent }
                : state,
              messages,
            )
          : gt`Update available`
        : showCheckIcon
          ? gt`Checking for updates…`
          : (idleTooltip?.title ?? gt`Check for updates`);
  const disabled = showCheckIcon
    ? true
    : showsEverything
      ? false
      : showUpdateDetails
        ? isDesktopUpdateButtonDisabled(state)
        : !canCheckForUpdate(state);
  const isInteractionDisabled =
    disabled || isActionPending || isRunningEverything || preparingRestart;
  const showReleaseNotesPopover =
    !preparingRestart &&
    !isRunningEverything &&
    shouldUseSidebarUpdateReleaseNotesPopover(showUpdateDetails, state);

  const [releaseNotesTriggerFocusVisible, setReleaseNotesTriggerFocusVisible] = useState(false);
  // Release notes close when they stop applying, and open when they start
  // applying while the trigger already holds keyboard focus.
  const [releaseNotesShownBefore, setReleaseNotesShownBefore] = useState(showReleaseNotesPopover);
  if (releaseNotesShownBefore !== showReleaseNotesPopover) {
    setReleaseNotesShownBefore(showReleaseNotesPopover);
    setReleaseNotesOpen(showReleaseNotesPopover && releaseNotesTriggerFocusVisible);
  }

  const handleAction = async () => {
    const bridge = window.desktopBridge;
    if (isInteractionDisabled) return;

    if (showsRefusalOnly) {
      setRefusalRows(everything.rows);
      return;
    }
    if (runsEverything) {
      // Steve 11/4 15:13: the "Update N machines?" dialog is unnecessary - the click starts the
      // update. The run itself waits for running turns before it restarts anything.
      if (bridge && action === "none" && canCheckForUpdate(state)) {
        void bridge.checkForUpdate().catch(() => {});
      }
      void runEverything();
      return;
    }

    if (!bridge || !state) return;
    setIsActionPending(true);

    if (action === "download") {
      void downloadLocalUpdate(bridge, { notifyDownloaded: true }).finally(() =>
        setIsActionPending(false),
      );
      return;
    }

    if (action === "install") {
      void restartLocalUpdate(bridge, state.downloadedVersion).finally(() =>
        setIsActionPending(false),
      );
      return;
    }

    if (!prefersReducedMotion) {
      setIsCheckAnimationLatched(true);
      setCheckAnimationKey((key) => key + 1);
    }
    const appCheck = checkLocalUpdate(bridge, updatesDenial);
    setProviderCheck("button");
    const providersChecked = checkProviderUpdates().finally(() => setProviderCheck(null));
    void Promise.allSettled([appCheck, providersChecked]).then(() => setIsActionPending(false));
  };

  const runEverything = async () => {
    if (!everything.hasUpdates && localUpdateVersion === null) return;
    const bridge = window.desktopBridge;
    setIsActionPending(true);
    const result = await settlePromise(() =>
      everything.run({
        ...(bridge && action === "download"
          ? {
              downloadLocal: (reportError) =>
                downloadLocalUpdate(bridge, { notifyDownloaded: false, reportError }),
            }
          : {}),
        ...(bridge && action !== "none"
          ? {
              installLocal: (reportError, version) =>
                restartLocalUpdate(bridge, version ?? localUpdateVersion, reportError),
            }
          : {}),
      }),
    );
    if (result._tag === "Failure") {
      const error = squashAtomCommandFailure(result);
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Could not update everything`,
          description: thrownErrorMessage(error, messages) ?? gt`An unexpected error occurred.`,
        }),
      );
    }
    setIsActionPending(false);
  };

  const handleCheckAnimationIteration = () => {
    setIsCheckAnimationLatched(
      shouldContinueDesktopUpdateCheckAnimation({
        isChecking: updateStatus === "checking" || isCheckingProviders,
        prefersReducedMotion,
      }),
    );
  };

  if (!isElectron && !showsEverything && !isRunningEverything) return null;

  // Updates start on the first click. Show checks that failed before the user starts the run.
  const note = everything.uncheckedProvidersNote;
  const providerNotice = note ? <p className="text-sm wrap-anywhere">{note}</p> : null;
  const manualVersion =
    state?.status === "manual" && !updatesDenial ? state.availableVersion : null;

  const canRetryUpdateCheck =
    isElectron &&
    state?.enabled === true &&
    (state.status === "error" || providerCheckFailed) &&
    getDesktopUpdateDisabledReason(state, updatesDenial, messages) === null;

  let control: ReactNode = null;
  if (canRetryUpdateCheck || showUpdateDetails || showCheckIcon) {
    const statusIcon = (
      <DesktopUpdateStatusIcon
        key={showCheckIcon ? checkAnimationKey : iconStatus}
        downloadPercent={state?.downloadPercent ?? null}
        isCheckAnimating={(preparingRestart || showCheckIcon) && !prefersReducedMotion}
        onCheckAnimationIteration={handleCheckAnimationIteration}
        status={preparingRestart ? "checking" : iconStatus}
      />
    );

    if (run !== null) {
      const local: UpdateRunLocalState =
        run.localVersion === null
          ? null
          : state?.status === "downloading"
            ? { status: "downloading", percent: state.downloadPercent }
            : { status: "waiting" };
      control = (
        <SidebarMenuItem
          data-sidebar-update=""
          className="@container/sidebar-update ms-auto flex min-w-8 flex-1"
        >
          <SidebarUpdateCapsule
            run={run}
            current={everything.machines}
            local={local}
            icon={statusIcon}
            preparingRestart={preparingRestart}
            {...(run.localVersion === null &&
            action === "install" &&
            localUpdateVersion !== null &&
            window.desktopBridge
              ? {
                  onRestart: async () => {
                    saveUpdateEverythingResult({
                      localVersion: localUpdateVersion,
                      updatedServers: 0,
                      updatedProviders: 0,
                      failures: [],
                      restarting: [],
                    });
                    if (!(await restartLocalUpdate(window.desktopBridge!, localUpdateVersion))) {
                      clearSavedUpdateEverythingResult();
                    }
                  },
                }
              : {})}
          />
        </SidebarMenuItem>
      );
    } else {
      const updateButton = (
        <button
          type="button"
          aria-label={
            idleTooltip?.detail ? gt`${{ tooltip }}: ${{ detail: idleTooltip.detail }}` : tooltip
          }
          aria-description={note ?? undefined}
          aria-busy={preparingRestart || undefined}
          aria-disabled={isInteractionDisabled || undefined}
          className={cn(
            "inline-flex size-8 items-center justify-center rounded-full outline-hidden ring-ring transition-colors focus-visible:ring-2 focus-visible:ring-inset",
            isInteractionDisabled ? "cursor-not-allowed" : "cursor-pointer",
            showUpdateIconState
              ? cn(
                  "bg-sidebar-control-surface text-sidebar-foreground",
                  !isInteractionDisabled && "hover:bg-sidebar-row-hover",
                )
              : cn(
                  "text-(--sidebar-icon-color)",
                  !isInteractionDisabled &&
                    "hover:bg-sidebar-row-hover hover:text-sidebar-foreground",
                ),
            disabled && !showUpdateIconState && "opacity-60",
          )}
          onClick={handleAction}
          onBlur={() => {
            suppressReleaseNotesFocusOpen.current = false;
            setReleaseNotesTriggerFocusVisible(false);
          }}
          onFocus={(event) => {
            const focusVisible = event.currentTarget.matches(":focus-visible");
            setReleaseNotesTriggerFocusVisible(focusVisible);
            if (!showReleaseNotesPopover || !focusVisible) return;
            if (suppressReleaseNotesFocusOpen.current) {
              suppressReleaseNotesFocusOpen.current = false;
              return;
            }
            flushSync(() => releaseNotesPopoverHandle.open(releaseNotesTriggerId));
          }}
          onKeyDown={(event) => {
            if (!showReleaseNotesPopover) return;
            openSidebarUpdateReleaseNotesPopoverOnForwardTab(
              event,
              releaseNotesPopoverHandle,
              releaseNotesTriggerId,
            );
          }}
        >
          {statusIcon}
        </button>
      );

      control = (
        <SidebarMenuItem
          data-sidebar-update=""
          className="ms-auto shrink-0 [[data-sidebar-update]+&]:ms-0"
        >
          <Popover
            handle={releaseNotesPopoverHandle}
            open={releaseNotesOpen && showReleaseNotesPopover}
            triggerId={releaseNotesTriggerId}
            onOpenChange={(open, details) => {
              if (open && !showReleaseNotesPopover) {
                details.cancel();
                return;
              }
              handleSidebarUpdateReleaseNotesPopoverOpenChange(open, details);
              if (!details.isCanceled) setReleaseNotesOpen(open);
            }}
          >
            <Tooltip disabled={showReleaseNotesPopover}>
              <TooltipTrigger
                id={releaseNotesTriggerId}
                render={
                  <PopoverTrigger
                    {...(!showReleaseNotesPopover
                      ? {
                          "aria-controls": undefined,
                          "aria-expanded": undefined,
                          "aria-haspopup": undefined,
                        }
                      : {})}
                    closeDelay={150}
                    handle={releaseNotesPopoverHandle}
                    id={releaseNotesTriggerId}
                    openOnHover={showReleaseNotesPopover}
                    render={updateButton}
                  />
                }
              />
              {!showReleaseNotesPopover ? (
                <TooltipPopup
                  align="center"
                  side="top"
                  variant={showUpdateDetails ? "glass" : "default"}
                >
                  {idleTooltip?.detail ? (
                    <div className="text-left">
                      <div className="font-medium">{idleTooltip.title}</div>
                      <div className="text-muted-foreground">{idleTooltip.detail}</div>
                    </div>
                  ) : (
                    <span className="whitespace-pre-line">{tooltip}</span>
                  )}
                  {providerNotice}
                </TooltipPopup>
              ) : null}
            </Tooltip>
            {showReleaseNotesPopover && state ? (
              <PopoverPopup
                align="center"
                aria-label={gt`Update release notes`}
                initialFocus={false}
                onKeyDownCapture={(event) => {
                  if (
                    event.key === "Escape" &&
                    releaseNotesPopupRef.current?.contains(document.activeElement)
                  ) {
                    suppressReleaseNotesFocusOpen.current = true;
                  }
                }}
                ref={releaseNotesPopupRef}
                side="top"
                tooltipStyle
              >
                {providerNotice}
                <SidebarUpdateReleaseNotes shell={window.desktopBridge} state={state} />
              </PopoverPopup>
            ) : null}
          </Popover>
        </SidebarMenuItem>
      );
    }
  }

  return (
    <>
      {manualVersion && state && !run ? (
        <ManualUpdateNotice version={manualVersion} channel={state.channel} />
      ) : null}
      {control}
      {refusalRows !== null ? (
        <UpdateEverythingDialog
          open
          onOpenChange={(open) => {
            if (!open) setRefusalRows(null);
          }}
          version={null}
          providerCount={0}
          rows={refusalRows}
          notes={note ? [note] : []}
          restarts={[]}
          onConfirm={() => {}}
        />
      ) : null}
    </>
  );
}
