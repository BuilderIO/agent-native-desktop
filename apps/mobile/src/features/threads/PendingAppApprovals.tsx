import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import {
  appActionApprovalMessage,
  approvalEntryFromProjectedItem,
  createApprovalRefreshKey,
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
      setSendError("Could not tell the agent. Send it a message to continue."),
    );
  };
  const items = data.filter((item) => item.expiresAt > now);
  const nextExpiry = items.reduce((earliest, item) => Math.min(earliest, item.expiresAt), Infinity);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tool status changes invalidate the server's pending approval list
  useEffect(() => {
    if (refreshKey !== lastRefreshKey.current) {
      lastRefreshKey.current = refreshKey;
      if (refreshKey !== "[]") refresh();
    }
  }, [refreshKey, refresh]);
  const scheduleExpiry = useEffectEvent((expiresAt: number) => {
    const timer = setTimeout(
      () => {
        setNow(expiresAt);
        refresh();
      },
      Math.max(0, expiresAt - Date.now()),
    );
    return () => clearTimeout(timer);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- expiry invalidates server records and hides expired cards without polling
  useEffect(() => {
    if (Number.isFinite(nextExpiry)) return scheduleExpiry(nextExpiry);
  }, [nextExpiry]);
  const visible = items.filter((item) => item.kind !== "app_review" || !item.preCleared);
  if (visible.length === 0 && sendError === null) return null;
  return (
    <Animated.View style={heightStyle} className="overflow-hidden">
      <ScrollView keyboardShouldPersistTaps="handled" nestedScrollEnabled style={{ flexShrink: 1 }}>
        <View className="gap-3 px-4 pb-3">
          {visible.map((request) => (
            <AppApprovalCard
              key={JSON.stringify([request.id, request.app, request.tool, request.arguments])}
              request={request}
              threadRef={threadRef}
              onRefresh={refresh}
              onSendAppMessage={send}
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
}: {
  request: PendingAppActionApproval;
  threadRef: ScopedThreadRef;
  onRefresh: () => void;
  onSendAppMessage: (text: string, target: ScopedThreadRef) => Promise<void>;
}) {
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
    if (result === null) setError("Could not decide this request.");
    else if (result._tag === "Failure") {
      const failure = squashAtomCommandFailure(result);
      setError(failure instanceof Error ? failure.message : "Could not decide this request.");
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
    <View className="gap-2.5 rounded-[20px] border border-border bg-card-alt p-4">
      <Text className="font-t3-bold text-2xs uppercase tracking-[1.1px] text-foreground-secondary">
        {request.kind === "app_review" ? "Review needed" : "Approval needed"}
      </Text>
      <Text className="font-t3-bold text-lg text-foreground">{request.app}</Text>
      {request.kind === "app_review" ? (
        <>
          <Text className="font-sans text-sm leading-normal text-foreground-secondary">
            {request.app} is waiting for a review. Open it in the desktop app pane to continue.
          </Text>
          {request.url?.startsWith("https://") ? (
            <Button
              label="Open review"
              onPress={() => {
                setError(null);
                void Linking.openURL(request.url).catch(() =>
                  setError("Could not open this review."),
                );
              }}
            />
          ) : null}
        </>
      ) : (
        <>
          <Text selectable className="font-mono text-xs text-foreground-secondary">
            {request.tool}
          </Text>
          <ScrollView
            style={{ maxHeight: 120 }}
            keyboardShouldPersistTaps="handled"
            nestedScrollEnabled
          >
            <Text selectable className="font-sans text-sm leading-normal text-foreground-secondary">
              {JSON.stringify(request.arguments)}
            </Text>
          </ScrollView>
          <View className="flex-row flex-wrap gap-2.5">
            <Button
              label="Approve"
              tone="primary"
              disabled={!allowed || pending}
              onPress={() => void submit("approve")}
            />
            <Button
              label="Deny"
              tone="danger"
              disabled={!allowed || pending}
              onPress={() => void submit("deny")}
            />
          </View>
          {!allowed ? (
            <Text className="font-sans text-xs text-foreground-muted">
              This connection cannot respond to approvals.
            </Text>
          ) : null}
        </>
      )}
      {error !== null ? (
        <Text accessibilityRole="alert" className="font-sans text-xs text-warning-foreground">
          {error}
        </Text>
      ) : null}
    </View>
  );
}
