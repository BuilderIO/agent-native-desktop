import type {
  ActionReceipt,
  ActionReceiptUndoInput,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts";
import { compactDynamicToolOutput } from "@t3tools/shared/toolOutput";

const APP_CALL_TOOL = /(?:^|[.\s_])agent_native_app_call$/;

export interface ReceiptSource {
  readonly receipt: ActionReceipt;
  /** The call that left the receipt, which is what an Undo names. */
  readonly target: ActionReceiptUndoInput;
  readonly undone: boolean;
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
  return {
    receipt: output.receipt,
    target: { threadId: item.threadId, itemId: item.id },
    undone: item.receiptUndone === true,
  };
}
