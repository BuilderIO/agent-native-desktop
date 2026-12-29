import { flushSync } from "react-dom";
import type { AnyRouter } from "@tanstack/react-router";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { OnboardingPlanId } from "../onboarding/simpleOnboarding.logic";

export interface ConnectAiRequest {
  readonly reconnect?:
    | { readonly plan: "chatgpt" | "claude"; readonly instanceId: ProviderInstanceId }
    | undefined;
  readonly appId?: string | undefined;
  readonly environmentId?: EnvironmentId;
  /** One line of context, such as "Connect AI to finish installing Notes". */
  readonly context?: string | undefined;
  readonly anchor?: HTMLElement | undefined;
  readonly description?: string | undefined;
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

type PendingConnection = ConnectAiRequest & {
  readonly id: number;
  readonly pane?: HTMLDivElement | undefined;
};
// A request stays with the app that opened it. Closing the app dismisses its setup.
const panes = new Map<string, HTMLDivElement>();
export function registerConnectAiPane(appId: string, node: HTMLDivElement) {
  panes.set(appId, node);
  return () => {
    if (panes.get(appId) === node) panes.delete(appId);
    if (current?.pane === node) closeConnectAi();
  };
}
let nextId = 0;
let current: PendingConnection | null = null;
const listeners = new Set<() => void>();

// Reserve the request immediately so another Get cannot take it. Only the two
// visual consumers wait for the snapshot of the full-width setup page.
let presented: PendingConnection | null = null;
export const visibleConnectAi = () => presented;

function set(next: PendingConnection | null) {
  current = next;
  function present() {
    if (current !== next) return;
    presented = next;
    for (const listener of listeners) listener();
  }
  const pane = next?.pane;
  if (
    next?.anchor ||
    !pane ||
    !document.startViewTransition ||
    document.activeViewTransition ||
    !CSS.supports("selector(:active-view-transition-type(store-connect))") ||
    matchMedia("(prefers-reduced-motion: reduce)").matches ||
    pane.parentElement?.getClientRects().length ||
    !pane.closest("[data-launcher-surface]")?.querySelector("[data-store-steps]")
  )
    return present();
  const transition = document.startViewTransition({
    types: ["store-connect"],
    update: () => flushSync(present),
  });
  void transition.ready.catch(() => undefined);
}

export function requestConnectAi(request: ConnectAiRequest = {}) {
  set({ ...request, id: ++nextId, pane: request.appId ? panes.get(request.appId) : undefined });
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
