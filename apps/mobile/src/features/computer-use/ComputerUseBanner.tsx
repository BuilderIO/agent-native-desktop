import { useIsFocused } from "@react-navigation/native";
import {
  type ComputerUsePendingApproval,
  type ComputerUseSession,
} from "@t3tools/contracts/computerUse";
import { type EnvironmentId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { Pressable, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { useAppForeground } from "../../lib/appState";
import { computerUseEnvironment } from "../../state/computerUse";
import { useAtomCommand } from "../../state/use-atom-command";
import { computerUseBannerKind } from "./computerUsePresentation";
import { ComputerUseFrameView } from "./ComputerUseFrameView";
import { useStopComputerUse } from "./useStopComputerUse";

/**
 * Above the composer while the agent uses the host's computer: the question it is blocked on, or
 * a live view with Stop. Render it only where the host offers computer use.
 */
export function ComputerUseBanner(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly hostLabel: string;
  readonly session: ComputerUseSession | null;
  readonly canOperate: boolean;
  /** Ends the thread's running turn, through the thread's own Stop. */
  readonly onInterruptThread?: (() => void) | undefined;
  readonly onOpen: () => void;
}) {
  const kind = computerUseBannerKind(props.session);
  const session = props.session;
  if (kind === null || session === null) return null;
  return (
    <View className="px-4 pb-2">
      {kind === "approval" && session.pending !== null ? (
        <ApprovalCard
          environmentId={props.environmentId}
          threadId={props.threadId}
          hostLabel={props.hostLabel}
          pending={session.pending}
          canOperate={props.canOperate}
        />
      ) : (
        <ControllingCard {...props} session={session} />
      )}
    </View>
  );
}

function ApprovalCard(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly hostLabel: string;
  readonly pending: ComputerUsePendingApproval;
  readonly canOperate: boolean;
}) {
  const gt = useGT();
  const { environmentId, threadId, pending } = props;
  const respond = useAtomCommand(computerUseEnvironment.respond, {
    label: "answer computer use request",
    reportFailure: false,
  });
  // The request already answered, hidden until the host moves on; a failed answer shows it again.
  const [answered, setAnswered] = useState<string | null>(null);
  if (answered === pending.requestId) return null;

  const answer = (decision: "allow" | "deny") => {
    setAnswered(pending.requestId);
    void respond({
      environmentId,
      input: { threadId, requestId: pending.requestId, decision },
    }).then((result) => {
      if (result._tag === "Success") return;
      setAnswered(null);
      Dialog.alert(gt`Could not send your answer`, gt`The agent is still waiting. Try again.`);
    });
  };
  const isArm = pending.kind === "arm";
  return (
    <View className="gap-3 rounded-2xl border border-border bg-card p-4">
      <Text className="text-base font-t3-medium text-foreground" accessibilityLiveRegion="polite">
        {isArm ? gt`Allow computer use on ${{ host: props.hostLabel }}?` : pending.summary}
      </Text>
      <View className="flex-row gap-2">
        <Button
          label={isArm ? gt`Allow` : gt`Allow once`}
          tone="primary"
          size="compact"
          disabled={!props.canOperate}
          onPress={() => answer("allow")}
        />
        <Button
          label={gt`Deny`}
          tone="secondary"
          size="compact"
          disabled={!props.canOperate}
          onPress={() => answer("deny")}
        />
      </View>
    </View>
  );
}

const THUMBNAIL_WIDTH = 96;
const THUMBNAIL_HEIGHT = 60;

function ControllingCard(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly hostLabel: string;
  readonly session: ComputerUseSession;
  readonly canOperate: boolean;
  readonly onInterruptThread?: (() => void) | undefined;
  readonly onOpen: () => void;
}) {
  const gt = useGT();
  const focused = useIsFocused();
  const foreground = useAppForeground();
  const { session } = props;
  const { stopping, stop } = useStopComputerUse({
    environmentId: props.environmentId,
    threadId: props.threadId,
    session,
    onInterrupt: props.onInterruptThread,
  });
  if (stopping) return null;
  return (
    <View className="flex-row items-center gap-3 rounded-2xl border border-border bg-card p-3">
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={gt`Open live view of ${{ host: props.hostLabel }}`}
        onPress={props.onOpen}
        className="overflow-hidden rounded-lg border border-border active:opacity-70"
        style={{ width: THUMBNAIL_WIDTH, height: THUMBNAIL_HEIGHT }}
      >
        <View pointerEvents="none" className="flex-1">
          <ComputerUseFrameView
            key={props.threadId}
            environmentId={props.environmentId}
            threadId={props.threadId}
            frameSeq={session.frameSeq}
            live={focused && foreground}
            contentFit="cover"
          />
        </View>
      </Pressable>
      <View className="min-w-0 flex-1 gap-0.5">
        <Text className="text-sm font-t3-medium text-foreground" numberOfLines={1}>
          {gt`Agent is controlling ${{ host: props.hostLabel }}`}
        </Text>
        {session.lastAction !== null ? (
          <Text className="text-xs text-foreground-muted" numberOfLines={1}>
            {session.lastAction}
          </Text>
        ) : null}
      </View>
      <Button
        label={gt`Stop`}
        icon="stop.fill"
        tone="danger"
        size="compact"
        disabled={!props.canOperate}
        onPress={stop}
      />
    </View>
  );
}
