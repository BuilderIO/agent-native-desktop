import { useOpenEditor } from "../workspace-apps/useOpenEditor";

import type {
  DesktopHandoffApprovalChallenge,
  DesktopHandoffReviewedMod,
  DesktopHandoffReviewSummary,
  DesktopHandoffReviewTargetKind,
} from "@t3tools/contracts";
import { T, useGT, Var } from "gt-react-native";
import { useRef, useState } from "react";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { Notice } from "../../components/ui/Notice";
import { AppArtwork } from "../workspace-apps/AppArtwork";
import { SettingsSection } from "../settings/components/SettingsSection";
import { MacHandoffDestinationBar } from "./MacHandoffDestinationBar";
import { MacHandoffReviewSheet, MacModApprovalSheet } from "./MacHandoffReviewSheet";
import { useMacHandoff, usePairedMacs } from "./macHandoffState";

interface ReviewSheetTarget {
  readonly targetKind: DesktopHandoffReviewTargetKind;
  readonly targetId: string;
  readonly targetName: string;
  readonly canKeep: boolean;
  readonly canDiscard: boolean;
  readonly canRollback: boolean;
}

interface PendingModAction {
  readonly kind: "mod_apply" | "mod_undo";
  readonly mod: DesktopHandoffReviewedMod;
}

