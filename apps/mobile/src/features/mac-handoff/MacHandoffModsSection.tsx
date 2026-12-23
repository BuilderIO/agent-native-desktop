import { uuidv4 } from "../../lib/uuid";
import { PhoneChangeSheet } from "./PhoneChangeSheet";
import { useOpenEditor } from "../workspace-apps/useOpenEditor";

import type {
  DesktopHandoffReviewSummary,
  EnvironmentId,
  DesktopHandoffSnapshot,
  PhoneRequestInput,
  DesktopHandoffReviewTargetKind,
} from "@t3tools/contracts";
import { T, useGT, Var } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { AppArtwork } from "../workspace-apps/AppArtwork";
import { SettingsSection } from "../settings/components/SettingsSection";
import { MacHandoffDestinationBar } from "./MacHandoffDestinationBar";
import { MacHandoffReviewSheet } from "./MacHandoffReviewSheet";
import { useEditPhoneApp, useMacHandoff, usePairedMacs } from "./macHandoffState";

interface ReviewSheetTarget {
  readonly targetKind: DesktopHandoffReviewTargetKind;
  readonly targetId: string;
  readonly targetName: string;
  readonly canKeep: boolean;
  readonly canDiscard: boolean;
  readonly canRollback: boolean;
}

export function MacHandoffModsSection(props: { readonly query: string; readonly filter?: string }) {
  const gt = useGT();

  const openEditor = useOpenEditor();
  const { selectedDestination, canOpenApps } = usePairedMacs();
  const handoff = useMacHandoff(selectedDestination);
  const [reviewTarget, setReviewTarget] = useState<ReviewSheetTarget | null>(null);
  const [reviewData, setReviewData] = useState<DesktopHandoffReviewSummary | null>(null);
  const [reviewLoading, setReviewLoading] = useState(false);
  const [reviewError, setReviewError] = useState<string | null>(null);

  if (!selectedDestination) return null;

  const snapshot = handoff.snapshot;
  if (snapshot?.macOnly || snapshot?.phoneRequests || canOpenApps === false)
    return (
      <View className="gap-3">
        <MacHandoffDestinationBar />
        {!snapshot?.macOnly &&
        snapshot?.phoneRequests &&
        selectedDestination.availability === "ready" ? (
          <PhoneMods
            key={selectedDestination.environmentId}
            mac={selectedDestination.name}
            environmentId={selectedDestination.environmentId}
            snapshot={snapshot}
            query={props.query.trim().toLowerCase()}
            filter={props.filter ?? "all"}
          />
        ) : null}
      </View>
    );
  const anyActive = snapshot?.activeRequest !== undefined;
  const normalizedQuery = props.query.trim().toLowerCase();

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

  const previewItems: ReviewSheetTarget[] = [];
  const keptItems: Array<{
    readonly targetKind: DesktopHandoffReviewTargetKind;
    readonly targetId: string;
    readonly targetName: string;
    readonly canRollback: boolean;
    readonly unavailableReason?: string;
  }> = [];

  if (snapshot) {
    if (snapshot.t3.supported) {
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

    for (const editor of props.filter === "t3" ? [] : snapshot.editors) {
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

  const catalogMods = (snapshot?.t3.mods ?? []).filter((mod) =>
    normalizedQuery.length === 0
      ? true
      : ["T3", mod.name, mod.instructions].some((value) =>
          value.toLowerCase().includes(normalizedQuery),
        ),
  );

  return (
    <View className="gap-3">
      <MacHandoffDestinationBar />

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
                      ? gt`Custom edition active · Rollback available`
                      : (item.unavailableReason ?? gt`Custom edition active`)}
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

      {selectedDestination.availability === "ready" &&
      snapshot?.t3.supported &&
      catalogMods.length > 0 ? (
        <SettingsSection title={gt`T3 mods on ${{ mac: selectedDestination.name }}`}>
          {catalogMods.map((mod) => (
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

function PhoneMods({
  snapshot,
  mac,
  environmentId,
  filter,
  query,
}: {
  snapshot: DesktopHandoffSnapshot;
  mac: string;
  environmentId: EnvironmentId;
  filter: string;
  query: string;
}) {
  const gt = useGT();
  const run = useEditPhoneApp();
  const [pending, setPending] = useState<PhoneRequestInput>();
  const [error, setError] = useState<string>();
  const rows = snapshot.phoneMods?.filter(
    (m) =>
      (filter === "all" || filter === m.appId) &&
      [m.appName, m.name, m.description].some((t) => t.toLowerCase().includes(query)),
  );
  const setup = snapshot.phoneRequests?.find((r) => r.mod && r.state === "needs_setup");
  const send = async (input: PhoneRequestInput) => {
    if (pending) return;
    setError(undefined);
    setPending(input);
    try {
      const reply = await run({ environmentId, input });
      if (reply._tag === "Failure") setError(gt`Couldn’t reach your Mac. Try again.`);
      else if (reply.value.state === "failed" || reply.value.state === "busy")
        setError(reply.value.reason ?? gt`Couldn’t start this change.`);
    } finally {
      setPending(undefined);
    }
  };
  return (
    <>
      {snapshot.phoneRequestError || error ? (
        <Text className="text-sm text-foreground">{snapshot.phoneRequestError ?? error}</Text>
      ) : null}
      {setup?.mod && setup.setup ? (
        <PhoneChangeSheet
          request={setup}
          app={setup.mod.appName}
          mac={mac}
          sending={!!pending}
          confirm={() =>
            void send({
              action: "confirm",
              requestId: setup.requestId,
              digest: setup.setup!.digest,
            })
          }
          cancel={() => void send({ action: "stop", requestId: setup.requestId })}
        />
      ) : null}
      {rows?.length ? (
        <SettingsSection title={mac}>
          {rows.map((mod) => {
            const record = snapshot.phoneRequests?.find((r) => r.id === mod.appId);
            const own = record?.modId === mod.id ? record : undefined;
            const working = own?.state === "working" || own?.state === "question";
            const detail = working
              ? gt`Working on ${{ mac }}`
              : own?.state === "saved"
                ? gt`Saved`
                : own?.state === "not_saved"
                  ? gt`No changes saved`
                  : own?.state === "stopped"
                    ? gt`Stopped`
                    : own?.reason;
            return (
              <View
                key={mod.id}
                className="flex-row items-center gap-3 border-b border-border-subtle px-3.5 py-3 last:border-b-0"
              >
                <AppArtwork id={mod.appId} size={36} />
                <View className="min-w-0 flex-1 gap-0.5">
                  <Text className="text-xs text-foreground-muted">{mod.appName}</Text>
                  <Text className="text-sm font-t3-medium text-foreground">{mod.name}</Text>
                  <Text className="text-xs text-foreground-muted" numberOfLines={2}>
                    {mod.access
                      ? gt`Requires ${{ access: mod.access }} access. Make this change on your Mac.`
                      : (detail ?? mod.description)}
                  </Text>
                </View>
                {mod.access ? null : working ? (
                  <Button
                    size="compact"
                    tone="secondary"
                    label={gt`Stop`}
                    disabled={!!pending}
                    onPress={() => void send({ action: "stop", requestId: own.requestId })}
                  />
                ) : (
                  <Button
                    size="compact"
                    tone="secondary"
                    label={
                      pending && "modId" in pending && pending.modId === mod.id
                        ? gt`Sending…`
                        : mod.installed
                          ? gt`Undo`
                          : gt`Apply`
                    }
                    disabled={
                      !!pending ||
                      !!snapshot.phoneRequestError ||
                      record?.state === "working" ||
                      record?.state === "question" ||
                      record?.state === "needs_setup"
                    }
                    onPress={() =>
                      void send({
                        action: mod.installed ? "undo" : "apply",
                        id: mod.appId,
                        modId: mod.id,
                        patchDigest: mod.patchDigest,
                        version: mod.version,
                        requestId: uuidv4(),
                      })
                    }
                  />
                )}
              </View>
            );
          })}
        </SettingsSection>
      ) : null}
    </>
  );
}
