import { deferCodexCliNotice } from "../chat/useCodexCliNotice";
import type { ConnectAiRequest } from "../../lib/connectAi";
import { readCodexSetupMode } from "@t3tools/client-runtime/provider-instance-settings";
import { hasDesktopStore, setExploringWithoutAI } from "~/lib/appLauncher";
import { markStoreStep } from "~/lib/storeMilestones";
import { trackDesktopEvent } from "../../lib/analytics";
import { useAtomValue } from "@effect/atom-react";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import { AuthProvidersManageScope } from "@t3tools/contracts/auth";
import {
  ProviderDriverKind,
  type ProviderInstanceConfig,
  type ProviderInstanceId,
} from "@t3tools/contracts/providerInstance";
import { type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { type ProviderAuthState, ProviderSetupError } from "@t3tools/contracts/providerSetup";
import { type ServerProvider } from "@t3tools/contracts/server";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { T, useGT, useMessages } from "gt-react";
import {
  ArrowLeftIcon,
  CheckCircle2Icon,
  ChevronDownIcon,
  ChevronRightIcon,
  ExternalLinkIcon,
} from "lucide-react";
import { useRouter, type AnyRouter } from "@tanstack/react-router";
import { useEffect, useEffectEvent, useId, useRef, useState, type ReactNode } from "react";

import { isElectron } from "../../env";
import {
  useEnvironmentSettings,
  usePersistEnvironmentProviderInstanceMutation,
} from "../../hooks/useSettings";
import { cn } from "../../lib/utils";
import { workspaceAreaProps } from "../../lib/workspaceFocus";
import { ensureLocalApi } from "../../localApi";
import { getOnboardingProviderState } from "../../onboarding/providerReadiness.logic";
import {
  claudeUpdateCanRunModel,
  currentOnboardingAuth,
  deriveOnboardingPlanSummary,
  formatInstallProgressPercent,
  resolvePreferredModelSelectionForPlan,
  sameClaudeAccount,
  type OnboardingChoice,
  type OnboardingPlanId,
  type OnboardingPlanSummary,
} from "../../onboarding/simpleOnboarding.logic";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { useEnvironmentQuery } from "../../state/query";
import {
  EMPTY_SERVER_PROVIDERS,
  providersIgnoringCheckedAtAtom,
  serverEnvironment,
} from "../../state/server";
import {
  readEnvironmentScope,
  usePreparedConnection,
  useEnvironmentScope,
} from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { waitForQuerySettled } from "../../state/waitForQuerySettled";
import { BuilderIO, ClaudeAI, OpenAI } from "../Icons";
import { isProviderSettingsUpdateCandidate } from "../ProviderUpdateLaunchNotification.logic";
import { isProviderUpdateActive } from "@t3tools/client-runtime/provider-update";
import {
  formatDesktopCallbackError,
  settleAuthorizationPage,
  settleProviderInstall,
} from "../settings/CodexSetupSection.logic";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { SidebarInset } from "../ui/sidebar";
import { Spinner } from "../ui/spinner";
import {
  isLocalConnection,
  prefersClientCallback,
  readProviderAuthCallbackMode,
} from "../settings/providerSignInRouting";
import { WorkspacePageHeader } from "../WorkspacePageHeader";

const CODEX_DRIVER = ProviderDriverKind.make("codex");
const PROVIDER_CHECK_TIMEOUT_MS = 30_000;
/**
 * How long an install may report nothing new before the step offers a retry. Our ChatGPT download
 * reports as it goes. Claude's own installer is silent, and the server stops it after 15 minutes.
 */
const INSTALL_SILENCE_LIMIT_MS = { chatgpt: 3 * 60_000, claude: 16 * 60_000 };
const isProviderSetupError = Schema.is(ProviderSetupError);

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
      buttonTitle: gt`ChatGPT`,
      shortName: "ChatGPT",
      subtitle: gt`Use your ChatGPT Plus, Pro, or Team subscription`,
      settingUp: gt`Setting up ChatGPT...`,
      signInHeading: gt`Sign in with ChatGPT`,
      connectedText: gt`ChatGPT is ready to use.`,
    };
  }
  if (plan === "claude") {
    return {
      buttonTitle: gt`Claude`,
      shortName: "Claude",
      subtitle: gt`Use your Claude Pro, Max, or Team subscription`,
      settingUp: gt`Setting up Claude...`,
      signInHeading: gt`Sign in with Claude`,
      connectedText: gt`Claude is ready to use.`,
    };
  }
  return {
    shortName: "Builder",
    subtitle: gt`Sign in with your Builder.io account`,
    settingUp: gt`Setting up Builder...`,
    signInHeading: gt`Sign in with Builder`,
    connectedText: gt`Builder is ready to use.`,
  };
}

