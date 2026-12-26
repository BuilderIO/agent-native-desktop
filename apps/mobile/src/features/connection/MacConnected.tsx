import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { part, plural, useGT } from "gt-react-native";
import { Platform, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { usePairedMacs } from "../mac-handoff/macHandoffState";
import { useLibrary } from "../workspace-apps/useLibrary";

/** What pairing from the apps screen ends on: which Mac, and what it put on Home. */
export function MacConnected(props: {
  readonly environmentId: EnvironmentId;
  readonly onDone: () => void;
}) {
  const gt = useGT();
  const { destinations } = usePairedMacs();
  const { apps, library } = useLibrary();
  const mac =
    destinations.find((destination) => destination.environmentId === props.environmentId)?.name ??
    gt`Mac`;
  // Only iPhone opens Mac apps, and the Mac's list arrives a moment after pairing.
  const listed = Platform.OS === "ios" && library.macs?.[props.environmentId] !== undefined;
  const added = apps.filter(
    (app) => app.onHome && app.copies.some((copy) => copy.environmentId === props.environmentId),
  ).length;
  return (
    <View className="flex-1 items-center justify-center gap-5 px-8">
      <View className="flex-row items-center gap-3">
        <SymbolView
          name="laptopcomputer"
          size={56}
          tintColorClassName="accent-icon"
          type="monochrome"
        />
        <SymbolView
          name="ellipsis"
          size={28}
          tintColorClassName="accent-green-500"
          type="monochrome"
        />
        <SymbolView name="iphone" size={44} tintColorClassName="accent-icon" type="monochrome" />
      </View>
      <View accessibilityLiveRegion="polite" className="items-center gap-1.5">
        <Text className="text-center text-xl font-t3-bold text-foreground">
          {gt`Connected to ${{ mac }}`}
        </Text>
        {listed ? (
          <Text className="text-center text-sm text-foreground-muted">
            {added > 0
              ? gt`${plural(
                  { count: added },
                  {
                    one: part`${{ count: added }} app added to Home`,
                    other: part`${{ count: added }} apps added to Home`,
                  },
                )}`
              : gt`No saved apps on ${{ mac }}`}
          </Text>
        ) : null}
      </View>
      <View>
        <Button tone="primary" label={gt`Done`} onPress={props.onDone} />
      </View>
    </View>
  );
}
