import { hasBackgroundAction, openBackgroundAction } from "./backgroundAction";
import { useStoreGet } from "./storeGet";
import { requestConfirmDialog } from "../../confirmDialog";
import { requestConnectAi } from "~/lib/connectAi";
import { ModGetProgress } from "./ModGetProgress";
import { useRepairPhase } from "./ReviewedProgress";
import {
  Elapsed,
  roughDuration,
  useBuildTiming,
  useGetStage,
  type BuildTiming,
  type GetStage,
} from "./getProgress";
import { useLocalModRefresh } from "./localModRefresh";
import { useContext, useId, useSyncExternalStore, type ReactNode } from "react";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { readThreadLayout } from "~/appChatStore";
import { isLiveAppChat } from "~/lib/appChat.logic";
import { useQuietThreadShell } from "~/state/entities";
import { usePrimaryEnvironmentId } from "~/state/environments";
import { useRouter } from "@tanstack/react-router";
import { openModChat } from "./modAppChat";
import { useModInstallProgress } from "./useModInstallProgress";
import { MOD_JOB_FAILURE_TEXT, modFailureMessage, modJobStore } from "./modJobs";
import { getQueueSnapshot } from "./reviewedGetQueue";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useMessages, useGT } from "gt-react";
import { ModChatLink } from "./ModChatLink";
import { Undo2Icon } from "lucide-react";
import { Button } from "../ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { StoreActionButton } from "./StoreActionButton";
import { ModBatchRow, ModManageMenu } from "./ModManageMenu";
import { isPending, type ReviewedMod, type ReviewedMods } from "./useReviewedMods";

// The installer reports one app-wide preview lock on every reviewed item.
export function previewLocked(item: Pick<ReviewedMod, "disabledReason">) {
  return (
    item.disabledReason === "Keep or discard your preview first." ||
    item.disabledReason === "Keep or discard your T3 preview first."
  );
}

export function ReviewedPreviewNotice({ items }: { items: readonly ReviewedMod[] }) {
  const gt = useGT();
  if (!items.some(previewLocked)) return null;
  return (
    <p role="status" className="text-xs leading-relaxed text-muted-foreground">
      {gt`Save or discard your unsaved edits in Custom mods first.`}
    </p>
  );
}

function undoUnavailable(item: ReviewedMod) {
  return (
    item.phase === "failed" &&
    (item.failure?.kind === "operation-unavailable" || (item.operation === "undo" && !item.canUndo))
  );
}

function repairChat(item: ReviewedMod) {
  return item.installChat ||
    item.phase === "cancelled" ||
    item.failure?.kind === "mailcraft-running"
    ? undefined
    : (item.adaptationChat ?? savedRepair(item));
}

function savedUpdate(item: ReviewedMod) {
  if (item.failure?.kind === "mailcraft-running") return;
  if (!item.installed || item.operation !== "update" || item.phase !== "failed") return;
  const target = { appId: item.appId, modId: item.id, action: "update" as const };
  return hasBackgroundAction(target) ? target : undefined;
}

export function useReviewedError(item: ReviewedMod) {
  const m = useMessages();
  const gt = useGT();
  if ((item.installChat && (item.installed || item.phase !== "failed")) || savedUpdate(item))
    return;
  if (item.connectAI) return gt`Connect AI to finish installing ${{ name: item.name }}`;
  if ((item.canAdapt && !item.installed) || item.submitting) return;
  if (item.phase !== "failed") {
    if (item.installed || previewLocked(item)) return;
    if (item.phase === "idle" || item.phase === "cancelled") return item.disabledReason;
    return;
  }
  if (undoUnavailable(item)) return m(MOD_JOB_FAILURE_TEXT["operation-unavailable"]);
  return m(modFailureMessage(item.failure?.kind, item.error, { hasChat: !!repairChat(item) }));
}

/**
 * The first Get of an app downloads its source and tools. This line replaces the card's own
 * description while that runs, so the card never changes size. It says only what this Mac has
 * measured: a first build has no history to quote, a later one quotes the last build.
 * Null for every other state.
 */
