import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import {
  ProviderDriverKind,
  type EnvironmentId,
  type ProviderAuthState,
  type ProviderInstanceConfig,
  type ServerProvider,
} from "@t3tools/contracts";
import { isLoopbackHost } from "@t3tools/shared/preview";
import { T, useGT, useMessages } from "gt-react";
import {
  ArrowLeftIcon,
  CheckCircle2Icon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  ExternalLinkIcon,
} from "lucide-react";
import { useEffect, useEffectEvent, useId, useRef, useState, type ReactNode } from "react";

import {
  desktopWorkspaces,
  resolveWorkspaceApps,
  setPinnedApps,
  DESKTOP_ORIGIN_ALLOWLIST,
} from "@agent-native/shell";
import { isElectron } from "../../env";
import {
  useEnvironmentSettings,
  usePersistEnvironmentProviderInstanceMutation,
  useUpdateEnvironmentSettings,
} from "../../hooks/useSettings";
import { m as resolveMessage } from "../../i18n/messages";
import { cn } from "../../lib/utils";
import { workspaceAreaProps } from "../../lib/workspaceFocus";
import { ensureLocalApi } from "../../localApi";
import {
  currentOnboardingAuth,
  deriveOnboardingPlanSummary,
  formatInstallProgressPercent,
  type OnboardingPlanId,
  type OnboardingPlanSummary,
} from "../../onboarding/simpleOnboarding.logic";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { useEnvironmentHttpBaseUrl } from "../../state/environments";
import { useServerConfigs } from "../../state/entities";
import { isMacPlatform } from "../../lib/utils";
import { useEnvironmentQuery } from "../../state/query";
import {
  EMPTY_SERVER_PROVIDERS,
  providersIgnoringCheckedAtAtom,
  serverEnvironment,
} from "../../state/server";
import { readPreparedConnection } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { waitForQuerySettled } from "../../state/waitForQuerySettled";
import { BuilderIO, ClaudeAI, OpenAI } from "../Icons";
import {
  readCodexSetupMode,
  settleAuthorizationPage,
  settleProviderInstall,
} from "../settings/CodexSetupSection.logic";
import { ComputerUseOnboardingStep } from "./ComputerUseOnboardingStep";
import { OnboardingAppsStep } from "./OnboardingAppsStep";
import { OnboardingModsStep } from "./OnboardingModsStep";
import {
  DEFAULT_SELECTED_APP_IDS,
  DEFAULT_SELECTED_MOD_IDS,
  filterStarterModsForApps,
  hasSelectedAlphaApp,
} from "./starterCatalog";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { SidebarInset } from "../ui/sidebar";
import { Spinner } from "../ui/spinner";
import { WorkspacePageHeader } from "../WorkspacePageHeader";

const CODEX_DRIVER = ProviderDriverKind.make("codex");
const PROVIDER_CHECK_TIMEOUT_MS = 30_000;

const isLoopbackUrl = (url: string | null) => url !== null && isLoopbackHost(new URL(url).hostname);

const prefersClientCallback = (local: boolean) => !local || window.desktopBridge !== undefined;

function AgentNativeMark({ className }: { readonly className?: string }) {
  return (
    <svg
      viewBox="0 0 114 66"
      fill="none"
      aria-hidden="true"
      className={cn("text-foreground", className)}
    >
      <path
        d="M24.5537 65.7695H0L15.0859 39.4619L37.708 0L60.4912 39.4619H39.6396L24.5537 65.7695Z"
        fill="currentColor"
      />
      <path
        d="M89.446 0H114L76.2921 65.7704H51.7383L89.446 0Z"
        fill="currentColor"
        fillOpacity="0.45"
      />
    </svg>
  );
}

function StepIndicator({ current, total }: { readonly current: number; readonly total: number }) {
  return (
    <div className="mb-6 flex items-center justify-center gap-1.5" aria-hidden="true">
      {Array.from({ length: total }, (_, index) => {
        const active = index === current;
        const done = index < current;
        return (
          <span
            key={index}
            className={cn(
              "h-1 rounded-full transition-all duration-200",
              active ? "w-7 bg-foreground" : done ? "w-4 bg-foreground/35" : "w-4 bg-border",
            )}
          />
        );
      })}
    </div>
  );
}

function PlanIcon({
  plan,
  size = "md",
}: {
  readonly plan: OnboardingPlanId;
  readonly size?: "md" | "lg";
}) {
  const iconClass = size === "lg" ? "size-7" : "size-5";
  const boxClass = size === "lg" ? "size-14 rounded-2xl" : "size-11 rounded-xl";
  return (
    <span
      className={cn(
        "flex shrink-0 items-center justify-center border border-border/70 bg-background shadow-xs",
        boxClass,
      )}
    >
      {plan === "chatgpt" ? (
        <OpenAI className={cn(iconClass, "text-foreground")} aria-hidden="true" />
      ) : plan === "claude" ? (
        <ClaudeAI className={iconClass} aria-hidden="true" />
      ) : (
        <BuilderIO className={cn(iconClass, "text-foreground")} aria-hidden="true" />
      )}
    </span>
  );
}

