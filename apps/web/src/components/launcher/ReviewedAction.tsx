import { requestConnectAi } from "~/lib/connectAi";
import { ReviewedProgress, useRepairPhase } from "./ReviewedProgress";
import { Elapsed, useGetStage, type GetStage } from "./getProgress";
import { useLocalModRefresh } from "./localModRefresh";
import { useId } from "react";
import { useRouter } from "@tanstack/react-router";
import { openModChat } from "./modAppChat";
import { MOD_JOB_FAILURE_TEXT, modFailureMessage, modJobStore } from "./modJobs";
import { getQueueSnapshot } from "./reviewedGetQueue";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { useMessages, useGT } from "gt-react";
import { Button, InlineButton } from "../ui/button";
import { StoreActionButton } from "./StoreActionButton";
import { ModManageMenu } from "./ModManageMenu";
import type { ReviewedMod, ReviewedMods } from "./useReviewedMods";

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
      {gt("Review your unsaved changes in Custom mods.")}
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
  return item.phase === "cancelled" ? undefined : (item.adaptationChat ?? savedRepair(item));
}

export function useReviewedError(item: ReviewedMod) {
  const m = useMessages();
  const gt = useGT();
  if (item.connectAI) return gt("Connect AI to finish installing {name}", { name: item.name });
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
 * description while that runs, so the card never changes size. Null for every other state.
 */
export function firstSetupNote(item: ReviewedMod, gt: ReturnType<typeof useGT>, stage?: GetStage) {
  const installing = item.operation === undefined || item.operation === "install";
  const running = item.phase === "preparing" || item.phase === "building" || !!item.submitting;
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
  if (stage === "installing") return gt("Installing tools…");
  if (building) return gt("Integrating… This can take a few minutes.");
  return gt("Downloading source and tools. This can take a few minutes.");
}
export function useFirstSetupNote(item: ReviewedMod) {
  return firstSetupNote(item, useGT(), useGetStage(item.appId)?.stage);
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
  queued?: boolean;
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
    action.adapt ||
    action.connectAI ||
    (action.retry && !item.installed) ||
    controller.error
  )
    return action;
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
      rollback: { label: gt("Roll back"), onSelect: () => void controller.undo(item.appId) },
    }),
    ...(item.installed && {
      remove: { label: gt("Remove"), onSelect: () => void controller.remove(item.id) },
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
  if (item.stopping) return { label: gt("Stopping…"), pending: true };
  if (item.submitting) return { label: gt("Preparing…"), pending: true };
  if (phase === "preparing" || phase === "waiting" || phase === "building") {
    const progress = {
      pending: true,
      cancel: item.applying ? undefined : () => void controller.cancel(id),
      chat: item.adaptationChat,
    };
    if (phase === "waiting") return { label: gt("Queued"), ...progress, queued: true };
    if (item.operation === "update") return { label: gt("Updating…"), ...progress };
    if (item.operation === "remove") return { label: gt("Removing…"), ...progress };
    if (item.operation === "undo") return { label: gt("Undoing…"), ...progress };
    return {
      label: phase === "building" ? gt("Installing…") : gt("Preparing…"),
      ...progress,
    };
  }
  if (controller.error && !controller.busy) return { label: gt("Could not load mods.") };
  if (item.canAdapt && !item.installed && !item.connectAI)
    return { label: gt("Get"), adapt: true, run: () => void controller.install([id]) };
  if (undoUnavailable(item)) return { label: "" };
  if (phase === "failed" || phase === "cancelled")
    return {
      label: gt("Retry"),
      retry: true,
      update: item.operation === "update",
      connectAI: item.connectAI,
      run: () => void controller.retry(id),
    };
  if (item.reopenRequired && refreshing) return { label: gt("Refreshing…"), pending: true };
  if (item.reopenRequired) return { label: gt("Reopen to finish updating"), reopen: true };
  if (item.installed && item.updateAvailable)
    return { label: gt("Update"), update: true, run: () => void controller.update(id) };
  if (item.installed) return { label: gt("Installed"), ready: true };
  return { label: gt("Get"), run: () => void controller.install([id]) };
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

function ViewChat({ chat, primary }: { chat: ScopedThreadRef; primary?: boolean }) {
  const router = useRouter();
  const gt = useGT();
  const open = () => void openModChat(router, chat);
  if (primary)
    return (
      <StoreActionButton installed={false} onClick={open}>
        {gt("Continue in chat")}
      </StoreActionButton>
    );
  return <InlineButton onClick={open}>{gt("View chat")}</InlineButton>;
}

export function ReviewedButton({ action, item }: { action: ModActionState; item: ReviewedMod }) {
  const gt = useGT();
  const chat = action.chat ?? repairChat(item);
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
              context: gt("Connect AI to finish installing {name}", { name: item.name }),
              onConnected: action.run,
            }))
        }
      >
        {gt("Connect AI")}
      </StoreActionButton>
    );
  return (
    <StoreActionButton
      installed={false}
      className="min-w-14 shrink-0"
      aria-label={gt("{action} {name}", { action: action.label, name: item.name })}
      disabled={!action.adapt && !!item.disabledReason}
      onClick={action.run}
    >
      {action.label}
    </StoreActionButton>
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
  const startedAt = useGetStage(item.appId)?.startedAt;
  const phase = useRepairPhase(chat, !!item.applying || item.phase === "building");
  return (
    <span className="inline-flex flex-wrap items-center gap-1 text-xs font-medium">
      <ReviewedProgress label={phase ?? action.label} name={item.name} onCancel={action.cancel} />
      <span className="min-w-0 text-pretty">
        {phase ?? (action.queued ? gt("Waiting for installer") : action.label)}
      </span>
      {!action.queued && <Elapsed startedAt={chat ? undefined : startedAt} />}
      {chat && <ViewChat chat={chat} />}
    </span>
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
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-xl bg-muted/50 px-4 py-3 text-sm">
      <span id={scope} className="min-w-0 flex-1 basis-48 wrap-anywhere">
        {appName && <span className="mr-2 font-medium">{appName}</span>}
        {group.map((item) => item.name).join(", ")}
      </span>
      {undoError && <span className="basis-full text-xs text-destructive">{undoError}</span>}
      <Button
        size="sm"
        variant="outline"
        aria-describedby={scope}
        disabled={controller.busy || group.some((item) => !!item.disabledReason)}
        onClick={() => void controller.undo(appId)}
      >
        {gt("Undo last change")}
      </Button>
    </div>
  );
}

