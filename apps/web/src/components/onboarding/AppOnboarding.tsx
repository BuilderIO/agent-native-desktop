import { requireReadyCustomization } from "../../state/appCustomization";
import { OnboardingQuestions } from "./OnboardingQuestions";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { useThreadShell } from "../../state/entities";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { useAtomValue } from "@effect/atom-react";
import * as Option from "effect/Option";
import {
  ArrowLeftIcon as IconArrowLeft,
  ArrowRightIcon as IconArrowRight,
  CheckIcon as IconCheck,
} from "lucide-react";
import {
  BrandWordmark,
  WorkspaceAppSurface,
  useWorkspaceAppEntries,
  shellAppKey,
  closeWorkspaceApp,
  type ShellAppEntry,
} from "@agent-native/shell";
import type { MessageId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { completeOnboarding } from "../../onboarding/firstRun";
import { useClientSettings, persistClientSettingsUpdate } from "../../hooks/useSettings";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentThread, threadEnvironment } from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { useAppCustomization } from "../../agent-native/useAppCustomization";
import { ConnectedAgentsStep } from "./WelcomeWizard";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { ComposerPendingApprovalActions } from "../chat/ComposerPendingApprovalActions";
import {
  ComposerPromptEditorTiptap,
  type ComposerPromptEditorHandle,
} from "../ComposerPromptEditorTiptap";
import { EMPTY_COMPOSER_CONTEXT_RECORDS } from "../composerContextPresentation";
import styles from "./app-onboarding.module.css";

const suggestions = [
  "Add a Compose button to the top of my Mail sidebar.",
  "Make my inbox more compact and hide message previews.",
  "Add a keyboard shortcut to collapse the Mail sidebar.",
];
type Step = "apps" | "agent" | "customize" | "done";

export function AppOnboarding() {
  const catalog = useWorkspaceAppEntries().filter((entry) => entry.catalogId);
  const saved = useClientSettings((settings) => settings.workspaceAppKeys);
  const [selected, setSelected] = useState<readonly string[]>(
    () => saved ?? catalog.map(shellAppKey),
  );
  const draft = useClientSettings((settings) => settings.appOnboarding);
  const [step, setStep] = useState<Step>(() => draft?.step ?? "apps");
  const [providerId, setProviderId] = useState<ProviderInstanceId | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [entryKey, setEntryKey] = useState<string | null>(draft?.appKey ?? null);
  const entry =
    catalog.find((item) => shellAppKey(item) === entryKey) ??
    catalog.find((item) => selected.includes(shellAppKey(item)) && item.catalogId === "mail-2") ??
    catalog.find((item) => selected.includes(shellAppKey(item))) ??
    null;
  const environmentId = usePrimaryEnvironmentId();
  return (
    <main className={styles["app-onboarding"]}>
      <header className={styles["app-onboarding-header"]}>
        <div className={styles["app-onboarding-brand"]}>
          <BrandWordmark aria-label="Agent-Native" />
          <span>Agent-Native</span>
        </div>
        <nav aria-label="Setup progress" className={styles["app-onboarding-steps"]}>
          {["Apps", "Agent", "Make it yours"].map((label, index) => (
            <span
              key={label}
              aria-current={
                (step === "apps" ? 0 : step === "agent" ? 1 : 2) === index ? "step" : undefined
              }
            >
              {label}
            </span>
          ))}
        </nav>
      </header>
      {step === "apps" ? (
        <section className={styles["app-onboarding-picker"]}>
          <h1>What apps would you like?</h1>
          <p>Pick your workspace. You can add more anytime.</p>
          <div className={styles["app-onboarding-grid"]}>
            {catalog.map((item) => (
              <label
                key={shellAppKey(item)}
                className={styles["app-onboarding-app"]}
                data-selected={selected.includes(shellAppKey(item))}
              >
                <div className={styles["app-onboarding-app-top"]}>
                  <BrandWordmark aria-hidden />
                  <Checkbox
                    aria-label={item.displayName}
                    checked={selected.includes(shellAppKey(item))}
                    onCheckedChange={(checked) =>
                      setSelected((current) =>
                        checked
                          ? [...current, shellAppKey(item)]
                          : current.filter((key) => key !== shellAppKey(item)),
                      )
                    }
                  />
                </div>
                <span>{item.displayName}</span>
              </label>
            ))}
          </div>
          <div className={styles["app-onboarding-next"]}>
            <Button
              disabled={!selected.length}
              onClick={() => {
                void persistClientSettingsUpdate((current) => ({
                  ...current,
                  workspaceAppKeys: [...selected],
                  appOnboarding: { step: "agent" },
                })).then(
                  () => setStep("agent"),
                  (cause) => setSaveError(String(cause)),
                );
              }}
            >
              Continue <IconArrowRight size={16} />
            </Button>
          </div>
          {saveError ? <p role="alert">{saveError}</p> : null}
        </section>
      ) : null}
      {step === "agent" && environmentId ? (
        <OnboardingAgent
          environmentId={environmentId}
          providerId={providerId}
          onSelect={setProviderId}
          onBack={() => setStep("apps")}
          onContinue={() => {
            void persistClientSettingsUpdate((current) => ({
              ...current,
              appOnboarding: { step: "customize" },
            })).then(
              () => setStep("customize"),
              (cause) => setSaveError(String(cause)),
            );
          }}
        />
      ) : null}
      {(step === "customize" || step === "done") && entry && environmentId ? (
        <OnboardingCustomization
          key={shellAppKey(entry)}
          entry={entry}
          entries={catalog.filter((item) => selected.includes(shellAppKey(item)))}
          environmentId={environmentId}
          providerId={providerId}
          done={step === "done"}
          onDone={() => setStep("done")}
          onAnother={() => {
            const next =
              catalog.find(
                (item) =>
                  selected.includes(shellAppKey(item)) && item.profileId !== entry.profileId,
              ) ?? entry;
            void persistClientSettingsUpdate((current) => ({
              ...current,
              appOnboarding: { step: "customize", appKey: shellAppKey(next) },
            })).then(
              () => {
                setEntryKey(shellAppKey(next));
                setStep("customize");
              },
              (cause) => setSaveError(String(cause)),
            );
          }}
          onBack={() => setStep("agent")}
          onSelect={(item) => setEntryKey(shellAppKey(item))}
        />
      ) : null}
      {!environmentId && step !== "apps" ? (
        <p role="alert">Waiting for the desktop connection. Your app selection is saved.</p>
      ) : null}
    </main>
  );
}

