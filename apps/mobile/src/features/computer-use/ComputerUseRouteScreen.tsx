import { useIsFocused, useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { useGT } from "gt-react-native";
import { useEffect } from "react";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { GlassSurface } from "../../components/ui/GlassSurface";
import { SheetCloseButton } from "../../components/ui/SheetHeader";
import { useAppForeground } from "../../lib/appState";
import { useEnvironments } from "../../state/environments";
import { useThreadComputerUse } from "../../state/computerUse";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";
import { computerUseBannerKind } from "./computerUsePresentation";
import { ComputerUseFrameView } from "./ComputerUseFrameView";
import { useStopComputerUse } from "./useStopComputerUse";

type ComputerUseRouteScreenProps = StaticScreenProps<{
  readonly environmentId: string;
  readonly threadId: string;
}>;

export function ComputerUseRouteScreen({ route }: ComputerUseRouteScreenProps) {
  const navigation = useNavigation();
  const onClose = () => navigation.goBack();
  const { environmentId, threadId } = route.params;
  const isBlankLink = environmentId.trim().length === 0 || threadId.trim().length === 0;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- pops a deep-linked route with a blank environment or thread off the navigator
  useEffect(() => {
    if (isBlankLink) onClose();
  }, [isBlankLink, onClose]);
  if (isBlankLink) return null;
  return (
    <ComputerUseScreen
      environmentId={EnvironmentId.make(environmentId)}
      threadId={ThreadId.make(threadId)}
      onClose={onClose}
    />
  );
}

function ComputerUseScreen(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly onClose: () => void;
}) {
  const { environmentId, threadId, onClose } = props;
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const { themeVariables } = useAppearancePreferences();
  const focused = useIsFocused();
  const foreground = useAppForeground();
  const { environments } = useEnvironments();
  const hostLabel =
    environments.find((environment) => environment.environmentId === environmentId)?.label ??
    gt`your computer`;
  const { session } = useThreadComputerUse(environmentId, threadId, true);
  const interruptTurn = useAtomCommand(threadEnvironment.interruptTurn, {
    reportFailure: false,
  });
  const { stop } = useStopComputerUse({
    environmentId,
    threadId,
    session,
    onInterrupt: () => void interruptTurn({ environmentId, input: { threadId } }),
  });
  const controlling = computerUseBannerKind(session) === "controlling";
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- closes the live view once the agent lets go of the computer
  useEffect(() => {
    if (focused && session !== null && !controlling) onClose();
  }, [focused, session, controlling, onClose]);

  return (
    <View className="flex-1" style={{ backgroundColor: themeVariables["--color-sheet-solid"] }}>
      {session !== null ? (
        <ComputerUseFrameView
          key={threadId}
          environmentId={environmentId}
          threadId={threadId}
          frameSeq={session.frameSeq}
          live={focused && foreground}
          contentFit="contain"
        />
      ) : (
        <View className="flex-1" />
      )}
      <View
        pointerEvents="box-none"
        className="absolute inset-x-0 top-0 px-3"
        style={{ paddingTop: Math.max(insets.top, 12) }}
      >
        <GlassSurface className="flex-row items-center gap-1 p-1">
          <SheetCloseButton accessibilityLabel={gt`Close live view`} onClose={onClose} />
          <AppText
            numberOfLines={1}
            className="min-w-0 flex-1 text-center font-t3-medium text-base"
          >
            {session?.app ?? hostLabel}
          </AppText>
          <View className="w-11" />
        </GlassSurface>
      </View>
      <View
        pointerEvents="box-none"
        className="absolute inset-x-0 bottom-0 gap-2 px-4"
        style={{ paddingBottom: Math.max(insets.bottom, 16) }}
      >
        {session?.lastAction ? (
          <GlassSurface className="self-center px-3 py-1.5">
            <AppText numberOfLines={1} className="text-sm text-foreground">
              {session.lastAction}
            </AppText>
          </GlassSurface>
        ) : null}
        <Button
          label={gt`Stop`}
          icon="stop.fill"
          tone="danger"
          fullWidth
          disabled={!controlling}
          onPress={() => {
            stop();
            onClose();
          }}
        />
      </View>
    </View>
  );
}
