import {
  BUILDER_PROVIDER_INSTANCE_ID,
  defaultInstanceIdForDriver,
  ProviderDriverKind,
  type ProviderInstanceConfig,
  type ProviderInstanceId,
} from "@t3tools/contracts/providerInstance";
import { type ModelSelection } from "@t3tools/contracts/modelSelection";
import {
  type ProviderAuthState,
  type ProviderInstallState,
} from "@t3tools/contracts/providerSetup";
import { type ServerProvider } from "@t3tools/contracts/server";

import { compareSemverVersions, parseSemver } from "@t3tools/shared/semver";
import { availableModelSelection } from "../lib/chatThreadActions";
import { getOnboardingProviderState } from "./providerReadiness.logic";

export type OnboardingPlanId = "chatgpt" | "claude" | "builder";

export interface OnboardingChoice {
  readonly plan: OnboardingPlanId;
  readonly instanceId: ProviderInstanceId;
  readonly selection: ModelSelection | null;
}

export type OnboardingPlanStatus =
  | "connected"
  | "needs-sign-in"
  | "not-installed"
  | "checking"
  | "update";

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
  preferred: ProviderInstanceId | undefined,
): ServerProvider | undefined {
  const candidates = providers.filter(
    (provider) => provider.driver === driver && provider.availability !== "unavailable",
  );
  const ready = candidates.filter((provider) => getOnboardingProviderState(provider) === "ready");
  const saved = candidates.find((provider) => provider.instanceId === preferred);
  if (getOnboardingProviderState(saved) === "update") return saved;
  return (
    ready.find((provider) => provider.instanceId === preferred) ??
    ready[0] ??
    candidates.find((provider) => provider.instanceId === defaultInstanceId && provider.enabled) ??
    candidates.find((provider) => provider.enabled) ??
    candidates[0]
  );
}

export function deriveOnboardingPlanSummary(
  plan: OnboardingPlanId,
  providers: ReadonlyArray<ServerProvider>,
  providerInstances: Readonly<Record<string, ProviderInstanceConfig | undefined>>,
  preferred?: ProviderInstanceId,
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
  const provider = findPlanProvider(driver, defaultInstanceId, providers, preferred);
  const readiness = getOnboardingProviderState(provider);
  const status: OnboardingPlanStatus =
    readiness === "update"
      ? "update"
      : readiness === "ready"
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

/** A channel only needs to reach one current model, not every optional model. */
export function claudeUpdateCanRunModel(provider: ServerProvider): boolean {
  const latest = provider.versionAdvisory?.latestVersion;
  if (!latest || !parseSemver(latest)) return false;
  return (
    !provider.updateRequiredModels?.length ||
    provider.updateRequiredModels.some(
      ({ minVersion }) => parseSemver(minVersion) && compareSemverVersions(latest, minVersion) >= 0,
    )
  );
}

export function sameClaudeAccount(original: ServerProvider, current: ServerProvider): boolean {
  if (
    current.driver !== "claudeAgent" ||
    current.instanceId !== original.instanceId ||
    !current.enabled ||
    current.availability === "unavailable"
  )
    return false;
  const before = original.auth;
  const after = current.auth;
  return (
    !(before.profileId && after.profileId && before.profileId !== after.profileId) &&
    !(before.workspaceId && after.workspaceId && before.workspaceId !== after.workspaceId) &&
    !(before.email && after.email && before.email.toLowerCase() !== after.email.toLowerCase())
  );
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
  summary: OnboardingPlanSummary,
  preferred: ModelSelection | null,
): ModelSelection | null {
  const { provider } = summary;
  if (summary.status !== "connected" || !provider) return null;
  const saved = availableModelSelection(preferred, provider);
  if (saved) return saved;
  const models = provider.models.filter((model) => !model.isLegacy);
  const model =
    models.find((entry) => entry.isDefault && !entry.isCustom) ??
    models.find((entry) => !entry.isCustom) ??
    models[0];
  return model ? { instanceId: provider.instanceId, model: model.slug } : null;
}
