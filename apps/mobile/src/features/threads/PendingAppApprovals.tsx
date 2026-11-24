import { ApprovalCard } from "./ApprovalCard";
import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import {
  appActionApprovalMessage,
  approvalEntryFromProjectedItem,
  createApprovalRefreshKey,
  describeAppActionApproval,
} from "@t3tools/client-runtime/app-action-approval";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { PendingAppActionApproval, ScopedThreadRef } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { Linking, ScrollView, View } from "react-native";
import Animated, { useAnimatedStyle, type DerivedValue } from "react-native-reanimated";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { serverEnvironment } from "../../state/server";
import { environmentThreadDetails } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { T, useGT, Var } from "gt-react-native";

export function PendingAppApprovals({
  threadRef,
  updatedAt,
  maxHeight,
  onSendAppMessage,
}: {
  threadRef: ScopedThreadRef;
  updatedAt: string;
  maxHeight: DerivedValue<number>;
  onSendAppMessage: (text: string, target: ScopedThreadRef) => Promise<void>;
}) {
  const entries = useAtomValue(environmentThreadDetails.timelineVisibleTurnItemsAtom(threadRef));
  const [openedAt] = useState(Date.now);
  const [keyForTail] = useState(() => createApprovalRefreshKey(approvalEntryFromProjectedItem));
  const refreshKey = keyForTail(entries, updatedAt);
  const [activated, setActivated] = useState(false);
  const active = activated || Date.parse(updatedAt) > openedAt - 15 * 60_000 || refreshKey !== "[]";
  if (active && !activated) setActivated(true);
  if (!active) return null;
  return (
    <ThreadAppApprovals
      threadRef={threadRef}
      refreshKey={refreshKey}
      maxHeight={maxHeight}
      onSendAppMessage={onSendAppMessage}
    />
  );
}

