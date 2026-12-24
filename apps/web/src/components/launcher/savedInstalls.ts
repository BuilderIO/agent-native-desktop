import type { EnvironmentId, MessageId, ScopedThreadRef, ThreadId } from "@t3tools/contracts";
import { APP_VERSION } from "~/branding";
import { randomUUID } from "~/lib/utils";

/**
 * The person's Get, kept until it ends, so quitting mid-install does not lose it. It names one app
 * or one mod and stands for that install only: finishing or cancelling removes it.
 */
export type SavedInstall = {
  id: string;
  environmentId: EnvironmentId;
  threadId: ThreadId;
  appId: string;
  modId?: string | undefined;
  name: string;
  /** The app and mod as they were at Get. A different one needs a new Get. */
  revision: string;
  /** The turn that last carried it. */
  messageId?: MessageId | undefined;
  createdAt: number;
  /** How often a restart has picked it up. */
  resumes: number;
  /** Why it ended without a turn that could say so. Shown in its chat until dismissed. */
  ended?: SavedInstallEnd | undefined;
};
export type SavedInstallEnd = "installed" | "expired" | "changed" | "stopped";
/** A record this window owns. No other window can pick it up before `release`. */
export type HeldInstall = { record: SavedInstall; release: () => void };

const PREFIX = "agent-native.savedInstall.v1.";
const LIFETIME_MS = 60 * 60_000;
const MAX_RESUMES = 3;
const NOTICE_MS = 7 * 24 * 60 * 60_000;
const ENDS: readonly unknown[] = ["installed", "expired", "changed", "stopped"];

function parse(raw: string | null): SavedInstall | undefined {
  if (!raw) return;
  try {
    const row = JSON.parse(raw) as Partial<Record<keyof SavedInstall, unknown>> | null;
    if (
      !row ||
      [row.id, row.environmentId, row.threadId, row.appId, row.name, row.revision].some(
        (value) => typeof value !== "string" || !value,
      ) ||
      typeof row.createdAt !== "number" ||
      typeof row.resumes !== "number" ||
      (row.modId !== undefined && typeof row.modId !== "string") ||
      (row.messageId !== undefined && typeof row.messageId !== "string") ||
      (row.ended !== undefined && !ENDS.includes(row.ended))
    )
      return;
    return row as SavedInstall;
  } catch {
    return;
  }
}

function read(): readonly SavedInstall[] {
  try {
    return Array.from(localStorage, (_, index) => localStorage.key(index) ?? "")
      .filter((key) => key.startsWith(PREFIX))
      .flatMap((key) => parse(localStorage.getItem(key)) ?? [])
      .sort((a, b) => a.createdAt - b.createdAt);
  } catch {
    return [];
  }
}

let rows: readonly SavedInstall[] | undefined;
const listeners = new Set<() => void>();
function changed() {
  rows = undefined;
  for (const listener of listeners) listener();
}

/** Oldest first. The same array until something changes. */
export function savedInstalls() {
  return (rows ??= read());
}

export function subscribeSavedInstalls(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

export function writeSavedInstall(record: SavedInstall) {
  try {
    localStorage.setItem(PREFIX + record.id, JSON.stringify(record));
  } catch {
    // Without storage an install still runs. It only cannot survive a restart.
  }
  changed();
}

export function forgetSavedInstall(id: string) {
  try {
    localStorage.removeItem(PREFIX + id);
  } catch {
    // Nothing was stored.
  }
  changed();
}

const locks = typeof navigator === "undefined" ? undefined : navigator.locks;

/** Null while another window owns it. The browser frees it when that window goes away. */
export function holdSavedInstall(id: string): Promise<(() => void) | null> {
  if (!locks) return Promise.resolve(() => {});
  const held = Promise.withResolvers<(() => void) | null>();
  const done = Promise.withResolvers<void>();
  void locks
    .request(PREFIX + id, { ifAvailable: true }, (lock) => {
      held.resolve(lock ? () => done.resolve() : null);
      return lock ? done.promise : undefined;
    })
    .catch(() => held.resolve(null));
  return held.promise;
}

/** Keeps a new Get. An older notice for the same target has nothing left to say. */
export async function saveInstall(
  target: Pick<SavedInstall, "appId" | "modId" | "name" | "revision">,
  thread: ScopedThreadRef,
): Promise<HeldInstall | undefined> {
  const id = randomUUID();
  const release = await holdSavedInstall(id);
  if (!release) return;
  for (const row of savedInstalls())
    if (row.ended && row.appId === target.appId && row.modId === target.modId)
      forgetSavedInstall(row.id);
  const record: SavedInstall = {
    ...target,
    id,
    environmentId: thread.environmentId,
    threadId: thread.threadId,
    createdAt: Date.now(),
    resumes: 0,
  };
  writeSavedInstall(record);
  return { record, release };
}

export function savedRevision(version: string | undefined, modId: string | undefined) {
  return JSON.stringify([APP_VERSION, version ?? null, modId ?? null]);
}

/** Why a saved Get may no longer run, or undefined while it still may. */
export function savedInstallEnd(
  record: SavedInstall,
  revision: string,
  now: number,
): SavedInstallEnd | undefined {
  const age = now - record.createdAt;
  if (age < 0 || age > LIFETIME_MS) return "expired";
  if (record.revision !== revision) return "changed";
  return record.resumes >= MAX_RESUMES ? "stopped" : undefined;
}

export function pruneSavedInstalls(now: number) {
  for (const row of savedInstalls())
    if (row.ended && now - row.createdAt > NOTICE_MS) forgetSavedInstall(row.id);
}

let quittingUntil = 0;
/** A quit ends running turns before the window goes. That must not read as the person's Stop. */
export function noteQuitting() {
  quittingUntil = Date.now() + 30_000;
}
export const isQuitting = () => Date.now() < quittingUntil;