export function firstSetupNote(
  item: ReviewedMod,
  gt: ReturnType<typeof useGT>,
  stage?: GetStage,
  timing?: BuildTiming,
) {
  const installing = item.operation === undefined || item.operation === "install";
  const running = item.phase === "preparing" || item.phase === "building" || !!item.submitting;
  if (stage === "waiting" && running && !item.stopping) return gt`Waiting for another install`;
  if (
    item.stopping ||
    item.adaptationChat ||
    !running ||
    !item.setupGB ||
    item.installed ||
    !installing
  )
    return undefined;
  // The host names what it is doing. Without a report, the installer's own phase decides.
  const building = stage === "building" || (!stage && item.phase === "building");
  if (stage === "installing") return gt`Setting up build tools. Happens once.`;
  if (building) {
    if (timing && !timing.cold && timing.lastMs !== undefined)
      return gt`Last build took ${{ duration: roughDuration(gt, timing.lastMs) }}.`;
    if (timing?.cold) return gt`Slowest the first time. Then seconds.`;
    return gt`Building the app.`;
  }
  return gt`Downloading app files. Happens once.`;
}
/** While an agent combines this mod with one already installed, say what happens and in what order. */
function repairNote(item: ReviewedMod, gt: ReturnType<typeof useGT>) {
  const running = item.phase === "preparing" || item.phase === "building";
  if (!item.adaptationChat || !running || item.installed || item.stopping) return undefined;
  return gt`Overlap found.`;
}
/** The Store has a newer version that cannot replace this one in place. */
export function newerVersionNote(item: ReviewedMod, gt: ReturnType<typeof useGT>) {
  if (!item.removeToUpdate || !item.installed || item.stopping || isPending(item)) return undefined;
  return gt`Remove to get the new version.`;
}
export function useFirstSetupNote(item: ReviewedMod) {
  const gt = useGT();
  const progress = useGetStage(item.appId);
  const stage = progress?.stage;
  const timing = useBuildTiming(item.appId, item.phase === "building" || stage === "building");
  const note = firstSetupNote(item, gt, stage, timing);
  if (!note) return repairNote(item, gt) ?? newerVersionNote(item, gt);
  return (
    <>
      <span>{note}</span>{" "}
      <Elapsed key={progress?.startedAt} paused={stage === "approval" || stage === "waiting"} />
    </>
  );
}

function stepLabel(
  gt: ReturnType<typeof useGT>,
  stage: GetStage | undefined,
  fallback: string,
  phase: ReviewedMod["phase"],
) {
  switch (stage) {
    case "approval":
      return gt`Waiting for approval`;
    case "downloading":
      return gt`Downloading`;
    case "installing":
      return gt`Setting up tools`;
    case "waiting":
      return gt`Waiting for another install`;
    case "building":
      return gt`Building app`;
    case "opening":
      return gt`Opening`;
    default:
      return phase === "building"
        ? gt`Building app`
        : phase === "preparing"
          ? gt`Applying mod`
          : fallback;
  }
}

interface ModActionState {
  remove?: { label: string; onSelect: () => void };
  undoError?: string;
  rollback?: { label: string; onSelect: () => void };
  label: string;
  run?: () => void;
  pending?: boolean;
  cancel?: (() => void) | undefined;
  chat?: ReviewedMod["adaptationChat"];
  ready?: boolean;
  retry?: boolean;
  update?: boolean;
  reopen?: boolean;
  adapt?: boolean;
  connectAI?: boolean | undefined;
}

export function useReviewedAction(
  item?: ReviewedMod,
  controller?: ReviewedMods,
  management = false,
): ModActionState | undefined {
  const gt = useGT();
  const refreshing = useLocalModRefresh((pending) => !!item && !!pending?.has(item.id));
  if (!item || !controller) return;
  return modActionState(item, controller, gt, refreshing, management);
}

function modActionState(
  item: ReviewedMod,
  controller: ReviewedMods,
  gt: ReturnType<typeof useGT>,
  refreshing: boolean,
  management = false,
): ModActionState {
  const action = primaryAction(item, controller, gt, refreshing);
  if (
    action.pending ||
    ((action.adapt || action.connectAI) && !item.undoReplaced) ||
    (action.retry && !item.installed && (item.operation === "undo" || !item.undoReplaced)) ||
    controller.error
  )
    return action;
  // A Get that failed or needs help offers only its own next step, unless this card is the only
  // way back to the replaced version.
  const singleUndo =
    (management || item.appId !== "t3") &&
    item.canUndo &&
    !controller.items.some(
      (other) => other.appId === item.appId && other.id !== item.id && other.canUndo,
    );
  return {
    ...action,
    ...(singleUndo && {
      ...(item.undoError && { undoError: item.undoError }),
      rollback: { label: gt`Roll back`, onSelect: () => void controller.undo(item.appId) },
    }),
    ...(item.installed && {
      remove: { label: gt`Remove`, onSelect: () => void controller.remove(item.id) },
    }),
  };
}

