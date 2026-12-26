import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { Image } from "expo-image";
import { useGT } from "gt-react-native";
import { StyleSheet, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { useComputerUseFrame } from "./useComputerUseFrame";

/**
 * The latest screen frame of the Mac the agent is using. Frames are replaced in place; with none
 * yet (the host answers 404), the placeholder shows instead of an empty box.
 */
export function ComputerUseFrameView(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly frameSeq: number;
  readonly live: boolean;
  readonly contentFit: "cover" | "contain";
}) {
  const gt = useGT();
  const uri = useComputerUseFrame({
    environmentId: props.environmentId,
    threadId: props.threadId,
    frameSeq: props.frameSeq,
    live: props.live,
  });
  return (
    <View className="flex-1 items-center justify-center bg-subtle">
      <SymbolView name="desktopcomputer" size={20} tintColorClassName="accent-icon-muted" />
      {uri !== null ? (
        <Image
          source={{ uri }}
          // A screenshot is private and never reused, so it stays out of the disk cache.
          cachePolicy="none"
          contentFit={props.contentFit}
          style={StyleSheet.absoluteFill}
          accessibilityLabel={gt`Live view of the computer`}
          accessibilityIgnoresInvertColors
        />
      ) : null}
    </View>
  );
}
