import type { OnboardingPlanId } from "../onboarding/simpleOnboarding.logic";

export interface ConnectAiRequest {
  /** One line of context, such as "Connect AI to finish installing Notes". */
  readonly context?: string | undefined;
  /** Runs once, after the user connects an AI account. Skipped when they dismiss. */
  readonly onConnected?: ((plan: OnboardingPlanId) => void) | undefined;
}

let current: ConnectAiRequest | null = null;
const listeners = new Set<() => void>();

function set(next: ConnectAiRequest | null) {
  current = next;
  for (const listener of listeners) listener();
}

export function requestConnectAi(request: ConnectAiRequest = {}) {
  set(request);
}

export function closeConnectAi() {
  set(null);
}

/** Dismisses the dialog and resumes whatever asked for AI. */
export function completeConnectAi(plan: OnboardingPlanId) {
  const request = current;
  set(null);
  request?.onConnected?.(plan);
}

export function subscribeConnectAi(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export const readConnectAi = () => current;
