import type { DesktopHandoffErrorReason, EnvironmentId, PhoneSetupPlan } from "@t3tools/contracts";
import { useSyncExternalStore } from "react";

export type PhoneEditorTarget = {
  readonly environmentId: EnvironmentId;
  readonly mac: string;
  readonly appId: string;
  readonly appName: string;
  readonly openedVersion: string;
  readonly latestVersion: string;
  readonly canEdit: boolean;
  readonly online: boolean;
  readonly reopen: () => void;
};

export type PhoneEditPhase = "idle" | "sending" | "working" | "saved" | "failed" | "setup_required";

export type PhoneEditNextStep = "retry" | "reopen" | "open_chat" | "none";

export type PhoneEditError = {
  readonly reason?: DesktopHandoffErrorReason;
  readonly message: string;
  readonly nextStep: PhoneEditNextStep;
};

export type PhoneEditSession = {
  readonly phase: PhoneEditPhase;
  readonly requestId: string;
  readonly prompt?: string;
  readonly threadId?: string;
  readonly messageId?: string;
  readonly startedAt?: number;
  readonly baseVersion?: string;
  readonly savedVersion?: string;
  readonly error?: PhoneEditError | null;
  readonly setupPlan?: PhoneSetupPlan | null;
};

const targets = new Map<string, PhoneEditorTarget>();
const sessions = new Map<string, PhoneEditSession>();
const listeners = new Set<() => void>();
let requestSeq = 0;

const emit = () => {
  for (const listener of listeners) listener();
};

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

function newRequestId(): string {
  return `phone-edit-${Date.now()}-${++requestSeq}-${Math.random().toString(36).slice(2, 10)}`;
}

export function editSessionKey(environmentId: string, appId: string): string {
  return `${environmentId}\u0000${appId}`;
}

export function registerPhoneEditorTarget(baseUrl: string, target: PhoneEditorTarget) {
  targets.set(baseUrl, target);
  emit();
  return () => {
    if (targets.get(baseUrl) === target) {
      targets.delete(baseUrl);
      emit();
    }
  };
}

export const phoneEditorTarget = (baseUrl?: string) => (baseUrl ? targets.get(baseUrl) : undefined);

export const usePhoneEditorTarget = (baseUrl?: string) =>
  useSyncExternalStore(subscribe, () => phoneEditorTarget(baseUrl));

export function getPhoneEditSession(key?: string): PhoneEditSession | undefined {
  return key ? sessions.get(key) : undefined;
}

export function usePhoneEditSession(key?: string): PhoneEditSession | undefined {
  return useSyncExternalStore(subscribe, () => getPhoneEditSession(key));
}

export function ensurePhoneEditRequestId(key: string, prompt?: string): string {
  const current = sessions.get(key);
  if (
    current?.requestId &&
    current.phase !== "saved" &&
    current.phase !== "working" &&
    (prompt === undefined || current.prompt === prompt)
  ) {
    return current.requestId;
  }
  const requestId = newRequestId();
  sessions.set(key, {
    ...(current ?? { phase: "idle" }),
    requestId,
  });
  emit();
  return requestId;
}

export function beginPhoneEditSend(
  key: string,
  input: {
    readonly requestId: string;
    readonly prompt: string;
    readonly baseVersion: string;
  },
) {
  const current = sessions.get(key);
  sessions.set(key, {
    ...current,
    phase: "sending",
    requestId: input.requestId,
    prompt: input.prompt,
    baseVersion: input.baseVersion,
    error: null,
    setupPlan: null,
  });
  emit();
}

export function markPhoneEditWorking(
  key: string,
  input: {
    readonly threadId: string;
    readonly messageId?: string;
    readonly baseVersion: string;
  },
) {
  const current = sessions.get(key);
  sessions.set(key, {
    ...current,
    phase: "working",
    requestId: newRequestId(),
    threadId: input.threadId,
    ...(input.messageId ? { messageId: input.messageId } : {}),
    startedAt: Date.now(),
    baseVersion: input.baseVersion,
    error: null,
    setupPlan: null,
  });
  emit();
}

export function requirePhoneEditSetup(key: string, setupPlan: PhoneSetupPlan) {
  const current = sessions.get(key);
  sessions.set(key, {
    ...(current ?? { requestId: newRequestId() }),
    phase: "setup_required",
    setupPlan,
    error: null,
  });
  emit();
}

export function dismissPhoneEditSetup(key: string) {
  const current = sessions.get(key);
  if (!current || current.phase !== "setup_required") return;
  sessions.set(key, {
    ...current,
    phase: "idle",
    setupPlan: null,
  });
  emit();
}

export function failPhoneEditSend(key: string, error: PhoneEditError) {
  const current = sessions.get(key);
  sessions.set(key, {
    ...(current ?? { requestId: newRequestId() }),
    phase: "failed",
    error,
    setupPlan: null,
  });
  emit();
}

export function markPhoneEditSaved(key: string, savedVersion: string) {
  const current = sessions.get(key);
  if (!current) return;
  if (current.phase !== "working" && current.phase !== "sending") return;
  if (current.baseVersion === savedVersion) return;
  sessions.set(key, {
    ...current,
    phase: "saved",
    savedVersion,
    error: null,
    setupPlan: null,
  });
  emit();
}

export function notePhoneEditReopened(key: string, openedVersion: string) {
  const current = sessions.get(key);
  if (!current) return;
  if (current.phase === "saved" || current.error?.reason === "version_changed") {
    sessions.set(key, {
      ...current,
      phase: "idle",
      baseVersion: openedVersion,
      savedVersion: openedVersion,
      error: null,
    });
    emit();
  }
}

export function notePhoneEditStopped(key: string) {
  const current = sessions.get(key);
  if (!current || current.phase !== "working") return;
  sessions.set(key, {
    ...current,
    phase: "idle",
    error: null,
  });
  emit();
}

export function notePhoneEditTurnSettled(key: string, error?: PhoneEditError) {
  const current = sessions.get(key);
  if (!current || current.phase !== "working") return;
  sessions.set(key, {
    ...current,
    phase: error ? "failed" : "idle",
    error: error ?? null,
    setupPlan: null,
  });
  emit();
}
