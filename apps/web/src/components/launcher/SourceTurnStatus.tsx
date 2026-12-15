import { SourceDraftReview } from "./SourceDraftReview";
import { Button } from "../ui/button";
import { source } from "./sourceClient";
import { useGT } from "gt-react";
import { FileDiffIcon, InfoIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { showModListing, useLibrary } from "./library";
import { sourceBaseline } from "./sourceTurn";

type Props = {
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
  if (!sideChat || !sourceChat || !active || styleWorkspace !== props.workspace) return null;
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
      id={active}
      {...props}
    />
  );
}

function SourceResult({ id, workspace, messageId, failed, completed }: Props & { id: string }) {
  const gt = useGT();
  const [proposal, showProposal] = useState<"existing" | "changed">();
  const baseline = sourceBaseline(messageId, id, workspace);
  const [after, setAfter] = useState<string | null>();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Check the managed workspace once when its run settles. Ignore late results after navigation.
  useEffect(() => {
    let current = true;
    void source({ action: "sourceDraft", id, workspace }).then(
      (result) => {
        if (current) {
          setAfter(result.draftDigest ?? null);
          if (result.hasProposal) {
            const changed =
              baseline && result.proposalStamp && baseline.stamp !== result.proposalStamp;
            showProposal(changed ? "changed" : "existing");
            if (changed) showModListing(workspace, messageId);
          }
        }
      },
      () => {
        if (current) setAfter(null);
      },
    );
    return () => {
      current = false;
    };
  }, [id, workspace, messageId, baseline]);

  const before = baseline?.digest ?? null;
  const listingOnly = !failed && proposal === "changed" && before !== null && before === after;
  const canReview = completed && !failed && before === "" && after && proposal !== "changed";
  const Icon = after ? FileDiffIcon : InfoIcon;
  const label =
    after === undefined
      ? gt("Checking source changes…")
      : after === null
        ? gt("Could not check source changes.")
        : !after
          ? before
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
      <div className="flex flex-col items-start gap-1">
        {!listingOnly && !canReview && (
          <span>
            {failed && <strong>{gt("Turn failed.")} </strong>}
            {label}
          </span>
        )}
        {canReview && after && <SourceDraftReview id={id} workspace={workspace} digest={after} />}
        {proposal && (
          <Button size="sm" variant="outline" onClick={() => showModListing(workspace, messageId)}>
            {gt("Review mod listing")}
          </Button>
        )}
      </div>
    </div>
  );
}
