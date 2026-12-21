import { useNavigation } from "@react-navigation/native";
import { AuthTerminalOperateScope, type PhoneApp } from "@t3tools/contracts";
import { useGT } from "gt-react-native";
import { useEffect, useEffectEvent } from "react";
import { Pressable, View } from "react-native";
import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { subscribeAppActive } from "../../lib/appState";
import { useEnvironmentPreviewTunnelOff } from "../../state/entities";
import { useEnvironmentScope, useEnvironmentSessionId } from "../../state/session";
import { useMacHandoff, usePairedMacs } from "../mac-handoff/macHandoffState";
import type { PairedMacDestination } from "../mac-handoff/pairedMacs";

type SourceProps = {
  readonly id: string;
  readonly name: string;
  readonly onSelect: (mac: PairedMacDestination, app: PhoneApp) => void;
};

// Subscribe only while the picker is open. Looking for an app must not switch
// the active Mac or grant the website access to a paired session.
function MacSource({ mac, id, name, onSelect }: SourceProps & { mac: PairedMacDestination }) {
  const gt = useGT();
  const navigation = useNavigation();
  const session = useEnvironmentSessionId(mac.environmentId);
  const terminal = useEnvironmentScope(mac.environmentId, AuthTerminalOperateScope);
  const tunnelOff = useEnvironmentPreviewTunnelOff(mac.environmentId);
  const available = mac.online && mac.canOperate && terminal && session && !tunnelOff;
  const canCheck = available && mac.supportsHandoff;
  const handoff = useMacHandoff(canCheck ? mac : null);
  const refresh = useEffectEvent(handoff.refresh);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- A desktop save can happen outside the handoff subscription.
  useEffect(() => {
    if (!canCheck) return;
    refresh();
    return subscribeAppActive(() => refresh());
  }, [canCheck]);
  const saved = handoff.snapshot?.phoneApps?.find((app) => app.id === id);
  const settings = () =>
    navigation.navigate("SettingsEnvironmentDetail", { environmentId: mac.environmentId });
  const ask = async () => {
    const { openMacAppTask } = await import("../prompt-links/newTaskPromptLink");
    await openMacAppTask(
      mac.environmentId,
      gt`Find my saved copy of ${{ app: name }} in Agent Native on this Mac and help me open it on my phone. Keep my changes private. If you can’t find it, stop before installing or replacing anything.`,
    );
  };

  if (available && handoff.loading)
    return (
      <View className="flex-row items-center gap-2">
        <AppActivityIndicator />
        <AppText className="text-sm text-foreground-muted">{mac.name}</AppText>
      </View>
    );
  if (available && saved && !handoff.error)
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={gt`Open from ${{ mac: mac.name }}`}
        className="min-h-[48px] flex-row items-center gap-2 active:opacity-70"
        onPress={() => onSelect(mac, saved)}
      >
        <SymbolView
          name="laptopcomputer"
          size={18}
          tintColorClassName="accent-icon"
          type="monochrome"
        />
        <AppText className="flex-1 font-t3-medium text-foreground">{mac.name}</AppText>
        <AppText className="text-sm text-foreground-muted">{gt`Saved`}</AppText>
        <SymbolView
          name="chevron.right"
          size={14}
          tintColorClassName="accent-icon-muted"
          type="monochrome"
        />
      </Pressable>
    );

  const status =
    !mac.online || !session
      ? gt`Offline`
      : !mac.canOperate || !terminal
        ? gt`Read-only`
        : tunnelOff
          ? gt`Turn on the preview tunnel on ${{ mac: mac.name }} to open apps here.`
          : handoff.error
            ? gt`Could not connect`
            : !mac.supportsHandoff || !handoff.snapshot?.phoneApps
              ? gt`Connect to Agent Native`
              : gt`No saved copy`;
  return (
    <View className="flex-row items-center gap-2">
      <View className="flex-1">
        <AppText className="font-t3-medium text-foreground">{mac.name}</AppText>
        <AppText className="text-xs text-foreground-muted">{status}</AppText>
      </View>
      <View>
        <Button
          size="compact"
          label={!available ? gt`Settings` : handoff.error ? gt`Try again` : gt`Ask Mac`}
          onPress={!available ? settings : handoff.error ? handoff.refresh : () => void ask()}
        />
      </View>
    </View>
  );
}

export function MacAppSources(
  props: SourceProps & { readonly onWebsite: () => void; readonly disabled: boolean },
) {
  const gt = useGT();
  const navigation = useNavigation();
  const { destinations, selectDestination } = usePairedMacs();
  return (
    <View className="gap-3 rounded-2xl bg-card p-4">
      <AppText className="text-sm text-foreground-muted">
        {gt`Choose the Mac where you saved ${{ app: props.name }} in Agent Native.`}
      </AppText>
      {destinations.map((mac) => (
        <MacSource
          key={mac.environmentId}
          mac={mac}
          id={props.id}
          name={props.name}
          onSelect={(destination, app) => {
            selectDestination(destination.environmentId);
            props.onSelect(destination, app);
          }}
        />
      ))}
      <View className="flex-row flex-wrap items-center justify-between gap-1">
        <Button
          tone={destinations.length ? "secondary" : "primary"}
          label={gt`Connect Mac`}
          onPress={() => navigation.navigate("SettingsEnvironmentNew", { fromApps: true })}
        />
        <Button
          tone="text"
          disabled={props.disabled}
          label={gt`Use website`}
          onPress={props.onWebsite}
        />
      </View>
    </View>
  );
}
