import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  actionReceiptGroupCopy,
  undoActionReceipts,
  type ReceiptRow,
  type ReceiptSource,
} from "@t3tools/client-runtime/work-log/action-receipt";
import type { EnvironmentId } from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { Pressable, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { AppGlyph } from "../workspace-apps/AppGlyph";
import { useAllApps } from "../workspace-apps/mobileApps";

interface ActionReceiptProps extends ReceiptRow {
  readonly environmentId: EnvironmentId;
  /** Sends a request to the agent. Unset where this person cannot operate the thread. */
  readonly onSendPrompt: ((prompt: string) => Promise<void>) | undefined;
}

/** What an app action changed, and its Undo. */
export function ActionReceiptRow(props: ActionReceiptProps) {
  const resolve = useMessages();
  const { receipt, onSendPrompt, additionalReceipts } = props;
  const app = useAllApps().find((entry) => entry.app === receipt.appId);
  const [expanded, setExpanded] = useState(false);
  const sources = [props, ...(additionalReceipts ?? [])];
  const group =
    additionalReceipts === undefined
      ? undefined
      : actionReceiptGroupCopy(sources, app?.name, resolve);
  return (
    <View className="mb-2 flex-row flex-wrap items-center gap-2 px-1">
      {group === undefined ? (
        <View className="max-w-full flex-row items-center gap-2 rounded-xl border border-border bg-card px-3 py-1.5">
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
          className="min-h-[44px] max-w-full flex-row items-center gap-2 rounded-xl border border-border bg-card px-3 py-1.5 active:opacity-70 android:min-h-[48px]"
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
      {receipt.undo === undefined || onSendPrompt === undefined ? null : (
        <UndoPill
          sources={sources}
          environmentId={props.environmentId}
          undo={receipt.undo}
          onSendPrompt={onSendPrompt}
        />
      )}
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
    </View>
  );
}

function formatUndoError(cause: unknown, fallback: string): string {
  return cause instanceof Error && cause.message ? cause.message : fallback;
}

function UndoPill(props: {
  readonly sources: ReadonlyArray<ReceiptSource>;
  readonly environmentId: EnvironmentId;
  readonly undo: NonNullable<ReceiptSource["receipt"]["undo"]>;
  readonly onSendPrompt: (prompt: string) => Promise<void>;
}) {
  const gt = useGT();
  const { undo, sources } = props;
  const undoReceipt = useAtomCommand(serverEnvironment.undoActionReceipt, {
    reportFailure: false,
    reportDefect: false,
  });
  const [running, setRunning] = useState(false);
  const [asked, setAsked] = useState(false);
  const [promptError, setPromptError] = useState<string | null>(null);
  const [undone, setUndone] = useState<ReadonlyArray<ReceiptSource["target"]["itemId"]>>([]);
  const [failures, setFailures] = useState<
    Awaited<ReturnType<typeof undoActionReceipts>>["failures"]
  >([]);
  const asks = "prompt" in undo;
  const pending = sources.filter(
    (source) => !source.undone && !undone.includes(source.target.itemId),
  );
  const done = asks ? asked : pending.length === 0;
  const errors = failures.filter(({ source }) =>
    pending.some((item) => item.target.itemId === source.target.itemId),
  );
  const run = async () => {
    setRunning(true);
    const fallbackError = gt("Could not undo");
    if ("prompt" in undo) {
      setPromptError(null);
      let failure: string | null = null;
      try {
        await props.onSendPrompt(undo.prompt);
      } catch (cause) {
        failure = formatUndoError(cause, fallbackError);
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
          return outcome._tag === "Failure"
            ? formatUndoError(squashAtomCommandFailure(outcome), fallbackError)
            : null;
        },
        fallbackError,
      );
      setUndone((saved) => [...saved, ...result.undone]);
      setFailures(result.failures);
    }
    setRunning(false);
  };
  // The agent may not manage a request, so only the app's own inverse action reads "Undone".
  const label = asks
    ? done
      ? gt("Asked to undo")
      : (undo.label ?? gt("Ask to undo"))
    : done
      ? gt("Undone", { $context: "a change was reversed" })
      : ((sources.length === 1 ? undo.label : undefined) ?? gt("Undo"));
  return (
    <>
      <Button
        tone="secondary"
        size={sources.length > 1 ? "default" : "compact"}
        icon={done ? "checkmark" : asks ? "bubble.left" : "arrow.uturn.backward"}
        label={label}
        accessibilityHint={asks ? undo.prompt : undefined}
        loading={running}
        disabled={done}
        onPress={() => void run()}
      />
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
    </>
  );
}
