import { useAtomValue } from "@effect/atom-react";
import type { AlwaysOnFeedActionInput, AlwaysOnFeedItem } from "@t3tools/contracts/alwaysOn";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { IconCircleCheck } from "@tabler/icons-react";
import { useGT } from "gt-react";
import { type ComponentProps, useState } from "react";

import { cn } from "../../lib/utils";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { ProactiveCardView } from "./ProactiveCardView";

export function FeedProactiveCardView({
  item,
  environmentId,
  ruleActive,
  onAccepted,
  ...props
}: Omit<ComponentProps<typeof ProactiveCardView>, "card" | "onAction"> & {
  readonly item: AlwaysOnFeedItem;
  readonly environmentId: EnvironmentId;
  readonly ruleActive: boolean;
  readonly onAccepted?: (() => void) | undefined;
}) {
  const canOperate = useAtomValue(
    serverEnvironment.alwaysOnFeedAction.permissionAtom(environmentId),
  );
  const canManageRules = useAtomValue(
    serverEnvironment.alwaysOnFeedAction.permissionAtom(environmentId, { action: "graduate" }),
  );
  const feedAction = useAtomCommand(serverEnvironment.alwaysOnFeedAction);
  return (
    <FeedProactiveCardContent
      {...props}
      item={item}
      ruleActive={ruleActive}
      canManageRules={canManageRules}
      onAccepted={onAccepted}
      onFeedAction={
        canOperate
          ? async (input) => {
              const result = await feedAction({ environmentId, input });
              return result._tag === "Success" && result.value.changed > 0;
            }
          : undefined
      }
    />
  );
}

export function FeedProactiveCardContent({
  item,
  ruleActive,
  canManageRules,
  onAccepted,
  onFeedAction,
  ...props
}: Omit<ComponentProps<typeof ProactiveCardView>, "card" | "onAction"> & {
  readonly item: AlwaysOnFeedItem;
  readonly ruleActive: boolean;
  readonly canManageRules: boolean;
  readonly onAccepted?: (() => void) | undefined;
  readonly onFeedAction?: ((input: AlwaysOnFeedActionInput) => Promise<boolean>) | undefined;
}) {
  const gt = useGT();
  const [actionPending, setActionPending] = useState(false);
  const run = async (input: AlwaysOnFeedActionInput) => {
    if (onFeedAction === undefined || actionPending) return;
    setActionPending(true);
    const succeeded = await onFeedAction(input);
    setActionPending(false);
    if (succeeded && input.action === "accept") onAccepted?.();
  };
  const pattern = item.pattern;
  const canAct = onFeedAction !== undefined && item.status === "delivered";
  const canAccept = canAct && item.acceptedActionIndex === undefined;

  if (item.autoHandled) {
    return (
      <article className="max-w-xl rounded-xl border border-border bg-card px-3.5 py-2.5 text-card-foreground">
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
          <div className="flex min-w-0 items-center gap-2">
            <IconCircleCheck className="size-4 shrink-0 text-success" aria-hidden="true" />
            <div className="min-w-0">
              <h3 className="text-sm font-medium wrap-anywhere">{item.card.title}</h3>
              <p className="text-xs text-muted-foreground">{gt`Auto-handled`}</p>
            </div>
          </div>
          {onFeedAction && canManageRules && ruleActive && pattern ? (
            <Button
              size="sm-multiline"
              variant="ghost-muted"
              disabled={actionPending}
              onClick={() => void run({ action: "revoke", patternKey: pattern.key })}
            >
              {gt`Ask me next time`}
            </Button>
          ) : null}
        </div>
      </article>
    );
  }

  return (
    <ProactiveCardView
      {...props}
      card={item.card}
      actionPending={actionPending}
      onAction={
        canAccept
          ? (_action, actionIndex) => void run({ action: "accept", itemId: item.id, actionIndex })
          : undefined
      }
      onDismiss={canAccept ? () => void run({ action: "dismiss", itemId: item.id }) : undefined}
      footer={
        canAct && canManageRules && item.canGraduateToAutonomous && pattern && !ruleActive ? (
          <div
            className={cn(
              "mt-3 flex flex-wrap items-center gap-x-3 gap-y-1",
              props.inlinePreview === undefined && "border-t border-border pt-2",
            )}
          >
            <p className="min-w-0 flex-1 basis-28 text-xs wrap-anywhere text-muted-foreground">
              {pattern.label}
            </p>
            <div className="flex flex-wrap gap-1">
              <Button
                size="sm-multiline"
                variant="secondary"
                disabled={actionPending}
                onClick={() => void run({ action: "graduate", itemId: item.id })}
              >
                {gt`Auto-handle similar`}
              </Button>
              <Button
                size="sm-multiline"
                variant="ghost-muted"
                disabled={actionPending}
                onClick={() => void run({ action: "decline", itemId: item.id })}
              >
                {gt`Not now`}
              </Button>
            </div>
          </div>
        ) : null
      }
    />
  );
}
