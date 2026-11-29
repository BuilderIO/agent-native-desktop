import { useNavigation } from "@react-navigation/native";
import * as Haptics from "expo-haptics";
import { useGT } from "gt-react-native";
import { Pressable, View } from "react-native";

import { SymbolView } from "../../../components/ui/AppSymbol";
import { AppText } from "../../../components/ui/AppText";
import { useAiBrowserFlags } from "./useAiBrowserFlags";

/** The browser, launched like an app from the home and Apps grids; absent while Labs has it off. */
export function LocalBrowserTile() {
  const gt = useGT();
  const navigation = useNavigation();
  const { enabled } = useAiBrowserFlags();
  if (!enabled) return null;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={gt("Open Browser")}
      onPress={() => {
        void Haptics.selectionAsync().catch(() => {});
        navigation.navigate("LocalBrowser");
      }}
      className="w-[72px] items-center gap-1.5 active:opacity-75"
    >
      <View className="size-14 items-center justify-center rounded-2xl border border-border bg-card">
        <SymbolView name="globe" size={24} tintColorClassName="accent-primary" type="monochrome" />
      </View>
      <AppText className="text-2xs font-t3-medium text-foreground" numberOfLines={1}>
        {gt("Browser")}
      </AppText>
    </Pressable>
  );
}