function OnboardingAgent({
  environmentId,
  providerId,
  onSelect,
  onBack,
  onContinue,
}: {
  environmentId: import("@t3tools/contracts").EnvironmentId;
  providerId: ProviderInstanceId | null;
  onSelect: (id: ProviderInstanceId) => void;
  onBack: () => void;
  onContinue: () => void;
}) {
  const providers = useAtomValue(serverEnvironment.providersValueAtom(environmentId));
  const ready =
    providers?.filter(
      (provider) => provider.enabled && provider.installed && provider.status === "ready",
    ) ?? [];
  const selected = ready.find((provider) => provider.instanceId === providerId) ?? ready[0];
  const [setup, setSetup] = useState(false);
  return (
    <section className={styles["app-onboarding-agent"]}>
      <h1>Who’s helping you build?</h1>
      <p>Use an agent you already have.</p>
      <div className={styles["app-onboarding-providers"]}>
        {ready.map((provider) => (
          <button
            key={provider.instanceId}
            type="button"
            className={styles["app-onboarding-provider"]}
            aria-pressed={selected?.instanceId === provider.instanceId}
            onClick={() => onSelect(provider.instanceId)}
          >
            <span>
              {provider.displayName ??
                (provider.driver === "codex"
                  ? "ChatGPT / Codex"
                  : provider.driver === "claudeAgent"
                    ? "Claude"
                    : provider.driver)}
            </span>
            <span className={styles["app-onboarding-detected"]}>
              <IconCheck size={16} /> Detected
            </span>
          </button>
        ))}
      </div>
      {!ready.length || setup ? (
        <ConnectedAgentsStep environmentId={environmentId} machineLabel="This computer" />
      ) : (
        <Button variant="ghost" onClick={() => setSetup(true)}>
          Connect another agent
        </Button>
      )}
      <footer className={styles["app-onboarding-footer"]}>
        <Button variant="ghost" onClick={onBack}>
          <IconArrowLeft size={16} /> Back
        </Button>
        <Button
          disabled={!selected}
          onClick={() => {
            if (selected) {
              onSelect(selected.instanceId);
              onContinue();
            }
          }}
        >
          Continue <IconArrowRight size={16} />
        </Button>
      </footer>
    </section>
  );
}

