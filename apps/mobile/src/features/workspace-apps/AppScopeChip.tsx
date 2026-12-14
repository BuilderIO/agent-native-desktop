import * as Haptics from "expo-haptics";
import { useEffect, useState } from "react";
import { Pressable, View } from "react-native";
import { useGT } from "gt-react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { GlassSurface } from "../../components/ui/GlassSurface";
import {
  APP_SELECTION_EXPRESSION,
  registerAppScopeChip,
  selectionLabel,
  setAppScopeIncluded,
  useAppScopeIncluded,
} from "./appScope";
import { AppGlyph } from "./AppGlyph";
import { getAppViewControls } from "./appViewSurface";
import { findCatalogApp } from "./mobileApps";

/**
 * The app scope of the next message: which app the chat is about, the item selected in it, and a
 * way to leave the page out. While it shows and is included, what the page shows goes with the
 * message; removing it sends plain text, and the same chip puts it back.
 */
export function AppScopeChip(props: {
  readonly companionKey: string;
  readonly baseUrl: string;
  readonly name: string;
  /** Name the item selected in the app, read once as the chip appears. Only where the chat opens over the app: a page being touched moves its selection under the chip. */
  readonly showSelection: boolean;
}) {
  const { companionKey, baseUrl, name, showSelection } = props;
  const gt = useGT();
  const included = useAppScopeIncluded(companionKey, baseUrl);
  const [selected, setSelected] = useState<string | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tells the send path this chip is on screen, which is what allows the page to go out
  useEffect(() => registerAppScopeChip(companionKey, baseUrl), [companionKey, baseUrl]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the selected item out of the live page once when the chat opens over it; the page lives outside React
  useEffect(() => {
    if (!showSelection || !included) return undefined;
    let cancelled = false;
    getAppViewControls(baseUrl)
      ?.guest.evaluate(APP_SELECTION_EXPRESSION)
      .then(
        (value) => {
          if (!cancelled) setSelected(selectionLabel(value));
        },
        () => {
          if (!cancelled) setSelected(null);
        },
      );
    return () => {
      cancelled = true;
    };
  }, [baseUrl, included, showSelection]);

  const toggle = () => {
    void Haptics.selectionAsync().catch(() => {});
    setAppScopeIncluded(companionKey, baseUrl, !included);
  };
  const label = included
    ? selected === null
      ? gt("Asking about {name}", { name })
      : gt("{name}: {selection}", { name, selection: selected })
    : gt("{name} left out", { name });

  return (
    <View pointerEvents="box-none" className="flex-row">
      <GlassSurface
        chrome="none"
        className="border border-composer-border"
        glassEffectStyle="regular"
        tintColor="transparent"
        fallbackClassName="border border-composer-border bg-composer-surface"
        style={{
          maxWidth: "100%",
          height: 36,
          borderRadius: 18,
          borderCurve: "continuous",
          flexDirection: "row",
          alignItems: "center",
          gap: 7,
          paddingLeft: 10,
          paddingRight: 4,
          opacity: included ? 1 : 0.75,
        }}
      >
        <AppGlyph icon={findCatalogApp(baseUrl)?.icon} size={13} variant="badge" badgeSize={20} />
        <Text className="shrink text-xs font-t3-medium text-foreground" numberOfLines={1}>
          {label}
        </Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={
            included ? gt("Leave {name} out", { name }) : gt("Include {name}", { name })
          }
          accessibilityState={{ checked: included }}
          hitSlop={6}
          onPress={toggle}
          className="size-7 items-center justify-center rounded-full bg-subtle/80 active:opacity-70"
        >
          <SymbolView
            name={included ? "xmark" : "plus"}
            size={11}
            tintColorClassName="accent-icon-muted"
            type="monochrome"
          />
        </Pressable>
      </GlassSurface>
    </View>
  );
}
