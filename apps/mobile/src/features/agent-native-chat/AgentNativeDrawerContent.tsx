import * as Haptics from "expo-haptics";
import { useRef, useState, type ReactNode } from "react";
import { ScrollView, View, type TextInputInstance } from "react-native";
import { T, useGT } from "gt-react-native";

import { RelativeTime } from "../../components/RelativeTime";
import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { RowPressable } from "../../components/ui/RowPressable";
import { SearchField } from "../../components/ui/SearchField";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { cn } from "../../lib/cn";
import { openServerChats } from "./openServerChats";
import type { ChatThreadSummary } from "./session";

export function AgentNativeDrawerContent(props: {
  readonly pinnedEntry?: ReactNode;
  readonly signedIn: boolean;
  readonly activeThreadId: string;
  readonly activeRunning: boolean;
  readonly threads: ReadonlyArray<ChatThreadSummary>;
  readonly loading: boolean;
  readonly error: string | null;
  readonly onRefresh: () => void;
  readonly onSelectThread: (id: string) => void;
  readonly onNewChat: () => void;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const searchRef = useRef<TextInputInstance>(null);
  const [query, setQuery] = useState("");

  const trimmed = query.trim().toLowerCase();
  const filtered =
    trimmed.length === 0
      ? props.threads
      : props.threads.filter((thread) => thread.title.toLowerCase().includes(trimmed));

  return (
    <>
      {props.pinnedEntry}
      <ScrollView
        className="flex-1"
        contentInsetAdjustmentBehavior="never"
        keyboardDismissMode="on-drag"
        keyboardShouldPersistTaps="handled"
        contentContainerClassName="gap-3 px-4 pb-10 pt-3"
      >
        <SegmentedControl<"agent-native" | "servers">
          size="compact"
          selected="agent-native"
          options={[
            { value: "agent-native", label: gt("Agent Native") },
            { value: "servers", label: gt("Your servers") },
          ]}
          onSelect={(value) => {
            if (value === "servers") {
              void Haptics.selectionAsync().catch(() => {});
              props.onClose();
              openServerChats();
            }
          }}
        />

        {props.signedIn ? (
          <View className="flex-row items-center gap-2">
            <SearchField
              autoFocus={false}
              inputRef={searchRef}
              accessibilityLabel={gt("Search chats")}
              clearAccessibilityLabel={gt("Clear search")}
              placeholder={gt("Search chats")}
              value={query}
              onChangeText={setQuery}
            />
            <Button
              label={gt("New")}
              icon="square.and.pencil"
              size="compact"
              tone="secondary"
              onPress={() => {
                void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
                props.onNewChat();
                props.onClose();
              }}
            />
          </View>
        ) : null}

        {props.signedIn && props.loading && props.threads.length === 0 ? (
          <View className="items-center justify-center py-10">
            <AppActivityIndicator />
          </View>
        ) : null}

        {props.error !== null ? (
          <View className="items-start gap-2 rounded-2xl border border-border bg-card p-4">
            <Text className="text-sm text-foreground">{props.error}</Text>
            <Button label={gt("Try again")} size="compact" onPress={props.onRefresh} />
          </View>
        ) : null}

        {props.signedIn && !props.loading && props.error === null && filtered.length === 0 ? (
          <View className="items-center py-10">
            <Text className="text-sm text-foreground-muted">
              {trimmed.length > 0 ? <T>No matching chats</T> : <T>No chats yet</T>}
            </Text>
          </View>
        ) : null}

        {filtered.length > 0 ? (
          <View className="overflow-hidden rounded-2xl border border-border bg-card">
            {filtered.map((thread, index) => {
              const selected = thread.id === props.activeThreadId;
              const running = selected && props.activeRunning;
              const iso = thread.updatedAt > 0 ? new Date(thread.updatedAt).toISOString() : null;
              return (
                <RowPressable
                  key={thread.id}
                  accessibilityRole="button"
                  accessibilityState={{ selected }}
                  onPress={() => {
                    void Haptics.selectionAsync().catch(() => {});
                    props.onSelectThread(thread.id);
                    props.onClose();
                  }}
                  className={cn(
                    "min-h-13 flex-row items-center gap-3 px-4 py-3",
                    index > 0 && "border-t border-border-subtle",
                    selected && "bg-thread-selected",
                  )}
                >
                  <View className="min-w-0 flex-1 gap-0.5">
                    <Text
                      className={cn(
                        "text-sm",
                        selected
                          ? "font-t3-bold text-thread-selected-foreground"
                          : "font-t3-medium text-foreground",
                      )}
                      numberOfLines={2}
                    >
                      {thread.title}
                    </Text>
                    {running ? (
                      <View className="flex-row items-center gap-1.5">
                        <View className="size-1.5 rounded-full bg-primary" />
                        <Text className="text-xs text-primary-text">
                          <T>Working</T>
                        </Text>
                      </View>
                    ) : null}
                  </View>
                  <View className="flex-row items-center gap-2">
                    {iso !== null ? (
                      <Text className="text-xs text-foreground-muted">
                        <RelativeTime timestamp={iso} />
                      </Text>
                    ) : null}
                    {selected ? (
                      <SymbolView
                        name="checkmark"
                        size={13}
                        tintColorClassName="accent-primary"
                        type="monochrome"
                      />
                    ) : null}
                  </View>
                </RowPressable>
              );
            })}
          </View>
        ) : null}
      </ScrollView>
    </>
  );
}
