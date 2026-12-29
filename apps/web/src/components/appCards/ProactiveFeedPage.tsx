import { ALWAYS_ON_DEFAULT_BOT_ID } from "@t3tools/contracts/alwaysOn";
import { resolveWorkspaceAppPath } from "@t3tools/contracts/workspaceAppPath";
import { useWorkspaceAppEntries } from "@agent-native/shell";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  isSafeAlwaysOnAppPath,
  previewsAppInline,
  selectNativeAssistantModel,
} from "@t3tools/shared/alwaysOnPolicy";

import { resolveOriginAppLabel } from "~/lib/originAppLabel";
import { useAlwaysOn } from "~/state/alwaysOn";
import { useEnvironmentProviders } from "~/state/environments";
import { FeedProactiveCardView } from "../alwaysOn/FeedProactiveCardView";
import { ProactiveCardView } from "../alwaysOn/ProactiveCardView";
import { useWorkspaceAppLauncher } from "../chat/workspaceAppLauncher";
import { IconInbox } from "@tabler/icons-react";
import { T, useGT } from "gt-react";
import { useState } from "react";
import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, RuntimeRequestId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ProviderApprovalDecision } from "@t3tools/contracts/providerPolicy";
import { threadEnvironment } from "~/state/threads";
import { needsYouRequestsAtom } from "~/state/threads";
import { useOrchestrationCommand } from "~/state/use-orchestration-command";
import { QuestionsAppCard } from "./QuestionsAppCard";
import { recordAnswerLatency } from "./answerLatency";
import { ComposerPendingApprovalActions } from "../chat/ComposerPendingApprovalActions";

import { SidebarInset } from "../ui/sidebar";
import { CardAppPreview } from "./InlineAppPreview";

function NeedsYouApproval({
  environmentId,
  threadId,
  approval,
  onAnswered,
  onFailed,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly approval: import("@t3tools/client-runtime/state/thread-requests").ThreadPendingApproval;
  readonly onAnswered: () => void;
  readonly onFailed: () => void;
}) {
  const respond = useOrchestrationCommand(threadEnvironment.respondToApproval, {
    reportFailure: false,
  });
  const [busy, setBusy] = useState(false);
  const submit = async (requestId: RuntimeRequestId, decision: ProviderApprovalDecision) => {
    if (busy || approval.responseCapability !== "live") return;
    setBusy(true);
    onAnswered();
    const result = await respond({ environmentId, input: { threadId, requestId, decision } });
    if (result._tag === "Failure") {
      setBusy(false);
      onFailed();
    } else recordAnswerLatency(approval.createdAt);
  };
  return (
    <article className="flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-card px-4 py-3">
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium">{approval.appName ?? approval.requestKind}</p>
        <p className="text-sm text-muted-foreground">{approval.detail ?? approval.reason}</p>
      </div>
      <div className="flex flex-wrap gap-2">
        <ComposerPendingApprovalActions
          environmentId={environmentId}
          requestId={approval.requestId}
          isResponding={busy}
          canRespond={approval.responseCapability === "live"}
          options={approval.options}
          onRespondToApproval={submit}
        />
      </div>
    </article>
  );
}

function NeedsYouQuestion({
  environmentId,
  threadId,
  request,
  onAnswered,
  onFailed,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly request: import("@t3tools/client-runtime/state/thread-requests").ThreadPendingUserInput;
  readonly onAnswered: () => void;
  readonly onFailed: () => void;
}) {
  const respond = useOrchestrationCommand(threadEnvironment.respondToUserInput, {
    reportFailure: false,
  });
  const [busy, setBusy] = useState(false);
  const [questionIndex, setQuestionIndex] = useState(0);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const question = request.questions[questionIndex];
  if (!question || request.responseCapability !== "live") return null;
  return (
    <article className="rounded-lg border bg-card px-4 py-3">
      <QuestionsAppCard
        key={question.id}
        prompt={question.question}
        options={question.options.map((option) => ({
          label: option.label,
          value: option.value ?? option.label,
        }))}
        allowNote={question.allowCustomAnswer !== false || question.options.length === 0}
        submitting={busy}
        onSubmit={async (value, note) => {
          const answer = note.trim() ? `${value}\n\n${note.trim()}` : value;
          const nextAnswers = { ...answers, [question.id]: answer };
          if (questionIndex + 1 < request.questions.length) {
            setAnswers(nextAnswers);
            setQuestionIndex(questionIndex + 1);
            return;
          }
          setBusy(true);
          onAnswered();
          const result = await respond({
            environmentId,
            input: { threadId, requestId: request.requestId, answers: nextAnswers },
          });
          if (result._tag === "Failure") {
            setBusy(false);
            onFailed();
          } else recordAnswerLatency(request.createdAt);
        }}
      />
    </article>
  );
}

