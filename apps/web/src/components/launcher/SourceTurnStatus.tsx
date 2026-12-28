import { createPortal } from "react-dom";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { SavedDraft, SourceDraftReview, FixRequest, modAppName } from "./SourceDraftReview";
import { buildSourceEdits, runningSourceBuild, type SourceBuild } from "./applySourceDraft";
import { Button } from "../ui/button";
import { source } from "./sourceClient";
import { isExternalNativeApp } from "./nativeExternalClient";
import { useGT } from "gt-react";

import { useEffect, useEffectEvent, useState } from "react";
import { showModListing, useLibrary } from "./library";
import { formatLauncherError, unsupportedSourceChange } from "./launcherError";
import {
  preparedSourceWorkspace,
  resolveSourceTurnMessageId,
  runUserMessageIds,
  sourceBaseline,
  sourceOutcome,
} from "./sourceTurn";
import { requestedSourceEdit, type SourceTurn } from "./requestedSourceEdit";

type Baseline = NonNullable<ReturnType<typeof sourceBaseline>>;

// One automatic build per turn baseline, kept across remounts.
const builds = new WeakMap<Baseline, Promise<SourceBuild>>();

function summarizeTurnText(text: string | undefined, maxLength: number) {
  const cleaned = text
    ?.replace(/```[\s\S]*?```/g, " ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return undefined;
  if (cleaned.length <= maxLength) return cleaned;
  const clipped = cleaned.slice(0, maxLength);
  const stop = clipped.lastIndexOf(" ");
  return (stop > maxLength * 0.6 ? clipped.slice(0, stop) : clipped) + "…";
}

function reviewContext(turn: SourceTurn | undefined, messageId: string) {
  if (!turn) return undefined;
  const messages = turn.projection.messages;
  if (!messages?.length) return undefined;
  const userMessage =
    messages.findLast((message) => message.id === messageId && message.role === "user") ??
    messages.findLast(
      (message) => message.id === turn.run.userMessageId && message.role === "user",
    );
  const assistantMessage = messages.findLast(
    (message) => message.runId === turn.run.id && message.role === "assistant",
  );
  const request = summarizeTurnText(userMessage?.text, 220);
  const summary = summarizeTurnText(assistantMessage?.text, 260);
  if (!request && !summary) return undefined;
  return { request, summary };
}

// Auto turns build their own edits. Approval-required turns keep explicit review.
function autoTurn(turn: SourceTurn | undefined, messageId: string) {
  if (!turn) return false;
  const { run, projection } = turn;
  const attempts = projection.attempts.filter((attempt) => attempt.runId === run.id);
  const belongsToRun =
    run.userMessageId === messageId ||
    (projection.messages ?? []).some(
      (message) => message.id === messageId && message.runId === run.id && message.role === "user",
    );
  return (
    projection.thread.runtimeMode === "auto" &&
    belongsToRun &&
    run.status === "completed" &&
    attempts.length > 0 &&
    attempts.every((attempt) => attempt.startedModes?.runtimeMode === "auto")
  );
}

type Props = {
  turn?: SourceTurn | undefined;
  thread?: ScopedThreadRef | undefined;
  target?: HTMLDivElement | null;
  workspace: string;
  messageId: string;
  messageIds?: readonly string[] | undefined;
  pending: boolean;
  settled: boolean;
  completed?: boolean;
  failed: boolean;
};

export function SourceTurnStatus(props: Props) {
  const gt = useGT();
  const { active, sourceChat, styleWorkspace, sideChat, panel, proposalWorkspace } = useLibrary();
  if (!sideChat || !active || isExternalNativeApp({ id: active })) return null;
  const candidates =
    props.messageIds ??
    (props.turn
      ? runUserMessageIds(props.turn.run, props.turn.projection.messages)
      : [props.messageId]);
  const messageId = resolveSourceTurnMessageId(
    candidates,
    props.messageId,
    active,
    styleWorkspace && sourceChat ? styleWorkspace : null,
  );
  const prepared = preparedSourceWorkspace(messageId, active);
  const workspace = !styleWorkspace
    ? prepared
    : sourceChat && (styleWorkspace === props.workspace || styleWorkspace === prepared)
      ? styleWorkspace
      : null;
  if (!workspace) return null;
  const place = (line: React.ReactNode) => (props.target ? createPortal(line, props.target) : line);
  if (props.pending)
    return place(
      <div role="status" className="mb-2 text-xs text-muted-foreground">
        {gt`Waiting for approval`}
      </div>,
    );
  if (!props.settled) {
    if (!sourceBaseline(messageId, active, workspace)?.listingRequested) return null;
    return place(
      <div role="status" className="mb-2 text-xs text-muted-foreground">
        {gt`Checking changes to ${{ name: modAppName(active) }}…`}
      </div>,
    );
  }
  return place(
    <SourceResult
      key={JSON.stringify([active, props.workspace, messageId])}
      listingVisible={panel === "chat" && proposalWorkspace === workspace}
      ordinaryChat={!styleWorkspace && !sourceChat}
      id={active}
      {...props}
      thread={
        props.thread ??
        (props.turn && scopeThreadRef(props.turn.environmentId, props.turn.run.threadId))
      }
      messageId={messageId}
      workspace={workspace}
    />,
  );
}

function SourceResult({
  id,
  workspace,
  messageId,
  failed,
  completed,
  ordinaryChat,
  listingVisible,
  thread,
  turn,
}: Props & { id: string; ordinaryChat: boolean; listingVisible: boolean }) {
  const gt = useGT();
  const [proposal, showProposal] = useState<"existing" | "changed">();
  const baseline = sourceBaseline(messageId, id, workspace);
  // Read visibility when the check finishes. Closing the pane must not repeat the check.
  const refreshListing = useEffectEvent((stamp: string, incomplete: boolean) => {
    if (!baseline) return;
    // Keep the editor visible for capture, but refresh an open listing even during a retake.
    const ready =
      !incomplete &&
      !failed &&
      (!baseline.prepared || baseline.listingRequested || baseline.proposalIncomplete);
    if (listingVisible || ready)
      showModListing(workspace, messageId, baseline.prepared ? id : undefined, {
        stamp,
        automatic: true,
      });
  });
  const [check, setCheck] = useState<{
    digest: string | null;
    stamp?: string | undefined;
    detail?: string;
    running?: string | null;
  }>();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Check the managed workspace once when its run settles. Ignore late results after navigation.
  useEffect(() => {
    let current = true;
    void source({ action: "sourceDraft", id, workspace }).then(
      async (result) => {
        // A turn that settles while a build of this checkout runs may join it, if it saves the same edit.
        const running = (await runningSourceBuild(id, workspace)) ?? null;
        if (current) {
          const stamp = result.proposalStamp;
          setCheck({ digest: result.draftDigest ?? null, running, stamp });
          if (result.hasProposal || stamp) {
            const changed = baseline?.digest != null && stamp && baseline.stamp !== stamp;
            showProposal(changed ? "changed" : "existing");
            if (changed) refreshListing(stamp, !!result.proposalIncomplete);
          } else if (baseline?.stamp) refreshListing("", true);
        }
      },
      (error) => {
        if (current) setCheck({ digest: null, detail: formatLauncherError(error, "") });
      },
    );
    return () => {
      current = false;
    };
  }, [id, workspace, baseline]);

  const before = baseline?.digest ?? null;
  const after = check?.digest;
  const listingOnly =
    !failed &&
    ((baseline?.listingRequested && !!proposal) ||
      (proposal === "changed" && before !== null && before === after));
  const canReview =
    completed && !failed && !baseline?.listingRequested && !!after && proposal !== "changed";
  // Build only edits made on top of a clean checkout, or join a running build of this same edit.
  // Earlier unsaved edits or an unknown baseline keep the Review option.
  const build =
    canReview &&
    baseline &&
    (before === "" || (!!after && check?.running === after)) &&
    autoTurn(turn, messageId)
      ? baseline
      : undefined;
  const edit =
    canReview &&
    before === "" &&
    ordinaryChat &&
    id !== "t3" &&
    baseline?.prepared &&
    !baseline.stamp &&
    !proposal &&
    turn
      ? requestedSourceEdit(turn, messageId)
      : undefined;
  const context = canReview ? reviewContext(turn, messageId) : undefined;
  if (listingOnly && listingVisible) return null;
  const name = modAppName(id);
  const label =
    after === undefined
      ? gt`Checking changes to ${{ name }}…`
      : after === null
        ? (unsupportedSourceChange(check?.detail ?? "", gt) ??
          gt`Couldn’t check changes to ${{ name }}.`)
        : after
          ? before === after
            ? gt`Earlier edits are still here.`
            : gt`Changes to ${{ name }} are ready.`
          : sourceOutcome(messageId) === "rejected"
            ? gt`Your newer changes were kept.`
            : before
              ? gt`Earlier edits were cleared.`
              : gt`No changes found.`;
  return (
    <div
      role="status"
      className="mt-1.5 flex flex-wrap items-center justify-end gap-2 text-xs leading-5 text-muted-foreground wrap-anywhere"
    >
      {failed || (after === null && !unsupportedSourceChange(check?.detail ?? "", gt)) ? (
        <FixRequest id={id} thread={thread} />
      ) : (
        !listingOnly &&
        !canReview &&
        (completed && !after && baseline && sourceOutcome(messageId) === "saved" ? (
          <SavedDraft id={id} workspace={workspace} digest={baseline.savedDigest} />
        ) : (
          <span>{label}</span>
        ))
      )}
      {canReview && after && build && (
        <AutoBuild
          id={id}
          workspace={workspace}
          digest={after}
          baseline={build}
          thread={thread}
          owner={messageId}
          request={context?.request}
          summary={context?.summary}
          record={edit && turn ? { environmentId: turn.environmentId, edit } : undefined}
        />
      )}
      {canReview && after && !build && (
        <SourceDraftReview
          id={id}
          workspace={workspace}
          digest={after}
          thread={thread}
          owner={messageId}
          request={context?.request}
          summary={context?.summary}
          record={edit && turn ? { environmentId: turn.environmentId, edit } : undefined}
        />
      )}
      {!failed && proposal && !listingVisible && (
        <Button
          size="sm"
          variant="outline"
          onClick={() =>
            showModListing(workspace, messageId, baseline?.prepared ? id : undefined, {
              stamp: check?.stamp,
            })
          }
        >
          {gt`Review mod listing`}
        </Button>
      )}
    </div>
  );
}

function AutoBuild({
  id,
  workspace,
  digest,
  baseline,
  owner,
  record,
  thread,
  request,
  summary,
}: {
  thread?: ScopedThreadRef | undefined;
  id: string;
  workspace: string;
  digest: string;
  baseline: Baseline;
  owner: string;
  request?: string | undefined;
  summary?: string | undefined;
  record: Parameters<typeof SourceDraftReview>[0]["record"];
}) {
  const gt = useGT();
  const [result, setResult] = useState<SourceBuild>();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Start this turn's single build and show its outcome. Ignore late results after navigation.
  useEffect(() => {
    let current = true;
    let build = builds.get(baseline);
    if (!build) {
      const chatSave =
        thread && id !== "t3" && baseline.digest === ""
          ? { thread: scopedThreadKey(thread) }
          : undefined;
      build = buildSourceEdits(id, workspace, digest, owner, chatSave);
      builds.set(baseline, build);
    }
    void build.then((next) => {
      if (current) setResult(next);
    });
    return () => {
      current = false;
    };
  }, [id, workspace, digest, baseline, owner, thread]);
  if (!result) return <span>{gt`Applying to ${{ name: modAppName(id) }}…`}</span>;
  // A turn that joined another turn's build saved nothing of its own.
  if (result.applied && result.owner === owner)
    return <SavedDraft id={id} workspace={workspace} digest={digest} changeId={result.changeId} />;
  if (!result.applied && result.reason === "rejected")
    return <span>{gt`Your newer changes were kept.`}</span>;
  if (result.applied || result.reason === "clean") return <span>{gt`No changes found.`}</span>;
  if (result.reason === "failed")
    return (
      <FixRequest id={id} thread={thread} failure={{ workspace, digest, detail: result.detail }} />
    );
  return (
    <SourceDraftReview
      id={id}
      workspace={workspace}
      digest={digest}
      owner={owner}
      thread={thread}
      request={request}
      summary={summary}
      record={record}
    />
  );
}