function usePlanCopy(plan: OnboardingPlanId) {
  const gt = useGT();
  if (plan === "chatgpt") {
    return {
      buttonTitle: gt("ChatGPT plan"),
      shortName: "ChatGPT",
      subtitle: gt("Use your ChatGPT Plus, Pro, or Team subscription"),
      settingUp: gt("Setting up ChatGPT..."),
      signInHeading: gt("Sign in with ChatGPT"),
      connectedText: gt("ChatGPT is ready to use."),
    };
  }
  if (plan === "claude") {
    return {
      buttonTitle: gt("Claude plan"),
      shortName: "Claude",
      subtitle: gt("Use your Claude Pro, Max, or Team subscription"),
      settingUp: gt("Setting up Claude..."),
      signInHeading: gt("Sign in with Claude"),
      connectedText: gt("Claude is ready to use."),
    };
  }
  return {
    buttonTitle: gt("Builder"),
    shortName: "Builder",
    subtitle: gt("Sign in with your Builder.io account"),
    settingUp: gt("Setting up Builder..."),
    signInHeading: gt("Sign in with Builder"),
    connectedText: gt("Builder is ready to use."),
  };
}

interface SimpleOnboardingPageProps {
  readonly environmentId: EnvironmentId;
  readonly forceAppsAndMods?: boolean;
  readonly onDone: (connectedPlan?: OnboardingPlanId) => void | Promise<void>;
}

type OnboardingStage = "plan" | "apps" | "mods" | "computer-use";

function appsAndModsQueryRequested(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return new URLSearchParams(window.location.search).get("appsAndMods") === "1";
  } catch {
    return false;
  }
}

