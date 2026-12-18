import {
  runAtomCommand,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, RuntimeRequestId } from "@t3tools/contracts";

import { addAgentChatTab, captureAgentChatOrigin } from "~/chatSidebarTabs";
import { readThreadShell } from "~/state/entities";
import { newMessageId, newThreadId } from "~/lib/utils";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { readPrimaryEnvironmentId } from "../../state/environments";
import { projectEnvironment } from "../../state/projects";
import { primaryServerSettingsAtom } from "../../state/server";
import { threadEnvironment } from "../../state/threads";
import { launcherThreadDefaults } from "./launcherThreadDefaults";
import { modJobStore } from "./modJobs";
import { type ModJobGateway, resumeModJobChats } from "./modJobChat";

function settle<A, E>(result: AtomCommandResult<A, E>) {
  if (result._tag === "Failure") throw squashAtomCommandFailure(result);
}

const options = { reportFailure: false } as const;
const ref = (thread: { environmentId: string; threadId: string }) => ({
  environmentId: thread.environmentId as EnvironmentId,
  input: { threadId: thread.threadId as ReturnType<typeof newThreadId> },
});

/**
 * The real chat APIs, driven without touching the router: a job's thread is created without
 * navigating and opens as a chat tab beside the active app; the visible route never changes and nothing runs on a model
 * until the user asks.
 */
export const modJobGateway: ModJobGateway = {
  async createThread(title, origin = captureAgentChatOrigin(), install) {
    const environmentId = readPrimaryEnvironmentId();
    if (!environmentId) return null;
    // Keep job chats in the app's scratch workspace, never in the user's active repo.
    const opened = await runAtomCommand(
      appAtomRegistry,
      projectEnvironment.openScratch,
      { environmentId, input: {} },
      options,
    );
    if (
      opened._tag === "Failure" ||
      (install &&
        (install.signal.aborted ||
          environmentId !== install.environmentId ||
          readPrimaryEnvironmentId() !== environmentId))
    )
      return null;
    const project = opened.value;
    const threadId = newThreadId();
    settle(
      await runAtomCommand(
        appAtomRegistry,
        threadEnvironment.create,
        {
          environmentId,
          input: {
            threadId,
            projectId: project.id,
            title,
            ...launcherThreadDefaults(project),
            ...(install && { modelSelection: install.modelSelection }),
            interactionMode: "default",
            branch: null,
            worktreePath: null,
            createdAt: new Date().toISOString(),
          },
        },
        options,
      ),
    );
    addAgentChatTab({ environmentId, threadId }, origin);
    return { environmentId, threadId };
  },
  async sendTurn(thread, text, context, install) {
    const pending = ref(thread);
    settle(
      await runAtomCommand(
        appAtomRegistry,
        threadEnvironment.startTurn,
        {
          environmentId: pending.environmentId,
          input: {
            threadId: pending.input.threadId,
            ...(install && { modelSelection: install.modelSelection }),
            message: {
              messageId: install?.messageId ?? newMessageId(),
              role: "user",
              text,
              attachments: [],
              ...(context ? { context } : {}),
            },
            runtimeMode:
              readThreadShell({
                environmentId: pending.environmentId,
                threadId: pending.input.threadId,
              })?.runtimeMode ?? appAtomRegistry.get(primaryServerSettingsAtom).defaultRuntimeMode,
            interactionMode: install?.diagnostic ? "plan" : "default",
            createdAt: new Date().toISOString(),
          },
        },
        options,
      ),
    );
  },
  async answer(thread, requestId, answers) {
    const pending = ref(thread);
    settle(
      await runAtomCommand(
        appAtomRegistry,
        threadEnvironment.respondToUserInput,
        {
          environmentId: pending.environmentId,
          input: {
            threadId: pending.input.threadId,
            requestId: requestId as RuntimeRequestId,
            answers,
          },
        },
        options,
      ),
    );
  },
  async decide(thread, requestId, approve) {
    const pending = ref(thread);
    settle(
      await runAtomCommand(
        appAtomRegistry,
        threadEnvironment.respondToApproval,
        {
          environmentId: pending.environmentId,
          input: {
            threadId: pending.input.threadId,
            requestId: requestId as RuntimeRequestId,
            decision: approve ? "accept" : "decline",
          },
        },
        options,
      ),
    );
  },
};

/** Call once the server is reachable; jobs a reload left without a conversation get one. */
export const resumeModJobs = () => resumeModJobChats(modJobStore, modJobGateway);
