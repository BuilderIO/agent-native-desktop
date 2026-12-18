import { T3_APP_NAME } from "@agent-native/shell/appNames";
import { useGT } from "gt-react";
import { ChevronRightIcon } from "lucide-react";
import { type ReactNode, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { Button } from "../ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { useRouter } from "@tanstack/react-router";
import { didReloadT3, t3App, useLibrary } from "./library";
import { reopenEditor } from "./reopenEditor";
import { useLocalModRefresh } from "./localModRefresh";
import {
  clearModBatch,
  getModBatch,
  hasPendingGets,
  subscribeToGets,
  type ModBatch,
} from "./reviewedGetQueue";
import { source } from "./sourceClient";
import type { ReviewedMod } from "./useReviewedMods";

export type ModBatchEntry = {
  readonly id: string;
  readonly name: string;
  readonly state: "pending" | "installing" | "installed" | "attention" | "paused" | "cancelled";
};

function isWorkingItem(item: ReviewedMod) {
  return (
    !!item.submitting ||
    item.phase === "waiting" ||
    item.phase === "preparing" ||
    item.phase === "building"
  );
}

function reviewedItemBatchState(item: ReviewedMod): ModBatchEntry["state"] {
  if (item.phase === "waiting") return "pending";
  if (isWorkingItem(item)) return "installing";
  if (item.phase === "failed") return "attention";
  if (item.phase === "cancelled") return "cancelled";
  if (item.installed) return "installed";
  return "pending";
}

function resolveReviewedBatch(
  appId: string,
  queueBatch: ModBatch | undefined,
  items: readonly ReviewedMod[] | undefined,
): ModBatchEntry[] | undefined {
  const byId = new Map((items ?? []).filter((item) => item.appId === appId).map((i) => [i.id, i]));
  if (queueBatch) {
    const entries = queueBatch.items
      .flatMap((entry): ModBatchEntry[] => {
        const live = byId.get(entry.id);
        if (!live) return items ? [] : [entry];
        if (entry.state === "cancelled" && live.phase === "cancelled") return [entry];
        if (entry.state === "installed" && !live.installed && live.phase === "idle") {
          return [{ ...entry, state: "cancelled" }];
        }
        return [
          {
            ...entry,
            name: live.name || entry.name,
            state:
              live.phase === "idle" && !live.installed ? entry.state : reviewedItemBatchState(live),
          },
        ];
      })
      .filter((entry) => entry.state !== "cancelled");
    if (entries.length >= 2) return entries;
  }
  if (!items) return undefined;
  const candidates = items.filter(
    (item) =>
      item.appId === appId &&
      (isWorkingItem(item) || item.phase === "failed" || !!item.reopenRequired),
  );
  if (
    candidates.length >= 2 &&
    candidates.some((item) => isWorkingItem(item) || item.phase === "failed")
  ) {
    return candidates.map((item) => ({
      id: item.id,
      name: item.name,
      state: reviewedItemBatchState(item),
    }));
  }
  return undefined;
}

export function ModBatchNotice({
  entries,
  reopenAction,
  note,
}: {
  readonly entries: readonly ModBatchEntry[];
  readonly reopenAction?: ReactNode;
  readonly note?: string | undefined;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const active = entries.filter((entry) => entry.state !== "cancelled");
  if (active.length < 2) return null;
  const working = active.filter(
    (entry) => entry.state === "pending" || entry.state === "installing",
  );
  const installed = active.filter((entry) => entry.state === "installed");
  const attention = active.filter((entry) => entry.state === "attention");
  if (working.length === 0 && installed.length === 0 && attention.length === 0) return null;

  const summary =
    working.length > 0
      ? gt("Installing {current} of {total}", {
          current: Math.min(active.length, active.length - working.length + 1),
          total: active.length,
        })
      : installed.length > 0 && attention.length > 0
        ? attention.length === 1
          ? gt("{installed} installed · 1 needs attention", { installed: installed.length })
          : gt("{installed} installed · {attention} need attention", {
              installed: installed.length,
              attention: attention.length,
            })
        : installed.length > 0
          ? installed.length === 1
            ? gt("1 installed")
            : gt("{installed} installed", { installed: installed.length })
          : attention.length === 1
            ? gt("1 needs attention")
            : gt("{attention} need attention", { attention: attention.length });

  const stateLabel = (state: ModBatchEntry["state"]) => {
    switch (state) {
      case "installed":
        return gt("Installed");
      case "attention":
        return gt("Needs attention");
      case "installing":
        return gt("Installing…");
      case "pending":
        return gt("Queued");
      case "paused":
        return gt("Paused");
      case "cancelled":
        return gt("Cancelled");
    }
  };

  return (
    <div className="rounded-lg bg-muted px-3 py-2 text-sm text-foreground">
      <Collapsible open={open} onOpenChange={setOpen}>
        <div className="flex flex-wrap items-center gap-2">
          <p role="status" className="min-w-32 flex-1">
            {note ? `${summary}. ${note}` : summary}
          </p>
          <CollapsibleTrigger className="group/batch inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-muted-foreground hover:bg-background/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70">
            <ChevronRightIcon className="size-3.5 shrink-0 group-data-panel-open/batch:rotate-90" />
            {open ? gt("Hide mods") : gt("Show mods")}
          </CollapsibleTrigger>
          {working.length === 0 && reopenAction}
        </div>
        <CollapsiblePanel animate={false}>
          <ul
            aria-label={gt("Mods in this batch")}
            className="mt-2 space-y-1 border-t border-border/60 pt-2 text-xs"
          >
            {active.map((entry) => (
              <li key={entry.id} className="flex items-center justify-between gap-2">
                <span className="min-w-0 truncate text-foreground">{entry.name}</span>
                <span
                  className={
                    entry.state === "attention"
                      ? "shrink-0 text-destructive"
                      : "shrink-0 text-muted-foreground"
                  }
                >
                  {stateLabel(entry.state)}
                </span>
              </li>
            ))}
          </ul>
        </CollapsiblePanel>
      </Collapsible>
    </div>
  );
}

type Props = {
  appId: string;
  fromChat?: boolean;
  items?: readonly ReviewedMod[];
  reopenRequired?: boolean | undefined;
};

export function ModReopenNotice(props: Props) {
  return useModReopenNotice(props);
}

export function useModReopenNotice({ appId, items, reopenRequired, fromChat }: Props) {
  const gt = useGT();
  const router = useRouter();
  const { tabs } = useLibrary();
  const refreshing = useLocalModRefresh();
  const queueBatch = useSyncExternalStore(
    typeof subscribeToGets === "function" ? subscribeToGets : () => () => {},
    () => (typeof getModBatch === "function" ? getModBatch(appId) : undefined),
  );
  const isT3 = appId === t3App.id;
  // Names the reviewed change that needs a reopen, so one undone or replaced meanwhile is noticed.
  const required = reopenRequired
    ? "required"
    : (items ?? [])
        .filter((item) => item.appId === appId && item.reopenRequired)
        .map((item) => item.id)
        .join("\n");
  const latest = useRef(required);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- lets an open Reopen confirmation read the current change, and none once this notice is gone
  useLayoutEffect(() => {
    latest.current = required;
    return () => {
      latest.current = "";
    };
  });
  const pending = !!required;
  const needs = (tab: (typeof tabs)[number]) => pending || !!tab.pendingMods?.size;
  // Reopen only the tab this notice names. A photo copy keeps its only image in memory, so it
  // gets the reminder without a Reopen that would discard it.
  const stale =
    tabs.find((tab) => tab.app.id === appId && needs(tab)) ??
    (appId === "photocraft" ? tabs.find((tab) => tab.photo && needs(tab)) : undefined);
  const batchEntries = fromChat ? undefined : resolveReviewedBatch(appId, queueBatch, items);
  const canReopen = !!stale && !(refreshing && stale.pendingMods === refreshing);
  if (batchEntries) {
    const reopenAction = !canReopen ? undefined : isT3 ? (
      <ReopenT3Button onReopened={() => clearModBatch?.(appId)} />
    ) : stale.photo ? undefined : (
      <Button
        size="sm"
        onClick={() =>
          void reopenEditor(stale.app.id, stale.app.name, router, () => latest.current).then(() =>
            clearModBatch?.(appId),
          )
        }
      >
        {gt("Reopen")}
      </Button>
    );
    const note =
      canReopen && stale.photo
        ? gt("Save your work, then close and reopen {app} to apply mod changes.", {
            app: "PhotoCraft",
          })
        : undefined;
    return <ModBatchNotice entries={batchEntries} reopenAction={reopenAction} note={note} />;
  }
  if (!canReopen) return null;
  // Another mod for this app is still installing, and its change may reload the app by itself.
  // Say nothing until the whole batch has settled.
  const working = (item: ReviewedMod) => item.appId === appId && isWorkingItem(item);
  if (hasPendingGets(appId) || items?.some(working)) return null;
  if (isT3) return <ReopenT3 fromChat={!!fromChat} />;
  const id = stale.app.id;
  const name = stale.photo ? "PhotoCraft" : stale.app.name;
  if (fromChat && !stale.photo)
    return (
      <Button
        size="sm"
        variant="outline"
        onClick={() => void reopenEditor(id, name, router, () => latest.current, true)}
      >
        {gt("Open {name}", { name })}
      </Button>
    );
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-lg bg-muted px-3 py-2 text-sm text-foreground">
      <p role="status" className="min-w-32 flex-1">
        {stale.photo
          ? gt("Save your work, then close and reopen {app} to apply mod changes.", { app: name })
          : gt("Updates applied. Reopen {app} to use them.", { app: name })}
      </p>
      {!stale.photo && (
        <Button size="sm" onClick={() => void reopenEditor(id, name, router, () => latest.current)}>
          {gt("Reopen")}
        </Button>
      )}
    </div>
  );
}

function ReopenT3Button({ onReopened }: { readonly onReopened?: () => void }) {
  const gt = useGT();
  const [state, setState] = useState<"idle" | "opening" | "busy" | "failed">("idle");
  async function reopen() {
    setState("opening");
    try {
      const reply = await source({ action: "reopenT3" });
      if (!reply.reopened) {
        setState(reply.reopenBlocked ? "busy" : "failed");
        return;
      }
      didReloadT3();
      window.dispatchEvent(new Event("launcher-mods-changed"));
      onReopened?.();
      setState("idle");
    } catch {
      setState("failed");
    }
  }
  return (
    <div className="flex flex-wrap items-center gap-2">
      {state === "busy" && (
        <span className="text-xs text-muted-foreground">
          {gt("Finish active work in {appName} before reopening.", { appName: T3_APP_NAME })}
        </span>
      )}
      {state === "failed" && (
        <span className="text-xs text-destructive">
          {gt("Could not reopen this app. Try again from My Apps.")}
        </span>
      )}
      <Button size="sm" disabled={state === "opening"} onClick={() => void reopen()}>
        {state === "opening" ? gt("Reopening...") : gt("Reopen")}
      </Button>
    </div>
  );
}

function ReopenT3({ fromChat }: { fromChat: boolean }) {
  const gt = useGT();
  const [state, setState] = useState<"idle" | "opening" | "busy" | "failed">("idle");
  async function reopen() {
    setState("opening");
    try {
      const reply = await source({ action: "reopenT3" });
      if (!reply.reopened) {
        setState(reply.reopenBlocked ? "busy" : "failed");
        return;
      }
      didReloadT3();
      window.dispatchEvent(new Event("launcher-mods-changed"));
      setState("idle");
    } catch {
      setState("failed");
    }
  }
  if (fromChat && (state === "idle" || state === "opening"))
    return (
      <Button
        size="sm"
        variant="outline"
        disabled={state === "opening"}
        onClick={() => void reopen()}
      >
        {gt("Open {name}", { name: T3_APP_NAME })}
      </Button>
    );
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-lg bg-muted px-3 py-2 text-sm text-foreground">
      <p role="status" className="min-w-32 flex-1">
        {state === "busy"
          ? gt("Finish active work in {appName} before reopening.", { appName: T3_APP_NAME })
          : state === "failed"
            ? gt("Could not reopen this app. Try again from My Apps.")
            : gt("Changes saved. Reopen {appName} to apply them.", { appName: T3_APP_NAME })}
      </p>
      <Button size="sm" disabled={state === "opening"} onClick={() => void reopen()}>
        {state === "opening" ? gt("Reopening...") : gt("Reopen")}
      </Button>
    </div>
  );
}
