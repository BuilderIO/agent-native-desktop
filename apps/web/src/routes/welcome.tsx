import { useAtomValue } from "@effect/atom-react";
import { EnvironmentId } from "@t3tools/contracts";
import { createFileRoute, redirect, useLocation, useNavigate } from "@tanstack/react-router";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { NoProjectsHero } from "../components/NoProjectsHero";
import { SimpleOnboardingPage } from "../components/onboarding/SimpleOnboardingPage";
import { useEnvironmentSettings, useUpdateEnvironmentSettings } from "../hooks/useSettings";
import { completeOnboarding } from "../onboarding/firstRun";
import {
  resolvePreferredModelSelectionForPlan,
  type OnboardingPlanId,
} from "../onboarding/simpleOnboarding.logic";
import { useEnvironments, usePrimaryEnvironmentId } from "../state/environments";
import { EMPTY_SERVER_PROVIDERS, providersIgnoringCheckedAtAtom } from "../state/server";

const decodeEnvironmentId = Schema.decodeOption(EnvironmentId);

export const Route = createFileRoute("/welcome")({
  validateSearch: (raw: Record<string, unknown>): { appsAndMods?: "1" } =>
    raw.appsAndMods === "1" || raw.appsAndMods === 1 || raw.appsAndMods === true
      ? { appsAndMods: "1" }
      : {},
  beforeLoad: ({ context }) => {
    const { authGateState } = context;
    if (authGateState.status !== "authenticated" && authGateState.status !== "hosted-static") {
      throw redirect({ to: "/pair", replace: true });
    }
  },
  component: WelcomeRouteView,
});

function WelcomeRouteView() {
  const { appsAndMods } = Route.useSearch();
  const hash = useLocation({ select: (location) => location.hash });
  // A browser sign-in callback can return here with the environment it configured.
  const resumeEnvironmentId = hash.startsWith("agents:")
    ? Option.getOrUndefined(decodeEnvironmentId(hash.slice("agents:".length)))
    : undefined;
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const { environments, isReady } = useEnvironments();
  const waitingForCatalog =
    !isReady && (resumeEnvironmentId !== undefined || primaryEnvironmentId === null);
  const resumeKnown =
    resumeEnvironmentId !== undefined &&
    environments.some((environment) => environment.environmentId === resumeEnvironmentId);
  const environmentId = (resumeKnown ? resumeEnvironmentId : undefined) ?? primaryEnvironmentId;

  if (waitingForCatalog) return null;
  if (environmentId === null) return <NoProjectsHero />;
  return (
    <WelcomeEnvironmentView
      key={environmentId}
      environmentId={environmentId}
      forceAppsAndMods={appsAndMods === "1"}
    />
  );
}

function WelcomeEnvironmentView({
  environmentId,
  forceAppsAndMods,
}: {
  readonly environmentId: EnvironmentId;
  readonly forceAppsAndMods: boolean;
}) {
  const navigate = useNavigate();
  const providers =
    useAtomValue(providersIgnoringCheckedAtAtom(environmentId)) ?? EMPTY_SERVER_PROVIDERS;
  const providerInstances = useEnvironmentSettings(
    environmentId,
    (settings) => settings.providerInstances,
  );
  const updateEnvironmentSettings = useUpdateEnvironmentSettings(environmentId);

  const handleDone = async (connectedPlan?: OnboardingPlanId) => {
    await completeOnboarding().catch(() => undefined);
    if (connectedPlan !== undefined) {
      const preferredModel = resolvePreferredModelSelectionForPlan(
        connectedPlan,
        providers,
        providerInstances,
      );
      if (preferredModel !== null) {
        updateEnvironmentSettings({ defaultModelSelection: preferredModel });
      }
    }
    await navigate({ to: "/", replace: true });
  };

  return (
    <SimpleOnboardingPage
      environmentId={environmentId}
      forceAppsAndMods={forceAppsAndMods}
      onDone={handleDone}
    />
  );
}
