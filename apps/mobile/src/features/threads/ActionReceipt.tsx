import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  actionReceiptGroupCopy,
  actionReceiptUndoMessage,
  undoActionReceipts,
  type ReceiptRow,
} from "@t3tools/client-runtime/work-log/action-receipt";
import type { EnvironmentId } from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { Pressable, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { IconButton } from "../../components/ui/IconButton";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { AppGlyph } from "../workspace-apps/AppGlyph";
import { useAllApps } from "../workspace-apps/mobileApps";

export type SendUndoMessage = (
  message: ReturnType<typeof actionReceiptUndoMessage>,
) => Promise<void>;

interface ActionReceiptProps extends ReceiptRow {
  readonly environmentId: EnvironmentId;
  /** Sends a request to the agent. Unset where this person cannot operate the thread. */
  readonly onSendPrompt: SendUndoMessage | undefined;
}

/** What an app action changed, and its Undo. */
export function ActionReceiptRow(props: ActionReceiptProps) {
  const gt = useGT();
  const resolve = useMessages();
  const { receipt, onSendPrompt, additionalReceipts } = props;
  const undo = receipt.undo;
  const app = useAllApps().find((entry) => entry.app === receipt.appId);
  const [expanded, setExpanded] = useState(false);
  const sources = [props, ...(additionalReceipts ?? [])];
  const group =
    additionalReceipts === undefined
      ? undefined
      : actionReceiptGroupCopy(sources, app?.name, resolve);
  const undoReceipt = useAtomCommand(serverEnvironment.undoActionReceipt, {
    reportFailure: false,
    reportDefect: false,
  });
  const [running, setRunning] = useState(false);
  const [asked, setAsked] = useState(false);
  const [promptError, setPromptError] = useState<string | null>(null);
  const [undone, setUndone] = useState<ReadonlyArray<ReceiptRow["target"]["itemId"]>>([]);
  const [failures, setFailures] = useState<
    Awaited<ReturnType<typeof undoActionReceipts>>["failures"]
  >([]);
  const prompt = undo !== undefined && "prompt" in undo ? undo.prompt : undefined;
  const pending = sources.filter(
    (source) => !source.undone && !undone.includes(source.target.itemId),
  );
  const done = prompt === undefined ? pending.length === 0 : asked;
  const errors = failures.filter(({ source }) =>
    pending.some((item) => item.target.itemId === source.target.itemId),
  );
  const run = async () => {
    setRunning(true);
    const fallbackError = gt("Could not undo");
    if (prompt !== undefined && onSendPrompt !== undefined) {
      setPromptError(null);
      let failure: string | null = null;
      try {
        await onSendPrompt(actionReceiptUndoMessage(receipt, prompt, resolve));
      } catch (cause) {
        failure = (cause instanceof Error && cause.message) || fallbackError;
      }
      setPromptError(failure);
      setAsked(failure === null);
    } else {
      setFailures([]);
      const result = await undoActionReceipts(
        pending,
        async (target) => {
          const outcome = await undoReceipt({
            environmentId: props.environmentId,
            input: target,
          });
          if (outcome._tag === "Failure") throw squashAtomCommandFailure(outcome);
          return null;
        },
        fallbackError,
      );
      setUndone((saved) => [...saved, ...result.undone]);
      setFailures(result.failures);
    }
    setRunning(false);
  };
  const undoLabel =
    prompt === undefined
      ? done
        ? gt("Undone", { $context: "a change was reversed" })
        : ((additionalReceipts === undefined ? undo?.label : undefined) ?? gt("Undo"))
      : done
        ? gt("Asked to undo")
        : gt("Ask to undo");

  return (
    <View className="mb-2 flex-row flex-wrap items-center gap-2 px-1">
      <View className="max-w-full flex-row items-center rounded-xl border border-border bg-card">
        {group === undefined ? (
          <View className="min-w-0 shrink flex-row items-center gap-2 px-3 py-1.5">
            <AppGlyph icon={app?.icon} size={16} />
            <Text numberOfLines={1} className="min-w-0 shrink text-sm text-foreground-secondary">
              {receipt.label}
            </Text>
          </View>
        ) : (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={group.label}
            accessibilityState={{ expanded }}
            className="min-h-[44px] min-w-0 shrink flex-row items-center gap-2 px-3 py-1.5 active:opacity-70 android:min-h-[48px]"
            onPress={() => setExpanded(!expanded)}
          >
            <AppGlyph icon={app?.icon} size={16} />
            <Text numberOfLines={1} className="min-w-0 shrink text-sm text-foreground-secondary">
              {group.label}
            </Text>
            <SymbolView
              name={expanded ? "chevron.up" : "chevron.down"}
              size={12}
              tintColorClassName="accent-foreground-muted"
            />
          </Pressable>
        )}
        {undo !== undefined && onSendPrompt !== undefined && (
          <IconButton
            icon={done ? "checkmark" : "arrow.uturn.backward"}
            accessibilityLabel={undoLabel}
            disabled={running || done}
            onPress={() => void run()}
          />
        )}
      </View>
      {onSendPrompt !== undefined && group?.undoNotice !== undefined && (
        <Text className="basis-full text-sm text-foreground-secondary">{group.undoNotice}</Text>
      )}
      {expanded && additionalReceipts !== undefined && (
        <View className="basis-full gap-1 pl-3">
          {sources.map((source) => (
            <Text key={source.target.itemId} className="text-sm text-foreground-secondary">
              {source.receipt.label}
            </Text>
          ))}
        </View>
      )}
      {promptError === null ? null : (
        <Text accessibilityRole="alert" className="text-sm text-foreground-secondary">
          {promptError}
        </Text>
      )}
      {errors.length > 0 && (
        <View className="basis-full gap-1">
          {sources.length > 1 && (
            <Text accessibilityRole="alert" className="text-sm text-foreground-secondary">
              {gt("Could not undo {failed} of {total} changes", {
                failed: errors.length,
                total: sources.length,
              })}
            </Text>
          )}
          {errors.map(({ source, error }) => (
            <Text
              accessibilityRole="alert"
              className="text-sm text-foreground-secondary"
              key={source.target.itemId}
            >
              {sources.length > 1
                ? gt("{change}: {error}", { change: source.receipt.label, error })
                : error}
            </Text>
          ))}
        </View>
      )}
    </View>
  );
}
