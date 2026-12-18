import type { AnyRouter } from "@tanstack/react-router";
import type { EnvironmentId, ModelSelection, ProviderInstanceId } from "@t3tools/contracts";
import type { OnboardingPlanId } from "../onboarding/simpleOnboarding.logic";

export interface ConnectAiRequest {
  readonly environmentId?: EnvironmentId;
  /** One line of context, such as "Connect AI to finish installing Notes". */
  readonly context?: string | undefined;
  /** Hand off a pending action to provider settings instead of dismissing it. */
  readonly onMoreProviders?: ((router: AnyRouter) => void) | undefined;
  /** Runs once, after the user connects an AI account. Skipped when they dismiss. */
  readonly onConnected?:
    | ((
        plan: OnboardingPlanId,
        selection: ModelSelection | null,
        instanceIdWithoutModel?: ProviderInstanceId,
      ) => void)
    | undefined;
}

type PendingConnection = ConnectAiRequest & { readonly id: number };
let nextId = 0;
let current: PendingConnection | null = null;
const listeners = new Set<() => void>();

function set(next: PendingConnection | null) {
  current = next;
  for (const listener of listeners) listener();
}

export function requestConnectAi(request: ConnectAiRequest = {}) {
  set({ ...request, id: ++nextId });
}

export function closeConnectAi() {
  set(null);
}

/** Dismisses the dialog and resumes whatever asked for AI. */
export function completeConnectAi(
  plan: OnboardingPlanId,
  selection: ModelSelection | null = null,
  request = current,
  instanceId?: ProviderInstanceId,
) {
  if (!request || request !== current) return;
  set(null);
  // The account can be ready before its models arrive.
  if (!selection && instanceId) request.onConnected?.(plan, null, instanceId);
  else request.onConnected?.(plan, selection);
}

export function subscribeConnectAi(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export const readConnectAi = () => current;