function NeedsYouSection() {
  const gt = useGT();
  const requests = useAtomValue(needsYouRequestsAtom);
  const [optimistic, setOptimistic] = useState<ReadonlySet<string>>(() => new Set());
  const visible = requests
    .flatMap((entry) => [
      ...entry.pending.approvals
        .filter((item) => item.responseCapability === "live")
        .map((item) => ({ kind: "approval" as const, entry, item })),
      ...entry.pending.userInputs
        .filter((item) => item.responseCapability === "live")
        .map((item) => ({ kind: "question" as const, entry, item })),
    ])
    .filter(
      ({ entry, item }) =>
        !optimistic.has(`${entry.environmentId}:${entry.threadId}:${item.requestId}`),
    );
  if (visible.length === 0) return null;
  return (
    <section aria-labelledby="needs-you-heading" className="space-y-3">
      <h2 id="needs-you-heading" className="text-lg font-semibold">
        {gt`Needs you`}
      </h2>
      <div className="space-y-2">
        {visible.map(({ kind, entry, item }) => {
          const key = `${entry.environmentId}:${entry.threadId}:${item.requestId}`;
          return (
            <div key={key} className="space-y-1">
              <p className="text-xs text-muted-foreground">{entry.title}</p>
              {kind === "approval" ? (
                <NeedsYouApproval
                  environmentId={entry.environmentId}
                  threadId={entry.threadId}
                  approval={item}
                  onAnswered={() => setOptimistic((current) => new Set(current).add(key))}
                  onFailed={() =>
                    setOptimistic((current) => {
                      const next = new Set(current);
                      next.delete(key);
                      return next;
                    })
                  }
                />
              ) : (
                <NeedsYouQuestion
                  environmentId={entry.environmentId}
                  threadId={entry.threadId}
                  request={item}
                  onAnswered={() => setOptimistic((current) => new Set(current).add(key))}
                  onFailed={() =>
                    setOptimistic((current) => {
                      const next = new Set(current);
                      next.delete(key);
                      return next;
                    })
                  }
                />
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}

export function ProactiveFeedPage() {
  const { appCardsEnabled, enabled, environmentId, error, state } = useAlwaysOn();
  const providersByEnvironment = useEnvironmentProviders();
  const providers = environmentId === null ? undefined : providersByEnvironment.get(environmentId);
  const needsAgent =
    enabled && providers !== undefined && selectNativeAssistantModel(null, providers) === undefined;
  const entries = useWorkspaceAppEntries();
  const launcher = useWorkspaceAppLauncher();
  const threadId = state?.bots.find((bot) => bot.id === ALWAYS_ON_DEFAULT_BOT_ID)?.threadId;
  const cards =
    state?.feed.filter(
      (item) =>
        item.botId === ALWAYS_ON_DEFAULT_BOT_ID &&
        item.threadId === threadId &&
        item.status === "delivered",
    ) ?? [];

  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden">
      <header className="flex h-14 shrink-0 items-center gap-2 border-b px-6 text-sm font-medium">
        <IconInbox aria-hidden="true" className="size-4 text-primary" />
        <T>Proactive feed</T>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto scrollbar-gutter-both px-6 py-8">
        <div className="mx-auto max-w-xl space-y-5">
          <NeedsYouSection />
          {cards.length === 0 ? (
            <p role="status" className="text-sm text-muted-foreground">
              {error ??
                (enabled && state === null ? (
                  <T>Waiting for the Assistant feed…</T>
                ) : needsAgent ? (
                  <T>Connect your agent to get the morning brief</T>
                ) : (
                  <T>No assistant updates yet.</T>
                ))}
            </p>
          ) : null}
          {cards.map((item) => {
            const { id, threadId: cardThreadId, card } = item;
            const app = card.app;
            const entry =
              appCardsEnabled && app && isSafeAlwaysOnAppPath(app.path)
                ? resolveOriginAppLabel(entries, app.appId)
                : null;
            const openApp =
              entry && app && launcher && environmentId !== null
                ? () =>
                    launcher.openApp(entry, app.path, scopeThreadRef(environmentId, cardThreadId))
                : undefined;
            const cardProps = {
              appName: entry?.displayName ?? null,
              onOpenApp: openApp,
              inlinePreview:
                entry && app && previewsAppInline(card) ? (
                  <CardAppPreview
                    entry={entry}
                    src={resolveWorkspaceAppPath(entry.url, app.path)}
                    environmentId={environmentId}
                    height={card.height}
                  />
                ) : undefined,
            };
            return environmentId !== null && state?.autoHandlePatterns !== undefined ? (
              <FeedProactiveCardView
                key={id}
                {...cardProps}
                item={item}
                environmentId={environmentId}
                onAccepted={openApp}
                ruleActive={state.autoHandlePatterns.some((rule) => rule.key === item.pattern?.key)}
              />
            ) : (
              <ProactiveCardView key={id} {...cardProps} card={card} />
            );
          })}
        </div>
      </div>
    </SidebarInset>
  );
}
