import { createPortal } from "react-dom";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { SavedDraft, SourceDraftReview, FixRequest, modAppName } from "./SourceDraftReview";
import type { SourceBuild } from "./applySourceDraft";
import { Button } from "../ui/button";
import { source } from "./sourceClient";
import { isExternalNativeApp } from "./nativeExternalClient";
import { useGT } from "gt-react";

import { useEffect, useState, useSyncExternalStore } from "react";
import { showModListing, useLibrary } from "./library";
import { formatLauncherError, unsupportedSourceChange } from "./launcherError";
import {
  latestSourceTurn,
  preparedSourceWorkspace,
  resolveSourceTurnMessageId,
  runUserMessageIds,
  sourceBaseline,
  subscribeSaveReceipts,
  turnSaveReceipt,
  type TurnSaveReceipt,
} from "./sourceTurn";
import { requestedSourceEdit, type SourceTurn } from "./requestedSourceEdit";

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
  const [check, setCheck] = useState<{
    digest: string | null;
    detail?: string;
  }>();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Follow the checkout at settlement and after Save or Discard while chat stays mounted.
  useEffect(() => {
    let latest = 0;
    const refresh = () => {
      latest += 1;
      const read = latest;
      void source({ action: "sourceDraft", id, workspace }).then(
        (result) => {
          if (latest === read) {
            setCheck({ digest: result.draftDigest ?? null });
            if (result.hasProposal || result.proposalStamp) {
              const changed =
                baseline?.digest != null &&
                result.proposalStamp &&
                baseline.stamp !== result.proposalStamp;
              showProposal(changed ? "changed" : "existing");
              if (changed && !failed && (!baseline.prepared || baseline.listingRequested))
                showModListing(workspace, messageId, baseline.prepared ? id : undefined);
            }
          }
        },
        (error) => {
          if (latest === read) setCheck({ digest: null, detail: formatLauncherError(error, "") });
        },
      );
    };
    refresh();
    if (!baseline?.listingRequested) {
      window.addEventListener("launcher-mods-changed", refresh);
      window.addEventListener("launcher-source-updated", refresh);
    }
    return () => {
      latest += 1;
      window.removeEventListener("launcher-mods-changed", refresh);
      window.removeEventListener("launcher-source-updated", refresh);
    };
  }, [id, workspace, messageId, baseline, failed]);

  const before = baseline?.digest ?? null;
  const after = check?.digest;
  const listingOnly =
    !failed &&
    ((baseline?.listingRequested && !!proposal) ||
      (proposal === "changed" && before !== null && before === after));
  // Opening or remounting chat history never starts a save. This component only renders the
  // receipt recorded for this turn, or offers explicit manual Review when edits remain on disk.
  const receipt = useSyncExternalStore(subscribeSaveReceipts, () => turnSaveReceipt(messageId));
  const [savedOnOpen] = useState(receipt?.status === "saved");
  // After a restart only the checkout survives. Allow a full review in its source chat,
  // without assigning the patch to an old message or offering one-click Apply.
  const unowned = !baseline && !receipt && !proposal && !latestSourceTurn(id, workspace);
  const canReview =
    completed &&
    !failed &&
    !baseline?.listingRequested &&
    !!after &&
    (unowned || after === baseline?.finalDigest) &&
    proposal !== "changed";
  const showReceipt =
    completed &&
    !failed &&
    !baseline?.listingRequested &&
    receipt !== undefined &&
    (receipt.status !== "refused" ||
      (!!after && after === receipt.digest && proposal !== "changed"));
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
  const context =
    (canReview && !unowned) || showReceipt ? reviewContext(turn, messageId) : undefined;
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
          : receipt?.status === "rejected"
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
        !listingOnly && !canReview && !showReceipt && <span>{label}</span>
      )}
      {showReceipt && receipt && (
        <TurnReceiptStatus
          id={id}
          workspace={workspace}
          digest={receipt.digest ?? baseline?.finalDigest ?? ""}
          receipt={receipt}
          savedOnOpen={savedOnOpen}
          thread={thread}
          owner={messageId}
          request={context?.request}
          summary={context?.summary}
          record={edit && turn ? { environmentId: turn.environmentId, edit } : undefined}
        />
      )}
      {canReview && after && !showReceipt && (
        <SourceDraftReview
          id={id}
          workspace={workspace}
          digest={after}
          thread={thread}
          owner={unowned ? undefined : messageId}
          request={context?.request}
          summary={context?.summary}
          record={edit && turn ? { environmentId: turn.environmentId, edit } : undefined}
        />
      )}
      {!failed && proposal && !listingVisible && (
        <Button
          size="sm"
          variant="outline"
          onClick={() => showModListing(workspace, messageId, baseline?.prepared ? id : undefined)}
        >
          {gt`Review mod listing`}
        </Button>
      )}
    </div>
  );
}

function TurnReceiptStatus({
  id,
  workspace,
  digest,
  receipt,
  savedOnOpen,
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
  receipt: TurnSaveReceipt;
  savedOnOpen: boolean;
  owner: string;
  request?: string | undefined;
  summary?: string | undefined;
  record: Parameters<typeof SourceDraftReview>[0]["record"];
}) {
  const gt = useGT();
  const [settled, setSettled] = useState<SourceBuild>();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Observe an already-running turn save receipt without ever initiating a new build.
  useEffect(() => {
    if (receipt.status !== "building") return;
    let current = true;
    void (receipt.promise as Promise<SourceBuild>).then((next) => {
      if (current) setSettled(next);
    });
    return () => {
      current = false;
    };
  }, [receipt]);
  const result: SourceBuild | undefined =
    receipt.status === "building"
      ? settled
      : receipt.status === "saved"
        ? { applied: true, changeId: receipt.changeId, owner: receipt.owner }
        : receipt.status === "rejected"
          ? { applied: false, reason: "rejected" }
          : receipt.reason === "failed"
            ? {
                applied: false,
                reason: "failed",
                ...(receipt.detail ? { detail: receipt.detail } : {}),
              }
            : {
                applied: false,
                reason: receipt.reason === "baseline" ? "stale" : receipt.reason,
              };
  if (!result) return <span>{gt`Applying to ${{ name: modAppName(id) }}…`}</span>;
  // A turn that joined another turn's build saved nothing of its own.
  if (result.applied && result.owner === owner)
    return (
      <SavedDraft
        id={id}
        workspace={workspace}
        digest={digest}
        changeId={savedOnOpen ? undefined : result.changeId}
      />
    );
  if (!result.applied && result.reason === "rejected")
    return <span>{gt`Your newer changes were kept.`}</span>;
  if (result.applied || result.reason === "clean") return <span>{gt`No changes found.`}</span>;
  if (result.reason === "failed")
    return (
      <FixRequest id={id} thread={thread} failure={{ workspace, digest, detail: result.detail }} />
    );
  if (!digest) return <span>{gt`No changes found.`}</span>;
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
