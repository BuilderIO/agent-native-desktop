import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { threadRuntimeIsActive } from "@t3tools/client-runtime/state/shell";
import {
  CommandId,
  MessageId,
  PhoneDispatch,
  ThreadId,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import type { AnyRouter } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import { readAppLaunch } from "~/appChatStore";
import { isLiveAppChat } from "~/lib/appChat.logic";
import { exploringWithoutAI } from "~/lib/appLauncher";
import { appViewContextForSend } from "~/lib/appViewContext";
import { availableModelSelection } from "~/lib/chatThreadActions";
import { readStickyPreferences } from "~/modelPreference";
import { providerInstanceEntriesFor } from "~/providerInstances";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { readThreadShell, readThreadShells, waitForThreadShell } from "~/state/entities";
import { readPrimaryEnvironmentId } from "~/state/environments";
import { localEnvironmentIdAtom } from "~/state/primaryEnvironment";
import { environmentServerConfigsAtom } from "~/state/server";
import { environmentThreadDetails } from "~/state/threads";
import { waitForAtomValue } from "~/state/waitForAtomValue";
import { runModInstall } from "./modInstall";
import { source } from "./sourceClient";
import { modJobGateway, openAppProject } from "./modJobGateway";
import { launcherThreadDefaults } from "./launcherThreadDefaults";
import { editorSourceBusy } from "./prepareAttachedSource";
import { preferredAppChoice } from "./sourceAgent";
import { sourceEditor } from "./editorFeatureRequest";
import { registerBackgroundSourceThread } from "./sourceTurn";
import { interruptOwnedRun, observeSourceTurn, phoneProgress } from "./sourceSettlement";

const isRequest = Schema.is(Schema.Struct({ input: PhoneDispatch, deadline: Schema.Number }));
const fail = (errorDetail: string, errorReason = "failed") => ({ errorReason, errorDetail });
const busy = () => fail("Another change is in progress.", "busy");
const mode = () => fail("Switch this chat to Auto on your Mac.");
const account = () => fail("Connect the selected AI account and model on your Mac.");
export async function startPhoneEdit(_router: AnyRouter, request: unknown) {
  if (!isRequest(request)) return fail("Invalid change.");
  const { input, deadline } = request;
  const { id, messageId, threadId } = input;
  const wait = () => Math.max(1, Math.min(10000, deadline - Date.now()));
  const registry = appAtomRegistry;
  if (!registry.get(localEnvironmentIdAtom))
    await waitForAtomValue({
      registry,
      atom: localEnvironmentIdAtom,
      predicate: (v) => !!v,
      timeoutMs: wait(),
    });
  const environmentId = registry.get(localEnvironmentIdAtom);
  if (!environmentId || readPrimaryEnvironmentId() !== environmentId)
    return fail("Open the app on your Mac.");
  if (input.action === "stop" || input.action === "recover") {
    if (!threadId) return fail("Couldn’t find this chat.");
    const ref = { environmentId, threadId: ThreadId.make(threadId) };
    if (input.action === "stop") {
      const run = registry
        .get(environmentThreadDetails.quietThreadAtom(ref))
        ?.projection.runs.find((r) => r.userMessageId === messageId);
      if (run && ["queued", "running", "preparing", "starting", "waiting"].includes(run.status))
        await interruptOwnedRun(ref, run);
    } else {
      if (!input.mod)
        registerBackgroundSourceThread(scopedThreadKey(ref), { messageId, appId: id });
      observeSourceTurn(ref, messageId, true, true);
    }
    return { threadId };
  }
  const editor = sourceEditor(id);
  if (!editor) return fail("Edit this app on your Mac.");
  if (!registry.get(environmentServerConfigsAtom).has(environmentId))
    await waitForAtomValue({
      registry,
      atom: environmentServerConfigsAtom,
      predicate: (v) => v.has(environmentId),
      timeoutMs: wait(),
    });
  const config = registry.get(environmentServerConfigsAtom).get(environmentId);
  if (!config || exploringWithoutAI()) return account();
  const chats = readThreadShells()
    .filter((s) => {
      if (s.environmentId !== environmentId || !isLiveAppChat(s)) return false;
      const launch = readAppLaunch(scopedThreadKey({ environmentId, threadId: s.id }));
      return launch && "editor" in launch && launch.editor === id;
    })
    .sort(
      (a, b) =>
        Date.parse(b.lastVisitedAt ?? b.updatedAt) - Date.parse(a.lastVisitedAt ?? a.updatedAt),
    );
  const shell = chats.find((s) => s.id === threadId) ?? chats[0];
  if (
    shell &&
    (shell.worktreePath ||
      shell.linkOrigin ||
      shell.delegatedFrom ||
      shell.interactionMode !== "default" ||
      shell.runtimeMode !== "auto")
  )
    return mode();
  const opened = shell ? undefined : await openAppProject(environmentId, id);
  const project = opened?._tag === "Success" ? opened.value : undefined;
  if (!shell && (!project || launcherThreadDefaults(project).runtimeMode !== "auto")) return mode();
  const projectId = shell?.projectId ?? project!.id;
  const prefs = readStickyPreferences();
  const pinned =
    shell?.modelSelection ??
    config.settings.projectSettingsOverrides?.[projectId]?.defaultModelSelection ??
    (prefs.stickyActive
      ? prefs.stickyByInstance?.[prefs.stickyActive]
      : config.settings.defaultModelSelection);
  const choice = preferredAppChoice(config, {
    projectId,
    instanceId: pinned?.instanceId,
    purpose: input.mod ? "mod" : "app",
  });
  if (!choice) return account();
  const entry = providerInstanceEntriesFor(config.providers, config.settings, projectId).find(
    (e) => e.instanceId === choice.selection.instanceId,
  );
  const modelSelection = pinned
    ? entry && availableModelSelection(pinned, entry)
    : choice.selection;
  if (!modelSelection) return account();
  if (input.action === "check" && !shell) return { ready: true };
  const chat = shell
    ? { threadId: shell.id }
    : await modJobGateway.createThread(editor.name, null, {
        editor: id,
        background: true,
        modelSelection,
        environmentId,
        ...(project && { project }),
      });
  if (!chat) return fail("Couldn’t open this chat.");
  const ref: ScopedThreadRef = { environmentId, threadId: ThreadId.make(chat.threadId) };
  if (!(await waitForThreadShell(ref))) return fail("Couldn’t load this chat.");
  const current = readThreadShell(ref);
  if (!current || current.interactionMode !== "default" || current.runtimeMode !== "auto")
    return mode();
  if (
    threadRuntimeIsActive(current.runtime) ||
    current.source.activeRunId ||
    current.hasPendingUserInput ||
    current.hasPendingApprovals ||
    editorSourceBusy(id, ref)
  )
    return busy();
  if (input.action === "check") return { ready: true };
  const key = scopedThreadKey(ref);
  if (
    !(await phoneProgress(messageId, { threadId: ref.threadId, state: "working" })) ||
    Date.now() >= deadline ||
    registry.get(localEnvironmentIdAtom) !== environmentId ||
    readPrimaryEnvironmentId() !== environmentId
  )
    return fail("Couldn’t start this change.");
  const mod = input.mod;
  if (mod) {
    const close = observeSourceTurn(ref, messageId, true);
    void runModInstall(
      id,
      mod.id,
      mod.name,
      _router,
      async (signal) => {
        signal.throwIfAborted();
        const reply = await source({
          action: mod.installed ? "reviewedRemove" : "reviewedInstall",
          ids: [mod.id],
          id,
          background: true,
          ownerMessageId: messageId,
        });
        return reply.applied ? "reload" : false;
      },
      {
        phone: {
          ref,
          model: modelSelection,
          messageId: MessageId.make(messageId),
          undo: mod.installed,
        },
        sourceMod: true,
      },
    )
      .then(
        (ok) => {
          if (!ok) {
            close();
            return phoneProgress(messageId, {
              threadId: ref.threadId,
              state: "failed",
              reason: "Couldn’t change this mod.",
            });
          }
          return true;
        },
        () => {
          close();
          return phoneProgress(messageId, {
            threadId: ref.threadId,
            state: "busy",
            reason: "Another change is in progress.",
          });
        },
      )
      .catch(() => {});
    return { threadId: ref.threadId };
  }
  const view = appViewContextForSend(input.prompt, null, key, new Set(), {
    editor: { id: editor.id, name: editor.name, source: false, canPrepareSource: true },
    ...(input.viewport && { phoneViewport: input.viewport }),
  });
  if (!view) return fail("Couldn’t attach the app.");
  registerBackgroundSourceThread(key, { messageId, appId: id });
  const close = observeSourceTurn(ref, messageId, true);
  try {
    await modJobGateway.sendTurn(
      ref,
      input.prompt + "\n\n" + view.reference,
      { version: 1, records: [view.record], appChat: true },
      {
        messageId: MessageId.make(messageId),
        commandId: CommandId.make(messageId),
        requireIdle: true,
        modelSelection,
      },
    );
    return { threadId: ref.threadId };
  } catch (e) {
    close();
    return String(e).includes("busy") ? busy() : fail("Couldn’t start this change.");
  }
}
