import { ReviewedProgress } from "./ReviewedProgress";
import { Elapsed, useGetStage, type GetStage } from "./getProgress";
import { useLocalModRefresh } from "./localModRefresh";
import { useId } from "react";
import { requestConnectAi } from "~/lib/connectAi";
import { useRouter } from "@tanstack/react-router";
import { openModChat } from "./modAppChat";
import { MOD_JOB_FAILURE_TEXT, classifyFailure } from "./modJobs";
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

export function useReviewedError(item: ReviewedMod) {
  const m = useMessages();
  const gt = useGT();
  if (item.canAdapt || item.connectAI || item.submitting) return;
  if (item.phase !== "failed") {
    if (item.installed || previewLocked(item)) return;
    if (item.phase === "idle" || item.phase === "cancelled") return item.disabledReason;
    return;
  }
  if (item.failure) return m(MOD_JOB_FAILURE_TEXT[item.failure.kind]);
  if (/needs adaptation to the current source/i.test(item.error ?? "")) return;
  const kind = classifyFailure(item.error);
  if (kind === "unsaved-edits")
    return gt("Your unsaved changes are in the way. Save or discard them, then try again.");
  if (kind === "edits-conflict")
    return gt("Your unsaved changes overlap with this update, so nothing was changed.");
  if (!item.error) return gt("The install did not finish.");
  if (/download|fetch failed|network/i.test(item.error))
    return gt("Check your connection and try again.");
  if (/[\r\n]|diff --git|@@ |\/(?:Users|home|private|tmp)\/|\S+@\S+\.\S+/.test(item.error))
    return gt("The install did not finish.");
  return item.error;
}

/**
 * The first Get of an app downloads its source and tools. This line replaces the card's own
 * description while that runs, so the card never changes size. Null for every other state.
 */
export function firstSetupNote(item: ReviewedMod, gt: ReturnType<typeof useGT>, stage?: GetStage) {
  const installing = item.operation === undefined || item.operation === "install";
  const running = item.phase === "preparing" || item.phase === "building" || !!item.submitting;
  if (!running || !item.setupGB || item.installed || !installing) return undefined;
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
  label: string;
  run?: () => void;
  pending?: boolean;
  cancel?: (() => void) | undefined;
  chat?: ReviewedMod["adaptationChat"];
  queued?: boolean;
  ready?: boolean;
  reopen?: boolean;
  adapt?: boolean;
  connectAI?: boolean | undefined;
}

export function useReviewedAction(
  item?: ReviewedMod,
  controller?: ReviewedMods,
): ModActionState | undefined {
  const gt = useGT();
  const refreshing = useLocalModRefresh((pending) => !!item && !!pending?.has(item.id));
  if (!item || !controller) return;
  const { id, phase } = item;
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
  if (item.canAdapt && !item.connectAI)
    return { label: gt("Get"), adapt: true, run: () => void controller.install([id]) };
  if (phase === "failed" || phase === "cancelled")
    return { label: gt("Retry"), connectAI: item.connectAI, run: () => void controller.retry(id) };
  if (item.reopenRequired && refreshing) return { label: gt("Refreshing…"), pending: true };
  if (item.reopenRequired) return { label: gt("Reopen to finish updating"), reopen: true };
  if (item.installed && item.updateAvailable)
    return { label: gt("Update"), run: () => void controller.update(id) };
  if (item.installed) return { label: gt("Installed"), ready: true };
  return { label: gt("Get"), run: () => void controller.install([id]) };
}

export function ReviewedButton({ action, item }: { action: ModActionState; item: ReviewedMod }) {
  const gt = useGT();
  if (action.pending) return <PendingAction action={action} name={item.name} appId={item.appId} />;
  if (!action.run) return <span>{action.label}</span>;
  return (
    <>
      {action.connectAI && (
        <InlineButton
          onClick={() =>
            requestConnectAi({
              context: gt("Connect AI to finish installing {name}", { name: item.name }),
              onConnected: action.run,
            })
          }
        >
          {gt("Connect AI")}
        </InlineButton>
      )}
      <StoreActionButton
        installed={false}
        className="min-w-14 shrink-0"
        aria-label={gt("{action} {name}", { action: action.label, name: item.name })}
        disabled={!action.adapt && !!item.disabledReason}
        onClick={action.run}
      >
        {action.label}
      </StoreActionButton>
    </>
  );
}

function PendingAction({
  action,
  name,
  appId,
}: {
  action: ModActionState;
  name: string;
  appId: string;
}) {
  const router = useRouter();
  const gt = useGT();
  const startedAt = useGetStage(appId)?.startedAt;
  const chat = action.chat;
  return (
    <span className="inline-flex flex-wrap items-center gap-1 text-xs font-medium">
      <ReviewedProgress label={action.label} name={name} onCancel={action.cancel} />
      {action.queued && <span>{action.label}</span>}
      {!action.queued && <Elapsed startedAt={startedAt} />}
      {chat && (
        <InlineButton onClick={() => void openModChat(router, chat)}>
          {gt("See progress")}
        </InlineButton>
      )}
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
  const action = useReviewedAction(item, controller)!;
  const singleUndo =
    (management || item.appId !== "t3") &&
    item.canUndo &&
    !controller.items.some((i) => i.appId === item.appId && i.canUndo && i.id !== item.id);
  const disabled = controller.busy || !!item.disabledReason;
  const failure = useReviewedError(item);
  const error =
    action.pending || action.adapt
      ? undefined
      : (failure ??
        (singleUndo ? item.undoError : undefined) ??
        (controller.error && gt("Could not load mods.")));
  return (
    <div
      className={`flex min-w-0 flex-wrap items-center gap-2 text-xs text-muted-foreground empty:hidden ${error ? "basis-full" : "justify-end"}`}
      role="status"
    >
      {error ? <span className="wrap-anywhere text-destructive">{error}</span> : null}
      {(!management || item.installed || item.phase !== "idle") &&
      !(item.installed && !item.updateAvailable && action.ready) ? (
        <ReviewedButton action={action} item={item} />
      ) : null}
      {(item.installed || singleUndo) && !action.pending && !action.adapt && !action.connectAI ? (
        <ModManageMenu
          name={item.name}
          installed={item.installed}
          disabled={disabled}
          items={[
            ...(singleUndo
              ? [{ label: gt("Undo"), onSelect: () => void controller.undo(item.appId) }]
              : []),
            ...(item.installed
              ? [{ label: gt("Remove"), onSelect: () => void controller.remove(item.id) }]
              : []),
          ]}
        />
      ) : null}
    </div>
  );
}
