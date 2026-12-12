import { View } from "react-native";

export function CompositionGuides() {
  return (
    <View pointerEvents="none" className="absolute inset-0">
      {(["33.333%", "66.667%"] as const).map((offset) => (
        <View key={offset} className="absolute inset-0">
          <View className="absolute inset-y-0 w-px bg-primary" style={{ left: offset }} />
          <View className="absolute inset-x-0 h-px bg-primary" style={{ top: offset }} />
        </View>
      ))}
    </View>
  );
}
