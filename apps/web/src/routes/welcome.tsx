import { markStoreStep } from "~/lib/storeMilestones";
import { trackDesktopEvent } from "../lib/analytics";
import { useAtomValue } from "@effect/atom-react";
import { EnvironmentId } from "@t3tools/contracts";
import { createFileRoute, redirect, useLocation, useNavigate } from "@tanstack/react-router";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { WorkspaceAppAutomation } from "../components/preview/WorkspaceAppAutomation";
import { NoProjectsHero } from "../components/NoProjectsHero";
import { SimpleOnboardingPage } from "../components/onboarding/SimpleOnboardingPage";
import { useEnvironmentSettings, useUpdateEnvironmentSettings } from "../hooks/useSettings";
import {
  setExploringWithoutAI,
  finishStoreOnboarding,
  hasDesktopStore,
  readLauncherPreview,
} from "../lib/appLauncher";
import { completeOnboarding } from "../onboarding/firstRun";
import {
  resolvePreferredModelSelectionForPlan,
  type OnboardingPlanId,
} from "../onboarding/simpleOnboarding.logic";
import { useEnvironments, usePrimaryEnvironmentId } from "../state/environments";
import { EMPTY_SERVER_PROVIDERS, providersIgnoringCheckedAtAtom } from "../state/server";

const decodeEnvironmentId = Schema.decodeOption(EnvironmentId);

export const Route = createFileRoute("/welcome")({
  beforeLoad: ({ context }) => {
    const { authGateState } = context;
    if (authGateState.status !== "authenticated" && authGateState.status !== "hosted-static") {
      throw redirect({ to: "/pair", replace: true });
    }
  },
  component: WelcomeRouteView,
});

function WelcomeRouteView() {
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
  return <WelcomeEnvironmentView key={environmentId} environmentId={environmentId} />;
}

function WelcomeEnvironmentView({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const navigate = useNavigate();
  const providers =
    useAtomValue(providersIgnoringCheckedAtAtom(environmentId)) ?? EMPTY_SERVER_PROVIDERS;
  const providerInstances = useEnvironmentSettings(
    environmentId,
    (settings) => settings.providerInstances,
  );
  const updateEnvironmentSettings = useUpdateEnvironmentSettings(environmentId);

  const handleDone = async (connectedPlan?: OnboardingPlanId) => {
    const directToStore = hasDesktopStore() && readLauncherPreview();
    trackDesktopEvent(
      "onboarding.completed",
      {
        ...(connectedPlan !== undefined ? { plan: connectedPlan } : {}),
        exploredWithoutAi: connectedPlan === undefined,
        directToStore,
      },
      environmentId,
    );
    if (directToStore) {
      setExploringWithoutAI(connectedPlan === undefined);
      markStoreStep(connectedPlan ? "ai-connected" : "explore");
    }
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
    await navigate({ to: "/", hash: finishStoreOnboarding() ? "store" : "", replace: true });
  };

  // The chat shell already provides automation when Welcome is reopened inside Settings.
  return (
    <>
      <WorkspaceAppAutomation environmentId={environmentId} visibleThreadId={null} />
      <SimpleOnboardingPage
        environmentId={environmentId}
        onDone={handleDone}
        directToStore={hasDesktopStore() && readLauncherPreview()}
      />
    </>
  );
}
