import { observeCatalog } from "@agent-native/shell/workspaceCatalog";
import type { DesktopWorkspaceMetadata } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { CheckIcon, CopyIcon } from "lucide-react";
import { useState, useSyncExternalStore } from "react";

import { namedClipboardTarget, useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { Button } from "../ui/button";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { buildAgentNativeMcpSetupPrompt, resolveAgentNativeMcpUrl } from "./connectAgent.logic";
import { SettingsRow, SettingsSection } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

type WorkspaceCatalogSnapshot = readonly Pick<DesktopWorkspaceMetadata, "connection">[];

const EMPTY_WORKSPACES: WorkspaceCatalogSnapshot = [];
const noSubscribe = () => () => undefined;

function createWorkspaceCatalogStore(bridge: NonNullable<Window["desktopBridge"]>["workspaces"]) {
  let state: WorkspaceCatalogSnapshot = EMPTY_WORKSPACES;
  let stop: (() => void) | undefined;
  const listeners = new Set<() => void>();
  const publish = (next: WorkspaceCatalogSnapshot) => {
    state = next;
    for (const listener of listeners) listener();
  };
  return {
    getSnapshot: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      if (listeners.size === 1) {
        stop = observeCatalog(bridge, (catalog) => {
          publish(
            catalog.status === "ok" ? catalog.rows.map((row) => row.metadata) : EMPTY_WORKSPACES,
          );
        });
      }
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) {
          stop?.();
          stop = undefined;
          state = EMPTY_WORKSPACES;
        }
      };
    },
  };
}

function useConnectedWorkspaces(): WorkspaceCatalogSnapshot {
  const workspacesBridge =
    typeof window === "undefined" ? undefined : window.desktopBridge?.workspaces;
  const [store] = useState(() =>
    workspacesBridge ? createWorkspaceCatalogStore(workspacesBridge) : null,
  );
  return useSyncExternalStore(
    store?.subscribe ?? noSubscribe,
    store?.getSnapshot ?? (() => EMPTY_WORKSPACES),
    () => EMPTY_WORKSPACES,
  );
}

export function ConnectAgentSettingsSection() {
  const gt = useGT();
  const setting = useSearchableSetting();
  const workspaces = useConnectedWorkspaces();
  const mcpUrl = resolveAgentNativeMcpUrl(workspaces);
  const setupPrompt = buildAgentNativeMcpSetupPrompt(mcpUrl);

  const { copyToClipboard: copyPrompt, isCopied: isPromptCopied } = useCopyToClipboard({
    timeout: 1500,
    target: namedClipboardTarget("setup prompt"),
    onCopy: () => {
      toastManager.add({
        type: "success",
        title: gt("Prompt copied"),
        description: gt("Paste it into Claude or ChatGPT to connect Agent-Native."),
      });
    },
    onError: (error) => {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt("Could not copy setup prompt"),
          description: error.message,
        }),
      );
    },
  });

  const { copyToClipboard: copyMcpUrl, isCopied: isUrlCopied } = useCopyToClipboard({
    timeout: 1500,
    target: namedClipboardTarget("MCP URL"),
    onCopy: () => {
      toastManager.add({
        type: "success",
        title: gt("MCP URL copied"),
        description: mcpUrl,
      });
    },
    onError: (error) => {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt("Could not copy MCP URL"),
          description: error.message,
        }),
      );
    },
  });

  return (
    <SettingsSection id="connect-to-your-agent-section" title={gt("Connect to your agent")}>
      <SettingsRow
        id={setting("connect-to-your-agent").id}
        title={gt("Claude & ChatGPT (MCP)")}
        description={gt(
          "Copy the setup prompt into Claude or ChatGPT to connect your Agent-Native workspace and open apps inline.",
        )}
        control={
          <div className="flex flex-wrap items-center justify-end gap-2">
            <Button size="sm" variant="default" onClick={() => copyPrompt(setupPrompt, undefined)}>
              {isPromptCopied ? (
                <CheckIcon className="size-3.5" />
              ) : (
                <CopyIcon className="size-3.5" />
              )}
              {isPromptCopied ? gt("Prompt copied") : gt("Copy setup prompt for Claude / ChatGPT")}
            </Button>
            <Button size="sm" variant="outline" onClick={() => copyMcpUrl(mcpUrl, undefined)}>
              {isUrlCopied ? <CheckIcon className="size-3.5" /> : <CopyIcon className="size-3.5" />}
              {isUrlCopied ? gt("URL copied") : gt("Copy MCP URL")}
            </Button>
          </div>
        }
      >
        <div className="mt-2.5 mb-2 flex min-w-0 items-center gap-2 rounded-lg border border-border bg-muted/50 px-3 py-2">
          <span className="shrink-0 text-xs text-muted-foreground">{gt("MCP URL")}</span>
          <span className="min-w-0 flex-1 truncate font-mono text-xs text-foreground">
            {mcpUrl}
          </span>
        </div>
      </SettingsRow>
    </SettingsSection>
  );
}
