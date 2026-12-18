import { markStoreStep } from "~/lib/storeMilestones";
import { trackDesktopEvent } from "../lib/analytics";
import { EnvironmentId } from "@t3tools/contracts";
import { createFileRoute, redirect, useLocation, useNavigate } from "@tanstack/react-router";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { FirstRunLoading } from "../components/onboarding/FirstRunGate";
import { NoProjectsHero } from "../components/NoProjectsHero";
import { SimpleOnboardingPage } from "../components/onboarding/SimpleOnboardingPage";
import { useUpdateEnvironmentSettings } from "../hooks/useSettings";
import { setExploringWithoutAI, finishStoreOnboarding } from "../lib/appLauncher";
import { completeOnboarding } from "../onboarding/firstRun";
import type { OnboardingChoice } from "../onboarding/simpleOnboarding.logic";
import { useEnvironments, usePrimaryEnvironmentId } from "../state/environments";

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

  if (waitingForCatalog) return <FirstRunLoading />;
  if (environmentId === null) return <NoProjectsHero />;
  return <WelcomeEnvironmentView key={environmentId} environmentId={environmentId} />;
}

function WelcomeEnvironmentView({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const navigate = useNavigate();
  const updateEnvironmentSettings = useUpdateEnvironmentSettings(environmentId);

  const handleDone = async (choice?: OnboardingChoice) => {
    setExploringWithoutAI(choice === undefined);
    markStoreStep(choice ? "ai-connected" : "explore");
    const saved = await completeOnboarding().then(
      () => true,
      () => false,
    );
    if (choice?.selection) {
      updateEnvironmentSettings({ defaultModelSelection: choice.selection });
    }
    await navigate({ to: "/", hash: finishStoreOnboarding() ? "store" : "", replace: true });
    if (saved) {
      trackDesktopEvent(
        "onboarding.completed",
        choice ? { plan: choice.plan, exploredWithoutAi: false } : { exploredWithoutAi: true },
        environmentId,
      );
    }
  };

  return <SimpleOnboardingPage environmentId={environmentId} onDone={handleDone} />;
}
