import { useRef, useState } from "react";
import { Pressable, View } from "react-native";
import { KeyboardAvoidingView } from "react-native-keyboard-controller";
import Animated, {
  FadeIn,
  FadeOut,
  useAnimatedStyle,
  useDerivedValue,
  withSpring,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { ComposerActionButton } from "../../components/ComposerToolbar";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { GlassSurface } from "../../components/ui/GlassSurface";
import { useUniwindTheme } from "../../lib/useUniwindTheme";
import { ComposerEditor, type ComposerEditorHandle } from "../../native/T3ComposerEditor";
import {
  getComposerDraftSnapshot,
  setComposerDraftText,
  useComposerDraft,
} from "../../state/use-composer-drafts";
import { useScaledTextRole } from "../settings/appearance/useScaledTextRole";
import { AGENT_NATIVE_DRAFT_KEY } from "../bottom-row/bottomRow";
import { msg, T, useGT, useMessages } from "gt-react-native";

const CARD_RADIUS = 28;
const MIN_LINES = 3;
const MAX_LINES = 8;
const CONTROL_SIZE = 44;

const SUGGESTIONS = [
  {
    icon: { ios: "envelope", android: "chat" },
    label: msg("Summarize inbox"),
    prompt: "Summarize my inbox.",
  },
  {
    icon: { ios: "calendar", android: "check" },
    label: msg("Today's calendar"),
    prompt: "What's on my calendar today?",
  },
  {
    icon: { ios: "checklist", android: "edit" },
    label: msg("Draft a task"),
    prompt: "Draft a task: ",
  },
] as const;

/** A big prompt card centered on an empty screen, with a greeting above and a few starters below. */
export function NewChatScreen(props: {
  /** Room the bottom navigation takes, so the card centers in the space above it. */
  readonly bottomInset: number;
  readonly onSend: (text: string) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const insets = useSafeAreaInsets();
  const bodyText = useScaledTextRole("body");
  const foreground = useUniwindTheme()["--color-foreground"];
  const { text } = useComposerDraft(AGENT_NATIVE_DRAFT_KEY);
  const editorRef = useRef<ComposerEditorHandle>(null);
  const [focused, setFocused] = useState(false);
  const [contentHeight, setContentHeight] = useState(0);

  const inset = 12;
  const editorHeight = Math.max(
    bodyText.lineHeight * MIN_LINES + 2 * inset,
    Math.min(bodyText.lineHeight * MAX_LINES + 2 * inset, contentHeight + 2 * inset),
  );
  const hasText = text.trim().length > 0;

  const focusProgress = useDerivedValue(() =>
    withSpring(focused ? 1 : 0, { damping: 18, stiffness: 220, mass: 0.8 }),
  );
  const cardStyle = useAnimatedStyle(() => ({
    transform: [
      { scale: 1 + 0.012 * focusProgress.value },
      { translateY: -8 * focusProgress.value },
    ],
  }));
  const hintStyle = useAnimatedStyle(() => ({
    opacity: 1 - focusProgress.value,
    transform: [{ translateY: 12 * focusProgress.value }],
  }));

  const send = () => {
    const draft = getComposerDraftSnapshot(AGENT_NATIVE_DRAFT_KEY).text.trim();
    if (draft.length > 0) props.onSend(draft);
  };

  return (
    <Animated.View
      entering={FadeIn.duration(200)}
      exiting={FadeOut.duration(180)}
      style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0 }}
    >
      <Pressable
        accessible={false}
        onPress={() => editorRef.current?.blur()}
        style={{
          flex: 1,
          paddingTop: insets.top + 48,
          paddingBottom: props.bottomInset,
          paddingHorizontal: 16,
        }}
      >
        <KeyboardAvoidingView behavior="padding" style={{ flex: 1, justifyContent: "center" }}>
          <Text
            className="mb-6 text-center font-t3-medium text-foreground"
            style={{ fontSize: 28, lineHeight: 34 }}
          >
            <T>What can I help with?</T>
          </Text>
          <Animated.View style={cardStyle}>
            <GlassSurface
              chrome="none"
              className="border border-composer-border"
              glassEffectStyle="regular"
              tintColor="transparent"
              fallbackClassName="border border-composer-border bg-composer-surface"
              style={{ borderRadius: CARD_RADIUS, borderCurve: "continuous" }}
            >
              <Pressable accessible={false} onPress={() => editorRef.current?.focus()}>
                <View className="px-4 pt-1">
                  <View style={{ height: editorHeight }}>
                    <ComposerEditor
                      ref={editorRef}
                      multiline
                      value={text}
                      placeholder={gt("Ask anything")}
                      onChangeText={(value) => setComposerDraftText(AGENT_NATIVE_DRAFT_KEY, value)}
                      onFocus={() => setFocused(true)}
                      onBlur={() => setFocused(false)}
                      onSubmit={send}
                      submitTitle={gt("Send")}
                      contentInsetVertical={inset}
                      scrollEnabled={contentHeight >= bodyText.lineHeight * MAX_LINES}
                      onContentSizeChange={(size) => setContentHeight(size.height)}
                      style={{ flex: 1 }}
                      textStyle={{ ...bodyText, color: foreground }}
                    />
                  </View>
                </View>
                <View className="flex-row items-center justify-between px-2 pb-2">
                  {/* Same as the bottom bar: Agent Native has no attachments yet. */}
                  <Pressable
                    accessibilityLabel={gt("Add attachment")}
                    accessibilityRole="button"
                    className="items-center justify-center rounded-full active:opacity-70"
                    style={{ width: CONTROL_SIZE, height: CONTROL_SIZE }}
                  >
                    <SymbolView
                      name="plus"
                      size={20}
                      tintColorClassName="accent-icon"
                      type="monochrome"
                    />
                  </Pressable>
                  <ComposerActionButton
                    accessibilityLabel={gt("Send")}
                    icon="arrow.up"
                    variant="primary"
                    disabled={!hasText}
                    onPress={send}
                  />
                </View>
              </Pressable>
            </GlassSurface>
          </Animated.View>
          <Animated.View style={hintStyle} pointerEvents={focused ? "none" : "auto"}>
            <View className="mt-5 flex-row flex-wrap justify-center gap-2">
              {SUGGESTIONS.map((suggestion) => (
                <Pressable
                  key={suggestion.label}
                  accessibilityRole="button"
                  accessibilityLabel={m(suggestion.label)}
                  onPress={() => {
                    setComposerDraftText(AGENT_NATIVE_DRAFT_KEY, suggestion.prompt);
                    editorRef.current?.focus();
                  }}
                  className="h-9 flex-row items-center gap-1.5 rounded-full border border-border bg-sheet px-3.5 active:opacity-70"
                >
                  <SymbolView
                    name={suggestion.icon}
                    size={14}
                    tintColorClassName="accent-icon"
                    type="monochrome"
                  />
                  <Text className="text-xs font-t3-medium text-foreground">
                    {m(suggestion.label)}
                  </Text>
                </Pressable>
              ))}
            </View>
          </Animated.View>
        </KeyboardAvoidingView>
      </Pressable>
    </Animated.View>
  );
}
