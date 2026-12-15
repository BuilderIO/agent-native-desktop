import {
  BUILDER_PROVIDER_INSTANCE_ID,
  defaultInstanceIdForDriver,
  ProviderDriverKind,
  type ModelSelection,
  type ProviderAuthState,
  type ProviderInstallState,
  type ProviderInstanceConfig,
  type ProviderInstanceId,
  type ServerProvider,
} from "@t3tools/contracts";

import { getOnboardingProviderState } from "./providerReadiness.logic";

export type OnboardingPlanId = "chatgpt" | "claude" | "builder";

export type OnboardingPlanStatus = "connected" | "needs-sign-in" | "not-installed" | "checking";

export interface OnboardingPlanSummary {
  readonly id: OnboardingPlanId;
  readonly instanceId: ProviderInstanceId;
  readonly status: OnboardingPlanStatus;
  readonly provider: ServerProvider | undefined;
  readonly email: string | null;
}

const CODEX_DRIVER = ProviderDriverKind.make("codex");
const CLAUDE_DRIVER = ProviderDriverKind.make("claudeAgent");
const CODEX_DEFAULT_INSTANCE_ID = defaultInstanceIdForDriver(CODEX_DRIVER);
const CLAUDE_DEFAULT_INSTANCE_ID = defaultInstanceIdForDriver(CLAUDE_DRIVER);

function findPlanProvider(
  driver: ProviderDriverKind,
  defaultInstanceId: ProviderInstanceId,
  providers: ReadonlyArray<ServerProvider>,
): ServerProvider | undefined {
  return (
    providers.find(
      (provider) => provider.driver === driver && provider.enabled && provider.status === "ready",
    ) ??
    providers.find((provider) => provider.instanceId === defaultInstanceId) ??
    providers.find((provider) => provider.driver === driver)
  );
}

export function deriveOnboardingPlanSummary(
  plan: OnboardingPlanId,
  providers: ReadonlyArray<ServerProvider>,
  providerInstances: Readonly<Record<string, ProviderInstanceConfig | undefined>>,
): OnboardingPlanSummary {
  if (plan === "builder") {
    const provider = providers.find(
      (candidate) => candidate.instanceId === BUILDER_PROVIDER_INSTANCE_ID,
    );
    const configured = providerInstances[BUILDER_PROVIDER_INSTANCE_ID] !== undefined;
    const status: OnboardingPlanStatus =
      provider?.enabled && provider.status === "ready"
        ? "connected"
        : configured && provider === undefined
          ? "checking"
          : "not-installed";
    return {
      id: "builder",
      instanceId: BUILDER_PROVIDER_INSTANCE_ID,
      status,
      provider,
      email: provider?.auth.email?.trim() || null,
    };
  }

  const driver = plan === "chatgpt" ? CODEX_DRIVER : CLAUDE_DRIVER;
  const defaultInstanceId =
    plan === "chatgpt" ? CODEX_DEFAULT_INSTANCE_ID : CLAUDE_DEFAULT_INSTANCE_ID;
  const provider = findPlanProvider(driver, defaultInstanceId, providers);
  const readiness = getOnboardingProviderState(provider);
  const status: OnboardingPlanStatus =
    readiness === "ready"
      ? "connected"
      : readiness === "signIn"
        ? "needs-sign-in"
        : readiness === "checking"
          ? "checking"
          : "not-installed";

  return {
    id: plan,
    instanceId: provider?.instanceId ?? defaultInstanceId,
    status,
    provider,
    email: provider?.auth.email?.trim() || null,
  };
}

/**
 * The state of the sign-in attempt this page started. `seen` is the last state shown for it: a
 * stream that reported the attempt and now reports idle belongs to a restarted server, so the
 * attempt is lost. An idle that arrives first is the state from before the start.
 */
export function currentOnboardingAuth(
  started: ProviderAuthState | null,
  streamed: ProviderAuthState | null,
  seen: ProviderAuthState | null = null,
): ProviderAuthState | null {
  if (started === null) return null;
  if (streamed?.flowId === started.flowId) return streamed;
  if (seen?.flowId !== started.flowId) return started;
  if (seen.phase === "succeeded" || seen.phase === "failed" || seen.phase === "cancelled") {
    return seen;
  }
  if (streamed?.phase !== "idle") return started;
  return { ...seen, phase: "failed", message: null, authorizationUrl: null, interaction: null };
}

export function formatInstallProgressPercent(state: ProviderInstallState | null): number | null {
  if (state === null) return null;
  if (state.phase === "verifying") return 98;
  if (state.phase === "succeeded") return 100;
  if (state.phase !== "downloading" && state.phase !== "extracting") return null;
  if (state.totalBytes === null || state.totalBytes <= 0) return null;
  return Math.max(0, Math.min(99, Math.round((state.downloadedBytes / state.totalBytes) * 100)));
}

export function resolvePreferredModelSelectionForPlan(
  plan: OnboardingPlanId,
  providers: ReadonlyArray<ServerProvider>,
  providerInstances: Readonly<Record<string, ProviderInstanceConfig | undefined>>,
): ModelSelection | null {
  const summary = deriveOnboardingPlanSummary(plan, providers, providerInstances);
  const provider = summary.provider;
  if (!provider || provider.status !== "ready" || !provider.enabled) return null;
  const model = provider.models.find((entry) => !entry.isCustom) ?? provider.models[0];
  if (!model) return null;
  return {
    instanceId: provider.instanceId,
    model: model.slug,
  };
}