export function SimpleOnboardingPage({
  environmentId,
  forceAppsAndMods = false,
  onDone,
}: SimpleOnboardingPageProps) {
  const gt = useGT();
  const contentArea = workspaceAreaProps("welcome", 1, gt("Get started"));
  const providers =
    useAtomValue(providersIgnoringCheckedAtAtom(environmentId)) ?? EMPTY_SERVER_PROVIDERS;
  const providerInstances = useEnvironmentSettings(
    environmentId,
    (settings) => settings.providerInstances,
  );
  const enableAppsAndModsFlag = useEnvironmentSettings(
    environmentId,
    (settings) => settings.enableAppsAndModsOnboarding,
  );
  const existingStarterMods = useEnvironmentSettings(
    environmentId,
    (settings) => settings.enabledStarterMods,
  );
  const pausedStarterMods = useEnvironmentSettings(
    environmentId,
    (settings) => settings.pausedStarterMods,
  );
  const updateEnvironmentSettings = useUpdateEnvironmentSettings(environmentId);
  const appsAndModsEnabled =
    forceAppsAndMods || enableAppsAndModsFlag || appsAndModsQueryRequested();

  const [stage, setStage] = useState<OnboardingStage>("plan");
  const [connectedPlan, setConnectedPlan] = useState<OnboardingPlanId | undefined>(undefined);
  // Keep callback listeners and auth subscriptions mounted when the user leaves a plan.
  const [startedCliPlans, setStartedCliPlans] = useState<ReadonlySet<OnboardingPlanId>>(
    () => new Set(),
  );
  const [activePlan, setActivePlan] = useState<OnboardingPlanId | null>(null);
  const [finishing, setFinishing] = useState(false);
  const [savingMods, setSavingMods] = useState(false);
  const [selectedAppIds, setSelectedAppIds] = useState<ReadonlySet<string>>(
    () => new Set(DEFAULT_SELECTED_APP_IDS),
  );
  const [selectedModIds, setSelectedModIds] = useState<ReadonlySet<string>>(
    () =>
      new Set(
        existingStarterMods.length > 0 || pausedStarterMods.length > 0
          ? existingStarterMods
          : DEFAULT_SELECTED_MOD_IDS,
      ),
  );
  const computerUseServed =
    useServerConfigs().get(environmentId)?.environment.capabilities.computerUse === true;
  const computerUseUnasked = useEnvironmentSettings(
    environmentId,
    (settings) => settings.enableComputerUse && !settings.computerUseOnboardingCompleted,
  );
  const offerComputerUse =
    isElectron && isMacPlatform(navigator.platform) && computerUseServed && computerUseUnasked;

  const chatgpt = deriveOnboardingPlanSummary("chatgpt", providers, providerInstances);
  const claude = deriveOnboardingPlanSummary("claude", providers, providerInstances);
  const builder = deriveOnboardingPlanSummary("builder", providers, providerInstances);
  const summaries: ReadonlyArray<OnboardingPlanSummary> = [chatgpt, claude, builder];
  const firstConnected = summaries.find((item) => item.status === "connected");

  const pinSelectedApps = () => {
    const includeAlpha = hasSelectedAlphaApp(selectedAppIds);
    const allResolved = resolveWorkspaceApps(
      desktopWorkspaces(true),
      DESKTOP_ORIGIN_ALLOWLIST,
    ).entries;
    const pinnedEntries = allResolved.filter(
      (entry) => entry.catalogId !== undefined && selectedAppIds.has(entry.catalogId),
    );
    if (pinnedEntries.length > 0) {
      setPinnedApps(pinnedEntries);
    }
    if (includeAlpha) updateEnvironmentSettings({ showLabsApps: true });
  };

  const completeAll = async (plan?: OnboardingPlanId, skipComputerUse = false) => {
    if (finishing) return;
    if (!skipComputerUse && plan !== undefined && offerComputerUse && stage !== "computer-use") {
      setConnectedPlan(plan);
      setStage("computer-use");
      return;
    }
    setFinishing(true);
    await onDone(plan);
  };

  const finishAppsAndMods = (applyMods: boolean) => {
    if (savingMods || finishing) return;
    if (!applyMods) {
      pinSelectedApps();
      void completeAll(connectedPlan);
      return;
    }
    const visibleIds = new Set(filterStarterModsForApps(selectedAppIds).map((mod) => mod.id));
    const enabled = [
      ...existingStarterMods.filter((id) => !visibleIds.has(id)),
      ...[...selectedModIds].filter((id) => visibleIds.has(id)),
    ];
    const enabledIds = new Set(enabled);
    setSavingMods(true);
    updateEnvironmentSettings(
      {
        enabledStarterMods: enabled,
        pausedStarterMods: pausedStarterMods.filter((id) => !enabledIds.has(id)),
      },
      {
        onFailed: () => setSavingMods(false),
        onSaved: () => {
          setSavingMods(false);
          pinSelectedApps();
          void completeAll(connectedPlan);
        },
      },
    );
  };

  const advanceAfterPlan = (plan?: OnboardingPlanId) => {
    if (appsAndModsEnabled) {
      setConnectedPlan(plan);
      setActivePlan(null);
      setStage("apps");
      return;
    }
    void completeAll(plan);
  };

  const handleSelectPlan = (summary: OnboardingPlanSummary) => {
    if (summary.status === "connected") {
      advanceAfterPlan(summary.id);
      return;
    }
    if (summary.id !== "builder") {
      setStartedCliPlans((plans) => new Set(plans).add(summary.id));
    }
    setActivePlan(summary.id);
  };

  const toggleApp = (catalogId: string) => {
    setSelectedAppIds((prev) => {
      const next = new Set(prev);
      if (next.has(catalogId)) next.delete(catalogId);
      else next.add(catalogId);
      return next;
    });
  };

  const toggleMod = (modId: string) => {
    setSelectedModIds((prev) => {
      const next = new Set(prev);
      if (next.has(modId)) next.delete(modId);
      else next.add(modId);
      return next;
    });
  };

  const availableModsCount = filterStarterModsForApps(selectedAppIds).length;
  const containerWidthClass =
    stage === "mods"
      ? availableModsCount >= 3
        ? "max-w-3xl"
        : "max-w-xl"
      : stage === "apps"
        ? "max-w-xl"
        : "max-w-md";
  const stepIndex = stage === "plan" ? 0 : stage === "apps" ? 1 : 2;

  return (
    <SidebarInset
      {...contentArea}
      role="main"
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
    >
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto bg-background">
        {isElectron ? <WorkspacePageHeader electron /> : null}
        <div className="flex flex-1 flex-col items-center justify-center px-6 py-10">
          <div className={cn("w-full transition-[max-width] duration-200", containerWidthClass)}>
            {appsAndModsEnabled && stage !== "computer-use" && activePlan === null ? (
              <StepIndicator current={stepIndex} total={3} />
            ) : null}

            <div className="flex flex-col items-center text-center">
              {stage === "plan" ? (
                <div className="mb-5 flex size-12 items-center justify-center rounded-2xl border border-border/70 bg-card shadow-xs">
                  <AgentNativeMark className="h-4.5 w-auto" />
                </div>
              ) : null}
              {stage === "computer-use" ? (
                <>
                  <h1 className="text-2xl font-semibold tracking-tight text-foreground">
                    <T>Let agents use your Mac</T>
                  </h1>
                  <p className="mt-1.5 text-sm text-muted-foreground">
                    <T>Optional. Agents ask before they start, and you can stop them anytime.</T>
                  </p>
                </>
              ) : stage === "apps" ? (
                <>
                  <h1 className="text-2xl font-semibold tracking-tight text-foreground">
                    <T>Pick your apps</T>
                  </h1>
                  <p className="mt-1.5 text-sm text-muted-foreground">
                    <T>
                      Each app is yours to customize any way you like. Prompt your agent to change
                      anything anytime.
                    </T>
                  </p>
                </>
              ) : stage === "mods" ? (
                <>
                  <h1 className="text-2xl font-semibold tracking-tight text-foreground">
                    <T>Start with a few mods</T>
                  </h1>
                  <p className="mt-1.5 text-sm text-muted-foreground">
                    <T>
                      Save starter mods to your Mod Store. App behavior will be available when the
                      mod runtime ships.
                    </T>
                  </p>
                </>
              ) : activePlan === null ? (
                <>
                  <h1 className="text-2xl font-semibold tracking-tight text-foreground">
                    <T>Connect your AI accounts</T>
                  </h1>
                  <p className="mt-1.5 text-sm text-muted-foreground">
                    <T>Connect an account to start chatting. You can connect more than one.</T>
                  </p>
                </>
              ) : null}
            </div>

            {stage === "computer-use" ? (
              <ComputerUseOnboardingStep
                environmentId={environmentId}
                busy={finishing}
                onDone={() => void completeAll(connectedPlan, true)}
              />
            ) : stage === "apps" ? (
              <OnboardingAppsStep
                selectedAppIds={selectedAppIds}
                busy={finishing}
                onToggleApp={toggleApp}
                onBack={() => setStage("plan")}
                onContinue={() => setStage("mods")}
                onSkip={() => finishAppsAndMods(false)}
              />
            ) : stage === "mods" ? (
              <OnboardingModsStep
                selectedAppIds={selectedAppIds}
                selectedModIds={selectedModIds}
                busy={finishing || savingMods}
                onToggleMod={toggleMod}
                onBack={() => setStage("apps")}
                onFinish={() => finishAppsAndMods(true)}
                onSkip={() => finishAppsAndMods(false)}
              />
            ) : activePlan === null ? (
              <div className="mt-7 flex flex-col gap-3">
                {summaries.map((summary) => (
                  <PlanChoiceButton
                    key={summary.id}
                    summary={summary}
                    disabled={finishing}
                    onClick={() => handleSelectPlan(summary)}
                  />
                ))}

                <div
                  className={cn(
                    "mt-4 flex items-center gap-2",
                    firstConnected ? "justify-end" : "justify-center",
                  )}
                >
                  {firstConnected ? (
                    <Button
                      size="lg"
                      variant="contrast"
                      disabled={finishing}
                      onClick={() => advanceAfterPlan(firstConnected.id)}
                    >
                      {appsAndModsEnabled ? <T>Continue</T> : <T>Start chatting</T>}
                    </Button>
                  ) : (
                    <Button
                      size="xs"
                      variant="ghost-subtle"
                      disabled={finishing}
                      onClick={() => advanceAfterPlan(undefined)}
                    >
                      <T>Skip for now</T>
                    </Button>
                  )}
                </div>
              </div>
            ) : activePlan === "builder" ? (
              <div className="mt-6">
                <BuilderConnectStep
                  environmentId={environmentId}
                  summary={builder}
                  onBack={() => setActivePlan(null)}
                  onConnected={() => advanceAfterPlan("builder")}
                />
              </div>
            ) : null}
            {(
              [
                ["chatgpt", chatgpt],
                ["claude", claude],
              ] as const
            ).map(([plan, summary]) => {
              if (!startedCliPlans.has(plan)) return null;
              return (
                <div
                  key={plan + ":" + summary.instanceId}
                  className="mt-6"
                  hidden={stage !== "plan" || activePlan !== plan}
                >
                  <CliPlanConnectStep
                    environmentId={environmentId}
                    plan={plan}
                    summary={summary}
                    instanceConfig={providerInstances[summary.instanceId]}
                    onBack={() => setActivePlan(null)}
                    onCancel={() => {
                      setStartedCliPlans((plans) => {
                        const remaining = new Set(plans);
                        remaining.delete(plan);
                        return remaining;
                      });
                      setActivePlan(null);
                    }}
                    onConnected={() => advanceAfterPlan(plan)}
                    onChooseAnother={() => setActivePlan(null)}
                  />
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </SidebarInset>
  );
}

function PlanChoiceButton({
  summary,
  disabled,
  onClick,
}: {
  readonly summary: OnboardingPlanSummary;
  readonly disabled: boolean;
  readonly onClick: () => void;
}) {
  const gt = useGT();
  const copy = usePlanCopy(summary.id);
  const connected = summary.status === "connected";

  return (
    <button
      type="button"
      disabled={disabled}
      data-onboarding-plan={summary.id}
      onClick={onClick}
      className={cn(
        "group flex w-full cursor-pointer items-center gap-4 rounded-2xl border border-border/80 bg-card px-5 py-4 text-left shadow-xs transition-colors",
        "hover:border-foreground/25 hover:bg-accent/35 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
        "disabled:pointer-events-none disabled:opacity-60",
      )}
    >
      <PlanIcon plan={summary.id} />
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-medium text-foreground">{copy.buttonTitle}</span>
        <span className="mt-0.5 block truncate text-xs text-muted-foreground">
          {connected
            ? summary.email
              ? gt("Connected as {email}", { email: summary.email })
              : gt("Connected")
            : copy.subtitle}
        </span>
      </span>
      {connected ? (
        <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-success/12 px-2.5 py-1 text-xs font-medium text-success-foreground">
          <CheckIcon className="size-3.5" />
          <T>Ready</T>
        </span>
      ) : (
        <ChevronRightIcon className="size-4 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5 group-hover:text-foreground" />
      )}
    </button>
  );
}

function StepCardFrame({
  plan,
  onBack,
  showBack = true,
  children,
}: {
  readonly plan: OnboardingPlanId;
  readonly onBack: () => void;
  readonly showBack?: boolean;
  readonly children: ReactNode;
}) {
  const gt = useGT();
  return (
    <section className="rounded-2xl border border-border/80 bg-card p-6 shadow-xs">
      <div className="flex min-h-7 items-center">
        {showBack ? (
          <Button size="xs" variant="ghost-muted" onClick={onBack}>
            <ArrowLeftIcon className="size-3.5" />
            {gt("Back")}
          </Button>
        ) : null}
      </div>
      <div className="mt-2 flex flex-col items-center text-center">
        <PlanIcon plan={plan} size="lg" />
        {children}
      </div>
    </section>
  );
}

function ConnectedConfirmation({
  plan,
  email,
  onStart,
  onChooseAnother,
}: {
  readonly plan: OnboardingPlanId;
  readonly email: string | null;
  readonly onStart: () => void;
  readonly onChooseAnother?: () => void;
}) {
  const gt = useGT();
  const copy = usePlanCopy(plan);
  const startNow = useEffectEvent(onStart);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- advances smoothly into chat after briefly confirming connection
  useEffect(() => {
    if (onChooseAnother) return;
    const timer = window.setTimeout(() => startNow(), 900);
    return () => window.clearTimeout(timer);
  }, [onChooseAnother]);

  return (
    <>
      <div className="mt-4 inline-flex items-center gap-1.5 rounded-full bg-success/12 px-3 py-1 text-xs font-medium text-success-foreground">
        <CheckCircle2Icon className="size-3.5" />
        <T>Connected</T>
      </div>
      <h2 className="mt-3 text-lg font-semibold text-foreground">
        <T>You're all set</T>
      </h2>
      <p className="mt-1 text-sm text-muted-foreground">
        {email ? gt("Signed in as {email}.", { email }) : copy.connectedText}
      </p>
      <div className="mt-6 flex w-full flex-col gap-2">
        <Button size="lg" className="w-full" onClick={onStart}>
          <T>Continue</T>
        </Button>
        {onChooseAnother ? (
          <Button size="sm" variant="ghost-muted" onClick={onChooseAnother}>
            <T>Connect another account</T>
          </Button>
        ) : null}
      </div>
    </>
  );
}

function ProgressBar({ percent }: { readonly percent: number | null }) {
  return (
    <div className="mt-5 h-1.5 w-full overflow-hidden rounded-full bg-muted">
      {percent !== null ? (
        <div
          className="h-full rounded-full bg-foreground transition-[width] duration-200"
          style={{ width: `${Math.max(4, percent)}%` }}
        />
      ) : (
        <div className="h-full w-1/3 rounded-full bg-foreground/70" />
      )}
    </div>
  );
}

function BuilderConnectStep({
  environmentId,
  summary,
  onBack,
  onConnected,
}: {
  readonly environmentId: EnvironmentId;
  readonly summary: OnboardingPlanSummary;
  readonly onBack: () => void;
  readonly onConnected: () => void;
}) {
  const gt = useGT();
  const copy = usePlanCopy("builder");
  const connectBuilder = useAtomCommand(serverEnvironment.connectBuilder, {
    reportFailure: false,
    reportDefect: false,
  });
  const [phase, setPhase] = useState<"preparing" | "waiting" | "error">("preparing");
  const [authUrl, setAuthUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const attemptRef = useRef(0);

  const runConnect = async (resetState: boolean) => {
    const attempt = ++attemptRef.current;
    if (resetState) {
      setPhase("preparing");
      setError(null);
    }
    const result = await connectBuilder({ environmentId, input: {} });
    if (attemptRef.current !== attempt) return;
    if (result._tag !== "Success") {
      if (!isAtomCommandInterrupted(result)) {
        const failure = squashAtomCommandFailure(result);
        setError(
          failure instanceof Error
            ? (thrownErrorMessage(failure, resolveMessage) ?? failure.message)
            : gt("Could not start Builder sign-in. Try again."),
        );
        setPhase("error");
      }
      return;
    }
    const url = result.value.authUrl;
    setAuthUrl(url);
    setPhase("waiting");
    try {
      await ensureLocalApi().shell.openExternal(url);
    } catch {
      // The user can still click "Open sign-in page" below.
    }
  };

  const kickOff = useEffectEvent(() => {
    void runConnect(false);
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- begins Builder connection immediately when the user clicks Builder
  useEffect(() => {
    if (summary.status !== "connected") {
      // oxlint-disable-next-line react/set-state-in-effect -- Dispatches an async server command and updates state only after it settles.
      kickOff();
    }
    return () => {
      attemptRef.current += 1;
    };
  }, [summary.status]);

  if (summary.status === "connected") {
    return (
      <StepCardFrame plan="builder" onBack={onBack} showBack={false}>
        <ConnectedConfirmation plan="builder" email={summary.email} onStart={onConnected} />
      </StepCardFrame>
    );
  }

  return (
    <StepCardFrame plan="builder" onBack={onBack}>
      {phase === "preparing" ? (
        <>
          <h2 className="mt-4 text-lg font-semibold text-foreground">{copy.settingUp}</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            <T>Getting everything ready for sign-in...</T>
          </p>
          <ProgressBar percent={null} />
          <div className="mt-4 flex items-center gap-2 text-xs text-muted-foreground">
            <Spinner size="sm" />
            <T>This only takes a moment</T>
          </div>
        </>
      ) : phase === "error" ? (
        <>
          <h2 className="mt-4 text-lg font-semibold text-foreground">
            <T>Could not connect Builder</T>
          </h2>
          <p className="mt-1.5 text-sm text-muted-foreground">
            {error ?? gt("Please try again in a moment.")}
          </p>
          <div className="mt-6 flex w-full flex-col gap-2">
            <Button size="lg" className="w-full" onClick={() => void runConnect(true)}>
              <T>Try again</T>
            </Button>
            <Button size="sm" variant="ghost-muted" onClick={onBack}>
              <T>Choose another plan</T>
            </Button>
          </div>
        </>
      ) : (
        <>
          <h2 className="mt-4 text-lg font-semibold text-foreground">{copy.signInHeading}</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            <T>Complete sign-in in your browser.</T>
          </p>
          <div className="mt-6 flex w-full flex-col gap-2">
            <Button
              size="lg"
              className="w-full"
              disabled={!authUrl}
              onClick={() => {
                if (authUrl) {
                  void ensureLocalApi().shell.openExternal(authUrl);
                }
              }}
            >
              <ExternalLinkIcon className="size-4" />
              <T>Open sign-in page</T>
            </Button>
            <Button size="sm" variant="ghost-muted" onClick={onBack}>
              <T>Cancel</T>
            </Button>
          </div>
        </>
      )}
    </StepCardFrame>
  );
}

function CliPlanConnectStep({
  environmentId,
  plan,
  summary,
  instanceConfig,
  onBack,
  onCancel,
  onConnected,
  onChooseAnother,
}: {
  readonly environmentId: EnvironmentId;
  readonly plan: "chatgpt" | "claude";
  readonly summary: OnboardingPlanSummary;
  readonly instanceConfig: ProviderInstanceConfig | undefined;
  readonly onBack: () => void;
  readonly onCancel: () => void;
  readonly onConnected: () => void;
  readonly onChooseAnother: () => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const copy = usePlanCopy(plan);
  const instanceId = summary.instanceId;
  const provider = summary.provider;
  const target = { environmentId, input: { instanceId } };

  const persistInstance = usePersistEnvironmentProviderInstanceMutation(environmentId);
  const httpBaseUrl = useEnvironmentHttpBaseUrl(environmentId);
  const local = isLoopbackUrl(httpBaseUrl);
  const clientCallback = plan === "chatgpt" && prefersClientCallback(local);
  const remoteWeb = clientCallback && !window.desktopBridge;

  const commandOptions = { reportFailure: false, reportDefect: false };
  const startInstall = useAtomCommand(serverEnvironment.startProviderInstall, commandOptions);
  const startAuth = useAtomCommand(serverEnvironment.startProviderAuth, commandOptions);
  const completeAuth = useAtomCommand(serverEnvironment.completeProviderAuth, commandOptions);
  const cancelAuth = useAtomCommand(serverEnvironment.cancelProviderAuth, commandOptions);
  const refreshProviders = useAtomCommand(serverEnvironment.refreshProviders, commandOptions);

  const codexNeedsManagedSwitch =
    plan === "chatgpt" &&
    readCodexSetupMode(instanceConfig?.config) !== "managed" &&
    summary.status !== "connected";
  const canQuerySetup = !codexNeedsManagedSwitch && provider?.setup?.canAuthenticate === true;

  const installQuery = useEnvironmentQuery(
    canQuerySetup ? serverEnvironment.providerInstallState(target) : null,
    messages,
  );
  const authQuery = useEnvironmentQuery(
    canQuerySetup ? serverEnvironment.providerAuthState(target) : null,
    messages,
  );

  const installation = installQuery.data;
  const [startedAuth, setStartedAuth] = useState<ProviderAuthState | null>(null);
  const auth = currentOnboardingAuth(startedAuth, authQuery.data);
  const authUrl = settleAuthorizationPage(auth, auth?.flowId ?? null);

  const [step, setStep] = useState<
    "preparing" | "installing" | "signing-in" | "finishing" | "error"
  >("preparing");
  const [error, setError] = useState<string | null>(null);
  const [fallbackOpen, setFallbackOpen] = useState(false);
  const [manualInput, setManualInput] = useState("");
  const [submittingManual, setSubmittingManual] = useState(false);
  const fallbackId = useId();

  const operationRef = useRef<AbortController | null>(null);
  const startedRef = useRef(false);
  const managedSwitchRequested = useRef(false);
  const receivingCallbackRef = useRef<string | null>(null);

  const beginOperation = () => {
    operationRef.current?.abort();
    const controller = new AbortController();
    operationRef.current = controller;
    return controller.signal;
  };

  const runCommand = async <A, E>(
    request: () => Promise<AtomCommandResult<A, E>>,
    message: string,
  ): Promise<A | null> => {
    const signal = operationRef.current?.signal;
    const result = await request();
    if (signal?.aborted) return null;
    if (result._tag === "Success") return result.value;
    setError(message);
    setStep("error");
    return null;
  };

  const openSignIn = async (url: string, flowId: string | null, useClientCallback: boolean) => {
    const signal = operationRef.current?.signal;
    setError(null);
    try {
      const receive = window.desktopBridge?.receiveProviderAuthCallback;
      if (receive && useClientCallback && flowId) {
        if (receivingCallbackRef.current === url) {
          await ensureLocalApi().shell.openExternal(url);
          return;
        }
        receivingCallbackRef.current = url;
        const callbackUrl = await receive(url);
        if (receivingCallbackRef.current !== url) return;
        receivingCallbackRef.current = null;
        const completed = await runCommand(
          () => completeAuth({ environmentId, input: { instanceId, flowId, callbackUrl } }),
          gt("Sign-in did not finish. Please try again."),
        );
        if (completed) setStep("finishing");
      } else {
        await ensureLocalApi().shell.openExternal(url);
      }
    } catch {
      if (signal?.aborted) return;
      if (receivingCallbackRef.current === url) receivingCallbackRef.current = null;
      setError(gt("Could not open the sign-in page. Please try opening it again."));
    }
  };

  const launchSignIn = async (signal: AbortSignal) => {
    setStep("signing-in");
    const returnUrl = new URL(window.location.href);
    returnUrl.hash = `agents:${environmentId}`;
    const isLocal = isLoopbackUrl(readPreparedConnection(environmentId)?.httpBaseUrl ?? null);
    const useClientCallback = plan === "chatgpt" && prefersClientCallback(isLocal);

    const started = await runCommand(
      () =>
        startAuth({
          environmentId,
          input:
            plan === "chatgpt"
              ? {
                  instanceId,
                  methodId: "chatgpt",
                  returnUrl: returnUrl.toString(),
                  callbackMode: useClientCallback ? "client" : "server",
                }
              : { instanceId },
        }),
      gt("Could not start sign-in. Please try again."),
    );
    if (!started || signal.aborted) return;
    setStartedAuth(started);

    // For Claude, `claude auth login` opens the system browser directly with its localhost callback.
    // For ChatGPT, the client opens the browser URL returned by the auth flow.
    if (
      plan === "chatgpt" &&
      started.flowId !== null &&
      !(useClientCallback && !window.desktopBridge)
    ) {
      const immediateUrl = settleAuthorizationPage(started, started.flowId);
      const page =
        immediateUrl !== undefined
          ? immediateUrl
          : await waitForQuerySettled({
              registry: appAtomRegistry,
              atom: serverEnvironment.providerAuthState(target),
              settle: (state) => settleAuthorizationPage(state, started.flowId),
              signal,
            });
      if (page && !signal.aborted) {
        void openSignIn(page, started.flowId, useClientCallback);
      }
    }
  };

  const startFlow = async (currentProvider: ServerProvider | undefined) => {
    const signal = beginOperation();
    setError(null);
    setStartedAuth(null);
    setStep("preparing");

    if (codexNeedsManagedSwitch) {
      managedSwitchRequested.current = true;
      const existingConfig =
        instanceConfig?.config !== null && typeof instanceConfig?.config === "object"
          ? instanceConfig.config
          : {};
      await runCommand(
        () =>
          persistInstance({
            operation: "upsert",
            instanceId,
            instance: {
              driver: CODEX_DRIVER,
              ...(instanceConfig?.displayName ? { displayName: instanceConfig.displayName } : {}),
              ...(instanceConfig?.accentColor ? { accentColor: instanceConfig.accentColor } : {}),
              ...(instanceConfig?.environment ? { environment: instanceConfig.environment } : {}),
              enabled: true,
              config: {
                ...existingConfig,
                enabled: true,
                setupMode: "managed",
              },
            },
          }),
        gt("Could not prepare ChatGPT. Please try again."),
      );
      return;
    }

    if (!currentProvider?.enabled || !currentProvider.setup?.canAuthenticate) {
      setError(gt("This account cannot be connected here right now."));
      setStep("error");
      return;
    }

    const alreadyInstalled = currentProvider.installed || installation?.installedVersion != null;

    if (!alreadyInstalled) {
      setStep("installing");
      const startedInstall = await runCommand(
        () => startInstall({ environmentId, input: { instanceId } }),
        gt("Could not start the download. Please try again."),
      );
      if (!startedInstall || signal.aborted) return;
      const ready = await waitForQuerySettled({
        registry: appAtomRegistry,
        atom: serverEnvironment.providerInstallState(target),
        settle: (current) => settleProviderInstall(startedInstall, current),
        signal,
      });
      if (signal.aborted) return;
      if (!ready) {
        setError(gt("Could not finish downloading. Please try again."));
        setStep("error");
        return;
      }
    }

    await launchSignIn(signal);
  };

  const triggerStart = useEffectEvent((currentProvider: ServerProvider | undefined) => {
    void startFlow(currentProvider);
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- begins install/sign-in once the selected plan's provider setup is available
  useEffect(() => {
    if (summary.status === "connected" || step === "error" || startedRef.current) return;
    const ready =
      summary.status !== "checking" &&
      (codexNeedsManagedSwitch ? !managedSwitchRequested.current : canQuerySetup);
    let cancelled = false;
    if (ready) {
      void Promise.resolve().then(() => {
        if (cancelled) return;
        startedRef.current = !codexNeedsManagedSwitch;
        triggerStart(provider);
      });
    }
    const timer = window.setTimeout(() => setStep("error"), PROVIDER_CHECK_TIMEOUT_MS);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [canQuerySetup, codexNeedsManagedSwitch, provider, step, summary.status]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- refreshes provider status once the auth flow reports success
  useEffect(() => {
    if (auth?.phase === "succeeded" && summary.status !== "connected") {
      void refreshProviders({ environmentId, input: { instanceId } });
      const timer = window.setTimeout(() => setStep("error"), PROVIDER_CHECK_TIMEOUT_MS);
      return () => window.clearTimeout(timer);
    }
  }, [auth?.phase, environmentId, instanceId, refreshProviders, summary.status]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cancels active desktop bridge callbacks and local abort controllers on unmount
  useEffect(() => {
    return () => {
      operationRef.current?.abort();
      if (receivingCallbackRef.current) {
        const pendingUrl = receivingCallbackRef.current;
        receivingCallbackRef.current = null;
        void window.desktopBridge?.cancelProviderAuthCallback(pendingUrl).catch(() => undefined);
      }
    };
  }, []);

  const handleCancel = () => {
    operationRef.current?.abort();
    if (
      auth?.flowId &&
      (auth.phase === "starting" || auth.phase === "waiting" || auth.phase === "verifying")
    ) {
      void cancelAuth({ environmentId, input: { instanceId, flowId: auth.flowId } });
    }
    onCancel();
  };

  const handleManualSubmit = async () => {
    if (!auth?.flowId || !manualInput.trim() || submittingManual) return;
    setSubmittingManual(true);
    const completed = await runCommand(
      () =>
        completeAuth({
          environmentId,
          input: { instanceId, flowId: auth.flowId!, callbackUrl: manualInput.trim() },
        }),
      gt("Sign-in did not finish. Please try again."),
    );
    setSubmittingManual(false);
    if (completed) {
      setManualInput("");
      setStep("finishing");
    }
  };

  if (summary.status === "connected") {
    return (
      <StepCardFrame plan={plan} onBack={onBack} showBack={false}>
        <ConnectedConfirmation
          plan={plan}
          email={summary.email}
          onStart={onConnected}
          onChooseAnother={onChooseAnother}
        />
      </StepCardFrame>
    );
  }

  const installActive =
    installation?.phase === "downloading" ||
    installation?.phase === "extracting" ||
    installation?.phase === "verifying";
  const effectiveStep =
    step === "error" ||
    auth?.phase === "failed" ||
    auth?.phase === "cancelled" ||
    (step !== "preparing" && (authQuery.error || installQuery.error))
      ? "error"
      : auth?.phase === "succeeded" || auth?.phase === "verifying"
        ? "finishing"
        : installActive && step === "preparing"
          ? "installing"
          : step;
  const installPercent = formatInstallProgressPercent(installation);
  const installLabel =
    installation?.phase === "verifying"
      ? gt("Almost ready...")
      : installPercent !== null
        ? gt("Downloading... {percent}%", { percent: installPercent })
        : gt("Downloading...");

  return (
    <StepCardFrame plan={plan} onBack={onBack}>
      {effectiveStep === "preparing" || effectiveStep === "installing" ? (
        <>
          <h2 className="mt-4 text-lg font-semibold text-foreground">{copy.settingUp}</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            {effectiveStep === "installing" ? installLabel : gt("Getting everything ready...")}
          </p>
          <ProgressBar percent={effectiveStep === "installing" ? installPercent : null} />
          <div className="mt-4 flex items-center gap-2 text-xs text-muted-foreground">
            <Spinner size="sm" />
            <T>Sign-in will open automatically when ready</T>
          </div>
        </>
      ) : effectiveStep === "finishing" ? (
        <>
          <h2 className="mt-4 text-lg font-semibold text-foreground">
            <T>Finishing sign-in...</T>
          </h2>
          <p className="mt-1 text-sm text-muted-foreground">
            <T>Connecting your account...</T>
          </p>
          <div className="mt-5 flex items-center justify-center">
            <Spinner />
          </div>
        </>
      ) : effectiveStep === "error" ? (
        <>
          <h2 className="mt-4 text-lg font-semibold text-foreground">
            {gt("Could not connect {name}", { name: copy.shortName })}
          </h2>
          <p className="mt-1.5 text-sm text-muted-foreground">
            {error ?? gt("Setup did not finish. Please try again.")}
          </p>
          <div className="mt-6 flex w-full flex-col gap-2">
            <Button
              size="lg"
              className="w-full"
              onClick={() => {
                if (receivingCallbackRef.current) {
                  const pendingUrl = receivingCallbackRef.current;
                  receivingCallbackRef.current = null;
                  void window.desktopBridge
                    ?.cancelProviderAuthCallback(pendingUrl)
                    .catch(() => undefined);
                }
                authQuery.refresh();
                installQuery.refresh();
                if (codexNeedsManagedSwitch || canQuerySetup) {
                  void startFlow(provider);
                } else {
                  setError(null);
                  setStep("preparing");
                  void refreshProviders(target);
                }
              }}
            >
              <T>Try again</T>
            </Button>
            <Button size="sm" variant="ghost-muted" onClick={onBack}>
              <T>Choose another plan</T>
            </Button>
          </div>
        </>
      ) : (
        <>
          <h2 className="mt-4 text-lg font-semibold text-foreground">{copy.signInHeading}</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            <T>Complete sign-in in your browser.</T>
          </p>
          {error ? (
            <p role="alert" className="mt-2 text-sm text-destructive">
              {error}
            </p>
          ) : null}
          <div className="mt-6 flex w-full flex-col gap-2">
            {authUrl ? (
              <Button
                size="lg"
                className="w-full"
                onClick={() => void openSignIn(authUrl, auth?.flowId ?? null, clientCallback)}
              >
                <ExternalLinkIcon className="size-4" />
                <T>Open sign-in page</T>
              </Button>
            ) : null}
            <Button size="sm" variant="ghost-muted" onClick={handleCancel} disabled={!auth?.flowId}>
              <T>Cancel</T>
            </Button>
          </div>

          {auth?.flowId &&
          auth.phase === "waiting" &&
          (plan === "claude" || authUrl || remoteWeb) ? (
            <div className="mt-4 w-full border-t border-border/50 pt-3 text-left">
              <button
                type="button"
                aria-expanded={fallbackOpen}
                aria-controls={fallbackId}
                onClick={() => setFallbackOpen((open) => !open)}
                className="flex w-full cursor-pointer items-center justify-center gap-1 text-xs text-muted-foreground transition-colors hover:text-foreground"
              >
                {fallbackOpen ? (
                  <ChevronDownIcon className="size-3.5" />
                ) : (
                  <ChevronRightIcon className="size-3.5" />
                )}
                {plan === "claude" ? gt("Have a sign-in code?") : gt("Having trouble signing in?")}
              </button>
              {fallbackOpen ? (
                <form
                  id={fallbackId}
                  className="mt-3 flex flex-col gap-2"
                  onSubmit={(event) => {
                    event.preventDefault();
                    void handleManualSubmit();
                  }}
                >
                  <p className="text-xs text-muted-foreground">
                    {plan === "claude"
                      ? gt("If your browser gave you a code, paste it here.")
                      : gt(
                          "If your browser did not return automatically, paste the final page URL here.",
                        )}
                  </p>
                  <div className="flex gap-2">
                    <Input
                      type="password"
                      autoComplete="off"
                      value={manualInput}
                      disabled={submittingManual}
                      placeholder={
                        plan === "claude"
                          ? gt("Paste sign-in code")
                          : gt("Paste the browser address")
                      }
                      onChange={(event) => setManualInput(event.target.value)}
                    />
                    <Button
                      size="sm"
                      variant="outline"
                      type="submit"
                      disabled={submittingManual || !manualInput.trim()}
                    >
                      <T>Continue</T>
                    </Button>
                  </div>
                </form>
              ) : null}
            </div>
          ) : null}
        </>
      )}
    </StepCardFrame>
  );
}
