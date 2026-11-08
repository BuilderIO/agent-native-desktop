import * as Schema from "effect/Schema";
import { AppCustomizationAppId } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { readThreadShell } from "../state/entities";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { useEffectEvent, useEffect, useState } from "react";
import { useAtomValue } from "@effect/atom-react";
import { TriangleAlertIcon } from "lucide-react";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import type {
  AppCustomizationStatus,
  AppPresentationStatus,
  EnvironmentId,
} from "@t3tools/contracts";
import { setWorkspaceAppMode, type ShellAppEntry } from "@agent-native/shell";
import { Button } from "../components/ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../components/ui/tooltip";
import { customizeApp } from "../state/appCustomization";
import { useAtomCommand } from "../state/use-atom-command";
import { useNewThreadHandler } from "../hooks/useHandleNewThread";
import { waitForProject } from "../state/entities";
import { formatEnvironmentQueryError } from "../state/query";

const isCustomizationAppId = Schema.is(AppCustomizationAppId);

export function AppCustomizationControls({
  entry,
  environmentId,
}: {
  entry: ShellAppEntry;
  environmentId: EnvironmentId | null;
}) {
  const appId = isCustomizationAppId(entry.catalogId) ? entry.catalogId : null;
  const run = useAtomCommand(customizeApp, { reportFailure: true });
  const readStatus = useEffectEvent(() => {
    if (!environmentId || !appId) throw new Error("Local environment unavailable");
    return run({ environmentId, input: { appId, operation: "status" } });
  });
  const allowed = useAtomValue(customizeApp.permissionAtom(environmentId));
  const newThread = useNewThreadHandler();
  const navigate = useNavigate();
  const [state, setState] = useState<AppCustomizationStatus | null>(null);
  const [presentation, setPresentation] = useState<AppPresentationStatus | null>(null);
  const [activity, setActivity] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const supported = appId !== null;
  const bridge = typeof window === "undefined" ? undefined : window.desktopBridge;
  const change = async (operation: "status" | "original" | "mine") => {
    if (!bridge || !environmentId)
      throw new Error("My version requires the desktop's local environment");
    const result = await bridge.appPresentation({
      environmentId,
      profileId: entry.profileId,
      operation,
    });
    setPresentation(result);
    return result;
  };
  const execute = async (
    operation: "status" | "prepare" | "apply" | "sync",
    sourceRoot?: string,
  ) => {
    if (!environmentId || !appId) throw new Error("Local environment is unavailable");
    const result = await run({
      environmentId,
      input: { appId, operation, ...(sourceRoot ? { sourceRoot } : {}) },
    });
    if (result._tag !== "Success") throw new Error(formatEnvironmentQueryError(result.cause));
    setState(result.value);
    return result.value;
  };
  const perform = async (name: string, task: () => Promise<unknown>) => {
    setActivity(name);
    setError(null);
    try {
      await task();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "App operation failed");
    }
    setActivity(null);
  };
  const customize = () =>
    perform("Opening source…", async () => {
      if (!appId) throw new Error("App source is unavailable");
      await change("status");
      let current = state ?? (await execute("status"));
      if (!current.workspaceRoot) {
        current = await execute("prepare");
      }
      if (!environmentId || !current.projectId)
        throw new Error("Customization project is unavailable");
      const ref = scopeProjectRef(environmentId, current.projectId);
      await waitForProject(ref);
      setWorkspaceAppMode("panel");
      if (current.threadId && readThreadShell(scopeThreadRef(environmentId, current.threadId))) {
        await navigate({
          to: "/$environmentId/$threadId",
          params: { environmentId, threadId: current.threadId },
        });
        return;
      }
      const draft = await newThread(ref, {
        envMode: "worktree",
        prompt: `Customize ${entry.displayName} in this isolated worktree. You may edit any client file, including packages/core and packages/toolkit. Preserve AGENTS.md, hosted actions, authentication, routes, and localization. Do not start a dev server; use Apply in the app header to build and view your changes.`,
      });
      if (!draft) throw new Error("Could not open the customization thread");
      const result = await run({
        environmentId,
        input: { appId, operation: "select-thread", threadId: draft.threadId },
      });
      if (result._tag !== "Success") throw new Error("Could not retain the customization thread");
      setState(result.value);
    });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Read the persisted desktop presentation when the selected app session changes.
  useEffect(() => {
    if (!supported || !environmentId || !bridge) return;
    let active = true;
    const refresh = () => {
      void bridge
        .appPresentation({ environmentId, profileId: entry.profileId, operation: "status" })
        .then(
          (value) => {
            if (active) setPresentation(value);
          },
          (cause) => {
            if (active)
              setError(cause instanceof Error ? cause.message : "Presentation unavailable");
          },
        );
    };
    const unsubscribe = bridge.onAppPresentationChanged(refresh);
    void bridge
      .appPresentation({ environmentId, profileId: entry.profileId, operation: "status" })
      .then(
        async (value) => {
          if (!active) return;
          setPresentation(value);
          const result = await readStatus();
          if (active && result._tag === "Success") setState(result.value);
        },
        (cause) => {
          if (active)
            setError(cause instanceof Error ? cause.message : "Local customization is unavailable");
        },
      );
    return () => {
      active = false;
      unsubscribe();
    };
  }, [supported, environmentId, entry.profileId, bridge]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The command palette forwards the same customization command to this app surface.
  useEffect(() => {
    if (!supported) return;
    const handler = () => {
      if (allowed && !activity) void customize();
    };
    window.addEventListener("agent-native-customize-app", handler);
    return () => window.removeEventListener("agent-native-customize-app", handler);
  });
  if (!supported) return null;
  if (!bridge)
    return (
      <span className="text-xs text-muted-foreground">
        Customization needs the local desktop app
      </span>
    );
  const failure = error ?? presentation?.error ?? state?.error;
  return (
    <>
      {failure && (
        <span role="status">
          <Tooltip>
            <TooltipTrigger render={<Button size="icon-xs" variant="ghost" aria-label={failure} />}>
              <TriangleAlertIcon className="size-4 text-destructive" />
            </TooltipTrigger>
            <TooltipPopup>{failure}</TooltipPopup>
          </Tooltip>
        </span>
      )}
      {activity && (
        <span role="status" className="text-xs text-muted-foreground">
          {activity}
        </span>
      )}
      <Button
        size="xs"
        variant="ghost"
        disabled={!allowed || !!activity}
        onClick={() => void customize()}
      >
        Customize
      </Button>
      {state?.workspaceRoot && (
        <>
          <Button
            size="xs"
            variant="ghost"
            disabled={!allowed || !!activity}
            onClick={() =>
              void perform("Building…", async () => {
                await execute("apply");
                await change("mine");
              })
            }
          >
            Apply
          </Button>
          <Button
            size="xs"
            variant="ghost"
            disabled={!allowed || !!activity}
            onClick={() =>
              void perform("Syncing…", async () => {
                await execute("sync");
                if (presentation?.mode === "mine") await change("mine");
              })
            }
          >
            Sync
          </Button>
        </>
      )}
      <Button
        size="xs"
        variant="outline"
        disabled={!!activity || (presentation?.mode !== "mine" && !state?.artifactPath)}
        onClick={() =>
          void perform("Switching…", () =>
            change(presentation?.mode === "mine" ? "original" : "mine"),
          )
        }
      >
        {presentation?.mode === "mine" ? "My version" : "Original"}
      </Button>
    </>
  );
}
