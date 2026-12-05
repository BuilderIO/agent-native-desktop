import { appCardPayloadText, slackCardAvatarUrl } from "@t3tools/client-runtime/app-card-feed";
import { Image } from "expo-image";
import type { AppCardSpec } from "@t3tools/contracts";
import { inlineCardPreviewUrl } from "@t3tools/shared/alwaysOnPolicy";
import { useGT } from "gt-react-native";
import { lazy, Suspense, useState } from "react";
import { View } from "react-native";

import { SymbolView, type AppSymbolName } from "../../components/ui/AppSymbol";
import { AppText as Text, AppTextInput as TextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";

const LazyWebView = lazy(() =>
  import("react-native-webview").then((mod) => ({ default: mod.WebView })),
);

export function InlineAppPreview({ src }: { readonly src: string }) {
  return (
    <View className="h-80 overflow-hidden rounded-2xl border border-border">
      <Suspense fallback={<View className="flex-1 bg-card" />}>
        <LazyWebView
          source={{ uri: inlineCardPreviewUrl(src) }}
          originWhitelist={["https://*", "http://*"]}
          sharedCookiesEnabled
        />
      </Suspense>
    </View>
  );
}

const ICONS = {
  mail_reply: "envelope",
  slack_reply: "bubble.left",
  meeting_prep: "calendar",
  task_diff: "doc",
  automation_suggestion: "bolt.circle",
  questions: "questionmark.bubble",
} as const;

export function AppCardView(props: {
  readonly card: AppCardSpec;
  readonly editable?: boolean;
  readonly onDraftChange?: (value: string) => void;
  readonly onQuestionAnswer?: (value: string, note: string) => void;
}) {
  const gt = useGT();
  const { card } = props;
  const [selectedAnswer, setSelectedAnswer] = useState<string | null>(null);
  const [answerNote, setAnswerNote] = useState("");
  const [draft, setDraft] = useState(() => appCardPayloadText(card, "draft"));
  const avatarUrl = slackCardAvatarUrl(card);
  const liveSlack = card.cardKind === "slack_reply" && card.embedCardUrl !== undefined;
  if (card.embedCardUrl !== undefined && !liveSlack) {
    return <InlineAppPreview src={card.embedCardUrl} />;
  }
  const completed = card.status === "done" || card.status === "applied";
  return (
    <View className="gap-4 rounded-2xl border border-border bg-card p-4">
      <View className="flex-row items-start gap-3">
        <View className="size-10 items-center justify-center rounded-xl bg-subtle">
          {avatarUrl ? (
            <Image
              source={{ uri: avatarUrl }}
              style={{ width: 40, height: 40, borderRadius: 12 }}
            />
          ) : (
            <SymbolView
              name={ICONS[card.cardKind] as AppSymbolName}
              size={18}
              tintColorClassName="accent-icon-muted"
              type="monochrome"
            />
          )}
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
      {liveSlack && card.embedCardUrl ? (
        <InlineAppPreview src={card.embedCardUrl} />
      ) : card.cardKind === "questions" ? (
        <View className="gap-3 rounded-xl bg-screen p-4">
          {card.questions?.map((question) => (
            <View key={question.id} className="gap-3">
              <Text className="text-sm leading-5 text-foreground">{question.prompt}</Text>
              <View className="flex-row flex-wrap gap-2">
                {question.options.map((option) => (
                  <Button
                    key={option.value}
                    label={option.label}
                    tone={selectedAnswer === option.value ? "primary" : "secondary"}
                    size="compact"
                    onPress={() => setSelectedAnswer(option.value)}
                  />
                ))}
              </View>
              {question.allowNote ? (
                <TextInput
                  accessibilityLabel={gt("Optional note")}
                  placeholder={gt("Add a note")}
                  value={answerNote}
                  onChangeText={setAnswerNote}
                  className="min-h-20 rounded-xl border border-border bg-card p-3 text-sm text-foreground"
                />
              ) : null}
              <Button
                label={gt("Submit answer")}
                tone="primary"
                fullWidth
                disabled={selectedAnswer === null && answerNote.trim().length === 0}
                onPress={() => props.onQuestionAnswer?.(selectedAnswer ?? "", answerNote.trim())}
              />
            </View>
          ))}
        </View>
      ) : (
        <View className="gap-3 rounded-xl bg-screen p-4">
          <Text className="text-sm leading-5 text-foreground-secondary">
            {appCardPayloadText(card, "context")}
          </Text>
          {(props.editable || card.cardKind === "slack_reply") && !completed ? (
            <TextInput
              accessibilityLabel={gt("Draft")}
              multiline
              textAlignVertical="top"
              value={props.onDraftChange ? appCardPayloadText(card, "draft") : draft}
              onChangeText={(value) => {
                setDraft(value);
                props.onDraftChange?.(value);
              }}
              className="min-h-36 rounded-xl border border-border bg-card p-3 text-sm text-foreground"
            />
          ) : (
            <Text className="whitespace-pre-wrap text-sm leading-6 text-foreground">
              {appCardPayloadText(card, "draft")}
            </Text>
          )}
        </View>
      )}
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
      {props.card.cardKind === "questions" ? null : (
        <Button
          label={props.card.primaryAction.label}
          tone="primary"
          fullWidth
          onPress={props.onPrimaryAction}
        />
      )}
      <View className="flex-row justify-center gap-8">
        <Button label={gt("Edit")} tone="text" size="compact" onPress={props.onEdit} />
        <Button label={gt("Snooze")} tone="text" size="compact" onPress={props.onSnooze} />
      </View>
    </View>
  );
}
