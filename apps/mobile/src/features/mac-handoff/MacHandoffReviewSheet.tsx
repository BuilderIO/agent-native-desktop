import type { DesktopHandoffReviewSummary } from "@t3tools/contracts";
import { T, useGT, Var } from "gt-react-native";
import { ScrollView, View } from "react-native";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { Notice } from "../../components/ui/Notice";
import { Sheet } from "../../components/ui/Sheet";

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
      title={gt("Review {name}", { name: props.targetName })}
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
              <Button size="compact" tone="secondary" label={gt("Retry")} onPress={props.onRetry} />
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
              label={gt("Roll back")}
              disabled={props.busy}
              onPress={props.onRollback}
            />
          ) : null}
          {props.canDiscard ? (
            <Button
              size="compact"
              tone="secondary"
              label={gt("Discard")}
              disabled={props.busy}
              onPress={props.onDiscard}
            />
          ) : null}
          {props.canKeep ? (
            <Button
              size="compact"
              tone="primary"
              icon="checkmark"
              label={gt("Keep on Mac")}
              disabled={props.busy}
              onPress={props.onKeep}
            />
          ) : null}
        </View>
      </ScrollView>
    </Sheet>
  );
}
