import type {
  DesktopHandoffModTargetKind,
  DesktopHandoffReviewSummary,
  DesktopHandoffReviewTargetKind,
} from "@t3tools/contracts";
import { T, useGT, Var } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { Chip } from "../../components/ui/Chip";
import { Menu } from "../../components/ui/Menu";
import { Notice } from "../../components/ui/Notice";
import { MacHandoffReviewSheet } from "./MacHandoffReviewSheet";
import { useMacHandoff, usePairedMacs } from "./macHandoffState";

function isReviewTargetKind(
  kind: DesktopHandoffModTargetKind,
): kind is DesktopHandoffReviewTargetKind {
  return kind === "t3_mod" || kind === "editor_source";
}

export function MacHandoffDestinationBar() {
  const gt = useGT();
  const { destinations, selectedDestination, selectDestination } = usePairedMacs();
  const handoff = useMacHandoff(selectedDestination);
  const [dismissedRequestId, setDismissedRequestId] = useState<string | null>(null);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [loadedReview, setLoadedReview] = useState<DesktopHandoffReviewSummary | null>(null);
  const [reviewLoading, setReviewLoading] = useState(false);
  const [reviewError, setReviewError] = useState<string | null>(null);

  if (!selectedDestination) return null;

  const active = handoff.snapshot?.activeModRequest ?? handoff.snapshot?.activeRequest;
  const lastCandidates = [handoff.snapshot?.lastModRequest, handoff.snapshot?.lastRequest].filter(
    (entry): entry is NonNullable<typeof entry> =>
      entry !== undefined && entry.requestId !== dismissedRequestId,
  );
  const last =
    !active && lastCandidates.length > 0
      ? lastCandidates.reduce((newest, current) =>
          current.updatedAt >= newest.updatedAt ? current : newest,
        )
      : undefined;
  const visibleRequest = active ?? last;

  const statusLine =
    selectedDestination.availability === "ready"
      ? gt`Connected · Requests require approval on ${{ name: selectedDestination.name }}`
      : selectedDestination.availability === "offline"
        ? gt`Offline · Reconnect ${{ name: selectedDestination.name }} to send requests`
        : selectedDestination.availability === "read_only"
          ? gt`Read-only access · Grant maintain permission to send requests`
          : gt`Connect to the latest Agent-Native desktop app on ${{ name: selectedDestination.name }} for Mac mods.`;

  const openReviewForRequest = async () => {
    if (!visibleRequest || !isReviewTargetKind(visibleRequest.targetKind)) return;
    setReviewOpen(true);
    setLoadedReview(null);
    setReviewLoading(true);
    setReviewError(null);
    const result = await handoff.fetchReview(visibleRequest.targetKind, visibleRequest.targetId);
    setLoadedReview(result.review);
    setReviewError(result.error);
    setReviewLoading(false);
  };

  return (
    <View className="gap-2.5 rounded-2xl border border-border bg-card p-3.5">
      <View className="flex-row items-center gap-2.5">
        <View className="size-9 items-center justify-center rounded-xl bg-subtle">
          <SymbolView
            name="laptopcomputer"
            size={18}
            tintColorClassName="accent-icon"
            type="monochrome"
          />
        </View>
        <View className="min-w-0 flex-1 gap-0.5">
          <Text className="text-sm font-t3-bold text-foreground" numberOfLines={1}>
            {selectedDestination.name}
          </Text>
          <Text className="text-xs text-foreground-muted" numberOfLines={2}>
            {statusLine}
          </Text>
        </View>
        {destinations.length > 1 ? (
          <Menu
            accessibilityLabel={gt`Choose paired Mac destination`}
            shouldOpenOnLongPress={false}
            actions={destinations.map((destination) => ({
              id: destination.environmentId,
              title: destination.name,
              subtitle:
                destination.availability === "ready"
                  ? gt`Connected`
                  : destination.availability === "offline"
                    ? gt`Offline`
                    : destination.availability === "read_only"
                      ? gt`Read-only`
                      : gt`Update required`,
              state:
                destination.environmentId === selectedDestination.environmentId ? "on" : undefined,
            }))}
            onPressAction={({ nativeEvent }) => {
              const target = destinations.find(
                (destination) => destination.environmentId === nativeEvent.event,
              );
              if (target) selectDestination(target.environmentId);
            }}
          >
            <Chip label={gt`Switch`} trailingIcon="chevron.down" size="small" />
          </Menu>
        ) : null}
      </View>

      {handoff.error ? (
        <View className="gap-2">
          <Notice tone="danger" icon="exclamationmark.triangle" message={handoff.error} />
          <Button size="compact" tone="secondary" label={gt`Retry`} onPress={handoff.refresh} />
        </View>
      ) : null}

      {handoff.commandError ? (
        <Notice
          tone="danger"
          icon="exclamationmark.triangle"
          message={handoff.commandError}
          onDismiss={handoff.clearCommandError}
        />
      ) : null}

      {visibleRequest ? (
        <View className="gap-2 rounded-xl border border-border-subtle bg-subtle p-3">
          <View className="flex-row items-center gap-2">
            {visibleRequest.stage === "awaiting_approval" || visibleRequest.stage === "running" ? (
              <AppActivityIndicator size="small" />
            ) : (
              <SymbolView
                name={
                  visibleRequest.stage === "completed" ||
                  visibleRequest.stage === "ready_for_review"
                    ? "checkmark.circle.fill"
                    : "exclamationmark.triangle"
                }
                size={15}
                tintColorClassName={
                  visibleRequest.stage === "failed" ? "accent-danger-foreground" : "accent-icon"
                }
                type="monochrome"
              />
            )}
            <View className="min-w-0 flex-1">
              <Text className="text-xs font-t3-bold text-foreground" numberOfLines={1}>
                {visibleRequest.stage === "awaiting_approval"
                  ? gt`Waiting for approval on ${{ mac: selectedDestination.name }}`
                  : visibleRequest.stage === "running"
                    ? gt`Running on ${{ mac: selectedDestination.name }}`
                    : visibleRequest.stage === "ready_for_review"
                      ? gt`${{ name: visibleRequest.targetName }} ready for review`
                      : visibleRequest.stage === "completed"
                        ? gt`${{ name: visibleRequest.targetName }} updated on ${{ mac: selectedDestination.name }}`
                        : visibleRequest.stage === "declined"
                          ? gt`Declined on ${{ mac: selectedDestination.name }}`
                          : visibleRequest.stage === "cancelled"
                            ? gt`Request cancelled`
                            : gt`${{ name: visibleRequest.targetName }} request failed`}
              </Text>
              {visibleRequest.message ? (
                <Text className="text-xs text-foreground-muted" numberOfLines={2}>
                  {visibleRequest.message}
                </Text>
              ) : null}
            </View>
          </View>

          <View className="flex-row flex-wrap justify-end gap-2">
            {visibleRequest.stage === "awaiting_approval" && selectedDestination.canOperate ? (
              <Button
                size="compact"
                tone="secondary"
                label={gt`Cancel`}
                accessibilityLabel={gt`Cancel ${{ name: visibleRequest.targetName }} request`}
                onPress={() => void handoff.cancelRequest(visibleRequest.requestId)}
              />
            ) : null}

            {visibleRequest.stage === "ready_for_review" &&
            isReviewTargetKind(visibleRequest.targetKind) &&
            selectedDestination.canOperate ? (
              <>
                <Button
                  size="compact"
                  tone="primary"
                  label={gt`Review changes`}
                  onPress={() => void openReviewForRequest()}
                />
                <Button
                  size="compact"
                  tone="secondary"
                  label={gt`Discard`}
                  disabled={handoff.submitting}
                  onPress={() => {
                    if (isReviewTargetKind(visibleRequest.targetKind)) {
                      void handoff.requestDiscard(
                        visibleRequest.targetKind,
                        visibleRequest.targetId,
                      );
                    }
                  }}
                />
              </>
            ) : null}

            {!active && visibleRequest.stage !== "ready_for_review" ? (
              <Button
                size="compact"
                tone="text"
                label={gt`Dismiss`}
                onPress={() => setDismissedRequestId(visibleRequest.requestId)}
              />
            ) : null}
          </View>
        </View>
      ) : null}

      {reviewOpen && visibleRequest && isReviewTargetKind(visibleRequest.targetKind) ? (
        <MacHandoffReviewSheet
          macName={selectedDestination.name}
          targetName={visibleRequest.targetName}
          loading={reviewLoading}
          review={loadedReview}
          error={reviewError}
          busy={handoff.submitting}
          canKeep={visibleRequest.stage === "ready_for_review" && loadedReview !== null}
          canDiscard={visibleRequest.stage === "ready_for_review"}
          canRollback={false}
          onKeep={() => {
            if (isReviewTargetKind(visibleRequest.targetKind) && loadedReview) {
              void handoff
                .requestKeep(
                  visibleRequest.targetKind,
                  visibleRequest.targetId,
                  loadedReview.reviewDigest,
                )
                .then(() => setReviewOpen(false));
            }
          }}
          onDiscard={() => {
            if (isReviewTargetKind(visibleRequest.targetKind)) {
              void handoff
                .requestDiscard(visibleRequest.targetKind, visibleRequest.targetId)
                .then(() => setReviewOpen(false));
            }
          }}
          onRollback={() => {}}
          onRetry={() => void openReviewForRequest()}
          onClose={() => setReviewOpen(false)}
        />
      ) : null}

      {handoff.loading ? (
        <View className="flex-row items-center gap-2">
          <AppActivityIndicator size="small" />
          <Text className="text-xs text-foreground-muted">
            <T>
              Checking installed apps and mods on <Var>{selectedDestination.name}</Var>…
            </T>
          </Text>
        </View>
      ) : null}
    </View>
  );
}
