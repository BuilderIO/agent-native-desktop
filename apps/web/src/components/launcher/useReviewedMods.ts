import { editorSourceById } from "@agent-native/shell/editorSources";
export type ReviewedMod = {
  id: string;
  appId: string;
  name: string;
  description: string;
  setupGB?: number;
  canAdapt?: boolean;
  installed: boolean;
  submitting?: boolean;
  operation?: "install" | "remove" | "undo";
  disabledReason?: string;
  canUndo: boolean;
  phase: "idle" | "waiting" | "preparing" | "building" | "installed" | "failed" | "cancelled";
  error?: string;
};
export type ReviewedMods = {
  items: readonly ReviewedMod[];
  busy: boolean;
  loading?: boolean;
  error?: string;
  canRetry: boolean;
  install(ids: readonly string[]): Promise<void>;
  remove(id: string): Promise<void>;
  undo(appId: string): Promise<void>;
  refresh(): Promise<void>;
  cancel(id?: string): Promise<void>;
  retry(id?: string): Promise<void>;
};

import { useSyncExternalStore } from "react";
import { msg, useMessages } from "gt-react";
import { m as message } from "~/i18n/messages";
import { noteModChanges } from "./library";
import { editorPatchIdea } from "./SourceModIdeas";
import { hasSource, source } from "./sourceClient";
import { attachModJobChat } from "./modJobChat";
import { modJobGateway, resumeModJobs } from "./modJobGateway";
import { modJobStore } from "./modJobs";

export type ReviewedStatus = Pick<
  ReviewedMods,
  "items" | "busy" | "canRetry" | "error" | "loading"
>;
type Command =
  | "reviewedList"
  | "reviewedInstall"
  | "reviewedRemove"
  | "reviewedUndo"
  | "reviewedRetry"
  | "reviewedCancel";
