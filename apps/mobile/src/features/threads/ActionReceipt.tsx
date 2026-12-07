import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { ReceiptSource } from "@t3tools/client-runtime/work-log/action-receipt";
import type { EnvironmentId } from "@t3tools/contracts";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { AppGlyph } from "../workspace-apps/AppGlyph";
import { useAllApps } from "../workspace-apps/mobileApps";

interface ActionReceiptProps extends ReceiptSource {
  readonly environmentId: EnvironmentId;
  /** Sends a request to the agent. Unset where this person cannot operate the thread. */
  readonly onSendPrompt: ((prompt: string) => Promise<void>) | undefined;
}

/** What an app action changed, and its Undo. */
export function ActionReceiptRow(props: ActionReceiptProps) {
  const { receipt, onSendPrompt } = props;
  const app = useAllApps().find((entry) => entry.app === receipt.appId);
  return (
    <View className="mb-2 flex-row flex-wrap items-center gap-2 px-1">
      <View className="max-w-full flex-row items-center gap-2 rounded-xl border border-border bg-card px-3 py-1.5">
        <AppGlyph icon={app?.icon} size={16} />
        <Text numberOfLines={1} className="min-w-0 shrink text-sm text-foreground-secondary">
          {receipt.label}
        </Text>
      </View>
      {receipt.undo === undefined || onSendPrompt === undefined ? null : (
        <UndoPill {...props} undo={receipt.undo} onSendPrompt={onSendPrompt} />
      )}
    </View>
  );
}

function formatUndoError(cause: unknown, fallback: string): string {
  return cause instanceof Error && cause.message ? cause.message : fallback;
}

function UndoPill(
  props: ActionReceiptProps & {
    readonly undo: NonNullable<ReceiptSource["receipt"]["undo"]>;
    readonly onSendPrompt: (prompt: string) => Promise<void>;
  },
) {
  const gt = useGT();
  const { undo } = props;
  const undoReceipt = useAtomCommand(serverEnvironment.undoActionReceipt, {
    reportFailure: false,
    reportDefect: false,
  });
  const [phase, setPhase] = useState<"idle" | "running" | "done">("idle");
  const [error, setError] = useState<string | null>(null);
  const run = async () => {
    setPhase("running");
    setError(null);
    const fallbackError = gt("Could not undo");
    let failure: unknown = null;
    try {
      if ("prompt" in undo) {
        await props.onSendPrompt(undo.prompt);
      } else {
        const result = await undoReceipt({
          environmentId: props.environmentId,
          input: props.target,
        });
        if (result._tag === "Failure") {
          failure = squashAtomCommandFailure(result);
        }
      }
    } catch (cause) {
      failure = cause;
    }
    if (failure !== null) {
      setPhase("idle");
      setError(formatUndoError(failure, fallbackError));
      return;
    }
    setPhase("done");
  };
  const asks = "prompt" in undo;
  const done = phase === "done" || props.undone;
  // The agent may not manage a request, so only the app's own inverse action reads "Undone".
  const label = asks
    ? done
      ? gt("Asked to undo")
      : (undo.label ?? gt("Ask to undo"))
    : done
      ? gt("Undone", { $context: "a change was reversed" })
      : (undo.label ?? gt("Undo"));
  return (
    <>
      <Button
        tone="secondary"
        size="compact"
        icon={done ? "checkmark" : asks ? "bubble.left" : "arrow.uturn.backward"}
        label={label}
        accessibilityHint={asks ? undo.prompt : undefined}
        loading={phase === "running"}
        disabled={done}
        onPress={() => void run()}
      />
      {error === null ? null : (
        <Text accessibilityRole="alert" className="text-sm text-foreground-secondary">
          {error}
        </Text>
      )}
    </>
  );
}
