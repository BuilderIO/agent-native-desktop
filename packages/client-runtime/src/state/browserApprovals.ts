import { WS_METHODS } from "@t3tools/contracts/rpc";
import {
  type BrowserApprovalId,
  type BrowserApprovalState,
  type BrowserPendingApproval,
} from "@t3tools/contracts/browserApproval";
import { type ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Atom from "effect/reactivity/Atom";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import {
  createAtomCommandScheduler,
  createEnvironmentRpcCommand,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "./runtime.ts";

export function createBrowserApprovalEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  const scheduler = createAtomCommandScheduler();
  // One thread's answers go in order; another thread's never wait behind them.
  const concurrency = {
    mode: "serial" as const,
    key: ({
      environmentId,
      input,
    }: {
      environmentId: string;
      input: { readonly threadId: string };
    }) => JSON.stringify([environmentId, input.threadId]),
  };
  return {
    state: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: "environment-data:browser-approvals:state",
      tag: WS_METHODS.subscribeBrowserApprovals,
    }),
    respond: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:browser-approvals:respond",
      tag: WS_METHODS.browserApprovalRespond,
      scheduler,
      concurrency,
    }),
  };
}

/** Answers already sent, kept so a card leaves before the server's state catches up. */
const ANSWERED_LIMIT = 32;

export function markBrowserApprovalAnswered(
  answered: ReadonlyArray<BrowserApprovalId>,
  approvalId: BrowserApprovalId,
): ReadonlyArray<BrowserApprovalId> {
  return [...answered.filter((id) => id !== approvalId), approvalId].slice(-ANSWERED_LIMIT);
}

export function unmarkBrowserApprovalAnswered(
  answered: ReadonlyArray<BrowserApprovalId>,
  approvalId: BrowserApprovalId,
): ReadonlyArray<BrowserApprovalId> {
  return answered.filter((id) => id !== approvalId);
}

/** The oldest question the thread's browser agent is blocked on and the user has not answered. */
export function pendingBrowserApproval(
  state: BrowserApprovalState | null,
  threadId: ThreadId,
  answered: ReadonlyArray<BrowserApprovalId>,
): BrowserPendingApproval | null {
  return (
    state?.pending.find(
      (approval) => approval.threadId === threadId && !answered.includes(approval.approvalId),
    ) ?? null
  );
}
