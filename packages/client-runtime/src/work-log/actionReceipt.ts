import type { ActionReceipt, ActionReceiptUndoInput } from "@t3tools/contracts/agentNativeApps";
import type { OrchestrationMessageContext } from "@t3tools/contracts/composerContext";
import type { OrchestrationV2TurnItem } from "@t3tools/contracts/orchestrationV2";
import type { RunId } from "@t3tools/contracts/baseSchemas";
import { compactDynamicToolOutput } from "@t3tools/shared/toolOutput";
import { mSource, msg } from "gt-i18n";
import type { M } from "gt-i18n";

const APP_CALL_TOOL = /(?:^|[.\s_])agent_native_app_call$/;

export interface ReceiptSource {
  readonly receipt: ActionReceipt;
  /** The call that left the receipt, which is what an Undo names. */
  readonly target: ActionReceiptUndoInput;
  readonly undone: boolean;
  readonly calendarChange?: "create" | "decline";
}

export interface ReceiptRow extends ReceiptSource {
  readonly additionalReceipts?: ReadonlyArray<ReceiptSource>;
}

function isCalendarReceipt(receipt: ActionReceipt): boolean {
  return receipt.appId === "calendar" || receipt.appId === "calendar-2";
}

export function actionReceiptUndoMessage(
  receipt: ActionReceipt,
  prompt: string,
  resolve: M = mSource,
): { readonly text: string; readonly context: OrchestrationMessageContext } {
  const calendarLabel = isCalendarReceipt(receipt)
    ? /^(?:Added|Created|Declined|Moved|Updated) ["“](.+)["”](?: \((.+)\))?$/.exec(receipt.label)
    : null;
  const label = calendarLabel
    ? [calendarLabel[1], calendarLabel[2]].filter(Boolean).join(", ")
    : receipt.label;
  return {
    text: resolve(msg`Undo: ${{ label: label.replace(/\s+/g, " ") }}`),
    context: { version: 1, records: [], actionReceiptUndoPrompt: prompt },
  };
}

export function actionReceiptGroupCopy(
  sources: ReadonlyArray<ReceiptSource>,
  app: string | undefined,
  resolve: M = mSource,
) {
  const count = sources.length;
  if (!sources.every(({ receipt }) => isCalendarReceipt(receipt))) {
    return {
      label: app
        ? resolve(msg`${{ count }} ${{ app }} changes`)
        : resolve(msg`${{ count }} app changes`),
    };
  }

  const labels = sources.map(({ receipt }) => receipt.label);
  if (
    sources.every(
      (source) =>
        source.calendarChange === "create" ||
        (source.calendarChange === undefined &&
          /^(?:Added|Created)\s+(?:(?:a|an|new)\s+)?(?:focus[- ](?:block|time)\b|event\b|["“])/i.test(
            source.receipt.label,
          )),
    )
  ) {
    return {
      label: labels.every((label) => /\bfocus[- ](?:block|time)\b/i.test(label))
        ? resolve(msg`Added ${{ count }} focus blocks`)
        : resolve(msg`Added ${{ count }} events`),
    };
  }

  const hasDecline = sources.some(
    (source) => source.calendarChange === "decline" || /^Declined\b/i.test(source.receipt.label),
  );
  // Calendar's manage-event receipt uses this label for moves with a known title.
  if (
    !hasDecline &&
    new Set(labels).size === labels.length &&
    labels.every((label) => label.startsWith('Moved "') && label.endsWith('"'))
  ) {
    return { label: resolve(msg`Moved ${{ count }} meetings`) };
  }

  return {
    label: resolve(msg`Updated ${{ count }} events`),
    ...(hasDecline
      ? {
          undoNotice: resolve(
            msg("Undo restores the RSVP. Any email already sent to the organizer stays sent."),
          ),
        }
      : {}),
  };
}

export function groupActionReceipts<Entry>(
  entries: Entry[],
  getReceipt: (entry: Entry) => (ReceiptSource & { readonly runId: RunId | null }) | null,
): Entry[] {
  let previous: ReturnType<typeof getReceipt> = null;
  let firstIndex = -1;
  const groups = new Map<number, ReceiptSource[]>();
  const groupedIndices = new Set<number>();
  for (const [index, entry] of entries.entries()) {
    const source = getReceipt(entry);
    if (source === null) continue;
    const undo = source.receipt.undo;
    if (
      undo !== undefined &&
      "id" in undo &&
      previous !== null &&
      source.runId !== null &&
      source.runId === previous.runId &&
      source.target.threadId === previous.target.threadId &&
      source.receipt.appId === previous.receipt.appId
    ) {
      const group = groups.get(firstIndex);
      if (group === undefined) groups.set(firstIndex, [source]);
      else group.push(source);
      groupedIndices.add(index);
      continue;
    }
    previous = undo !== undefined && "id" in undo ? source : null;
    firstIndex = index;
  }
  if (groups.size === 0) return entries;
  return entries.flatMap((entry, index) => {
    if (groupedIndices.has(index)) return [];
    const additionalReceipts = groups.get(index);
    return [additionalReceipts === undefined ? entry : { ...entry, additionalReceipts }];
  });
}

export async function undoActionReceipts(
  sources: ReadonlyArray<ReceiptSource>,
  undo: (target: ActionReceiptUndoInput) => Promise<string | null>,
  fallbackError: string,
) {
  const undone: ActionReceiptUndoInput["itemId"][] = [];
  const failures: { readonly source: ReceiptSource; readonly error: string }[] = [];
  for (const source of [...sources].reverse()) {
    if (source.undone) continue;
    let error: string | null;
    try {
      error = await undo(source.target);
    } catch (cause) {
      error = cause instanceof Error && cause.message ? cause.message : fallbackError;
    }
    if (error === null) undone.push(source.target.itemId);
    else failures.push({ source, error: error || fallbackError });
  }
  return { undone, failures };
}

/** The receipt an app returned for a finished call. No other tool can put an Undo in the chat. */
export function actionReceiptFromToolItem(
  item: Extract<OrchestrationV2TurnItem, { type: "dynamic_tool" }>,
): ReceiptSource | undefined {
  if (item.status !== "completed" || !APP_CALL_TOOL.test(item.toolName ?? item.title ?? "")) {
    return undefined;
  }
  const output = compactDynamicToolOutput(item.output);
  if (output?.receipt === undefined || output.isError) return undefined;
  const calendarChange = isCalendarReceipt(output.receipt)
    ? calendarChangeFromInput(item.input)
    : undefined;
  return {
    receipt: output.receipt,
    target: { threadId: item.threadId, itemId: item.id },
    undone: item.receiptUndone === true,
    ...(calendarChange === undefined ? {} : { calendarChange }),
  };
}

function calendarChangeFromInput(input: unknown): ReceiptSource["calendarChange"] {
  if (typeof input !== "object" || input === null || !("tool" in input)) return undefined;
  if (input.tool === "create-event") return "create";
  const args = "arguments" in input ? input.arguments : undefined;
  if (typeof args !== "object" || args === null) return undefined;
  if (input.tool === "manage-event") {
    if ("operation" in args && args.operation === "create") return "create";
    if ("selfResponseStatus" in args && args.selfResponseStatus === "declined") return "decline";
  }
  if (input.tool === "rsvp-event" && "response" in args && args.response === "declined")
    return "decline";
  return undefined;
}
