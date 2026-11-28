import type { ConnectedWorkspace } from "@agent-native/shell/appProfile";
import * as Haptics from "expo-haptics";
import { useRef, useState } from "react";
import { ScrollView, TextInput, View, type TextInputInstance } from "react-native";
import { T, useGT } from "gt-react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { Sheet } from "../../components/ui/Sheet";
import {
  connectedWorkspacesStore,
  discoverMobileWorkspace,
  MobileWorkspaceConnectionError,
} from "./connectedWorkspacesStore";

/** Native sheet to connect an additional Agent-Native workspace (matching Desktop's Connect dialog). */
export function ConnectWorkspaceSheet(props: {
  readonly onConnected: (workspace: ConnectedWorkspace) => void;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const inputRef = useRef<TextInputInstance>(null);
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const connect = async () => {
    const trimmed = url.trim();
    if (busy || trimmed.length === 0) return;
    setBusy(true);
    setError(null);
    let connected: ConnectedWorkspace | null = null;
    try {
      const workspace = await discoverMobileWorkspace(trimmed);
      connectedWorkspacesStore.connectWorkspace(workspace);
      connected = workspace;
    } catch (cause) {
      const code = cause instanceof MobileWorkspaceConnectionError ? cause.code : undefined;
      setError(
        code === "invalid-url"
          ? gt("Enter a valid workspace URL.")
          : code === "duplicate"
            ? gt("This workspace is already connected.")
            : code === "built-in"
              ? gt("Labs is already connected.")
              : code === "not-workspace"
                ? gt("This URL is not an Agent-Native workspace.")
                : code === "unreachable"
                  ? gt("Could not reach this workspace. Check the URL and try again.")
                  : gt("Could not connect this workspace. Try again."),
      );
    }
    setBusy(false);
    if (connected) {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
      props.onConnected(connected);
      props.onClose();
    }
  };

  return (
    <Sheet title={gt("Connect workspace")} dismissDisabled={busy} onClose={props.onClose}>
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        keyboardShouldPersistTaps="handled"
        contentContainerClassName="gap-4 px-5 pb-10 pt-4"
      >
        <View className="gap-2">
          <Text className="text-xs font-t3-bold uppercase text-foreground-muted">
            <T>Workspace URL</T>
          </Text>
          <View
            className="flex-row items-center gap-2 rounded-2xl border border-input-border bg-input px-3.5"
            style={{ minHeight: 48 }}
          >
            <SymbolView
              name="globe"
              size={16}
              tintColorClassName="accent-foreground-muted"
              type="monochrome"
            />
            <TextInput
              ref={inputRef}
              autoFocus
              editable={!busy}
              accessibilityLabel={gt("Workspace URL")}
              placeholder={gt("workspace.example.com")}
              placeholderTextColorClassName="accent-placeholder"
              selectionColorClassName="accent-focus/32"
              cursorColorClassName="accent-focus"
              selectionHandleColorClassName="accent-focus"
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="url"
              returnKeyType="go"
              textContentType="URL"
              className="min-w-0 flex-1 py-3 font-sans text-base text-foreground"
              value={url}
              onChangeText={(next) => {
                setUrl(next);
                if (error !== null) setError(null);
              }}
              onSubmitEditing={() => void connect()}
            />
          </View>
          {error !== null ? (
            <Text className="text-xs text-danger-foreground">{error}</Text>
          ) : (
            <Text className="text-xs text-foreground-muted">
              <T>Connect another Agent-Native workspace to pin and open its apps here.</T>
            </Text>
          )}
        </View>

        <View className="flex-row justify-end gap-2 pt-1">
          <Button label={gt("Cancel")} tone="secondary" disabled={busy} onPress={props.onClose} />
          <Button
            label={busy ? gt("Connecting…") : gt("Connect")}
            tone="primary"
            loading={busy}
            disabled={busy || url.trim().length === 0}
            onPress={() => void connect()}
          />
        </View>
      </ScrollView>
    </Sheet>
  );
}