function ThreadAppApprovals({
  threadRef,
  refreshKey,
  maxHeight,
  onSendAppMessage,
}: {
  threadRef: ScopedThreadRef;
  refreshKey: string;
  maxHeight: DerivedValue<number>;
  onSendAppMessage: (text: string, target: ScopedThreadRef) => Promise<void>;
}) {
  const gt = useGT();
  const atom = serverEnvironment.appActionApprovals({
    environmentId: threadRef.environmentId,
    input: { threadId: threadRef.threadId },
  });
  const result = useAtomValue(atom);
  const refresh = useAtomRefresh(atom);
  const data = AsyncResult.getOrElse(result, () => []);
  const lastRefreshKey = useRef(refreshKey);
  const [now, setNow] = useState(Date.now);
  const [sendError, setSendError] = useState<string | null>(null);
  const heightStyle = useAnimatedStyle(() => ({ maxHeight: Math.min(320, maxHeight.value / 2) }));
  const send = async (text: string, target: ScopedThreadRef) => {
    setSendError(null);
    await onSendAppMessage(text, target).catch(() =>
      setSendError(gt("Could not tell the agent. Send it a message to continue.")),
    );
  };
  const items = data.filter((item) => item.expiresAt > now);
  const nextExpiry = items.reduce((earliest, item) => Math.min(earliest, item.expiresAt), Infinity);
  const nextUpdate = items.reduce(
    (earliest, item) =>
      Math.min(
        earliest,
        item.expiresAt - (Math.ceil((item.expiresAt - now) / 60_000) - 1) * 60_000,
      ),
    Infinity,
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tool status changes invalidate the server's pending approval list
  useEffect(() => {
    if (refreshKey !== lastRefreshKey.current) {
      lastRefreshKey.current = refreshKey;
      if (refreshKey !== "[]") refresh();
    }
  }, [refreshKey, refresh]);
  const scheduleExpiry = useEffectEvent((updateAt: number) => {
    const timer = setTimeout(
      () => {
        const current = Date.now();
        setNow(current);
        if (current >= nextExpiry) refresh();
      },
      Math.max(0, updateAt - Date.now()),
    );
    return () => clearTimeout(timer);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- expiry updates minute labels and hides expired cards without polling
  useEffect(() => {
    if (Number.isFinite(nextUpdate)) return scheduleExpiry(nextUpdate);
  }, [nextUpdate]);
  if (items.length === 0 && sendError === null) return null;
  return (
    <Animated.View style={heightStyle} className="overflow-hidden">
      <ScrollView keyboardShouldPersistTaps="handled" nestedScrollEnabled style={{ flexShrink: 1 }}>
        <View className="gap-3 px-4 pb-3">
          {items.map((request) => (
            <AppApprovalCard
              key={JSON.stringify([request.id, request.app, request.tool, request.arguments])}
              request={request}
              threadRef={threadRef}
              onRefresh={refresh}
              onSendAppMessage={send}
              now={now}
            />
          ))}
          {sendError !== null ? (
            <Text accessibilityRole="alert" className="font-sans text-xs text-warning-foreground">
              {sendError}
            </Text>
          ) : null}
        </View>
      </ScrollView>
    </Animated.View>
  );
}

function AppApprovalCard({
  request,
  threadRef,
  onRefresh,
  onSendAppMessage,
  now,
}: {
  request: PendingAppActionApproval;
  threadRef: ScopedThreadRef;
  onRefresh: () => void;
  onSendAppMessage: (text: string, target: ScopedThreadRef) => Promise<void>;
  now: number;
}) {
  const gt = useGT();
  const decide = useAtomCommand(serverEnvironment.decideAppActionApproval, {
    reportFailure: false,
    reportDefect: false,
  });
  const allowed = useAtomValue(
    serverEnvironment.decideAppActionApproval.permissionAtom(threadRef.environmentId),
  );
  const sending = useRef(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const description = describeAppActionApproval(request);
  const minutes = Math.max(0, Math.ceil((request.expiresAt - now) / 60_000));
  const submit = async (decision: "approve" | "deny") => {
    if (sending.current || !allowed) return;
    if (request.expiresAt <= Date.now()) {
      onRefresh();
      return;
    }
    sending.current = true;
    setPending(true);
    setError(null);
    const result = await decide({
      environmentId: threadRef.environmentId,
      input: {
        threadId: threadRef.threadId,
        id: request.id,
        app: request.app,
        tool: request.tool,
        arguments: request.arguments,
        decision,
      },
    }).catch(() => null);
    if (result === null) setError(gt("Could not decide this request."));
    else if (result._tag === "Failure") {
      const failure = squashAtomCommandFailure(result);
      setError(failure instanceof Error ? failure.message : gt("Could not decide this request."));
    } else {
      await onSendAppMessage(
        appActionApprovalMessage(decision, request.tool, request.app),
        threadRef,
      );
    }
    sending.current = false;
    setPending(false);
    onRefresh();
  };
  return (
    <ApprovalCard.Root>
      <ApprovalCard.Label>
        {request.kind === "app_review" ? gt("Review needed") : gt("Approval needed")}
      </ApprovalCard.Label>
      <ApprovalCard.Title>{description.headline}</ApprovalCard.Title>
      <ApprovalCard.Detail>
        <T>
          <Var>{description.appName}</Var> · Expires in <Var>{minutes}</Var> min
        </T>
      </ApprovalCard.Detail>
      {description.details.map((detail) => (
        <View key={detail.label} className="gap-0.5">
          <Text className="font-t3-bold text-xs text-foreground-secondary">{detail.label}</Text>
          <ApprovalCard.Detail>{detail.value}</ApprovalCard.Detail>
        </View>
      ))}
      {request.kind === "app_review" ? (
        <>
          <ApprovalCard.Detail>
            <T>
              <Var>{description.appName}</Var> is holding this for review. Open it in the desktop
              app, or open the review page.
            </T>
          </ApprovalCard.Detail>
          {request.url?.startsWith("https://") ? (
            <Button
              label={gt("Open review")}
              onPress={() => {
                setError(null);
                void Linking.openURL(request.url).catch(() =>
                  setError(gt("Could not open this review.")),
                );
              }}
            />
          ) : null}
        </>
      ) : (
        <>
          <ApprovalCard.Actions>
            <Button
              label={gt("Approve")}
              tone="primary"
              disabled={!allowed || pending}
              onPress={() => void submit("approve")}
            />
            <Button
              label={gt("Deny")}
              tone="danger"
              disabled={!allowed || pending}
              onPress={() => void submit("deny")}
            />
          </ApprovalCard.Actions>
          {!allowed ? (
            <Text className="font-sans text-xs text-foreground-muted">
              <T>This connection cannot respond to approvals.</T>
            </Text>
          ) : null}
        </>
      )}
      <Button
        label={detailsOpen ? gt("Hide details") : gt("Details")}
        tone="text"
        onPress={() => setDetailsOpen(!detailsOpen)}
      />
      {detailsOpen ? (
        <ScrollView
          style={{ maxHeight: 120 }}
          keyboardShouldPersistTaps="handled"
          nestedScrollEnabled
        >
          <Text selectable className="font-mono text-xs text-foreground-secondary">
            {description.technical.tool}
            {"\n"}
            {description.technical.arguments}
          </Text>
        </ScrollView>
      ) : null}
      {error !== null ? (
        <Text accessibilityRole="alert" className="font-sans text-xs text-warning-foreground">
          {error}
        </Text>
      ) : null}
    </ApprovalCard.Root>
  );
}