function primaryAction(
  item: ReviewedMod,
  controller: ReviewedMods,
  gt: ReturnType<typeof useGT>,
  refreshing: boolean,
): ModActionState {
  const { id, phase } = item;
  if (item.stopping) return { label: gt`Stopping…`, pending: true };
  if (item.submitting) return { label: gt`Preparing…`, pending: true };
  if (phase === "preparing" || phase === "waiting" || phase === "building") {
    const progress = {
      pending: true,
      cancel: item.applying ? undefined : () => void controller.cancel(id),
      chat: item.adaptationChat,
    };
    if (phase === "waiting") return { label: gt`Queued`, ...progress };
    if (item.operation === "update") return { label: gt`Updating…`, ...progress };
    if (item.operation === "remove") return { label: gt`Removing…`, ...progress };
    if (item.operation === "undo") return { label: gt`Undoing…`, ...progress };
    return {
      label: phase === "building" ? gt`Installing…` : gt`Preparing…`,
      ...progress,
    };
  }
  if (controller.error && !controller.busy) return { label: gt`Could not load mods.` };
  if (item.canAdapt && !item.installed && !item.connectAI)
    return { label: gt`Get`, adapt: true, run: () => void controller.install([id]) };
  if (undoUnavailable(item)) return { label: "" };
  if (item.installChat && !item.installed && item.failure?.kind !== "mailcraft-running")
    return { label: gt`Get`, run: () => void controller.install([id]) };
  if (
    phase === "failed" ||
    (phase === "cancelled" && (!item.installed || item.operation !== "remove"))
  )
    return {
      label: gt`Retry`,
      retry: true,
      update: item.operation === "update",
      connectAI: item.connectAI,
      run: () => void controller.retry(id),
    };
  if (item.reopenRequired && refreshing) return { label: gt`Refreshing…`, pending: true };
  if (item.reopenRequired) return { label: gt`Reopen to finish updating`, reopen: true };
  if (item.installed && item.updateAvailable)
    return { label: gt`Update`, update: true, run: () => void controller.update(id) };
  if (item.installed) return { label: gt`Installed`, ready: true };
  if (item.undoOnly) return { label: "" };
  return { label: gt`Get`, run: () => void controller.install([id]) };
}

// After reload there is no in-memory queue. A mod ID alone could point at a
// different install, so require the host's exact attempt and newest local job.
function savedRepair(item: ReviewedMod & { attempt?: { id: string } }) {
  if (
    !item.attempt?.id ||
    item.installed ||
    item.phase === "cancelled" ||
    (item.operation && item.operation !== "install") ||
    getQueueSnapshot().has(item.id)
  )
    return;
  const job = modJobStore.latestInstall(item);
  if (
    !job?.asked ||
    !job.thread ||
    !job.repairMessageId ||
    !job.repairRequestId ||
    (job.status !== "failed" && job.status !== "running")
  )
    return;
  const row = job.items.find((row) => row.id === item.id && row.appId === item.appId);
  if (row && "attemptId" in row && row.attemptId === item.attempt.id)
    return job.thread as ScopedThreadRef;
}

type ChatLink = ScopedThreadRef | (() => Promise<void>);

function ViewChat({
  chat,
  primary,
  progress,
}: {
  chat: ChatLink;
  primary?: boolean;
  progress?: boolean;
}) {
  const router = useRouter();
  const gt = useGT();
  const open = typeof chat === "function" ? chat : () => void openModChat(router, chat);
  if (primary)
    return (
      <StoreActionButton installed={false} onClick={open}>
        {gt`Continue in chat`}
      </StoreActionButton>
    );
  return <ModChatLink onClick={open} progress={!!progress} />;
}

