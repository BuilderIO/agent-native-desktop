import { useAtomValue } from "@effect/atom-react";
import {
  createBrowserApprovalEnvironmentAtoms,
  markBrowserApprovalAnswered,
  pendingBrowserApproval,
  unmarkBrowserApprovalAnswered,
} from "@t3tools/client-runtime/state/browserApprovals";
import type { BrowserApprovalId, BrowserPendingApproval } from "@t3tools/contracts/browserApproval";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Atom from "effect/reactivity/Atom";

import { connectionAtomRuntime } from "../connection/runtime";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { useEnvironmentQuery } from "./query";

export const browserApprovalEnvironment =
  createBrowserApprovalEnvironmentAtoms(connectionAtomRuntime);

/** Answers in flight, so a card leaves before the server answers. */
const answeredAtom = Atom.make<ReadonlyArray<BrowserApprovalId>>([]).pipe(
  Atom.keepAlive,
  Atom.withLabel("browser-approvals:answered"),
);

export function setBrowserApprovalAnswered(approvalId: BrowserApprovalId, answered: boolean): void {
  appAtomRegistry.update(answeredAtom, (current) =>
    answered
      ? markBrowserApprovalAnswered(current, approvalId)
      : unmarkBrowserApprovalAnswered(current, approvalId),
  );
}

/** What the thread's browser agent is waiting on you for, or null. */
export function useBrowserPendingApproval(
  environmentId: EnvironmentId,
  threadId: ThreadId,
): BrowserPendingApproval | null {
  const { data } = useEnvironmentQuery(
    browserApprovalEnvironment.state({ environmentId, input: {} }),
  );
  return pendingBrowserApproval(data, threadId, useAtomValue(answeredAtom));
}
