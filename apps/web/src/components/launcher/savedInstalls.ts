import type { EnvironmentId, MessageId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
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
  /** Exactly what the desktop would have installed at Get. Without it the Get cannot continue. */
  revision?: string | undefined;
  /** The turn that last carried it. */
  messageId?: MessageId | undefined;
  createdAt: number;
  /** How often a restart has picked it up. */
  resumes: number;
  /** It waited for the person to choose an account, so no other start may choose for them. */
  needsAI?: boolean | undefined;
  /** Why it ended without a turn that could say so. Shown in its chat until dismissed. */
  ended?: SavedInstallEnd | undefined;
};
export type SavedInstallEnd = "installed" | "expired" | "changed" | "stopped";
/** A record this window owns. No other window can pick it up before `release`. */
export type HeldInstall = {
  record: SavedInstall;
  release: () => void;
  /** Set when it must not go on. Its chat then says why instead of forgetting it. */
  ended?: SavedInstallEnd;
};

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
      [row.id, row.environmentId, row.threadId, row.appId, row.name].some(
        (value) => typeof value !== "string" || !value,
      ) ||
      typeof row.createdAt !== "number" ||
      typeof row.resumes !== "number" ||
      (row.revision !== undefined && typeof row.revision !== "string") ||
      (row.modId !== undefined && typeof row.modId !== "string") ||
      (row.messageId !== undefined && typeof row.messageId !== "string") ||
      (row.needsAI !== undefined && typeof row.needsAI !== "boolean") ||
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

if (typeof window !== "undefined")
  window.addEventListener?.("storage", (event) => {
    if (event.key === null || event.key.startsWith(PREFIX)) changed();
  });

/** Straight from storage. Another window may have ended it since this one last looked. */
export function readSavedInstall(id: string) {
  try {
    return parse(localStorage.getItem(PREFIX + id));
  } catch {
    return;
  }
}

/** Oldest first. The same array until something changes. For display; decide on `readSavedInstall`. */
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

export function forgetPendingInstalls(appId: string) {
  for (const row of read()) if (row.appId === appId && !row.ended) forgetSavedInstall(row.id);
}

const owned = new Set<string>();
/** Whether this window holds it, so no other window is working on it. */
export const ownsSavedInstall = (id: string) => owned.has(id);

const locks = typeof navigator === "undefined" ? undefined : navigator.locks;

/** Null while another window owns it. The browser frees it when that window goes away. */
export function holdSavedInstall(id: string): Promise<(() => void) | null> {
  const own = (release?: () => void) => {
    owned.add(id);
    return () => {
      owned.delete(id);
      release?.();
    };
  };
  if (!locks) return Promise.resolve(own());
  const held = Promise.withResolvers<(() => void) | null>();
  const done = Promise.withResolvers<void>();
  void locks
    .request(PREFIX + id, { ifAvailable: true }, (lock) => {
      held.resolve(lock ? own(done.resolve) : null);
      return lock ? done.promise : undefined;
    })
    .catch(() => held.resolve(null));
  return held.promise;
}

/** Keeps a new Get. An older notice for the same target has nothing left to say. */
export async function saveInstall(
  target: Pick<SavedInstall, "appId" | "modId" | "name">,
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

/** What the desktop would install now, or undefined when it cannot tell. */
export async function installRevision(appId: string, modId: string | undefined) {
  try {
    const { pinnedInstall } = await import("./sourceClient");
    const pinned = await pinnedInstall(appId, modId);
    return pinned && JSON.stringify([APP_VERSION, pinned]);
  } catch {
    return;
  }
}

function expired({ createdAt }: SavedInstall, now: number) {
  const age = now - createdAt;
  return age < 0 || age > LIFETIME_MS;
}

/** A saved Get may still be waiting for its chat and revision check on restart. */
export function hasPendingModInstall(appId: string, modId: string, now: number) {
  return savedInstalls().some(
    (row) =>
      row.appId === appId &&
      row.modId === modId &&
      !row.ended &&
      !!row.revision &&
      !expired(row, now),
  );
}

/** True for a continued Get whose time ran out while it waited. Ask before each new step. */
export function expireInstall(held: HeldInstall | undefined) {
  if (!held?.record.resumes || !expired(held.record, Date.now())) return false;
  held.ended = "expired";
  return true;
}

/** How long a continued Get may still wait, or undefined for one from this start. */
export function installTimeLeft(held: HeldInstall | undefined) {
  if (held?.record.resumes) return held.record.createdAt + LIFETIME_MS - Date.now();
}

/** Asks once more as the install begins. False ends a continued Get that may no longer run. */
export async function stillChosen(held: HeldInstall | undefined) {
  if (!held?.record.resumes) return true;
  const { appId, modId, revision } = held.record;
  const same = !!revision && (await installRevision(appId, modId)) === revision;
  const latest = readSavedInstall(held.record.id);
  if (!latest || latest.ended || expireInstall(held)) return false;
  if (!same) held.ended = "changed";
  return same;
}

/** Why a saved Get may no longer run, or undefined while it still may. */
export function savedInstallEnd(
  record: SavedInstall,
  revision: string | undefined,
  now: number,
): SavedInstallEnd | undefined {
  if (expired(record, now)) return "expired";
  if (!record.revision || !revision) return "stopped";
  if (record.revision !== revision) return "changed";
  return record.resumes >= MAX_RESUMES ? "stopped" : undefined;
}

export function pruneSavedInstalls(now: number) {
  for (const row of savedInstalls())
    if (row.ended && now - row.createdAt > NOTICE_MS) forgetSavedInstall(row.id);
}

let quitting = false;
/** A quit ends running turns before the window goes. That must not read as the person's Stop. */
export function noteQuitting(next: boolean) {
  quitting = next;
}
export const isQuitting = () => quitting;
