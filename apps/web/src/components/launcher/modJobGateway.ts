import {
  runAtomCommand,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import type {
  EnvironmentId,
  ModelSelection,
  OrchestrationMessageContext,
  RuntimeRequestId,
} from "@t3tools/contracts";

import { readThreadShell } from "~/state/entities";
import { newMessageId, newThreadId } from "~/lib/utils";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { readPrimaryEnvironmentId } from "../../state/environments";
import { projectEnvironment } from "../../state/projects";
import { primaryServerSettingsAtom } from "../../state/server";
import { threadEnvironment } from "../../state/threads";
import { modJobStore } from "./modJobs";
import { type ModJobGateway, resumeModJobChats } from "./modJobChat";

function settle<A, E>(result: AtomCommandResult<A, E>) {
  if (result._tag === "Failure") throw squashAtomCommandFailure(result);
}

/**
 * The scratch project (the app's own no-repo workspace) and the configured model, if both exist.
 * Never an arbitrary repo: the job conversation must not appear under someone's code project.
 */
async function target(): Promise<{
  environmentId: EnvironmentId;
  projectId: string;
  model: ModelSelection;
} | null> {
  const environmentId = readPrimaryEnvironmentId();
  if (!environmentId) return null;
  const opened = await runAtomCommand(
    appAtomRegistry,
    projectEnvironment.openScratch,
    { environmentId, input: {} },
    { reportFailure: false },
  );
  if (opened._tag === "Failure") return null;
  const project = opened.value;
  const model =
    project.defaultModelSelection ??
    appAtomRegistry.get(primaryServerSettingsAtom).defaultModelSelection ??
    null;
  return model ? { environmentId, projectId: project.id, model } : null;
}

const options = { reportFailure: false } as const;
const ref = (thread: { environmentId: string; threadId: string }) => ({
  environmentId: thread.environmentId as EnvironmentId,
  input: { threadId: thread.threadId as ReturnType<typeof newThreadId> },
});

/**
 * The real chat APIs, driven without touching the router: a job's thread is created silently
 * and sits in the chat list; the visible route never changes and nothing runs on a model
 * until the user asks.
 */
export const modJobGateway: ModJobGateway = {
  async createThread(title) {
    const found = await target();
    if (!found) return null;
    const threadId = newThreadId();
    settle(
      await runAtomCommand(
        appAtomRegistry,
        threadEnvironment.create,
        {
          environmentId: found.environmentId,
          input: {
            threadId,
            projectId: found.projectId as never,
            title,
            modelSelection: found.model,
            runtimeMode: appAtomRegistry.get(primaryServerSettingsAtom).defaultRuntimeMode,
            interactionMode: "default",
            branch: null,
            worktreePath: null,
            createdAt: new Date().toISOString(),
          },
        },
        options,
      ),
    );
    return { environmentId: found.environmentId, threadId };
  },
  async sendTurn(thread, text, context?: OrchestrationMessageContext) {
    const pending = ref(thread);
    settle(
      await runAtomCommand(
        appAtomRegistry,
        threadEnvironment.startTurn,
        {
          environmentId: pending.environmentId,
          input: {
            threadId: pending.input.threadId,
            message: {
              messageId: newMessageId(),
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
            interactionMode: "default",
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
