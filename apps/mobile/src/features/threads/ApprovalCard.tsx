import type { ReactNode } from "react";
import { View } from "react-native";
import { AppText as Text } from "../../components/ui/AppText";

function Root({ children }: { children: ReactNode }) {
  return (
    <View className="gap-2.5 rounded-[20px] border border-border bg-card-alt p-4">{children}</View>
  );
}

function Label({ children }: { children: ReactNode }) {
  return (
    <Text className="font-t3-bold text-2xs uppercase tracking-[1.1px] text-foreground-secondary">
      {children}
    </Text>
  );
}

function Title({ children }: { children: ReactNode }) {
  return <Text className="font-t3-bold text-lg text-foreground">{children}</Text>;
}

function Detail({ children }: { children: ReactNode }) {
  return (
    <Text selectable className="font-sans text-sm leading-normal text-foreground-secondary">
      {children}
    </Text>
  );
}

function Actions({ children }: { children: ReactNode }) {
  return <View className="flex-row flex-wrap gap-2.5">{children}</View>;
}

export const ApprovalCard = { Root, Label, Title, Detail, Actions };
