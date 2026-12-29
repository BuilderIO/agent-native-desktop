import { rememberModelChoice } from "../modelPreference";
import { markStoreStep } from "~/lib/storeMilestones";
import { trackDesktopEvent } from "../lib/analytics";
import { useAtomValue } from "@effect/atom-react";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { createFileRoute, redirect, useLocation, useNavigate } from "@tanstack/react-router";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { useRef } from "react";

import { FirstRunLoading } from "../components/onboarding/FirstRunGate";
import { NoProjectsHero } from "../components/NoProjectsHero";
import { GoalsPage } from "../components/onboarding/GoalsPage";
import { SimpleOnboardingPage } from "../components/onboarding/SimpleOnboardingPage";
import { useClientSettings, useUpdateEnvironmentSettings } from "../hooks/useSettings";
import { setExploringWithoutAI, hasDesktopStore } from "../lib/appLauncher";
import { completeOnboarding } from "../onboarding/firstRun";
import { installableGoals } from "../onboarding/goalApps";
import { joinGoalsTest } from "../onboarding/goalsTest";
import type { OnboardingChoice } from "../onboarding/simpleOnboarding.logic";
import { getDefaultProviderInstanceModel } from "../providerInstances";
import { useEnvironments, usePrimaryEnvironmentId } from "../state/environments";
import { EMPTY_SERVER_PROVIDERS, providersIgnoringCheckedAtAtom } from "../state/server";

const canShowGoals = () => hasDesktopStore() && installableGoals().length > 0;

const COMPLETE_ONBOARDING_TIMEOUT_MS = 2_000;

const decodeEnvironmentId = Schema.decodeOption(EnvironmentId);
const decodeProviderInstanceId = Schema.decodeUnknownOption(ProviderInstanceId);

export const Route = createFileRoute("/welcome")({
  beforeLoad: ({ context, search }) => {
    const { authGateState } = context;
    if (authGateState.status !== "authenticated" && authGateState.status !== "hosted-static") {
      throw redirect({ to: "/pair", replace: true });
    }
    if (search.step === "goals" && !canShowGoals()) {
      throw redirect({ to: "/", hash: "store", replace: true });
    }
  },
  // `step` keeps the goals page through a reload, so nobody sets up twice.
  // `setup` names an agent to start setting up, as a chat banner's Set up button asks.
  validateSearch: (
    raw: Record<string, unknown>,
  ): { setup?: ProviderInstanceId | undefined; step?: "goals" | undefined } => ({
    setup: Option.getOrUndefined(decodeProviderInstanceId(raw.setup)),
    step: raw.step === "goals" ? "goals" : undefined,
  }),
  component: WelcomeRouteView,
});

function WelcomeRouteView() {
  const step = Route.useSearch({ select: (search) => search.step });
  const hash = useLocation({ select: (location) => location.hash });
  // A browser sign-in callback can return here with the environment it configured.
  const resumeEnvironmentId = hash.startsWith("agents:")
    ? Option.getOrUndefined(decodeEnvironmentId(hash.slice("agents:".length)))
    : undefined;
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const { environments, isReady } = useEnvironments();
  // Trust the id only once the catalog has it.
  const waitingForCatalog =
    !isReady && (resumeEnvironmentId !== undefined || primaryEnvironmentId === null);
  const resumeKnown =
    resumeEnvironmentId !== undefined &&
    environments.some((environment) => environment.environmentId === resumeEnvironmentId);
  const environmentId = (resumeKnown ? resumeEnvironmentId : undefined) ?? primaryEnvironmentId;

  // Switching shells can remount this outlet while the destination is still loading.
  const isWelcomeRoute = useLocation({ select: ({ pathname }) => /^\/welcome\/?$/.test(pathname) });
  if (!isWelcomeRoute || waitingForCatalog) return <FirstRunLoading />;
  if (environmentId === null) return <NoProjectsHero />;
  if (step === "goals") return <GoalsPage environmentId={environmentId} />;
  return <WelcomeEnvironmentView key={environmentId} environmentId={environmentId} />;
}

function WelcomeEnvironmentView({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const navigate = useNavigate();
  const providers =
    useAtomValue(providersIgnoringCheckedAtAtom(environmentId)) ?? EMPTY_SERVER_PROVIDERS;
  const completedAt = useClientSettings((settings) => settings.onboardingCompletedAt);
  // Kept across retries, which run after the first attempt saved the completion.
  const firstRun = useRef<boolean>(undefined);
  const reported = useRef(false);
  const updateEnvironmentSettings = useUpdateEnvironmentSettings(environmentId);

  const handleDone = async (choice?: OnboardingChoice) => {
    firstRun.current = firstRun.current ?? completedAt === null;
    setExploringWithoutAI(choice === undefined);
    markStoreStep(choice ? "ai-connected" : "explore");
    let timeoutId: number | undefined;
    const saved = await Promise.race([
      completeOnboarding().then(
        () => true,
        () => false,
      ),
      new Promise<boolean>((resolve) => {
        timeoutId = window.setTimeout(() => resolve(false), COMPLETE_ONBOARDING_TIMEOUT_MS);
      }),
    ]).finally(() => {
      if (timeoutId !== undefined) window.clearTimeout(timeoutId);
    });
    if (choice) {
      const fallbackModel = choice.selection
        ? undefined
        : getDefaultProviderInstanceModel(providers, choice.instanceId);
      const selection =
        choice.selection ??
        (fallbackModel ? { instanceId: choice.instanceId, model: fallbackModel } : null);
      if (selection) {
        updateEnvironmentSettings({ defaultModelSelection: selection });
        rememberModelChoice(selection);
      }
    }
    const test =
      choice && saved && firstRun.current && canShowGoals() ? joinGoalsTest() : undefined;
    // This is the test's exposure record, so both groups send it before anything differs.
    if (saved && !reported.current) {
      reported.current = true;
      trackDesktopEvent(
        "onboarding.completed",
        {
          source: "welcome",
          ...(choice && { plan: choice.plan }),
          exploredWithoutAi: !choice,
          ...(test?.enrolled && { onboardingGroup: test.group }),
        },
        environmentId,
      );
    }
    await navigate(
      test?.group === "goals"
        ? { to: "/welcome", search: { step: "goals" }, replace: true }
        : { to: "/", hash: hasDesktopStore() ? "store" : "", replace: true },
    );
  };

  return <SimpleOnboardingPage environmentId={environmentId} onDone={handleDone} />;
}