interface SimpleOnboardingPageProps {
  readonly reconnect?: ConnectAiRequest["reconnect"];
  /** Render inside a dialog: no page chrome, no full-height shell. */
  readonly embedded?: boolean;
  /** Names the action that will resume after sign-in. */
  readonly context?: string | undefined;
  readonly popover?: boolean;
  readonly description?: string | undefined;
  readonly environmentId: EnvironmentId;
  readonly onMoreProviders?: ((router: AnyRouter) => void) | undefined;
  readonly onExit?: (() => void | Promise<void>) | undefined;
  readonly onDone: (choice?: OnboardingChoice) => void | Promise<void>;
}

export function SimpleOnboardingPage({
  environmentId,
  onDone,
  onExit,
  onMoreProviders,
  reconnect,
  embedded = false,
  context,
  description,
  popover = false,
}: SimpleOnboardingPageProps) {
  const gt = useGT();
  const router = useRouter();
  // Standard Apps & Mods installs need no AI. Settings and Welcome keep the plain explore wording.
  const storeFirst = hasDesktopStore() && !onExit;
  const providers =
    useAtomValue(providersIgnoringCheckedAtAtom(environmentId)) ?? EMPTY_SERVER_PROVIDERS;
  const { providerInstances, defaultModelSelection } = useEnvironmentSettings(
    environmentId,
    (settings) => ({
      providerInstances: settings.providerInstances,
      defaultModelSelection: settings.defaultModelSelection,
    }),
  );
  // The plan picker is shared. Opening Connect AI or revisiting Settings is not a new first run.
  const source = embedded ? "connect_ai" : onExit ? "settings" : "welcome";
  const trackedStartRef = useRef<EnvironmentId | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reports onboarding funnel progression to external analytics
  useEffect(() => {
    if (trackedStartRef.current === environmentId) return;
    trackedStartRef.current = environmentId;
    trackDesktopEvent("onboarding.started", { source, stage: "plan" }, environmentId);
    trackDesktopEvent("onboarding.stage_viewed", { source, stage: "plan" }, environmentId);
  }, [environmentId, source]);
  // Keep callback listeners and auth subscriptions mounted when the user leaves a plan.
  const [startedCliPlans, setStartedCliPlans] = useState<
    ReadonlyMap<OnboardingPlanId, ProviderInstanceId>
  >(() => new Map(reconnect ? [[reconnect.plan, reconnect.instanceId]] : []));
  const [activePlan, setActivePlan] = useState<OnboardingPlanId | null>(reconnect?.plan ?? null);
  const [finishStatus, setFinishStatus] = useState<"idle" | "pending" | "failed">("idle");
  const finishing = finishStatus === "pending";

  const summaries = (["chatgpt", "claude"] as const).map((plan) => {
    const started = startedCliPlans.get(plan);
    const summary = deriveOnboardingPlanSummary(
      plan,
      started ? providers.filter((provider) => provider.instanceId === started) : providers,
      providerInstances,
      defaultModelSelection?.instanceId,
    );
    return started && !summary.provider ? { ...summary, instanceId: started } : summary;
  });

  const finishingRef = useRef(false);
  const inFlightRef = useRef(false);
  const [inFlight, setInFlight] = useState(false);
  const advanceAfterPlan = async (
    summary?: OnboardingPlanSummary,
    options?: { readonly explicit?: boolean },
  ) => {
    const explicit = options?.explicit === true;
    if (inFlightRef.current || (!explicit && finishingRef.current)) return;
    const alreadyAttempted = finishingRef.current;
    finishingRef.current = true;
    inFlightRef.current = true;
    setInFlight(true);
    setFinishStatus("pending");
    try {
      // Do not immediately ask someone who just connected ChatGPT to switch away.
      if (summary?.id === "chatgpt" && startedCliPlans.has("chatgpt")) {
        deferCodexCliNotice(environmentId, summary.instanceId);
      }
      await onDone(
        summary
          ? {
              plan: summary.id,
              instanceId: summary.instanceId,
              selection: resolvePreferredModelSelectionForPlan(summary, defaultModelSelection),
            }
          : undefined,
      );
      if (explicit && alreadyAttempted) {
        await onExit?.();
      }
    } catch {
      finishingRef.current = false;
      inFlightRef.current = false;
      setInFlight(false);
      trackDesktopEvent(
        "onboarding.plan_failed",
        {
          source,
          stage: "finish",
          ...(summary && { plan: summary.id }),
        },
        environmentId,
      );
      setFinishStatus("failed");
      return;
    }
    inFlightRef.current = false;
    setInFlight(false);
    if (summary) {
      if (embedded) setExploringWithoutAI(false);
      trackDesktopEvent("onboarding.plan_connected", { source, plan: summary.id }, environmentId);
    } else {
      trackDesktopEvent("onboarding.skipped", { source, stage: "plan" }, environmentId);
    }
  };

  const handleSelectPlan = (summary: OnboardingPlanSummary) => {
    trackDesktopEvent(
      "onboarding.plan_selected",
      {
        source,
        plan: summary.id,
        alreadyConnected: summary.status === "connected",
      },
      environmentId,
    );
    if (summary.status === "connected") {
      void advanceAfterPlan(summary);
      return;
    }
    if (summary.id !== "builder") {
      setStartedCliPlans((plans) => new Map(plans).set(summary.id, summary.instanceId));
    }
    setFinishStatus("idle");
    setActivePlan(summary.id);
  };

  const body = (
    <div
      ref={(node) => {
        if (node) markStoreStep("setup");
      }}
      className={cn(
        "flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto bg-background",
        embedded && "rounded-2xl",
      )}
    >
      {!embedded && (isElectron || onExit) ? (
        <WorkspacePageHeader electron={isElectron} className="pl-(--workspace-controls-left)">
          {onExit ? (
            <Button size="sm" variant="ghost-muted" onClick={onExit}>
              <ArrowLeftIcon className="size-3.5" />
              {gt`Settings`}
            </Button>
          ) : null}
        </WorkspacePageHeader>
      ) : null}
      <div
        className={cn(
          "relative flex flex-1 flex-col items-center justify-center px-6",
          embedded ? "py-8" : "py-10",
          popover && "p-3",
        )}
      >
        <div className="w-full max-w-md">
          {activePlan === null ? (
            <>
              {popover ? (
                <h2 className="px-2 py-1 text-sm font-semibold">{gt`Connect AI`}</h2>
              ) : (
                <div className="flex flex-col items-center text-center">
                  <h1 className="text-2xl font-semibold tracking-tight text-foreground">
                    {context ||
                      (storeFirst ? <T>Welcome to Agent-Native</T> : <T>Connect your AI</T>)}
                  </h1>
                  <p className="mt-1.5 text-balance text-sm text-muted-foreground">
                    {embedded ? (
                      (description ?? (
                        <T>Connect an AI provider to customize apps and run agent chats</T>
                      ))
                    ) : (
                      <>
                        <T>Connect an account to start chatting.</T>
                        <br />
                        <T>Customize apps by telling the agent what to change.</T>
                      </>
                    )}
                  </p>
                </div>
              )}
              <div className={cn("flex flex-col", popover ? "mt-1 gap-1" : "mt-7 gap-3")}>
                {summaries.map((summary) => (
                  <PlanChoiceButton
                    key={summary.id}
                    summary={summary}
                    compact={embedded && !!context}
                    popover={popover}
                    disabled={finishing}
                    onClick={() => handleSelectPlan(summary)}
                  />
                ))}

                {/* Other harnesses use the same provider setup as Settings. */}
                <Button
                  className="self-center"
                  size="xs"
                  variant="ghost-muted"
                  disabled={finishing}
                  onClick={() => {
                    trackDesktopEvent(
                      "onboarding.plan_selected",
                      { source, plan: "more_providers", alreadyConnected: false },
                      environmentId,
                    );
                    if (onMoreProviders) return onMoreProviders(router);
                    onExit?.();
                    void router.navigate({ to: "/settings/providers" });
                  }}
                >
                  <T>More providers</T>
                  <ChevronRightIcon className="size-3" />
                </Button>
              </div>
            </>
          ) : null}
          {summaries.map((summary) => {
            const plan = summary.id;
            if (plan === "builder" || !startedCliPlans.has(plan)) return null;
            return (
              <div
                key={plan + ":" + summary.instanceId}
                className="mt-6"
                hidden={activePlan !== plan}
              >
                <CliPlanConnectStep
                  environmentId={environmentId}
                  plan={plan}
                  summary={summary}
                  instanceConfig={providerInstances[summary.instanceId]}
                  reconnect={reconnect?.plan === plan}
                  onBack={() => (reconnect ? onExit?.() : setActivePlan(null))}
                  onCancel={() => {
                    if (reconnect) return onExit?.();
                    setStartedCliPlans((plans) => {
                      const remaining = new Map(plans);
                      remaining.delete(plan);
                      return remaining;
                    });
                    setActivePlan(null);
                  }}
                  onConnected={(verified, options) =>
                    void advanceAfterPlan(verified ?? summary, options)
                  }
                  finishing={inFlight}
                  onChooseAnother={activePlan === plan ? undefined : () => setActivePlan(null)}
                />
              </div>
            );
          })}
          {finishStatus === "failed" ? (
            <p role="alert" className="mt-3 text-center text-sm text-destructive">
              {gt`Setup did not finish. Please try again.`}
            </p>
          ) : null}
          {!embedded &&
          !summaries.some((plan) => plan.id === activePlan && plan.status === "connected") ? (
            <div
              className={cn(
                "flex justify-center",
                storeFirst ? "mt-5 border-t border-border/60 pt-4" : "mt-5",
              )}
            >
              <Button
                size={storeFirst ? "sm" : "xs"}
                variant={storeFirst ? "ghost-muted" : "ghost-subtle"}
                disabled={finishing}
                onClick={() => void advanceAfterPlan()}
              >
                {storeFirst ? <T>Continue without AI</T> : <T>Explore without AI</T>}
              </Button>
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );

  if (embedded) return body;

  return <WelcomeFrame>{body}</WelcomeFrame>;
}

/** The window every first-run step fills. */
export function WelcomeFrame({ children }: { readonly children: ReactNode }) {
  const gt = useGT();
  return (
    <SidebarInset
      {...workspaceAreaProps("welcome", 1, gt`Get started`)}
      role="main"
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
    >
      {children}
    </SidebarInset>
  );
}

function PlanChoiceButton({
  compact,
  popover,
  summary,
  disabled,
  onClick,
}: {
  readonly compact: boolean;
  readonly popover: boolean;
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
        connected && "max-[360px]:gap-2 max-[360px]:px-3",
        popover && "gap-3 rounded-lg border-0 bg-transparent px-2 py-2 shadow-none hover:bg-accent",
      )}
    >
      <PlanIcon plan={summary.id} />
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-medium text-foreground">{copy.shortName}</span>
        {(!compact || connected || summary.status === "update") && (
          <span
            className={cn("mt-0.5 block text-xs text-muted-foreground", connected && "truncate")}
          >
            {connected
              ? summary.email
                ? gt`Connected as ${{ email: summary.email }}`
                : gt`Connected`
              : summary.status === "update"
                ? gt`Claude Code needs an update`
                : copy.subtitle}
          </span>
        )}
      </span>
      {connected ? (
        <Button render={<span />} size="sm-pill" variant="contrast">
          <T>Continue</T>
          <ChevronRightIcon aria-hidden="true" />
        </Button>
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
            {gt`Back`}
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
  busy = false,
  onStart,
  onAutoStart,
  onChooseAnother,
}: {
  readonly plan: OnboardingPlanId;
  readonly email: string | null;
  readonly busy?: boolean;
  readonly onStart: () => void;
  readonly onAutoStart: () => void;
  readonly onChooseAnother?: (() => void) | undefined;
}) {
  const gt = useGT();
  const copy = usePlanCopy(plan);
  const autoStartNow = useEffectEvent(onAutoStart);
  const timerRef = useRef<number | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- advances smoothly into chat after briefly confirming connection
  useEffect(() => {
    if (onChooseAnother) return;
    const timer = window.setTimeout(() => {
      timerRef.current = null;
      autoStartNow();
    }, 900);
    timerRef.current = timer;
    return () => {
      if (timerRef.current === timer) timerRef.current = null;
      window.clearTimeout(timer);
    };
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
        {email ? gt`Signed in as ${{ email }}.` : copy.connectedText}
      </p>
      <div className="mt-6 flex w-full flex-col gap-2">
        <Button
          size="lg"
          className="w-full"
          disabled={busy}
          onClick={() => {
            if (timerRef.current !== null) {
              window.clearTimeout(timerRef.current);
              timerRef.current = null;
            }
            onStart();
          }}
        >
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

function CliPlanConnectStep({
  environmentId,
  plan,
  summary,
  reconnect,
  instanceConfig,
  onBack,
  onCancel,
  onConnected,
  finishing,
  onChooseAnother,
}: {
  readonly environmentId: EnvironmentId;
  readonly plan: "chatgpt" | "claude";
  readonly summary: OnboardingPlanSummary;
  readonly reconnect: boolean;
  readonly instanceConfig: ProviderInstanceConfig | undefined;
  readonly onBack: () => void;
  readonly onCancel: () => void;
  readonly onConnected: (
    verified?: OnboardingPlanSummary,
    options?: { readonly explicit?: boolean },
  ) => void;
  readonly finishing: boolean;
  readonly onChooseAnother: (() => void) | undefined;
}) {
  const gt = useGT();
  const messages = useMessages();
  const copy = usePlanCopy(plan);
  const instanceId = summary.instanceId;
  const provider = summary.provider;
  const target = { environmentId, input: { instanceId } };

  const persistInstance = usePersistEnvironmentProviderInstanceMutation(environmentId);
  const local = isLocalConnection(Option.getOrNull(usePreparedConnection(environmentId)));
  const clientCallback = plan === "chatgpt" && prefersClientCallback(local);
  const remoteWeb = clientCallback && !window.desktopBridge;

  const commandOptions = { reportFailure: false, reportDefect: false };
  const startInstall = useAtomCommand(serverEnvironment.startProviderInstall, commandOptions);
  const startAuth = useAtomCommand(serverEnvironment.startProviderAuth, commandOptions);
  const completeAuth = useAtomCommand(serverEnvironment.completeProviderAuth, commandOptions);
  const cancelAuth = useAtomCommand(serverEnvironment.cancelProviderAuth, commandOptions);
  const refreshProviders = useAtomCommand(serverEnvironment.refreshProviders, commandOptions);
  const updateProvider = useAtomCommand(serverEnvironment.updateProvider, commandOptions);
  const canManage = useEnvironmentScope(environmentId, AuthProvidersManageScope);

  const codexNeedsManagedSwitch =
    !reconnect &&
    plan === "chatgpt" &&
    readCodexSetupMode(instanceConfig?.config) !== "managed" &&
    summary.status !== "connected";
  const canQuerySetup = !codexNeedsManagedSwitch && provider?.setup?.canAuthenticate === true;

  // The server picks the installer to report on when this subscription opens, so opening it before
  // the managed switch would follow the wrong one and never see the download finish.
  const installQuery = useEnvironmentQuery(
    !codexNeedsManagedSwitch && (canQuerySetup || provider?.setup?.canInstall)
      ? serverEnvironment.providerInstallState(target)
      : null,
    messages,
  );
  const authQuery = useEnvironmentQuery(
    canQuerySetup ? serverEnvironment.providerAuthState(target) : null,
    messages,
  );

  const installation = installQuery.data;
  const [startedAuth, setStartedAuth] = useState<ProviderAuthState | null>(null);
  const [seenAuth, setSeenAuth] = useState<ProviderAuthState | null>(null);
  const auth = currentOnboardingAuth(startedAuth, authQuery.data, seenAuth);
  if (auth !== startedAuth && auth !== seenAuth) setSeenAuth(auth);
  // The cached account can stay ready throughout a rejected session. Only this flow can renew it.
  const connected = summary.status === "connected" && (!reconnect || auth?.phase === "succeeded");
  const authUrl = settleAuthorizationPage(auth, auth?.flowId ?? null);

  const [step, setStep] = useState<
    | "preparing"
    | "installing"
    | "updating"
    | "checking-claude"
    | "signing-in"
    | "finishing"
    | "error"
  >("preparing");
  const [initialProvider] = useState(provider);
  const [error, setError] = useState<string | null>(null);
  const [fallbackOpen, setFallbackOpen] = useState(false);
  const [manualInput, setManualInput] = useState("");
  const [submittingManual, setSubmittingManual] = useState(false);
  const fallbackId = useId();

  const operationRef = useRef<AbortController | null>(null);
  const startedRef = useRef(false);
  const managedSwitchRequested = useRef(false);
  const claudePending = useRef(false);
  const receivingCallbackRef = useRef<{ url: string; cancel: () => void } | null>(null);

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
    const receive = window.desktopBridge?.receiveProviderAuthCallback;
    const previous = receivingCallbackRef.current;
    if (!receive || !useClientCallback || !flowId || previous?.url === url) {
      try {
        await ensureLocalApi().shell.openExternal(url);
      } catch {
        if (signal?.aborted) return;
        if (receivingCallbackRef.current === previous) {
          setError(gt`Could not open the sign-in page. Please try opening it again.`);
        }
      }
      return;
    }
    receivingCallbackRef.current?.cancel();
    const listener = {
      url,
      cancel: () => {
        if (receivingCallbackRef.current === listener) receivingCallbackRef.current = null;
        void window.desktopBridge?.cancelProviderAuthCallback(url).catch(() => undefined);
      },
    };
    receivingCallbackRef.current = listener;
    try {
      const callbackUrl = await receive(url);
      if (receivingCallbackRef.current !== listener || signal?.aborted) return;
      receivingCallbackRef.current = null;
      const completed = await runCommand(
        () => completeAuth({ environmentId, input: { instanceId, flowId, callbackUrl } }),
        gt`Sign-in did not finish. Please try again.`,
      );
      if (completed) setStep("finishing");
    } catch (callbackError) {
      if (receivingCallbackRef.current !== listener || signal?.aborted) return;
      receivingCallbackRef.current = null;
      setError(
        formatDesktopCallbackError(
          callbackError,
          gt`Could not open the sign-in page. Please try opening it again.`,
        ),
      );
    }
  };

  const cancelledFlowRef = useRef<string | null>(null);
  const cancelLiveAuth = (flow: ProviderAuthState | null) => {
    if (
      flow?.flowId &&
      cancelledFlowRef.current !== flow.flowId &&
      (flow.phase === "starting" || flow.phase === "waiting" || flow.phase === "verifying")
    ) {
      cancelledFlowRef.current = flow.flowId;
      void cancelAuth({ environmentId, input: { instanceId, flowId: flow.flowId } });
    }
  };

  const launchSignIn = async (signal: AbortSignal) => {
    setStep("signing-in");
    const returnUrl = new URL(window.location.href);
    returnUrl.hash = `agents:${environmentId}`;
    const callbackMode = readProviderAuthCallbackMode(environmentId);
    const useClientCallback =
      plan === "chatgpt" && prefersClientCallback(callbackMode === "server");

    // A dismissed step still owns the server process created by a late start reply.
    const result = await startAuth({
      environmentId,
      input:
        plan === "chatgpt"
          ? {
              instanceId,
              methodId: "chatgpt",
              returnUrl: returnUrl.toString(),
              callbackMode: useClientCallback ? "client" : "server",
            }
          : { instanceId, callbackMode },
    });
    if (result._tag !== "Success") {
      if (!signal.aborted) setupFailed(gt`Could not start sign-in. Please try again.`);
      return;
    }
    const started = result.value;
    if (signal.aborted) return cancelLiveAuth(started);
    setStartedAuth(started);

    if (started.flowId !== null && !(useClientCallback && !window.desktopBridge)) {
      const settlePage = (state: ProviderAuthState | null) => {
        const page = settleAuthorizationPage(state, started.flowId);
        // Older servers let Claude open its own browser, then print a separate fallback link.
        if (
          plan === "claude" &&
          state?.phase === "waiting" &&
          state.flowId === started.flowId &&
          (state.interaction?.type !== "browser" || state.interaction.callbackKind !== "code")
        )
          return null;
        return page;
      };
      const immediateUrl = settlePage(started);
      const page =
        immediateUrl !== undefined
          ? immediateUrl
          : await waitForQuerySettled({
              registry: appAtomRegistry,
              atom: serverEnvironment.providerAuthState(target),
              settle: settlePage,
              signal,
            });
      if (page && !signal.aborted) {
        void openSignIn(page, started.flowId, useClientCallback);
      }
    }
  };

  const setupFailed = (message: string) => {
    setError(message);
    setStep("error");
  };

  const install = async (signal: AbortSignal) => {
    setStep("installing");
    const installFailed = gt`Could not finish downloading. Please try again.`;
    let silence: number | undefined;
    const listen = () => {
      window.clearTimeout(silence);
      silence = window.setTimeout(() => {
        if (signal.aborted) return;
        operationRef.current?.abort();
        claudePending.current = false;
        setupFailed(installFailed);
      }, INSTALL_SILENCE_LIMIT_MS[plan]);
    };
    listen();
    const run = async () => {
      const started = await runCommand(
        () => startInstall(target),
        gt`Could not start the download. Please try again.`,
      );
      if (!started || signal.aborted) return false;
      const ready =
        settleProviderInstall(started, null) ??
        (await waitForQuerySettled({
          registry: appAtomRegistry,
          atom: serverEnvironment.providerInstallState(target),
          settle: (current) => {
            listen();
            return settleProviderInstall(started, current);
          },
          signal,
        }));
      if (signal.aborted) return false;
      if (!ready) setupFailed(installFailed);
      return ready;
    };
    return run().finally(() => window.clearTimeout(silence));
  };

  const claudeBusy =
    step === "updating" ||
    step === "checking-claude" ||
    (plan === "claude" && step === "installing");
  const managed = installation?.source === "managed";
  const canUpdate =
    provider &&
    canManage &&
    !isProviderUpdateActive(provider) &&
    (managed
      ? provider.setup?.canInstall
      : isProviderSettingsUpdateCandidate(provider) && claudeUpdateCanRunModel(provider));
  const checkingFailed = gt`Could not check Claude Code. Check your connection and try again.`;
  const updateFailed = gt`Claude Code still needs an update. Please try again.`;

  // Only an explicit click can update an installed copy. The config stream can report
  // ready during maintenance, before the command has actually verified the executable.
  const prepareClaude = (action: "update" | "install" | "check") => {
    if (claudePending.current || !provider) return;
    const original = initialProvider ?? provider;
    const stillSelected = () => {
      const live = appAtomRegistry
        .get(providersIgnoringCheckedAtAtom(environmentId))
        .find((entry) => entry.instanceId === instanceId);
      return live && sameClaudeAccount(original, live);
    };
    if (!stillSelected()) return setupFailed(checkingFailed);
    claudePending.current = true;
    startedRef.current = true;
    const signal = beginOperation();
    setError(null);
    setStartedAuth(null);
    const run = async () => {
      if (action !== "check") {
        if (
          !readEnvironmentScope(environmentId, AuthProvidersManageScope) ||
          (action === "update" && !canUpdate) ||
          (action === "install" &&
            (!provider.setup?.canInstall || installation?.source === "local"))
        ) {
          return setupFailed(gt`This account cannot be connected here right now.`);
        }
        if (action === "install" || managed) {
          if (!(await install(signal))) return;
        } else {
          setStep("updating");
          const result = await runCommand(
            () =>
              updateProvider({ environmentId, input: { provider: provider.driver, instanceId } }),
            updateFailed,
          );
          if (!result || signal.aborted) return;
          const updated = result.providers.find((entry) => entry.instanceId === instanceId);
          // "unchanged" also covers a partial upgrade that still trails latest.
          const status = updated?.updateState?.status;
          if (
            !updated ||
            !sameClaudeAccount(original, updated) ||
            (status !== "succeeded" && status !== "unchanged")
          )
            return setupFailed(updateFailed);
        }
      }
      if (signal.aborted) return;
      if (!stillSelected()) return setupFailed(checkingFailed);
      setStep("checking-claude");
      const result = await runCommand(
        () =>
          refreshProviders({
            environmentId,
            // The check reads this reply; the config stream can still hold the old status.
            input: { instanceId, fresh: true, omitProviders: false },
          }),
        checkingFailed,
      );
      if (!result || signal.aborted) return;
      const fresh = result.providers.find((entry) => entry.instanceId === instanceId);
      if (!fresh || !stillSelected() || !sameClaudeAccount(original, fresh)) {
        return setupFailed(checkingFailed);
      }
      const state = getOnboardingProviderState(fresh);
      if (state === "update") return setupFailed(updateFailed);
      if (state === "signIn" || reconnect) {
        if (!fresh.setup?.canAuthenticate) return setupFailed(checkingFailed);
        await launchSignIn(signal);
        return;
      }
      if (state !== "ready" || !fresh.models.some((model) => !model.isLegacy && !model.isCustom)) {
        return setupFailed(checkingFailed);
      }
      setStep("finishing");
      onConnected(deriveOnboardingPlanSummary("claude", [fresh], {}));
    };
    return run().finally(() => {
      claudePending.current = false;
    });
  };

  const startFlow = async (currentProvider: ServerProvider | undefined) => {
    if (plan === "claude") {
      const state = getOnboardingProviderState(currentProvider);
      if (state === "update") return;
      if (state !== "signIn" && !(reconnect && state === "ready"))
        return prepareClaude(state === "install" ? "install" : "check");
    }
    const signal = beginOperation();
    setError(null);
    setStartedAuth(null);
    setStep("preparing");

    if (codexNeedsManagedSwitch) {
      managedSwitchRequested.current = true;
      const { switchedFromChatGpt: _switched, ...existingConfig } =
        instanceConfig?.config !== null && typeof instanceConfig?.config === "object"
          ? (instanceConfig.config as Record<string, unknown>)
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
        gt`Could not prepare ChatGPT. Please try again.`,
      );
      return;
    }

    if (!currentProvider?.enabled || !currentProvider.setup?.canAuthenticate) {
      setError(gt`This account cannot be connected here right now.`);
      setStep("error");
      return;
    }

    const alreadyInstalled = currentProvider.installed || installation?.installedVersion != null;

    if (!alreadyInstalled && !(await install(signal))) return;

    await launchSignIn(signal);
  };

  const triggerStart = useEffectEvent((currentProvider: ServerProvider | undefined) => {
    void startFlow(currentProvider);
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- begins install/sign-in once the selected plan's provider setup is available
  useEffect(() => {
    if (connected || summary.status === "update" || step === "error" || startedRef.current) return;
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
  }, [canQuerySetup, codexNeedsManagedSwitch, connected, provider, step, summary.status]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- refreshes provider status once the auth flow reports success
  useEffect(() => {
    if (auth?.phase === "succeeded" && summary.status !== "connected") {
      void refreshProviders({ environmentId, input: { instanceId } });
      const timer = window.setTimeout(() => setStep("error"), PROVIDER_CHECK_TIMEOUT_MS);
      return () => window.clearTimeout(timer);
    }
  }, [auth?.phase, environmentId, instanceId, refreshProviders, summary.status]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cancels the desktop bridge provider auth callback when the URL changes or clears
  useEffect(() => {
    if (!clientCallback || !authUrl) return;
    return () => {
      if (receivingCallbackRef.current?.url === authUrl) receivingCallbackRef.current.cancel();
    };
  }, [clientCallback, authUrl]);

  const cancelOnUnmount = useEffectEvent(() => cancelLiveAuth(auth));

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cancels active desktop bridge callbacks, local abort controllers and the server sign-in process on unmount, so dismissing the modal never leaves a login running
  useEffect(() => {
    return () => {
      operationRef.current?.abort();
      receivingCallbackRef.current?.cancel();
      cancelOnUnmount();
    };
  }, []);

  const handleCancel = () => {
    operationRef.current?.abort();
    receivingCallbackRef.current?.cancel();
    cancelLiveAuth(auth);
    onCancel();
  };

  const handleManualSubmit = async () => {
    if (!auth?.flowId || !manualInput.trim() || submittingManual) return;
    const signal = operationRef.current?.signal;
    setSubmittingManual(true);
    setError(null);
    const result = await completeAuth({
      environmentId,
      input: { instanceId, flowId: auth.flowId, callbackUrl: manualInput.trim() },
    });
    setSubmittingManual(false);
    if (signal?.aborted) return;
    if (result._tag === "Success") {
      receivingCallbackRef.current?.cancel();
      setManualInput("");
      setStep("finishing");
      return;
    }
    if (isAtomCommandInterrupted(result)) return;
    const failure = squashAtomCommandFailure(result);
    // The server never used this paste and is still waiting, so keep the code box up.
    if (isProviderSetupError(failure) && failure.operation === "validate") {
      setError(failure.detail);
      return;
    }
    setError(gt`Sign-in did not finish. Please try again.`);
    setStep("error");
  };

  if (step === "updating" || step === "checking-claude") {
    return (
      <StepCardFrame plan={plan} onBack={handleCancel}>
        <h2 role="status" className="mt-4 text-lg font-semibold text-foreground">
          {step === "updating" ? gt`Updating...` : gt`Checking...`}
        </h2>
        <Spinner className="mt-4" />
        <Button className="mt-4" size="sm" variant="ghost-muted" onClick={handleCancel}>
          <T>Cancel</T>
        </Button>
      </StepCardFrame>
    );
  }

  if (summary.status === "update" && !claudeBusy) {
    const pending = installQuery.isPending || (provider && isProviderUpdateActive(provider));
    return (
      <StepCardFrame plan={plan} onBack={handleCancel}>
        <h2 className="mt-4 text-lg font-semibold text-foreground">
          {gt`Claude Code needs an update`}
        </h2>
        <p className="mt-1.5 text-sm text-muted-foreground">
          {canUpdate || pending
            ? gt`This version can’t run the current Claude models.`
            : gt`Update Claude Code where you installed it, then check again.`}
        </p>
        {error ? (
          <p role="alert" className="mt-2 text-sm text-destructive">
            {error}
          </p>
        ) : null}
        <Button
          size="lg"
          className="mt-6 w-full"
          disabled={pending}
          onClick={() => void prepareClaude(canUpdate ? "update" : "check")}
        >
          {pending ? gt`Checking...` : canUpdate ? gt`Update and continue` : gt`Check again`}
        </Button>
      </StepCardFrame>
    );
  }

  if (connected && !claudeBusy && (plan !== "claude" || step !== "error")) {
    return (
      <StepCardFrame plan={plan} onBack={onBack} showBack={false}>
        <ConnectedConfirmation
          plan={plan}
          email={summary.email}
          busy={finishing}
          onStart={() => onConnected(undefined, { explicit: true })}
          onAutoStart={() => onConnected()}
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
      ? gt`Almost ready...`
      : installPercent !== null
        ? gt`Downloading... ${{ percent: installPercent }}%`
        : gt`Downloading...`;

  return (
    <StepCardFrame plan={plan} onBack={claudeBusy ? handleCancel : onBack}>
      {effectiveStep === "preparing" || effectiveStep === "installing" ? (
        <>
          <h2 className="mt-4 text-lg font-semibold text-foreground">{copy.settingUp}</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            {effectiveStep === "installing" ? installLabel : gt`Getting everything ready...`}
          </p>
          <ProgressBar percent={effectiveStep === "installing" ? installPercent : null} />
          {plan !== "claude" ? (
            <div className="mt-4 flex items-center gap-2 text-xs text-muted-foreground">
              <Spinner size="sm" />
              <T>Sign-in will open automatically when ready</T>
            </div>
          ) : null}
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
            {gt`Could not connect ${{ name: copy.shortName }}`}
          </h2>
          <p className="mt-1.5 text-sm text-muted-foreground">
            {(auth?.phase === "failed" ? auth.message : null) ??
              error ??
              gt`Setup did not finish. Please try again.`}
          </p>
          <div className="mt-6 flex w-full flex-col gap-2">
            <Button
              size="lg"
              className="w-full"
              onClick={() => {
                receivingCallbackRef.current?.cancel();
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
          (plan === "claude"
            ? auth.interaction?.type !== "browser" || auth.interaction.acceptsCallback
            : authUrl || remoteWeb) ? (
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
                {plan === "claude" ? gt`Have a sign-in code?` : gt`Having trouble signing in?`}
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
                      ? gt`If your browser gave you a code, paste it here.`
                      : gt`If your browser did not return automatically, paste the final page URL here.`}
                  </p>
                  <div className="flex gap-2">
                    <Input
                      type="password"
                      autoComplete="off"
                      value={manualInput}
                      disabled={submittingManual}
                      placeholder={
                        plan === "claude" ? gt`Paste sign-in code` : gt`Paste the browser address`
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
