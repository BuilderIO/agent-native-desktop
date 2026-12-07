import type { ReceiptUndo } from "@t3tools/client-runtime/work-log/action-receipt";
import type { ActionReceipt } from "@t3tools/contracts";
import { useGT } from "gt-react-native";
import { createContext, use, useState } from "react";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { AppGlyph } from "../workspace-apps/AppGlyph";
import { useAllApps } from "../workspace-apps/mobileApps";

/** Where each run's Undo shows, by feed entry id. */
export const ReceiptUndosContext = createContext<ReadonlyMap<string, ReceiptUndo>>(new Map());

/** What an app action changed, as one compact line. */
export function ActionReceiptChip({ receipt }: { readonly receipt: ActionReceipt }) {
  const app = useAllApps().find((entry) => entry.app === receipt.appId);
  return (
    <View className="max-w-full flex-row items-center gap-2 self-start rounded-xl border border-border bg-card px-3 py-1.5">
      <AppGlyph icon={app?.icon} size={16} />
      <Text numberOfLines={1} className="min-w-0 shrink text-sm text-foreground-secondary">
        {receipt.label}
      </Text>
    </View>
  );
}

export function ActionUndo(props: {
  readonly entryId: string;
  readonly onUndo: ((prompt: string) => Promise<void>) | undefined;
}) {
  const undo = use(ReceiptUndosContext).get(props.entryId);
  const { onUndo } = props;
  if (undo === undefined || onUndo === undefined) return null;
  return (
    <UndoPill key={`${undo.state}:${undo.prompt}`} undo={undo} onUndo={() => onUndo(undo.prompt)} />
  );
}

function UndoPill(props: { readonly undo: ReceiptUndo; readonly onUndo: () => Promise<void> }) {
  const gt = useGT();
  const { undo } = props;
  // "sent" holds until the request shows up in the chat, which can wait behind a running turn.
  const [phase, setPhase] = useState<"idle" | "sending" | "sent">("idle");
  const run = async () => {
    setPhase("sending");
    try {
      await props.onUndo();
      setPhase("sent");
    } catch (cause) {
      setPhase("idle");
      Dialog.alert(gt("Could not undo"), cause instanceof Error ? cause.message : undefined);
    }
  };
  const undone = undo.state === "undone";
  return (
    <View className="mt-2">
      <Button
        tone="secondary"
        size="compact"
        icon={undone ? "checkmark" : "arrow.uturn.backward"}
        label={
          undone ? gt("Undone", { $context: "a change was reversed" }) : (undo.label ?? gt("Undo"))
        }
        accessibilityHint={undo.prompt}
        loading={phase === "sending"}
        disabled={undone || phase === "sent" || undo.state === "requested"}
        onPress={() => void run()}
      />
    </View>
  );
}