function OnboardingCustomization({
  entry,
  entries,
  environmentId,
  providerId,
  done,
  onDone,
  onAnother,
  onBack,
  onSelect,
}: {
  entry: ShellAppEntry;
  entries: readonly ShellAppEntry[];
  environmentId: import("@t3tools/contracts").EnvironmentId;
  providerId: ProviderInstanceId | null;
  done: boolean;
  onDone: () => void;
  onAnother: () => void;
  onBack: () => void;
  onSelect: (entry: ShellAppEntry) => void;
}) {
  const navigate = useNavigate();
  const providers = useAtomValue(serverEnvironment.providersValueAtom(environmentId));
  const provider =
    providers?.find(
      (item) => item.instanceId === providerId && item.enabled && item.status === "ready",
    ) ?? providers?.find((item) => item.enabled && item.status === "ready");
  const model = provider?.models.find((item) => item.isDefault)?.slug ?? provider?.models[0]?.slug;
  const customization = useAppCustomization();
  const draft = useClientSettings((settings) => settings.appOnboarding);
  const [run, setRun] = useState<{ threadId: ThreadId; messageId: MessageId } | null>(() =>
    draft?.appKey === shellAppKey(entry) && draft.threadId && draft.messageId
      ? { threadId: draft.threadId, messageId: draft.messageId }
      : null,
  );
  const detail = useEnvironmentThread(environmentId, run?.threadId ?? null);
  const shell = useThreadShell(run ? scopeThreadRef(environmentId, run.threadId) : null);
  const projection = Option.getOrNull(detail.data);
  const currentRun = projection?.runs.find((item) => item.userMessageId === run?.messageId);
  const lastBuilt = useRef<MessageId | null>(null);
  const [prompt, setPrompt] = useState("");
  const [cursor, setCursor] = useState(0);
  const editor = useRef<ComposerPromptEditorHandle | null>(null);
  const [phase, setPhase] = useState<"idle" | "editing" | "building" | "ready" | "error">(
    done ? "ready" : run ? "editing" : "idle",
  );
  const [error, setError] = useState<string | null>(null);
  const [sourceRoot, setSourceRoot] = useState<string>();
  const [view, setView] = useState<"mine" | "original">("mine");
  const [responding, setResponding] = useState(false);
  const respond = useOrchestrationCommand(threadEnvironment.respondToApproval, {
    reportFailure: false,
  });
  const answer = useOrchestrationCommand(threadEnvironment.respondToUserInput, {
    reportFailure: false,
  });
  const stop = useOrchestrationCommand(threadEnvironment.interruptTurn, { reportFailure: false });
  const bridge = window.desktopBridge;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- restores the desktop’s persisted Original/My version selection when onboarding resumes
  useEffect(() => {
    if (!bridge) return;
    let live = true;
    void bridge
      .appPresentation({ environmentId, profileId: entry.profileId, operation: "status" })
      .then(
        (value) => {
          if (live) setView(value.mode === "mine" ? "mine" : "original");
        },
        (cause) => {
          if (live) setError(String(cause));
        },
      );
    return () => {
      live = false;
    };
  }, [bridge, environmentId, entry.profileId]);
  const getConfig = async (id: import("@t3tools/contracts").EnvironmentId, profileId: string) => {
    if (!bridge) throw new Error("Open setup in the desktop app to preview your apps");
    return bridge.preview.getPreviewConfig(id, profileId);
  };
  const fail = (cause: unknown) => {
    setError(cause instanceof Error ? cause.message : String(cause));
    setPhase("error");
  };
  const build = useEffectEvent(async () => {
    if (!bridge) {
      fail(new Error("App preview requires the desktop app"));
      return;
    }
    setPhase("building");
    try {
      const state = await customization.execute(
        environmentId,
        entry.catalogId as typeof import("@t3tools/contracts").AppCustomizationAppId.Type,
        "apply",
        run ? { threadId: run.threadId } : {},
      );
      requireReadyCustomization(state);
      await bridge.appPresentation({
        environmentId,
        profileId: entry.profileId,
        operation: "mine",
      });
      await persistClientSettingsUpdate((current) => ({
        ...current,
        appOnboarding: { ...current.appOnboarding, step: "done", appKey: shellAppKey(entry) },
      }));
      setView("mine");
      setPhase("ready");
      onDone();
    } catch (cause) {
      fail(cause);
    }
  });
  const settled = useEffectEvent(
    (
      currentPhase: typeof phase,
      status: string | undefined,
      active: string | null | undefined,
      messageId: MessageId | undefined,
    ) => {
      if (currentPhase !== "editing" || !status || active) return;
      if (status === "completed" && lastBuilt.current !== messageId) {
        lastBuilt.current = messageId ?? null;
        void build();
      } else if (["failed", "cancelled", "interrupted"].includes(status))
        fail(new Error("The customization stopped before it finished. You can try again."));
    },
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reacts to the exact persisted agent run settling and builds its completed checkpoint
  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- Persisted agent events advance the onboarding run phase.
    settled(phase, currentRun?.status, shell?.runtime?.activeRunId, run?.messageId);
  }, [phase, currentRun?.status, shell?.runtime?.activeRunId, run?.messageId]);
  const start = async () => {
    if (!provider || !model || !prompt.trim()) return;
    setError(null);
    setRun(null);
    setPhase("editing");
    try {
      const target = await customization.start(
        entry,
        environmentId,
        { instanceId: provider.instanceId, model },
        prompt,
        sourceRoot,
        true,
      );
      setRun(target);
      await persistClientSettingsUpdate((current) => ({
        ...current,
        appOnboarding: {
          step: "customize",
          appKey: shellAppKey(entry),
          threadId: target.threadId,
          messageId: target.messageId,
        },
      }));
    } catch (cause) {
      fail(cause);
    }
  };
  const working = phase === "editing" || phase === "building";
  const finish = async () => {
    try {
      closeWorkspaceApp();
      await completeOnboarding();
      await persistClientSettingsUpdate((current) => ({ ...current, appOnboarding: null }));
      await navigate({ to: "/", replace: true });
    } catch (cause) {
      fail(cause);
    }
  };
  const pending =
    projection?.runtimeRequests.filter((request) => request.status === "pending") ?? [];
  const messages =
    projection?.messages.filter(
      (message) => message.runId === currentRun?.id && message.role === "assistant",
    ) ?? [];
  return (
    <section
      className={[styles["app-onboarding-customize"], done ? styles["is-done"] : null]
        .filter(Boolean)
        .join(" ")}
    >
      <div className={styles["app-onboarding-customize-title"]}>
        <h1>{done ? "Made for you." : "Make an app your own."}</h1>
        <p>
          {done
            ? "You can prompt to change any app, anytime. These apps are yours."
            : "Try a suggestion, or tell your agent what you’d change."}
        </p>
      </div>
      {!done ? (
        <div className={styles["app-onboarding-workbench"]}>
          <div className={styles["app-onboarding-chat"]}>
            {!working ? (
              <div
                className={styles["app-onboarding-app-tabs"]}
                role="group"
                aria-label="Choose an app to customize"
              >
                {entries.map((item) => (
                  <button
                    key={shellAppKey(item)}
                    type="button"
                    aria-pressed={item.profileId === entry.profileId}
                    onClick={() => onSelect(item)}
                  >
                    {item.displayName}
                  </button>
                ))}
              </div>
            ) : null}
            {phase === "idle" ? (
              <div className={styles["app-onboarding-suggestions"]}>
                {(entry.catalogId === "mail-2"
                  ? suggestions
                  : [
                      `Give ${entry.displayName} a compact, collapsible sidebar.`,
                      `Add keyboard shortcuts to ${entry.displayName}.`,
                      `Make ${entry.displayName} easier to scan.`,
                    ]
                ).map((text) => (
                  <button
                    type="button"
                    key={text}
                    onClick={() => {
                      setPrompt(text);
                      setCursor(text.length);
                      editor.current?.focusAtEnd();
                    }}
                  >
                    {text}
                    <IconArrowRight size={15} />
                  </button>
                ))}
              </div>
            ) : null}
            {run ? (
              <div className={styles["app-onboarding-transcript"]} aria-live="polite">
                <p className={styles["app-onboarding-request"]}>
                  {prompt || "Your app customization"}
                </p>
                {messages.slice(-2).map((message) => (
                  <p key={message.id}>{message.text.split(/\n\s*\n/)[0]}</p>
                ))}
              </div>
            ) : null}
            <div className={styles["app-onboarding-prompt"]}>
              <ComposerPromptEditorTiptap
                value={prompt}
                cursor={cursor}
                contextRecords={EMPTY_COMPOSER_CONTEXT_RECORDS}
                skills={[]}
                disabled={working}
                placeholder="What would make this app better for you?"
                ariaLabel="Your app customization"
                editorRef={editor}
                onPaste={() => {}}
                onChange={(text, position) => {
                  setPrompt(text);
                  setCursor(position);
                }}
              />
              <div className={styles["app-onboarding-prompt-actions"]}>
                <span>{provider?.displayName ?? "Your agent"}</span>
                <Button
                  disabled={working || !prompt.trim() || !provider || !model}
                  onClick={() => void start()}
                >
                  Run customization <IconArrowRight size={16} />
                </Button>
              </div>
            </div>
            {working ? (
              <div className={styles["app-onboarding-run-status"]} role="status">
                {phase === "building"
                  ? "Building your app…"
                  : pending.length
                    ? "Your agent needs your approval"
                    : "Your agent is editing the app…"}
                {phase === "editing" && run ? (
                  <Button
                    size="xs"
                    variant="ghost"
                    onClick={() => {
                      void stop({ environmentId, input: { threadId: run.threadId } }).then(
                        (result) => {
                          if (result._tag !== "Success") fail(squashAtomCommandFailure(result));
                        },
                      );
                    }}
                  >
                    Stop
                  </Button>
                ) : null}
              </div>
            ) : null}
            {pending.map((request) => {
              const input = projection?.turnItems.find(
                (item) => item.type === "user_input_request" && item.requestId === request.id,
              );
              if (input?.type === "user_input_request")
                return (
                  <OnboardingQuestions
                    key={request.id}
                    questions={input.questions}
                    disabled={responding || request.responseCapability.type !== "live"}
                    onSubmit={async (answers) => {
                      if (!run) return;
                      setResponding(true);
                      try {
                        const result = await answer({
                          environmentId,
                          input: { threadId: run.threadId, requestId: request.id, answers },
                        });
                        if (result._tag !== "Success")
                          setError(String(squashAtomCommandFailure(result)));
                      } catch (cause) {
                        fail(cause);
                      }
                      setResponding(false);
                    }}
                  />
                );
              return (
                <div key={request.id} className={styles["app-onboarding-approval"]}>
                  <p>
                    {(() => {
                      const item = projection?.turnItems.find(
                        (item) => item.type === "approval_request" && item.requestId === request.id,
                      );
                      return item?.type === "approval_request"
                        ? (item.prompt ?? item.reason ?? item.requestKind)
                        : request.kind;
                    })()}
                  </p>
                  <ComposerPendingApprovalActions
                    requestId={request.id}
                    isResponding={responding}
                    canRespond={
                      request.kind !== "user_input" && request.responseCapability.type === "live"
                    }
                    onRespondToApproval={async (requestId, decision) => {
                      if (!run) return;
                      setResponding(true);
                      try {
                        const result = await respond({
                          environmentId,
                          input: { threadId: run.threadId, requestId, decision },
                        });
                        if (result._tag !== "Success")
                          setError(String(squashAtomCommandFailure(result)));
                      } catch (cause) {
                        fail(cause);
                      }
                      setResponding(false);
                    }}
                  />
                </div>
              );
            })}
            {error ? (
              <div role="alert" className={styles["app-onboarding-error"]}>
                <p>{error}</p>
                {error.includes("source") ? (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      void bridge?.pickFolder().then((path) => {
                        if (path) setSourceRoot(path);
                      });
                    }}
                  >
                    Choose source workspace
                  </Button>
                ) : null}
                {run && currentRun?.status === "completed" ? (
                  <Button variant="outline" size="sm" onClick={() => void build()}>
                    Retry build
                  </Button>
                ) : null}
              </div>
            ) : null}
          </div>
          <div className={styles["app-onboarding-preview"]}>
            <div className={styles["app-onboarding-preview-label"]}>
              <span>{entry.displayName}</span>
              <span>{phase === "building" ? "Applying your changes…" : "Live preview"}</span>
            </div>
            <WorkspaceAppSurface
              entry={entry}
              environmentId={environmentId}
              getConfig={getConfig}
              showHeader={false}
            />
          </div>
        </div>
      ) : (
        <div className={styles["app-onboarding-result"]}>
          <div className={styles["app-onboarding-result-toolbar"]}>
            <span>{entry.displayName}</span>
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                const mode = view === "mine" ? "original" : "mine";
                void bridge
                  ?.appPresentation({ environmentId, profileId: entry.profileId, operation: mode })
                  .then(() => setView(mode), fail);
              }}
            >
              {view === "mine" ? "Show original" : "Show my version"}
            </Button>
          </div>
          <WorkspaceAppSurface
            entry={entry}
            environmentId={environmentId}
            getConfig={getConfig}
            showHeader={false}
          />
        </div>
      )}
      <footer className={styles["app-onboarding-footer"]}>
        {done ? (
          <>
            <Button
              variant="ghost"
              onClick={() => {
                setPhase("idle");
                onAnother();
              }}
            >
              Customize another app
            </Button>
            <Button onClick={() => void finish()}>
              Enter my workspace <IconArrowRight size={16} />
            </Button>
          </>
        ) : (
          <>
            <Button variant="ghost" disabled={working} onClick={onBack}>
              <IconArrowLeft size={16} /> Back
            </Button>
            <Button variant="ghost" disabled={working} onClick={() => void finish()}>
              Do this later
            </Button>
          </>
        )}
      </footer>
    </section>
  );
}
