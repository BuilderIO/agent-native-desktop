import { Pressable } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { SymbolView } from "../../components/ui/AppSymbol";
import { GlassSurface } from "../../components/ui/GlassSurface";
import { Toolbar } from "../../components/ui/Toolbar";
import { useSelectWorkspaceTab } from "../layout/workspace/useSelectWorkspaceTab";
import { useBottomRowEnabled } from "./bottomRow";

const COG_SIZE = 40;

/** Settings lives at the top left of Chats and Apps now that the tab pill holds only those two. */
export function SettingsCogOverlay() {
  const selectTab = useSelectWorkspaceTab();
  const insets = useSafeAreaInsets();
  return (
    <GlassSurface
      chrome="none"
      glassEffectStyle="regular"
      tintColor="transparent"
      className="border border-border"
      fallbackClassName="border border-border bg-sheet"
      style={{
        position: "absolute",
        zIndex: 20,
        left: 16,
        top: insets.top + 6,
        width: COG_SIZE,
        height: COG_SIZE,
        borderRadius: COG_SIZE / 2,
        borderCurve: "continuous",
      }}
    >
      <Pressable
        accessibilityLabel="Settings"
        accessibilityRole="button"
        onPress={() => selectTab("settings")}
        className="size-full items-center justify-center active:opacity-70"
      >
        <SymbolView name="gearshape" size={19} tintColorClassName="accent-icon" type="monochrome" />
      </Pressable>
    </GlassSurface>
  );
}

/** The native header's left item, for screens that keep a navigation header (Apps). */
export function SettingsCogHeaderItem() {
  const enabled = useBottomRowEnabled();
  const selectTab = useSelectWorkspaceTab();
  if (!enabled) return null;
  return (
    <Toolbar placement="left">
      <Toolbar.Button
        accessibilityLabel="Settings"
        icon="gearshape"
        onPress={() => selectTab("settings")}
      />
    </Toolbar>
  );
}
