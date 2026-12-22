import type {
  DesktopHandoffApprovalChallenge,
  DesktopHandoffReviewSummary,
} from "@t3tools/contracts";
import { T, useGT, Var } from "gt-react-native";
import { ScrollView, View } from "react-native";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { Notice } from "../../components/ui/Notice";
import { Sheet } from "../../components/ui/Sheet";
import { AppArtwork } from "../workspace-apps/AppArtwork";

export function MacModApprovalSheet(props: {
  readonly macName: string;
  readonly loading: boolean;
  readonly challenge: DesktopHandoffApprovalChallenge | null;
  readonly error: string | null;
  readonly busy: boolean;
  readonly onConfirm: () => void;
  readonly onRetry?: () => void;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const isUndo = props.challenge?.kind === "mod_undo";
  const hasDescription = Boolean(props.challenge?.description.trim());
  const title = props.challenge
    ? isUndo
      ? gt`Undo ${{ mod: props.challenge.modName }} on ${{ app: props.challenge.appName }}?`
      : gt`Apply ${{ mod: props.challenge.modName }} to ${{ app: props.challenge.appName }}?`
    : gt`Confirm mod`;

  return (
    <Sheet title={title} dismissDisabled={props.busy} onClose={props.onClose}>
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        contentContainerClassName="gap-4 px-5 pb-12 pt-4"
      >
        {props.loading ? (
          <View className="flex-row items-center gap-3 rounded-2xl border border-border bg-card p-4">
            <AppActivityIndicator />
            <Text className="text-sm text-foreground-muted">
              {gt`Checking ${{ mac: props.macName }}…`}
            </Text>
          </View>
        ) : null}

        {props.error ? (
          <View className="gap-2">
            <Notice tone="danger" icon="exclamationmark.triangle" message={props.error} />
            {props.onRetry ? (
              <Button
                size="compact"
                tone="secondary"
                label={gt`Review again`}
                onPress={props.onRetry}
              />
            ) : null}
          </View>
        ) : null}

        {props.challenge ? (
          <View className="gap-3">
            <View className="flex-row items-center gap-3">
              <AppArtwork id={props.challenge.appId} size={40} />
              <View className="min-w-0 flex-1 gap-0.5">
                <Text className="text-base font-t3-bold text-foreground">
                  {props.challenge.modName}
                </Text>
                <Text className="text-xs text-foreground-muted">
                  {props.challenge.appName} · {props.macName}
                </Text>
              </View>
            </View>

            {hasDescription ? (
              <Text className="text-sm leading-relaxed text-foreground">
                {props.challenge.description}
              </Text>
            ) : (
              <Notice
                tone="danger"
                icon="exclamationmark.triangle"
                message={gt`This mod is missing a description of what it changes and cannot be confirmed here.`}
              />
            )}

            <View className="gap-1.5 rounded-2xl border border-border bg-card p-3.5">
              <Text className="text-xs font-t3-medium text-foreground">
                {props.challenge.permissionsSummary ?? gt`No new access`}
              </Text>
              <Text className="text-xs text-foreground-muted">
                {isUndo
                  ? gt`Restores ${{ app: props.challenge.appName }} on ${{ mac: props.macName }}. Your data on this iPhone stays put.`
                  : gt`Changes ${{ app: props.challenge.appName }} on ${{ mac: props.macName }}. Your data on this iPhone stays put.`}
              </Text>
              {props.challenge.setupGB ? (
                <Text className="text-xs text-foreground-muted">
                  {gt`First-time setup needs about ${{ size: String(props.challenge.setupGB) }} GB free on ${{ mac: props.macName }}.`}
                </Text>
              ) : null}
            </View>

            {!props.challenge.canApproveOnPhone && props.challenge.macApprovalReason ? (
              <Notice
                tone="default"
                icon="desktopcomputer"
                message={props.challenge.macApprovalReason}
              />
            ) : null}

            <View className="flex-row justify-end gap-2 pt-2">
              <Button
                size="compact"
                tone="secondary"
                label={gt`Cancel`}
                disabled={props.busy}
                onPress={props.onClose}
              />
              <Button
                size="compact"
                tone="primary"
                label={
                  isUndo
                    ? gt`Undo on ${{ mac: props.macName }}`
                    : gt`Apply on ${{ mac: props.macName }}`
                }
                loading={props.busy}
                disabled={props.busy || !hasDescription}
                onPress={props.onConfirm}
              />
            </View>
          </View>
        ) : null}
      </ScrollView>
    </Sheet>
  );
}

export function MacHandoffReviewSheet(props: {
  readonly macName: string;
  readonly targetName: string;
  readonly loading: boolean;
  readonly review: DesktopHandoffReviewSummary | null;
  readonly error: string | null;
  readonly busy: boolean;
  readonly canKeep: boolean;
  readonly canDiscard: boolean;
  readonly canRollback: boolean;
  readonly onKeep: () => void;
  readonly onDiscard: () => void;
  readonly onRollback: () => void;
  readonly onRetry?: () => void;
  readonly onClose: () => void;
}) {
  const gt = useGT();

  return (
    <Sheet
      title={gt`Review ${{ name: props.targetName }}`}
      dismissDisabled={props.busy}
      onClose={props.onClose}
    >
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        contentContainerClassName="gap-4 px-5 pb-12 pt-4"
      >
        <View className="gap-1">
          <Text className="text-xs font-t3-bold uppercase text-foreground-muted">
            <T>
              Destination: <Var>{props.macName}</Var>
            </T>
          </Text>
          <Text className="text-sm leading-normal text-foreground-muted">
            <T>
              Review the source changes built on <Var>{props.macName}</Var>. Keeping, discarding, or
              rolling back asks for confirmation on your Mac.
            </T>
          </Text>
        </View>

        {props.loading ? (
          <View className="flex-row items-center gap-3 rounded-2xl border border-border bg-card p-4">
            <AppActivityIndicator />
            <Text className="text-sm text-foreground-muted">
              <T>
                Loading changes from <Var>{props.macName}</Var>…
              </T>
            </Text>
          </View>
        ) : null}

        {props.error ? (
          <View className="gap-2">
            <Notice tone="danger" icon="exclamationmark.triangle" message={props.error} />
            {props.onRetry ? (
              <Button size="compact" tone="secondary" label={gt`Retry`} onPress={props.onRetry} />
            ) : null}
          </View>
        ) : null}

        {props.review ? (
          <View className="gap-3">
            <View className="flex-row flex-wrap items-center gap-3 rounded-2xl border border-border bg-card px-4 py-3">
              <Text className="text-sm font-t3-medium text-foreground">
                <T>
                  <Var>{props.review.files.length}</Var> files
                </T>
              </Text>
              <Text className="text-xs font-t3-medium text-foreground-muted">
                +{props.review.additions} / -{props.review.deletions}
              </Text>
            </View>

            {props.review.files.length > 0 ? (
              <View className="gap-1 rounded-2xl border border-border bg-card p-3.5">
                <Text className="text-xs font-t3-bold uppercase text-foreground-muted">
                  <T>Changed files</T>
                </Text>
                {props.review.files.map((file) => (
                  <Text
                    key={file}
                    selectable
                    className="font-mono text-xs text-foreground"
                    numberOfLines={2}
                  >
                    {file}
                  </Text>
                ))}
              </View>
            ) : null}

            <View className="gap-2 rounded-2xl border border-border bg-subtle p-3.5">
              <Text className="text-xs font-t3-bold uppercase text-foreground-muted">
                <T>Diff preview</T>
              </Text>
              <ScrollView horizontal showsHorizontalScrollIndicator>
                <Text selectable className="font-mono text-xs leading-relaxed text-foreground">
                  {props.review.diffExcerpt}
                </Text>
              </ScrollView>
              {props.review.truncated ? (
                <Text className="text-xs text-foreground-muted">
                  <T>Showing the first portion of the diff. Open your Mac for the full patch.</T>
                </Text>
              ) : null}
            </View>
          </View>
        ) : null}

        <View className="flex-row flex-wrap justify-end gap-2 pt-2">
          {props.canRollback ? (
            <Button
              size="compact"
              tone="secondary"
              icon="arrow.uturn.backward"
              label={gt`Roll back`}
              disabled={props.busy}
              onPress={props.onRollback}
            />
          ) : null}
          {props.canDiscard ? (
            <Button
              size="compact"
              tone="secondary"
              label={gt`Discard`}
              disabled={props.busy}
              onPress={props.onDiscard}
            />
          ) : null}
          {props.canKeep ? (
            <Button
              size="compact"
              tone="primary"
              icon="checkmark"
              label={gt`Keep on Mac`}
              disabled={props.busy}
              onPress={props.onKeep}
            />
          ) : null}
        </View>
      </ScrollView>
    </Sheet>
  );
}
