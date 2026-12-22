import type { DesktopHandoffErrorReason, EnvironmentId, PhoneSetupPlan } from "@t3tools/contracts";
import { useSyncExternalStore } from "react";

export type PhoneEditorTarget = {
  readonly environmentId: EnvironmentId;
  readonly mac: string;
  readonly appId: string;
  readonly appName: string;
  readonly openedVersion: string;
  readonly latestVersion: string;
  readonly savedByMessageId?: string;
  readonly canEdit: boolean;
  readonly phoneApprovalAllowed?: boolean;
  readonly online: boolean;
  readonly reopen: () => void;
};

export type PhoneEditPhase =
  | "idle"
  | "sending"
  | "working"
  | "saved"
  | "no_save"
  | "waiting_input"
  | "failed"
  | "setup_required";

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
  readonly baseVersion?: string;
  readonly savedVersion?: string;
  readonly summary?: string | null;
  readonly error?: PhoneEditError | null;
  readonly setupPlan?: PhoneSetupPlan | null;
};

/** Single capability predicate shared by the bottom bar and edit drawer: live target always wins. */
export function isMacAppEditable(
  target: PhoneEditorTarget | undefined,
  fallbackCanEdit: boolean | undefined,
): boolean {
  if (target !== undefined) return target.canEdit === true;
  return fallbackCanEdit === true;
}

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

/** Records the attempted prompt and requestId before validation so Try again never repeats an earlier prompt. */
export function recordPhoneEditAttempt(
  key: string,
  input: {
    readonly requestId: string;
    readonly prompt: string;
    readonly baseVersion?: string;
  },
) {
  const current = sessions.get(key);
  sessions.set(key, {
    ...(current ?? { phase: "idle" }),
    requestId: input.requestId,
    prompt: input.prompt,
    ...(input.baseVersion !== undefined ? { baseVersion: input.baseVersion } : {}),
    summary: null,
    error: null,
  });
  emit();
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
    summary: null,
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
    baseVersion: input.baseVersion,
    summary: null,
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
    summary: null,
    error,
    setupPlan: null,
  });
  emit();
}

/** Credits "Saved" only when the Mac confirms this phone edit's exact messageId saved the new version. */
export function markPhoneEditSaved(key: string, savedVersion: string, savedByMessageId?: string) {
  const current = sessions.get(key);
  if (!current) return;
  if (current.phase !== "working" && current.phase !== "sending") return;
  if (current.baseVersion === savedVersion) return;
  if (!current.messageId || savedByMessageId !== current.messageId) return;
  sessions.set(key, {
    ...current,
    phase: "saved",
    savedVersion,
    summary: null,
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
      phase: "idle",
      requestId: newRequestId(),
      ...(current.threadId ? { threadId: current.threadId } : {}),
      baseVersion: openedVersion,
      savedVersion: openedVersion,
      summary: null,
      error: null,
    });
    emit();
  }
}

export function notePhoneEditStopped(key: string) {
  const current = sessions.get(key);
  if (!current || (current.phase !== "working" && current.phase !== "waiting_input")) return;
  sessions.set(key, {
    ...current,
    phase: "idle",
    summary: null,
    error: null,
  });
  emit();
}

export type PhoneEditRunOutcome =
  | { readonly kind: "waiting_input"; readonly summary?: string }
  | { readonly kind: "no_save"; readonly summary?: string }
  | { readonly kind: "stopped" }
  | { readonly kind: "failed"; readonly error: PhoneEditError };

export function notePhoneEditRunOutcome(key: string, outcome: PhoneEditRunOutcome) {
  const current = sessions.get(key);
  if (!current || (current.phase !== "working" && current.phase !== "waiting_input")) return;
  if (outcome.kind === "waiting_input") {
    if (current.phase === "waiting_input" && current.summary === (outcome.summary ?? null)) return;
    sessions.set(key, {
      ...current,
      phase: "waiting_input",
      summary: outcome.summary ?? null,
      error: null,
    });
    emit();
    return;
  }
  if (outcome.kind === "no_save") {
    sessions.set(key, {
      ...current,
      phase: "no_save",
      summary: outcome.summary ?? null,
      error: null,
    });
    emit();
    return;
  }
  if (outcome.kind === "stopped") {
    sessions.set(key, {
      ...current,
      phase: "idle",
      summary: null,
      error: null,
    });
    emit();
    return;
  }
  sessions.set(key, {
    ...current,
    phase: "failed",
    summary: null,
    error: outcome.error,
    setupPlan: null,
  });
  emit();
}
