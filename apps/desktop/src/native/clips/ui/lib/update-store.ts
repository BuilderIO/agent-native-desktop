import { useSyncExternalStore } from "react";
import {
  IDLE_UPDATE_STATUS,
  updateStatusFromDesktop,
  updateWantsAutoDownload,
  type UpdateStatus,
} from "./update-status.ts";

/** Source lib/updater.ts: the recorder and settings windows share these update channels. */
export type UpdatesBridge = {
  getState(): Promise<unknown>;
  check(): Promise<unknown>;
  download(): Promise<unknown>;
  install(version?: string): Promise<unknown>;
  onState(listener: (state: unknown) => void): () => void;
};

export type UpdateStore = { status: UpdateStatus; supported: boolean };

let snapshot: UpdateStore = { status: IDLE_UPDATE_STATUS, supported: false };
const listeners = new Set<() => void>();
let started = false;

function channel(): UpdatesBridge | undefined {
  return (window as unknown as { recorder?: { updates?: UpdatesBridge } }).recorder?.updates;
}

function apply(raw: unknown) {
  const status = updateStatusFromDesktop(raw);
  const supported =
    !!raw && typeof raw === "object" && (raw as { enabled?: unknown }).enabled === true;
  // Source lib/updater.ts runCheckAttempt: an offered update downloads immediately. The shell
  // runs autoDownload(false) and has no other update surface, so the popover or settings starts
  // it once; the main process refuses a second concurrent download.
  if (updateWantsAutoDownload(status) && !updateWantsAutoDownload(snapshot.status))
    void channel()
      ?.download()
      .catch(() => {});
  snapshot = { status, supported };
  for (const listener of listeners) listener();
}

/** Shared by the popover and the settings window: both read one updater status, like source. */
export function installUpdateStore() {
  if (started) return;
  const target = channel();
  if (!target) return;
  started = true;
  void target
    .getState()
    .then(apply)
    .catch(() => {});
  target.onState(apply);
}

export function getUpdateStore(): UpdateStore {
  return snapshot;
}

export function subscribeUpdateStore(listener: () => void): () => void {
  installUpdateStore();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useUpdateStore(): UpdateStore {
  return useSyncExternalStore(subscribeUpdateStore, getUpdateStore);
}
