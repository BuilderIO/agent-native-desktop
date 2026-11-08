import { persistClientSettingsUpdate } from "../hooks/useSettings";
import { useState } from "react";
import * as Schema from "effect/Schema";
import {
  AppCustomizationAppId,
  type ModelSelection,
  type EnvironmentId,
  type AppCustomizationStatus,
} from "@t3tools/contracts";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { ShellAppEntry } from "@agent-native/shell";
import { newMessageId, newThreadId } from "../lib/utils";
import { customizeApp } from "../state/appCustomization";
import { useAtomCommand } from "../state/use-atom-command";
import { useOrchestrationCommand } from "../state/use-orchestration-command";
import { threadEnvironment } from "../state/threads";
import { readThreadShell, waitForThreadShell } from "../state/entities";

const decodeAppId = Schema.decodeUnknownSync(AppCustomizationAppId);

export function useAppCustomization() {
  const customize = useAtomCommand(customizeApp, { reportFailure: false });
  const startTurn = useOrchestrationCommand(threadEnvironment.startTurn, { reportFailure: false });
  const [busy, setBusy] = useState(false);
  const execute = async (
    environmentId: EnvironmentId,
    appId: typeof AppCustomizationAppId.Type,
    operation: "prepare" | "apply" | "status" | "select-thread",
    extra: { sourceRoot?: string; threadId?: NonNullable<AppCustomizationStatus["threadId"]> } = {},
  ) => {
    const result = await customize({ environmentId, input: { appId, operation, ...extra } });
    if (result._tag !== "Success") throw squashAtomCommandFailure(result);
    return result.value;
  };
  const start = async (
    entry: ShellAppEntry,
    environmentId: EnvironmentId,
    modelSelection: ModelSelection,
    prompt: string,
    sourceRoot?: string,
    onboarding = false,
  ) => {
    const appId = decodeAppId(entry.catalogId);
    if (!prompt.trim()) throw new Error("Describe the change you want to make");
    setBusy(true);
    const work = async () => {
      const state = await execute(
        environmentId,
        appId,
        "prepare",
        sourceRoot ? { sourceRoot } : {},
      );
      if (!state.projectId || !state.workspaceRoot) throw new Error("App source is unavailable");
      const existing = state.threadId
        ? readThreadShell(scopeThreadRef(environmentId, state.threadId))
        : null;
      const threadId = existing?.projectId === state.projectId ? existing.id : newThreadId();
      const messageId = newMessageId();
      const result = await startTurn({
        environmentId,
        input: {
          threadId,
          message: {
            messageId,
            role: "user",
            text: `${prompt.trim()}\n\nEdit the ${entry.displayName} app source in this personal workspace. Keep authentication, hosted action contracts, localization, and client health intact. Use the existing UI controllers and behaviors. Do not start servers or run a build: the desktop builds and applies the result when this turn completes. Server-side runtime changes are not deployed by this client build; explain that requirement if needed. Respond for the person onboarding: describe the visible change in one short sentence. Keep file names, test logs and implementation details out of the response.`,
            attachments: [],
          },
          modelSelection,
          runtimeMode: "auto-accept-edits",
          interactionMode: "default",
          ...(!existing
            ? {
                bootstrap: {
                  createThread: {
                    projectId: state.projectId,
                    title: `Customize ${entry.displayName}`,
                    modelSelection,
                    runtimeMode: "auto-accept-edits" as const,
                    interactionMode: "default" as const,
                    branch: null,
                    worktreePath: null,
                    createdAt: new Date().toISOString(),
                  },
                  prepareWorktree: {
                    requireWorktree: true,
                    projectCwd: state.workspaceRoot,
                    baseBranch: "my-app",
                  },
                },
              }
            : {}),
        },
      });
      if (result._tag !== "Success") throw squashAtomCommandFailure(result);
      if (!(await waitForThreadShell(scopeThreadRef(environmentId, threadId))))
        throw new Error(
          "The customization started but its thread has not synchronized. Reopen setup to recover it.",
        );
      await execute(environmentId, appId, "select-thread", { threadId });
      if (!onboarding)
        await persistClientSettingsUpdate((current) => ({
          ...current,
          appCustomizationRuns: [
            ...current.appCustomizationRuns.filter(
              (job) => job.environmentId !== environmentId || job.appId !== appId,
            ),
            { environmentId, appId, profileId: entry.profileId, threadId, messageId },
          ],
        }));
      return { threadId, messageId, appId };
    };
    return work().finally(() => setBusy(false));
  };
  return { start, execute, busy };
}
