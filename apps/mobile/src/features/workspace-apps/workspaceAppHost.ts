import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  WorkspaceAppPaneInput,
  type WorkspaceAppPaneResult,
} from "@t3tools/contracts/agentNativeApps";
import { type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Schema from "effect/Schema";
import * as AsyncResult from "effect/reactivity/AsyncResult";

import { uuidv4 } from "../../lib/uuid";
import { appAtomRegistry } from "../../state/atom-registry";
import { previewEnvironment } from "../../state/preview";
import { companionKey } from "./companionStore";
import { findCatalogApp } from "./mobileApps";
import type { PaneHost } from "./paneRequest";
import { runPaneRequest } from "./paneRequest";
import { msg } from "gt-react-native";
import { m } from "../../i18n/messages";

const decodeInput = Schema.decodeUnknownSync(WorkspaceAppPaneInput);

const threadHosts = new Map<string, PaneHost>();

/** A thread screen that is on screen takes the pane requests for its thread. */
export function registerThreadPaneHost(key: string, host: PaneHost): () => void {
  threadHosts.set(key, host);
  return () => {
    if (threadHosts.get(key) === host) threadHosts.delete(key);
  };
}

const unavailable = (app: string, message: string): WorkspaceAppPaneResult => ({
  app,
  status: "error",
  code: "pane_not_available",
  message,
});

/** Answers one request from the server's broker; never throws. */
export async function answerPaneRequest(
  environmentId: string,
  threadId: string,
  rawInput: unknown,
): Promise<WorkspaceAppPaneResult> {
  let input: WorkspaceAppPaneInput;
  try {
    input = decodeInput(rawInput);
  } catch {
    return {
      app: "app",
      status: "error",
      code: "invalid_request",
      message: m(msg("The pane request was invalid.")),
    };
  }
  const known = findCatalogApp(input.baseUrl);
  const host = threadHosts.get(companionKey(environmentId, threadId));
  if (!known)
    return unavailable(input.app, "This phone cannot show that app. Use the app's tools.");
  if (!host)
    return unavailable(
      input.app,
      "This thread is not visible on the connected phone. Open it there or use the app's tools.",
    );
  return runPaneRequest(input, known.name, host);
}

const connections = new Map<EnvironmentId, { count: number; dispose: () => void }>();

function connect(environmentId: EnvironmentId): () => void {
  const clientId = `workspace-pane-${uuidv4()}`;
  const atom = previewEnvironment.workspaceAppRequests({ environmentId, input: { clientId } });
  const handled = new Set<string>();
  let disposed = false;
  const unsubscribe = appAtomRegistry.subscribe(
    atom,
    (result) => {
      if (!AsyncResult.isSuccess(result) || result.value.type !== "request") return;
      const { request, connectionId } = result.value;
      if (handled.has(request.requestId)) return;
      handled.add(request.requestId);
      void answerPaneRequest(environmentId, request.threadId, request.input).then(
        async (response) => {
          if (disposed) return;
          await runAtomCommand(appAtomRegistry, previewEnvironment.workspaceAppRespond, {
            environmentId,
            input: {
              clientId,
              connectionId,
              requestId: request.requestId,
              ok: true,
              result: response,
            },
          });
        },
      );
    },
    { immediate: true },
  );
  return () => {
    disposed = true;
    unsubscribe();
  };
}

/**
 * Registers this phone as a workspace-app host for one environment while a thread is showing and
 * the app is in the foreground. The broker hands requests to the most recently registered host, so
 * a phone that is not being looked at must not be one.
 */
export function acquireWorkspaceAppHost(environmentId: EnvironmentId): () => void {
  const existing = connections.get(environmentId);
  if (existing) existing.count += 1;
  else connections.set(environmentId, { count: 1, dispose: connect(environmentId) });
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const entry = connections.get(environmentId);
    if (!entry) return;
    entry.count -= 1;
    if (entry.count > 0) return;
    entry.dispose();
    connections.delete(environmentId);
  };
}
