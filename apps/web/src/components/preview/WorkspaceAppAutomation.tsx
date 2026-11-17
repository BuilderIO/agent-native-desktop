import { randomUUID } from "~/lib/utils";
import { RegistryContext } from "@effect/atom-react";
import {
  claimWorkspaceAppPaneTab,
  mintWorkspaceAppPaneTurnGrant,
  readWorkspaceAppPane,
} from "@agent-native/shell";
import { WorkspaceAppPaneInput, type EnvironmentId } from "@t3tools/contracts";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { useContext, useEffect } from "react";
import { previewEnvironment } from "~/state/preview";

const decodeInput = Schema.decodeUnknownSync(WorkspaceAppPaneInput);

export function WorkspaceAppAutomation({ environmentId }: { environmentId: EnvironmentId | null }) {
  const registry = useContext(RegistryContext);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers the desktop's visible guest with the server's existing preview broker
  useEffect(() => {
    if (!window.desktopBridge || environmentId === null) return;
    const clientId = `workspace-pane-${randomUUID()}`;
    const atom = previewEnvironment.workspaceAppRequests({ environmentId, input: { clientId } });
    let disposed = false;
    const handled = new Set<string>();
    const unsubscribe = registry.subscribe(
      atom,
      (result) => {
        if (!AsyncResult.isSuccess(result) || result.value.type !== "request") return;
        const { request, connectionId } = result.value;
        if (handled.has(request.requestId)) return;
        handled.add(request.requestId);
        void (async () => {
          let response;
          try {
            const input = decodeInput(request.input);
            const route = location.hash;
            response =
              input.operation === "readContext" ||
              input.operation === "claimTab" ||
              (input.toolDone && input.path === undefined) ||
              route.includes(request.threadId)
                ? input.operation === "mintTurnGrant"
                  ? await mintWorkspaceAppPaneTurnGrant(input)
                  : input.operation === "claimTab"
                    ? await claimWorkspaceAppPaneTab(input)
                    : await readWorkspaceAppPane(input)
                : {
                    app: input.app,
                    status: "error" as const,
                    code: "pane_not_available" as const,
                    message:
                      "This thread is not visible on the connected desktop. Open it there or use the app's tools.",
                  };
          } catch {
            response = {
              app: "app",
              status: "error" as const,
              code: "invalid_request" as const,
              message: "The pane request was invalid.",
            };
          }
          if (disposed) return;
          await runAtomCommand(registry, previewEnvironment.workspaceAppRespond, {
            environmentId,
            input: {
              clientId,
              connectionId,
              requestId: request.requestId,
              ok: true,
              result: response,
            },
          });
        })();
      },
      { immediate: true },
    );
    return () => {
      disposed = true;
      unsubscribe();
    };
  }, [registry, environmentId]);
  return null;
}
