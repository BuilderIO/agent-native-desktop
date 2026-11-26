import { assert, describe } from "@effect/vitest";

import { createOxlintRuleHarness } from "../test/utils.ts";

const harness = createOxlintRuleHarness("t3code/no-mobile-fork-parity-regressions", {
  filename: "apps/mobile/src/features/agent-native-chat/SampleScreen.tsx",
});

describe("t3code/no-mobile-fork-parity-regressions", () => {
  harness.valid(
    "allows Reanimated Animated, wired Pressables, and semantic tokens",
    `
      import { Pressable, View } from "react-native";
      import Animated from "react-native-reanimated";

      export const Ok = ({ onTap }: { onTap: () => void }) => (
        <Animated.View className="bg-card">
          <Pressable accessibilityRole="button" onPress={onTap} className="bg-primary">
            <View className="text-primary-foreground" />
          </Pressable>
        </Animated.View>
      );
    `,
  );

  harness.valid(
    "allows Pressables that spread props or are non-interactive backdrops",
    `
      import { Pressable } from "react-native";

      export const Backdrop = (props: Record<string, unknown>) => (
        <>
          <Pressable accessible={false} />
          <Pressable accessibilityRole="button" {...props} />
        </>
      );
    `,
  );

  harness.invalid(
    "reports legacy Animated imported from react-native",
    `
      import { Animated, View } from "react-native";

      export const Bad = () => <Animated.View><View /></Animated.View>;
    `,
    (output) => {
      assert.match(output, /react-native-reanimated/);
    },
  );

  harness.invalid(
    "reports dead interactive Pressable with no press handler",
    `
      import { Pressable } from "react-native";

      export const Dead = () => <Pressable accessibilityRole="button" className="bg-card" />;
    `,
    (output) => {
      assert.match(output, /dead control/i);
    },
  );

  harness.invalid(
    "reports raw text-white or bg-black className tokens",
    `
      import { Text } from "react-native";

      export const BadColor = () => <Text className="font-t3-bold text-white">Hello</Text>;
    `,
    (output) => {
      assert.match(output, /semantic tokens/);
    },
  );
});