export function ReviewedButton({ action, item }: { action: ModActionState; item: ReviewedMod }) {
  const gt = useGT();
  const router = useRouter();
  const chat = action.chat ?? repairChat(item);
  useStoreGet(
    item.id,
    !chat &&
      !action.connectAI &&
      !action.retry &&
      !item.installed &&
      (action.adapt || !item.disabledReason)
      ? action.run
      : undefined,
  );
  const target = savedUpdate(item);
  if (target)
    return (
      <StoreActionButton
        installed={false}
        onClick={() => void openBackgroundAction(target, router)}
      >
        {gt`Continue in chat`}
      </StoreActionButton>
    );
  if (action.pending) return <PendingAction action={action} item={item} chat={chat} />;
  if (chat && !item.connectAI && item.phase !== "cancelled")
    return <ViewChat chat={chat} primary />;
  if (!action.run) return action.label ? <span>{action.label}</span> : null;
  if (action.connectAI)
    return (
      <StoreActionButton
        installed={false}
        onClick={
          getQueueSnapshot().get(item.id)?.connectAI ??
          (() =>
            requestConnectAi({
              context: gt`Connect AI to finish installing ${{ name: item.name }}`,
              onConnected: action.run,
            }))
        }
      >
        {gt`Connect AI`}
      </StoreActionButton>
    );
  return (
    <ActionSlot>
      <StoreActionButton
        installed={false}
        aria-label={gt`${{ action: action.label }} ${{ name: item.name }}`}
        disabled={!action.adapt && !!item.disabledReason}
        onClick={action.run}
      >
        {action.label}
      </StoreActionButton>
    </ActionSlot>
  );
}

// A chat appearing must not rewrap the title and move the row's vertical center.
function ActionSlot({ children, chat }: { children: ReactNode; chat?: ChatLink | undefined }) {
  return (
    <span className="inline-flex shrink-0 items-center @3xs/listing:flex-row-reverse @md/mod-detail:flex-row-reverse">
      {children}
      {chat ? (
        <ViewChat chat={chat} progress={typeof chat === "function"} />
      ) : (
        <Button
          render={<span />}
          aria-hidden
          variant="ghost"
          size="icon-sm"
          className="invisible hidden @3xs/listing:inline-flex @md/mod-detail:inline-flex"
        />
      )}
    </span>
  );
}

function PendingAction({
  action,
  item,
  chat,
}: {
  action: ModActionState;
  item: ReviewedMod;
  chat: ScopedThreadRef | undefined;
}) {
  const gt = useGT();
  const stage = useGetStage(item.appId)?.stage;
  const progress = useModInstallProgress(item.appId, item.id);
  const phase = useRepairPhase(chat, !!item.applying || item.phase === "building", item.stopping);
  const installing =
    !item.stopping &&
    !item.submitting &&
    item.phase !== "waiting" &&
    (!item.operation || item.operation === "install");
  return (
    <ActionSlot chat={item.installChat ? (progress ?? chat) : chat}>
      <ModGetProgress
        appId={item.appId}
        modId={item.id}
        label={phase?.label ?? action.label}
        name={item.name}
        detail={installing && !phase ? stepLabel(gt, stage, action.label, item.phase) : undefined}
        onCancel={action.cancel}
      />
    </ActionSlot>
  );
}

// Undo targets an app's entire last change, even when search hides some of its mods.
export function ReviewedGroupUndo({
  controller,
  appId,
  appName,
  management = false,
}: {
  controller: ReviewedMods;
  appId: string;
  appName?: string;
  management?: boolean;
}) {
  const gt = useGT();
  const scope = useId();
  if (appId === "t3" && !management) return null;
  const group = controller.items.filter((i) => i.appId === appId && i.canUndo);
  if (group.length < 2) return null;
  const undoError = group.find((item) => item.undoError)?.undoError;
  const names = group.map((item) => item.name).join(", ");
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-2 text-xs">
      <span id={scope} className="sr-only">
        {names}
      </span>
      <Tooltip>
        <TooltipTrigger
          render={
            <Button
              size="compact"
              variant="ghost-muted"
              aria-label={gt`Undo last change`}
              aria-describedby={scope}
              disabled={controller.busy || group.some((item) => !!item.disabledReason)}
              onClick={() => void controller.undo(appId)}
            />
          }
        >
          <Undo2Icon />
          {gt`Undo ${{ count: group.length }} mods`}
        </TooltipTrigger>
        <TooltipPopup>
          {appName && <div className="font-medium">{appName}</div>}
          {names}
        </TooltipPopup>
      </Tooltip>
      {undoError && (
        <span role="alert" className="basis-full wrap-anywhere text-destructive">
          {undoError}
        </span>
      )}
    </div>
  );
}

