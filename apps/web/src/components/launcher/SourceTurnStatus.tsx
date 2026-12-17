import { SavedDraft, SourceDraftReview } from "./SourceDraftReview";
import { buildSourceEdits, runningSourceBuild, type SourceBuild } from "./applySourceDraft";
import { Button } from "../ui/button";
import { source } from "./sourceClient";
import { useGT } from "gt-react";
import { FileDiffIcon, InfoIcon } from "lucide-react";
import { useEffect, useState } from "react";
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
  if (!sideChat || !active) return null;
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
  if (props.pending)
    return (
      <div role="status" className="mb-2 text-xs text-muted-foreground">
        {gt("Waiting for approval")}
      </div>
    );
  if (!props.settled) return null;
  return (
    <SourceResult
      key={JSON.stringify([active, props.workspace, messageId])}
      listingVisible={panel === "chat" && proposalWorkspace === workspace}
      ordinaryChat={!styleWorkspace && !sourceChat}
      id={active}
      {...props}
      messageId={messageId}
      workspace={workspace}
    />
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
  turn,
}: Props & { id: string; ordinaryChat: boolean; listingVisible: boolean }) {
  const gt = useGT();
  const [proposal, showProposal] = useState<"existing" | "changed">();
  const baseline = sourceBaseline(messageId, id, workspace);
  const [check, setCheck] = useState<{
    digest: string | null;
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
          setCheck({ digest: result.draftDigest ?? null, running });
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
        if (current) setCheck({ digest: null, detail: formatLauncherError(error, "") });
      },
    );
    return () => {
      current = false;
    };
  }, [id, workspace, messageId, baseline, failed]);

  const before = baseline?.digest ?? null;
  const after = check?.digest;
  const listingOnly = !failed && proposal === "changed" && before !== null && before === after;
  const canReview = completed && !failed && !!after && proposal !== "changed";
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
  if (listingOnly && listingVisible) return null;
  const Icon = after ? FileDiffIcon : InfoIcon;
  const label =
    after === undefined
      ? gt("Checking source changes…")
      : after === null
        ? (unsupportedSourceChange(check?.detail ?? "", gt) ??
          gt("Could not check source changes."))
        : !after
          ? completed && !failed && baseline && sourceOutcome(messageId) === "saved"
            ? gt("Saved")
            : sourceOutcome(messageId) === "rejected"
              ? gt(
                  "Not saved: the source changed while this edit was building, so the newer change was kept. Ask again to redo this edit.",
                )
              : before
                ? gt("Earlier edits were cleared. No source changes remain.")
                : gt("No source changes found.")
          : before === null
            ? gt("Source edits available for review.")
            : before === after
              ? gt("No new source changes. Earlier edits remain.")
              : gt("Source changes detected. Review before building.");
  return (
    <div role="status" className="mb-2 flex items-start gap-2 text-xs leading-5">
      <Icon aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
      <div className="flex min-w-0 flex-col items-start gap-1 wrap-anywhere">
        {!listingOnly && (!canReview || (!build && before !== "")) && (
          <span>
            {failed && <strong>{gt("Turn failed.")} </strong>}
            {label}
          </span>
        )}
        {canReview && after && build && (
          <AutoBuild
            id={id}
            workspace={workspace}
            digest={after}
            baseline={build}
            owner={messageId}
            record={edit && turn ? { environmentId: turn.environmentId, edit } : undefined}
          />
        )}
        {canReview && after && !build && (
          <SourceDraftReview
            id={id}
            workspace={workspace}
            digest={after}
            owner={messageId}
            record={edit && turn ? { environmentId: turn.environmentId, edit } : undefined}
          />
        )}
        {proposal && !listingVisible && (
          <Button
            size="sm"
            variant="outline"
            onClick={() =>
              showModListing(workspace, messageId, baseline?.prepared ? id : undefined)
            }
          >
            {gt("Review mod listing")}
          </Button>
        )}
      </div>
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
}: {
  id: string;
  workspace: string;
  digest: string;
  baseline: Baseline;
  owner: string;
  record: Parameters<typeof SourceDraftReview>[0]["record"];
}) {
  const gt = useGT();
  const [result, setResult] = useState<SourceBuild>();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Start this turn's single build and show its outcome. Ignore late results after navigation.
  useEffect(() => {
    let current = true;
    let build = builds.get(baseline);
    if (!build) {
      build = buildSourceEdits(id, workspace, digest, owner);
      builds.set(baseline, build);
    }
    void build.then((next) => {
      if (current) setResult(next);
    });
    return () => {
      current = false;
    };
  }, [id, workspace, digest, baseline, owner]);
  if (!result) return <span>{gt("Building preview…")}</span>;
  // A turn that joined another turn's build saved nothing of its own.
  if (result.applied && result.owner === owner)
    return <SavedDraft id={id} changeId={result.changeId} />;
  if (!result.applied && result.reason === "rejected")
    return (
      <span>
        {gt(
          "Not saved: the source changed while this edit was building, so the newer change was kept. Ask again to redo this edit.",
        )}
      </span>
    );
  if (result.applied || result.reason === "clean")
    return <span>{gt("No source changes found.")}</span>;
  return (
    <SourceDraftReview
      id={id}
      workspace={workspace}
      digest={digest}
      owner={owner}
      record={record}
    />
  );
}
