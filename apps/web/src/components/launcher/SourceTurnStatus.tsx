import { SourceDraftReview } from "./SourceDraftReview";
import { Button } from "../ui/button";
import { source } from "./sourceClient";
import { useGT } from "gt-react";
import { FileDiffIcon, InfoIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { showModListing, useLibrary } from "./library";
import { formatLauncherError, unsupportedSourceChange } from "./launcherError";
import { preparedSourceWorkspace, sourceBaseline } from "./sourceTurn";
import { requestedSourceEdit, type SourceTurn } from "./requestedSourceEdit";

// The clean diff after Apply is expected. Tie the receipt to the original
// baseline object, which is evicted with its message and replaced on retry.
const applied = new WeakSet<NonNullable<ReturnType<typeof sourceBaseline>>>();

type Props = {
  turn?: SourceTurn | undefined;
  workspace: string;
  messageId: string;
  pending: boolean;
  settled: boolean;
  completed?: boolean;
  failed: boolean;
};

export function SourceTurnStatus(props: Props) {
  const gt = useGT();
  const { active, sourceChat, styleWorkspace, sideChat } = useLibrary();
  if (!sideChat || !active) return null;
  const prepared = preparedSourceWorkspace(props.messageId, active);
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
      key={JSON.stringify([active, props.workspace, props.messageId])}
      ordinaryChat={!styleWorkspace && !sourceChat}
      id={active}
      {...props}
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
  turn,
}: Props & { id: string; ordinaryChat: boolean }) {
  const gt = useGT();
  const [proposal, showProposal] = useState<"existing" | "changed">();
  const baseline = sourceBaseline(messageId, id, workspace);
  const [check, setCheck] = useState<{ digest: string | null; detail?: string }>();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Check the managed workspace once when its run settles. Ignore late results after navigation.
  useEffect(() => {
    let current = true;
    void source({ action: "sourceDraft", id, workspace }).then(
      (result) => {
        if (current) {
          setCheck({ digest: result.draftDigest ?? null });
          if (result.hasProposal || result.proposalStamp) {
            const changed =
              baseline?.digest != null &&
              result.proposalStamp &&
              baseline.stamp !== result.proposalStamp;
            showProposal(changed ? "changed" : "existing");
            if (changed) showModListing(workspace, messageId);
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
  }, [id, workspace, messageId, baseline]);

  const before = baseline?.digest ?? null;
  const after = check?.digest;
  const listingOnly = !failed && proposal === "changed" && before !== null && before === after;
  const canReview = completed && !failed && before === "" && after && proposal !== "changed";
  const edit =
    canReview &&
    ordinaryChat &&
    id !== "t3" &&
    baseline?.prepared &&
    !baseline.stamp &&
    !proposal &&
    turn
      ? requestedSourceEdit(turn, messageId)
      : undefined;
  const Icon = after ? FileDiffIcon : InfoIcon;
  const label =
    after === undefined
      ? gt("Checking source changes…")
      : after === null
        ? (unsupportedSourceChange(check?.detail ?? "", gt) ??
          gt("Could not check source changes."))
        : !after
          ? before
            ? gt("Earlier edits were cleared. No source changes remain.")
            : completed && !failed && baseline && applied.has(baseline)
              ? gt("Saved")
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
        {!listingOnly && !canReview && (
          <span>
            {failed && <strong>{gt("Turn failed.")} </strong>}
            {label}
          </span>
        )}
        {canReview && after && (
          <SourceDraftReview
            id={id}
            workspace={workspace}
            digest={after}
            onSaved={() => {
              if (baseline) applied.add(baseline);
            }}
            record={edit && turn ? { environmentId: turn.environmentId, edit } : undefined}
          />
        )}
        {proposal && (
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
