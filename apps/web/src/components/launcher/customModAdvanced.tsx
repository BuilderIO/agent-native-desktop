import { useGT } from "gt-react";
import { DownloadIcon, FileDiffIcon, RotateCcwIcon, SlidersHorizontalIcon } from "lucide-react";
import { Children, useEffect, useSyncExternalStore, type ReactNode } from "react";
import { useStableCallback } from "~/hooks/useStableCallback";
import { MenuItem, MenuSub, MenuSubPopup, MenuSubTrigger } from "../ui/menu";

export type AdvancedAction = "latest" | "review" | "restore";
type Entry = {
  readonly action: AdvancedAction;
  readonly run: () => void;
  readonly updating?: boolean;
};

const registry = new Map<string, readonly Entry[]>();
const listeners = new Set<() => void>();
const none: readonly Entry[] = [];

/** A mod surface lends its rare actions to the app's single `...` menu. */
export function registerAdvancedActions(appId: string, entries: readonly Entry[]) {
  registry.set(appId, entries);
  for (const listener of listeners) listener();
  return () => {
    if (registry.get(appId) !== entries) return;
    registry.delete(appId);
    for (const listener of listeners) listener();
  };
}

/** Whether the app has lent this action to its `...` menu. */
export function hasAdvancedAction(appId: string, action: AdvancedAction) {
  return !!registry.get(appId)?.some((entry) => entry.action === action);
}

/** Runs a lent action as the `...` menu would. Returns false when the app has not lent it. */
export function runAdvancedAction(appId: string, action: AdvancedAction) {
  const entry = registry.get(appId)?.find((candidate) => candidate.action === action);
  entry?.run();
  return !!entry;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useAdvancedActions(appId: string) {
  return useSyncExternalStore(subscribe, () => registry.get(appId) ?? none);
}

const icons = { latest: DownloadIcon, review: FileDiffIcon, restore: RotateCcwIcon };

export function AdvancedMenuItems({
  appId,
  children,
}: {
  readonly appId: string;
  readonly children?: ReactNode;
}) {
  const gt = useGT();
  const actions = useAdvancedActions(appId);
  const entries = actions.filter(({ action }) => appId !== "t3" || action !== "latest");
  if (!entries.length && !Children.toArray(children).length) return null;
  const labels: Record<AdvancedAction, string> = {
    latest: gt("Get latest version"),
    review: gt("Review changes"),
    restore: gt("Restore previous version"),
  };
  return (
    <MenuSub>
      <MenuSubTrigger>
        <SlidersHorizontalIcon />
        {gt("Advanced")}
      </MenuSubTrigger>
      <MenuSubPopup>
        {entries.map(({ action, run }) => {
          const Icon = icons[action];
          return (
            <MenuItem key={action} onClick={run}>
              <Icon />
              {labels[action]}
            </MenuItem>
          );
        })}
        {children}
      </MenuSubPopup>
    </MenuSub>
  );
}

/** Lends the given actions to the app's `...` menu for as long as it is mounted. */
export function LendAdvancedActions({
  appId,
  latest,
  review,
  restore,
}: {
  readonly appId: string;
  readonly latest?: (() => void) | undefined;
  readonly review?: (() => void) | undefined;
  readonly restore?: (() => void) | undefined;
}) {
  const runLatest = useStableCallback(() => latest?.());
  const runReview = useStableCallback(() => review?.());
  const runRestore = useStableCallback(() => restore?.());
  const hasLatest = !!latest;
  const hasReview = !!review;
  const hasRestore = !!restore;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The app's single `...` menu lives in the tab bar, so lend it these rare actions.
  useEffect(
    () =>
      registerAdvancedActions(appId, [
        ...(hasLatest ? [{ action: "latest" as const, run: runLatest }] : []),
        ...(hasReview ? [{ action: "review" as const, run: runReview }] : []),
        ...(hasRestore ? [{ action: "restore" as const, run: runRestore }] : []),
      ]),
    [appId, hasLatest, hasReview, hasRestore, runLatest, runReview, runRestore],
  );
  return null;
}
