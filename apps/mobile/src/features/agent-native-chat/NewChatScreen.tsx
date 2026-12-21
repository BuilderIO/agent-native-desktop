import { View } from "react-native";
import { AppsTabScreen } from "../workspace-apps/AppsTabScreen";

/** The library occupies the space between the chat toolbar and the shared composer. */
export function NewChatScreen({ top }: { readonly top: number }) {
  return (
    <View className="flex-1" style={{ paddingTop: top }}>
      <AppsTabScreen embedded />
    </View>
  );
}