export function MacHandoffModsSection(props: {
  readonly query: string;
  readonly t3Only?: boolean;
  readonly appFilter?: string;
}) {
  const gt = useGT();

  const openEditor = useOpenEditor();
  const { selectedDestination, canOpenApps } = usePairedMacs();
  const handoff = useMacHandoff(selectedDestination);
  const [reviewTarget, setReviewTarget] = useState<ReviewSheetTarget | null>(null);
  const [reviewData, setReviewData] = useState<DesktopHandoffReviewSummary | null>(null);
  const [reviewLoading, setReviewLoading] = useState(false);
  const [reviewError, setReviewError] = useState<string | null>(null);

  const [modAction, setModAction] = useState<PendingModAction | null>(null);
  const [approvalChallenge, setApprovalChallenge] =
    useState<DesktopHandoffApprovalChallenge | null>(null);
  const [approvalLoading, setApprovalLoading] = useState(false);
  const [approvalError, setApprovalError] = useState<string | null>(null);
  const prepareSeqRef = useRef(0);

  if (!selectedDestination) return null;

  const snapshot = handoff.snapshot;
  const anyActive =
    snapshot?.activeRequest !== undefined || snapshot?.activeModRequest !== undefined;
  const limitedAccess = snapshot?.phoneApprovalAllowed === false;
  const normalizedQuery = props.query.trim().toLowerCase();
  const effectiveFilter = props.appFilter ?? (props.t3Only ? "t3" : "all");

  const openReview = async (target: ReviewSheetTarget) => {
    setReviewTarget(target);
    setReviewData(null);
    setReviewError(null);
    setReviewLoading(true);
    const result = await handoff.fetchReview(target.targetKind, target.targetId);
    setReviewData(result.review);
    setReviewError(result.error);
    setReviewLoading(false);
  };

  const openModApproval = async (pending: PendingModAction) => {
    const seq = ++prepareSeqRef.current;
    setModAction(pending);
    setApprovalChallenge(null);
    setApprovalError(null);
    setApprovalLoading(true);
    const result = await handoff.prepareApproval({
      kind: pending.kind,
      appId: pending.mod.appId,
      modId: pending.mod.id,
      baseVersion: pending.mod.baseVersion,
    });
    if (prepareSeqRef.current !== seq) return;
    setApprovalChallenge(result.challenge);
    setApprovalError(result.error);
    setApprovalLoading(false);
  };

  const confirmModAction = async () => {
    if (!approvalChallenge) return;
    setApprovalError(null);
    const input = {
      appId: approvalChallenge.appId,
      modId: approvalChallenge.modId,
      baseVersion: approvalChallenge.baseVersion,
      modVersion: approvalChallenge.modVersion,
      ...(approvalChallenge.canApproveOnPhone && approvalChallenge.approvalId
        ? { approvalId: approvalChallenge.approvalId }
        : {}),
    };
    const result =
      approvalChallenge.kind === "mod_undo"
        ? await handoff.requestReviewedModUndo(input)
        : await handoff.requestReviewedModApply(input);
    if (result.state) {
      setModAction(null);
      setApprovalChallenge(null);
      setApprovalError(null);
      return;
    }
    // Invalidate the spent or expired challenge so the user reviews fresh state instead of retrying it.
    setApprovalChallenge(null);
    setApprovalError(
      result.error ?? gt`Could not send confirmation to ${{ mac: selectedDestination.name }}.`,
    );
  };

  const previewItems: ReviewSheetTarget[] = [];
  const keptItems: Array<{
    readonly targetKind: DesktopHandoffReviewTargetKind;
    readonly targetId: string;
    readonly targetName: string;
    readonly canRollback: boolean;
    readonly unavailableReason?: string;
  }> = [];

  if (snapshot) {
    if (snapshot.t3.supported && (effectiveFilter === "all" || effectiveFilter === "t3")) {
      if (snapshot.t3.previewing) {
        previewItems.push({
          targetKind: "t3_mod",
          targetId: "t3",
          targetName: "T3",
          canKeep: true,
          canDiscard: true,
          canRollback: snapshot.t3.canRollback,
        });
      } else if (snapshot.t3.saved) {
        keptItems.push({
          targetKind: "t3_mod",
          targetId: "t3",
          targetName: "T3",
          canRollback: snapshot.t3.canRollback,
        });
      }
    }

    for (const editor of snapshot.editors) {
      if (effectiveFilter !== "all" && effectiveFilter !== editor.id) continue;
      if (editor.previewing) {
        previewItems.push({
          targetKind: "editor_source",
          targetId: editor.id,
          targetName: editor.name,
          canKeep: true,
          canDiscard: true,
          canRollback: editor.canRollback,
        });
      } else if (editor.saved) {
        keptItems.push({
          targetKind: "editor_source",
          targetId: editor.id,
          targetName: editor.name,
          canRollback: editor.canRollback,
          ...(editor.rollbackUnavailableReason
            ? { unavailableReason: editor.rollbackUnavailableReason }
            : {}),
        });
      }
    }
  }

  const reviewedMods = (snapshot?.reviewedMods ?? []).filter((mod) => {
    if (effectiveFilter !== "all" && mod.appId !== effectiveFilter) return false;
    if (normalizedQuery.length === 0) return true;
    return [mod.appName, mod.name, mod.description].some((value) =>
      value.toLowerCase().includes(normalizedQuery),
    );
  });

  // Fallback for older Macs that only publish legacy `t3.mods` without `reviewedMods`.
  const legacyT3Mods =
    snapshot?.reviewedMods !== undefined || (effectiveFilter !== "all" && effectiveFilter !== "t3")
      ? []
      : (snapshot?.t3.mods ?? []).filter((mod) =>
          normalizedQuery.length === 0
            ? true
            : ["T3", mod.name, mod.instructions].some((value) =>
                value.toLowerCase().includes(normalizedQuery),
              ),
        );

  const unpreparedSetupItems: Array<{
    readonly targetKind: DesktopHandoffReviewTargetKind;
    readonly targetId: string;
    readonly targetName: string;
  }> = [];
  if (snapshot && limitedAccess && selectedDestination.canOperate) {
    if (
      snapshot.t3.supported &&
      !snapshot.t3.prepared &&
      (effectiveFilter === "all" || effectiveFilter === "t3")
    ) {
      unpreparedSetupItems.push({ targetKind: "t3_mod", targetId: "t3", targetName: "T3" });
    }
    for (const editor of snapshot.editors) {
      if (editor.prepared) continue;
      if (effectiveFilter !== "all" && effectiveFilter !== editor.id) continue;
      unpreparedSetupItems.push({
        targetKind: "editor_source",
        targetId: editor.id,
        targetName: editor.name,
      });
    }
  }

  return (
    <View className="gap-3">
      <MacHandoffDestinationBar />

      {selectedDestination.availability === "ready" && limitedAccess ? (
        <Notice
          tone="default"
          icon="desktopcomputer"
          message={gt`This phone has limited access. App edits require full access, and setup or mod requests open a confirmation dialog on ${{ mac: selectedDestination.name }}.`}
        />
      ) : null}

      {selectedDestination.availability === "ready" && unpreparedSetupItems.length > 0 ? (
        <SettingsSection title={gt`Set up on ${{ mac: selectedDestination.name }}`}>
          {unpreparedSetupItems.map((item) => (
            <View
              key={`setup:${item.targetKind}:${item.targetId}`}
              className="flex-row items-center gap-3 border-b border-border-subtle px-3.5 py-3 last:border-b-0"
            >
              <AppArtwork id={item.targetId} size={32} />
              <View className="min-w-0 flex-1 gap-0.5">
                <Text className="text-sm font-t3-medium text-foreground">{item.targetName}</Text>
                <Text className="text-xs text-foreground-muted">
                  {gt`Needs one-time setup on ${{ mac: selectedDestination.name }}.`}
                </Text>
              </View>
              <Button
                size="compact"
                tone="secondary"
                label={gt`Set up on ${{ mac: selectedDestination.name }}`}
                disabled={anyActive || handoff.submitting}
                onPress={() => void handoff.requestMacSetup(item.targetKind, item.targetId)}
              />
            </View>
          ))}
        </SettingsSection>
      ) : null}

      {selectedDestination.availability === "ready" && previewItems.length > 0 ? (
        <SettingsSection title={gt`Ready for review on ${{ mac: selectedDestination.name }}`}>
          {previewItems.map((item) => (
            <View
              key={`${item.targetKind}:${item.targetId}`}
              className="gap-2.5 border-b border-border-subtle px-3.5 py-3 last:border-b-0"
            >
              <View className="gap-0.5">
                <Text className="text-sm font-t3-bold text-foreground">{item.targetName}</Text>
                <Text className="text-xs text-foreground-muted">
                  <T>
                    Preview built on <Var>{selectedDestination.name}</Var>. Review the diff before
                    keeping, or discard it.
                  </T>
                </Text>
              </View>
              <View className="flex-row flex-wrap gap-2">
                <Button
                  size="compact"
                  tone="primary"
                  icon="doc.text"
                  label={gt`Review & Keep`}
                  accessibilityLabel={gt`Review ${{ name: item.targetName }} changes`}
                  onPress={() => void openReview(item)}
                />
                <Button
                  size="compact"
                  tone="secondary"
                  label={gt`Discard`}
                  accessibilityLabel={gt`Discard ${{ name: item.targetName }} preview`}
                  disabled={anyActive || handoff.submitting}
                  onPress={() => void handoff.requestDiscard(item.targetKind, item.targetId)}
                />
              </View>
            </View>
          ))}
        </SettingsSection>
      ) : null}

      {selectedDestination.availability === "ready" && keptItems.length > 0 ? (
        <SettingsSection title={gt`Kept on ${{ mac: selectedDestination.name }}`}>
          {keptItems.map((item) => {
            const macApp =
              canOpenApps && snapshot?.phoneApps?.find((app) => app.id === item.targetId);
            return (
              <View
                key={`${item.targetKind}:${item.targetId}`}
                className="flex-row items-center gap-3 border-b border-border-subtle px-3.5 py-3 last:border-b-0"
              >
                <View className="min-w-0 flex-1 gap-0.5">
                  <Text className="text-sm font-t3-medium text-foreground">{item.targetName}</Text>
                  <Text className="text-xs text-foreground-muted">
                    {item.canRollback
                      ? gt`Active · Undo available`
                      : (item.unavailableReason ?? gt`Active`)}
                  </Text>
                </View>
                {macApp ? (
                  <Button
                    size="compact"
                    label={gt`Open`}
                    onPress={() =>
                      openEditor({
                        id: macApp.id,
                        macApp,
                        macId: selectedDestination.environmentId,
                      })
                    }
                  />
                ) : null}
                {item.canRollback ? (
                  <Button
                    size="compact"
                    tone="secondary"
                    icon="arrow.uturn.backward"
                    label={gt`Roll back`}
                    accessibilityLabel={gt`Roll back ${{ name: item.targetName }} on ${{ mac: selectedDestination.name }}`}
                    disabled={anyActive || handoff.submitting}
                    onPress={() => void handoff.requestRollback(item.targetKind, item.targetId)}
                  />
                ) : null}
              </View>
            );
          })}
        </SettingsSection>
      ) : null}

      {selectedDestination.availability === "ready" && reviewedMods.length > 0 ? (
        <SettingsSection title={gt`Mods on ${{ mac: selectedDestination.name }}`}>
          {reviewedMods.map((mod) => {
            const macApp = canOpenApps && snapshot?.phoneApps?.find((app) => app.id === mod.appId);
            return (
              <View
                key={mod.id}
                className="flex-row items-center gap-3 border-b border-border-subtle px-3.5 py-3 last:border-b-0"
              >
                <AppArtwork id={mod.appId} size={36} />
                <View className="min-w-0 flex-1 gap-0.5">
                  {effectiveFilter === "all" ? (
                    <Text className="text-xs font-t3-medium text-foreground-muted">
                      {mod.appName}
                    </Text>
                  ) : null}
                  <Text className="text-sm font-t3-medium text-foreground">{mod.name}</Text>
                  <Text className="text-xs text-foreground-muted" numberOfLines={2}>
                    {mod.disabledReason ?? mod.description}
                  </Text>
                </View>
                {mod.installed ? (
                  <View className="flex-row items-center gap-1.5">
                    {macApp ? (
                      <Button
                        size="compact"
                        tone="secondary"
                        label={gt`Open`}
                        onPress={() =>
                          openEditor({
                            id: macApp.id,
                            macApp,
                            macId: selectedDestination.environmentId,
                          })
                        }
                      />
                    ) : null}
                    {mod.canUndo ? (
                      <Button
                        size="compact"
                        tone="secondary"
                        label={gt`Undo`}
                        accessibilityLabel={gt`Undo ${{ name: mod.name }} on ${{ mac: selectedDestination.name }}`}
                        disabled={anyActive || handoff.submitting || Boolean(mod.disabledReason)}
                        onPress={() => void openModApproval({ kind: "mod_undo", mod })}
                      />
                    ) : (
                      <Text className="text-xs font-t3-medium text-foreground-muted">
                        <T>Installed</T>
                      </Text>
                    )}
                  </View>
                ) : (
                  <Button
                    size="compact"
                    tone="primary"
                    label={gt`Apply`}
                    accessibilityLabel={gt`Apply ${{ name: mod.name }} on ${{ mac: selectedDestination.name }}`}
                    disabled={anyActive || handoff.submitting || Boolean(mod.disabledReason)}
                    onPress={() => void openModApproval({ kind: "mod_apply", mod })}
                  />
                )}
              </View>
            );
          })}
        </SettingsSection>
      ) : null}

      {selectedDestination.availability === "ready" &&
      snapshot?.t3.supported &&
      legacyT3Mods.length > 0 ? (
        <SettingsSection title={gt`T3 mods on ${{ mac: selectedDestination.name }}`}>
          {legacyT3Mods.map((mod) => (
            <View
              key={mod.id}
              className="flex-row items-center gap-3 border-b border-border-subtle px-3.5 py-3 last:border-b-0"
            >
              <AppArtwork id="t3" size={36} />
              <View className="min-w-0 flex-1 gap-0.5">
                <Text className="text-sm font-t3-medium text-foreground">{mod.name}</Text>
                <Text className="text-xs text-foreground-muted" numberOfLines={2}>
                  {mod.instructions}
                </Text>
              </View>
              {mod.installed ? (
                <Text className="text-xs font-t3-medium text-foreground-muted">
                  <T>Installed</T>
                </Text>
              ) : (
                <Button
                  size="compact"
                  tone="secondary"
                  label={gt`Preview on Mac`}
                  accessibilityLabel={gt`Preview ${{ name: mod.name }} on ${{ mac: selectedDestination.name }}`}
                  disabled={anyActive || handoff.submitting || snapshot.t3.previewing}
                  onPress={() => void handoff.requestT3ModPreview(mod.id)}
                />
              )}
            </View>
          ))}
        </SettingsSection>
      ) : null}

      {modAction ? (
        <MacModApprovalSheet
          macName={selectedDestination.name}
          loading={approvalLoading}
          challenge={approvalChallenge}
          error={approvalError}
          busy={handoff.submitting}
          onConfirm={() => void confirmModAction()}
          onRetry={() => void openModApproval(modAction)}
          onClose={() => {
            prepareSeqRef.current += 1;
            setModAction(null);
            setApprovalChallenge(null);
            setApprovalError(null);
            setApprovalLoading(false);
          }}
        />
      ) : null}

      {reviewTarget ? (
        <MacHandoffReviewSheet
          macName={selectedDestination.name}
          targetName={reviewTarget.targetName}
          loading={reviewLoading}
          review={reviewData}
          error={reviewError}
          busy={handoff.submitting}
          canKeep={reviewTarget.canKeep && reviewData !== null}
          canDiscard={reviewTarget.canDiscard}
          canRollback={reviewTarget.canRollback}
          onKeep={() => {
            if (!reviewData) return;
            void handoff
              .requestKeep(reviewTarget.targetKind, reviewTarget.targetId, reviewData.reviewDigest)
              .then(() => setReviewTarget(null));
          }}
          onDiscard={() => {
            void handoff
              .requestDiscard(reviewTarget.targetKind, reviewTarget.targetId)
              .then(() => setReviewTarget(null));
          }}
          onRollback={() => {
            void handoff
              .requestRollback(reviewTarget.targetKind, reviewTarget.targetId)
              .then(() => setReviewTarget(null));
          }}
          onRetry={() => void openReview(reviewTarget)}
          onClose={() => setReviewTarget(null)}
        />
      ) : null}
    </View>
  );
}
