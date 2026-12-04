import type { AppCardSpec } from "@t3tools/contracts";
import { useGT } from "gt-react-native";
import { lazy, Suspense } from "react";
import { View } from "react-native";

import { SymbolView, type AppSymbolName } from "../../components/ui/AppSymbol";
import { AppText as Text, AppTextInput as TextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";

const LazyWebView = lazy(() =>
  import("react-native-webview").then((mod) => ({ default: mod.WebView })),
);

const ICONS = {
  mail_reply: "envelope",
  slack_reply: "bubble.left",
  meeting_prep: "calendar",
  task_diff: "doc",
  automation_suggestion: "bolt.circle",
} as const;

function payloadString(card: AppCardSpec, key: "draft" | "context") {
  if (typeof card.draftPayload !== "object" || card.draftPayload === null) return "";
  const value = (card.draftPayload as Record<string, unknown>)[key];
  return typeof value === "string" ? value : "";
}

export function AppCardView(props: {
  readonly card: AppCardSpec;
  readonly editable?: boolean;
  readonly onDraftChange?: (value: string) => void;
}) {
  const gt = useGT();
  const { card } = props;
  if (card.embedCardUrl !== undefined) {
    return (
      <View className="h-80 overflow-hidden rounded-2xl border border-border">
        <Suspense fallback={null}>
          <LazyWebView
            source={{ uri: card.embedCardUrl }}
            originWhitelist={["https://*", "http://*"]}
          />
        </Suspense>
      </View>
    );
  }
  const completed = card.status === "done" || card.status === "applied";
  return (
    <View className="gap-4 rounded-2xl border border-border bg-card p-4">
      <View className="flex-row items-start gap-3">
        <View className="size-10 items-center justify-center rounded-xl bg-subtle">
          <SymbolView
            name={ICONS[card.cardKind] as AppSymbolName}
            size={18}
            tintColorClassName="accent-icon-muted"
            type="monochrome"
          />
        </View>
        <View className="min-w-0 flex-1 gap-1">
          <View className="flex-row items-center gap-2">
            <Text className="text-xs text-foreground-muted">{card.app}</Text>
            {card.status === "snoozed" ? (
              <Text className="rounded-full bg-subtle px-2 py-0.5 text-2xs text-foreground-secondary">
                {gt("Snoozed")}
              </Text>
            ) : null}
          </View>
          <Text
            className={`font-t3-semibold text-base text-foreground ${completed ? "line-through" : ""}`}
          >
            {card.title}
          </Text>
          <Text className="text-xs text-foreground-muted">{card.subtitle}</Text>
        </View>
      </View>
      <View className="gap-3 rounded-xl bg-screen p-4">
        <Text className="text-sm leading-5 text-foreground-secondary">
          {payloadString(card, "context")}
        </Text>
        {props.editable ? (
          <TextInput
            accessibilityLabel={gt("Draft")}
            multiline
            textAlignVertical="top"
            value={payloadString(card, "draft")}
            onChangeText={props.onDraftChange}
            className="min-h-36 rounded-xl border border-border bg-card p-3 text-sm text-foreground"
          />
        ) : (
          <Text className="whitespace-pre-wrap text-sm leading-6 text-foreground">
            {payloadString(card, "draft")}
          </Text>
        )}
      </View>
    </View>
  );
}

export function AppCardActions(props: {
  readonly card: AppCardSpec;
  readonly onPrimaryAction: () => void;
  readonly onEdit: () => void;
  readonly onSnooze: () => void;
}) {
  const gt = useGT();
  return (
    <View className="gap-3">
      <Button
        label={props.card.primaryAction.label}
        tone="primary"
        fullWidth
        onPress={props.onPrimaryAction}
      />
      <View className="flex-row justify-center gap-8">
        <Button label={gt("Edit")} tone="text" size="compact" onPress={props.onEdit} />
        <Button label={gt("Snooze")} tone="text" size="compact" onPress={props.onSnooze} />
      </View>
    </View>
  );
}
