import type { ActionReceipt, OrchestrationV2RunStatus } from "@t3tools/contracts";
import { compactDynamicToolOutput } from "@t3tools/shared/toolOutput";

const APP_CALL_TOOL = /(?:^|[.\s_])agent_native_app_call$/;

/** The receipt an app returned for a finished call. No other tool can put an Undo in the chat. */
export function actionReceiptFromToolItem(item: {
  readonly toolName?: string | null | undefined;
  readonly title?: string | null | undefined;
  readonly output?: unknown;
  readonly status: string;
}): ActionReceipt | undefined {
  if (item.status !== "completed" || !APP_CALL_TOOL.test(item.toolName ?? item.title ?? "")) {
    return undefined;
  }
  const output = compactDynamicToolOutput(item.output);
  return output?.isError ? undefined : output?.receipt;
}

/** The parts of a web or mobile timeline entry that decide where Undo goes. */
export type ReceiptTimelineFact =
  | {
      readonly type: "receipt";
      readonly id: string;
      readonly runId: string | null;
      readonly receipt: ActionReceipt;
    }
  | { readonly type: "user"; readonly text: string }
  | {
      readonly type: "reply";
      readonly id: string;
      readonly runId: string | null;
      readonly streaming: boolean;
    };

export interface ReceiptUndo {
  readonly label?: string;
  readonly prompt: string;
  /** `requested`: the chat holds the undo request and the agent has not answered it. */
  readonly state: "available" | "requested" | "undone";
}

const STOPPED: ReadonlySet<OrchestrationV2RunStatus> = new Set([
  "interrupted",
  "failed",
  "cancelled",
  "rolled_back",
]);

const NO_UNDOS: ReadonlyMap<string, ReceiptUndo> = new Map();
let last = { key: "[]", undos: NO_UNDOS };

/**
 * One Undo per run, keyed by the entry it shows under: the run's last reply, or its last receipt
 * until the agent replies. Its state is read from the chat itself, so it survives a reload and
 * matches on every device.
 */
export function receiptUndosByEntryId(
  facts: ReadonlyArray<ReceiptTimelineFact>,
  latestRun: { readonly runId: string; readonly status: OrchestrationV2RunStatus } | null,
): ReadonlyMap<string, ReceiptUndo> {
  const runs = new Map<
    string,
    { anchorId: string; receipts: ActionReceipt[]; lastReceipt: number }
  >();
  facts.forEach((fact, index) => {
    // Without a run, unrelated turns would share one Undo.
    if (fact.type === "user" || fact.runId === null) return;
    const run = runs.get(fact.runId);
    if (fact.type === "reply") {
      if (run !== undefined) run.anchorId = fact.id;
      return;
    }
    if (fact.receipt.undo === undefined) return;
    runs.set(fact.runId, {
      anchorId: fact.id,
      receipts: [...(run?.receipts ?? []), fact.receipt],
      lastReceipt: index,
    });
  });
  if (runs.size === 0) return NO_UNDOS;

  const undos = [...runs.values()].map(({ anchorId, receipts, lastReceipt }) => {
    const label = receipts.length === 1 ? receipts[0]?.undo?.label : undefined;
    return {
      anchorId,
      lastReceipt,
      // Later changes can build on earlier ones, so they are reversed first.
      prompt: [...receipts]
        .reverse()
        .flatMap((receipt) => receipt.undo?.prompt ?? [])
        .join("\n"),
      ...(label === undefined ? {} : { label }),
      state: "available" as ReceiptUndo["state"],
    };
  });
  // "On it" is not an answer: a reply counts only once its run finished.
  const unfinishedRunId = latestRun?.status === "completed" ? undefined : latestRun?.runId;
  let pending: (typeof undos)[number] | undefined;
  facts.forEach((fact, index) => {
    if (fact.type === "user") {
      // The chat moved on without an answer, so the undo can be asked for again.
      if (pending !== undefined) pending.state = "available";
      const text = fact.text.trim();
      pending = undos.findLast(
        (undo) => undo.state === "available" && undo.lastReceipt < index && undo.prompt === text,
      );
      if (pending !== undefined) pending.state = "requested";
    } else if (
      fact.type === "reply" &&
      !fact.streaming &&
      fact.runId !== unfinishedRunId &&
      pending !== undefined
    ) {
      pending.state = "undone";
      pending = undefined;
    }
  });
  if (pending !== undefined && latestRun !== null && STOPPED.has(latestRun.status)) {
    pending.state = "available";
  }
  const entries = undos.map(
    ({ anchorId, lastReceipt: _lastReceipt, ...undo }) => [anchorId, undo] as const,
  );
  // Streamed text rebuilds the facts on every delta; the same map keeps rows from re-rendering.
  const key = JSON.stringify(entries);
  if (key !== last.key) last = { key, undos: new Map(entries) };
  return last.undos;
}
