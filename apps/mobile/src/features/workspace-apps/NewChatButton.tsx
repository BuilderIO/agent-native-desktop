import * as Haptics from "expo-haptics";
import { Pressable } from "react-native";
import { useGT } from "gt-react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { startNewAgentNativeChat } from "../agent-native-chat/chatBackend";
import { closeCompanion } from "./companionStore";

export function startNewChatFromCompanion(companionKey: string) {
  void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
  closeCompanion(companionKey);
  startNewAgentNativeChat();
}

/** One-tap compose button for chat chrome that sits over a live app (drawer, landscape sidebar). */
export function NewChatButton(props: { readonly companionKey: string; readonly size?: number }) {
  const gt = useGT();
  const size = props.size ?? 32;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={gt("New chat")}
      hitSlop={8}
      onPress={() => startNewChatFromCompanion(props.companionKey)}
      className="items-center justify-center rounded-full border border-border-subtle bg-card/90 active:opacity-75"
      style={{ width: size, height: size }}
    >
      <SymbolView
        name="square.and.pencil"
        size={Math.round(size * 0.5)}
        tintColorClassName="accent-icon"
        type="monochrome"
      />
    </Pressable>
  );
}