export function ReviewedAction({
  item,
  controller,
  management = false,
}: {
  item: ReviewedMod;
  controller: ReviewedMods;
  management?: boolean;
}) {
  const gt = useGT();
  const action = useReviewedAction(item, controller, management)!;
  const disabled = controller.busy || !!item.disabledReason;
  const menuAction =
    management && item.installed && action.run && !action.connectAI
      ? {
          label: action.label,
          onSelect: action.run,
          disabled: action.update ? !!item.disabledReason : disabled,
        }
      : undefined;
  const menuItems = [
    ...(menuAction ? [menuAction] : []),
    ...(action.rollback ? [{ ...action.rollback, disabled }] : []),
    ...(action.remove ? [{ ...action.remove, disabled }] : []),
  ];
  const hasRepairChat = item.phase === "failed" && !!repairChat(item);
  const failure = useReviewedError(item);
  const error =
    action.pending || action.adapt
      ? undefined
      : (failure ?? action.undoError ?? (controller.error && gt("Could not load mods.")));
  return (
    <div
      className={`flex min-w-0 items-center gap-2 text-xs text-muted-foreground empty:hidden ${menuAction && !hasRepairChat ? "" : "flex-wrap"} ${error ? "basis-full" : "justify-end"}`}
      role="status"
    >
      {error ? <span className="wrap-anywhere text-destructive">{error}</span> : null}
      {(!menuAction || hasRepairChat) &&
      (!management || item.installed || item.phase !== "idle") &&
      !(item.installed && !item.updateAvailable && action.ready) ? (
        <ReviewedButton action={action} item={item} />
      ) : null}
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