// Only the latest Get can identify this install. A cold host loses its in-memory
// attempt ID, but still confirms that the mod is installed.
function savedInstall(item: ReviewedMod) {
  if (!item.installed || item.phase !== "installed") return null;
  const job = modJobStore.latestInstall(item);
  if (
    !job?.installChat ||
    job.superseded ||
    job.status !== "succeeded" ||
    job.chat !== "ready" ||
    !job.thread?.threadId.trim()
  )
    return null;
  const row = job.items.find((row) => row.id === item.id && row.appId === item.appId);
  if (row?.phase !== "installed") return null;
  const attempt = item.attempt;
  if (
    attempt &&
    (attempt.operation !== "install" ||
      attempt.requestedId !== item.id ||
      attempt.id !== row.attemptId ||
      (attempt.phase !== "activated" && attempt.phase !== "committed"))
  )
    return null;
  return job.thread as ScopedThreadRef;
}

export function InstalledModChat({ item }: { item: ReviewedMod }) {
  const environment = usePrimaryEnvironmentId();
  const restore = () => savedInstall(item);
  const saved = useSyncExternalStore(modJobStore.subscribe, restore);
  const shell = useQuietThreadShell(saved && saved.environmentId === environment ? saved : null);
  const viewChat = useModInstallProgress(
    item.appId,
    item.id,
    saved && isLiveAppChat(shell) && !readThreadLayout(scopedThreadKey(saved))?.closed
      ? restore
      : undefined,
  );
  return viewChat ? <ViewChat chat={viewChat} /> : null;
}

export function ReviewedAction({
  hideReopen = false,
  item: mod,
  controller,
  management = false,
}: {
  item: ReviewedMod;
  controller: ReviewedMods;
  management?: boolean;
  hideReopen?: boolean;
}) {
  const gt = useGT();
  const activity = useContext(ModBatchRow);
  // The individual Get card starts over in a new chat. The expanded batch needs
  // the normal error and recovery action for each failed item, even with a chat.
  const failedGet = activity && !mod.installed && mod.phase === "failed";
  const item = failedGet && mod.installChat ? { ...mod, installChat: false } : mod;
  const action = useReviewedAction(item, controller, management)!;
  const disabled = controller.busy || !!item.disabledReason;
  const menuAction =
    (management || activity) && item.installed && action.run && !action.connectAI
      ? {
          label: action.label,
          onSelect: action.run,
          disabled: action.update ? !!item.disabledReason : disabled,
        }
      : undefined;
  const remove = action.remove;
  const confirmRemove = async () => {
    const confirmed = await requestConfirmDialog(gt`Uninstall ${{ name: item.name }}?`, {
      variant: "destructive",
      confirmLabel: gt`Uninstall mod`,
    });
    if (confirmed) remove?.onSelect();
  };
  const menuItems = [
    ...(menuAction ? [menuAction] : []),
    ...(action.rollback ? [{ ...action.rollback, disabled }] : []),
    ...(remove
      ? [{ ...remove, disabled, onSelect: activity ? confirmRemove : remove.onSelect }]
      : []),
  ];
  const hasRepairChat = item.phase === "failed" && !!repairChat(item);
  const failure = useReviewedError(item);
  if (activity && !item.installed && !action.pending && !failedGet)
    return <span className="text-destructive">{gt`Needs attention`}</span>;
  const error =
    action.pending || (action.adapt && !action.undoError)
      ? undefined
      : (action.undoError ?? failure ?? (controller.error && gt`Could not load mods.`));
  return (
    <div
      className={`flex min-w-0 items-center gap-2 text-xs text-muted-foreground empty:hidden ${menuAction && !hasRepairChat ? "" : "flex-wrap"} ${error ? "basis-full" : "justify-end"}`}
      role="status"
    >
      {error ? <span className="wrap-anywhere text-destructive">{error}</span> : null}
      {!((activity || hideReopen) && action.reopen) &&
      (!menuAction || hasRepairChat) &&
      (!management || item.installed || item.phase !== "idle") &&
      !(item.installed && !item.updateAvailable && action.ready) ? (
        <ReviewedButton action={action} item={item} />
      ) : null}
      {item.installed && !action.pending && !activity && !management && (
        <InstalledModChat item={item} />
      )}
      {menuItems.length > 0 ? (
        <ModManageMenu
          name={item.name}
          installed={item.installed}
          disabled={menuItems.every((entry) => entry.disabled)}
          items={menuItems}
        />
      ) : null}
    </div>
  );
}