// A desktop restart drops installer tasks. Only offer a new install for the same
// reviewed ID, and only until a live task or a committed result supersedes it.
const interrupted = new Set<string>();
for (const job of modJobStore.list().toReversed()) {
  for (const item of job.items) {
    if (
      (job.status === "running" || job.status === "failed") &&
      item.phase !== "installed" &&
      item.phase !== "cancelled"
    )
      interrupted.add(item.id);
    else interrupted.delete(item.id);
  }
}
function recover(status: ReviewedStatus): ReviewedStatus {
  if (!interrupted.size) return status;
  let canRetry = status.canRetry;
  const items = status.items.map((item): ReviewedMod => {
    if (!interrupted.has(item.id)) return item;
    if (item.installed || item.phase !== "idle" || item.disabledReason || item.canAdapt) {
      interrupted.delete(item.id);
      return item;
    }
    canRetry = true;
    return {
      ...item,
      phase: "failed",
      operation: "install",
      error: message(msg("The install did not finish.")),
    };
  });
  return { ...status, items, canRetry };
}
const subscribers = new Set<() => void>();
let state: ReviewedStatus = { loading: true, items: [], busy: false, canRetry: false };
let sequence = 0;
let pollFailures = 0;
let timer: ReturnType<typeof setTimeout> | undefined;
function update(next: ReviewedStatus) {
  state = next;
  for (const notify of subscribers) notify();
}
function subscribe(notify: () => void) {
  subscribers.add(notify);
  if (subscribers.size === 1) {
    void refresh();
    resumeModJobs();
    window.addEventListener("launcher-source-updated", refresh);
    window.addEventListener("launcher-mods-changed", refresh);
  }
  return () => {
    subscribers.delete(notify);
    if (!subscribers.size) {
      window.removeEventListener("launcher-source-updated", refresh);
      window.removeEventListener("launcher-mods-changed", refresh);
    }
  };
}
async function request(action: Command, ids: readonly string[] = []) {
  if (!hasSource) return;
  if (
    (action === "reviewedInstall" || action === "reviewedRetry") &&
    ids.length &&
    ids.every((id) => state.items.some((item) => item.id === id && item.submitting))
  )
    return;
  const token = ++sequence;
  clearTimeout(timer);
  const wasBusy = state.busy;
  const previousItems = state.items;
  if (action === "reviewedList" && !state.items.length && !state.loading)
    update({ ...state, loading: true });
  // An explicit install (or retry of a failed one) is a job with its own conversation.
  const job =
    action === "reviewedInstall"
      ? modJobStore.begin(ids, state.items)
      : action === "reviewedRetry"
        ? modJobStore.resume(ids)
        : undefined;
  if (job) void attachModJobChat(modJobStore, job.id, modJobGateway);
  const restart = action === "reviewedRetry" && ids.length === 1 && interrupted.has(ids[0]!);
  if (action !== "reviewedList") {
    pollFailures = 0;
    const items =
      action === "reviewedInstall" || action === "reviewedRetry"
        ? previousItems.map((item) =>
            ids.includes(item.id) ? { ...item, submitting: true } : item,
          )
        : previousItems;
    update({ ...state, items, busy: true });
  }
  try {
    const { reviewedStatus } = await source({ action: restart ? "reviewedInstall" : action, ids });
    if (token !== sequence) return;
    pollFailures = 0;
    if (!reviewedStatus) {
      update({ ...state, items: previousItems, busy: wasBusy, loading: false });
      return;
    }
    if (state.busy) {
      const previous = new Map(state.items.map((item) => [item.id, item.installed]));
      noteModChanges(
        reviewedStatus.items.filter(
          (item) => previous.has(item.id) && previous.get(item.id) !== item.installed,
        ),
      );
    }
    const next = recover(reviewedStatus);
    update(next);
    modJobStore.observe(next);
    if (reviewedStatus.busy) timer = setTimeout(() => void refresh(), 600);
    else if (wasBusy || action !== "reviewedList") {
      window.dispatchEvent(new Event("launcher-mods-changed"));
    }
  } catch (error) {
    if (token !== sequence) return;
    if (job) {
      modJobStore.patch(job.id, (j) => ({ ...j, status: "failed", failure: "unknown" }));
    }
    const keepPolling = wasBusy && (action !== "reviewedList" || ++pollFailures < 5);
    update({
      ...state,
      items: previousItems,
      loading: false,
      busy: keepPolling,
      error: String(error),
    });
    if (keepPolling) {
      const delay = action === "reviewedList" ? Math.min(600 * 2 ** (pollFailures - 1), 4800) : 600;
      timer = setTimeout(() => void refresh(), delay);
    }
  }
}
const refresh = () => request("reviewedList");
const actions = {
  install: (ids: readonly string[]) => request("reviewedInstall", ids),
  remove: (id: string) => request("reviewedRemove", [id]),
  undo: (id: string) => request("reviewedUndo", [id]),
  cancel: (id?: string) => request("reviewedCancel", id ? [id] : []),
  retry: (id?: string) => request("reviewedRetry", id ? [id] : []),
  refresh,
};
const skip = () => () => {};
export function useReviewedMods(enabled = true): ReviewedMods {
  const current = useSyncExternalStore(enabled ? subscribe : skip, () => state);

  const m = useMessages();
  return {
    ...actions,
    ...current,
    items: (enabled ? current.items : []).map((item) => {
      const spec = editorSourceById(item.appId);
      const pinned = spec?.reviewedPatchSha256;
      const digest = item.id.startsWith(item.appId + ":")
        ? item.id.slice(item.appId.length + 1)
        : "";
      const idea =
        pinned && digest === pinned
          ? editorPatchIdea(item.appId)
          : spec?.additionalReviewedPatches?.some((p) => p.sha256 === digest)
            ? editorPatchIdea(item.appId, digest)
            : undefined;
      return idea
        ? { ...item, name: m(idea.name), description: m(idea.patchSummary) ?? item.description }
        : item;
    }),
  };
}
