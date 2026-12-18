import { parseScopedThreadKey } from "@t3tools/client-runtime/environment";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { ModelSelection, ProviderInstanceId, ScopedThreadRef } from "@t3tools/contracts";
import { formatComposerContextReference } from "@t3tools/shared/composerContextReferences";
import { msg } from "gt-react";
import { m } from "~/i18n/messages";
import { useComposerDraftStore } from "~/composerDraftStore";
import { threadSelection } from "~/launcherThreadTabs";
import { exploringWithoutAI, setExploringWithoutAI } from "~/lib/appLauncher";
import { modContext } from "~/lib/appViewContext";
import { readConnectAi, requestConnectAi, subscribeConnectAi } from "~/lib/connectAi";
import { newMessageId } from "~/lib/utils";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { readThreadShell } from "~/state/entities";
import { environmentShell } from "~/state/shell";
import { readEnvironment, readPrimaryEnvironmentId } from "~/state/environments";
import { localEnvironmentIdAtom } from "~/state/primaryEnvironment";
import { environmentServerConfigsAtom } from "~/state/server";
import { environmentThreadDetails, threadEnvironment } from "~/state/threads";
import { waitForAtomValue } from "~/state/waitForAtomValue";
import { activeEditor, revealEditorChat, visibleChatEditor } from "./library";
import { choices, startBoundSourceTurn } from "./sourceAgent";
import { source } from "./sourceClient";
import { rememberSourceDraft } from "./sourceTurn";

function conversation(ref: ScopedThreadRef) {
  return readThreadShell(ref) ?? useComposerDraftStore.getState().getDraftSessionByRef(ref);
}

function selection(
  ref: ScopedThreadRef,
  preferred?: ModelSelection,
  provider = preferred?.instanceId,
) {
  const shell = conversation(ref);
  const config = appAtomRegistry.get(environmentServerConfigsAtom).get(ref.environmentId);
  if (!shell || !config) return;
  const available = choices(config, "app", shell.projectId);
  const choice = available.find((item) => item.selection.instanceId === provider);
  if (!choice) return;
  return preferred &&
    config.providers.some(
      (entry) =>
        entry.instanceId === provider &&
        entry.models.some((model) => model.slug === preferred.model),
    )
    ? preferred
    : choice.selection;
}

async function connect(ref: ScopedThreadRef, current: () => boolean) {
  const shell = readThreadShell(ref);
  const draft = shell ? null : useComposerDraftStore.getState().getComposerDraft(ref);
  const preferred =
    shell?.modelSelection ??
    (draft?.activeProvider ? draft.modelSelectionByProvider[draft.activeProvider] : undefined);
  const model =
    !exploringWithoutAI() &&
    selection(ref, preferred, preferred?.instanceId ?? draft?.activeProvider ?? undefined);
  if (model) return model;
  while (readConnectAi()) {
    await new Promise<void>((resolve) => {
      const off = subscribeConnectAi(() => {
        off();
        resolve();
      });
    });
    if (!current()) return;
  }
  const answer = Promise.withResolvers<{
    model?: ModelSelection;
    provider?: ProviderInstanceId;
  } | null>();
  requestConnectAi({
    environmentId: ref.environmentId,
    context: m(msg("Connect AI to publish your mod")),
    onConnected: (_, selected, provider) =>
      answer.resolve(selected ? { model: selected } : provider ? { provider } : null),
  });
  const request = readConnectAi();
  const off = subscribeConnectAi(() => {
    if (readConnectAi() !== request) queueMicrotask(() => answer.resolve(null));
  });
  const connected = await answer.promise;
  off();
  if (!connected || !current()) return;
  const ready = () => selection(ref, connected.model, connected.provider);
  await waitForAtomValue({
    registry: appAtomRegistry,
    atom: environmentServerConfigsAtom,
    predicate: () => !!ready(),
    timeoutMs: 30_000,
  });
  if (!current()) return;
  if (!ready()) throw new Error(m(msg("The connected model changed. Try again.")));
  setExploringWithoutAI(false);
  return ready();
}

const starting = new Set<string>();

export async function publicationTurn(
  id: string,
  workspace: string | undefined,
  trigger: HTMLElement,
  title: string,
  instructions: (messageId: string) => string,
  register?: (key: string, messageId: string, current: () => boolean) => () => void,
  selectedChange?: string,
) {
  const key = threadSelection.current;
  const ref = key && parseScopedThreadKey(key);
  if (!key || !ref || ref.environmentId !== readPrimaryEnvironmentId() || !conversation(ref))
    throw new Error(m(msg("Open the app’s chat to publish this mod.")));
  const current = () =>
    (!register || trigger.isConnected) &&
    threadSelection.current === key &&
    activeEditor() === id &&
    appAtomRegistry.get(localEnvironmentIdAtom) === ref.environmentId &&
    readPrimaryEnvironmentId() === ref.environmentId;
  const action = key + (register ? ":submit" : ":prepare");
  if (!trigger.isConnected || !current() || starting.has(action)) return;
  starting.add(action);
  let release: (() => void) | undefined;
  try {
    const modelSelection = await connect(ref, current);
    if (!modelSelection || !current()) return;
    const currentConfig = () =>
      appAtomRegistry.get(environmentServerConfigsAtom).get(ref.environmentId);
    const config = currentConfig();
    const identity = () => {
      const chat = conversation(ref);
      const provider = choices(currentConfig(), "app", chat?.projectId).find(
        (choice) => choice.selection.instanceId === modelSelection.instanceId,
      );
      if (!provider) return;
      const { endpoint, email, label, profileId, workspaceId } = provider.auth;
      return JSON.stringify([endpoint, email, label, profileId, workspaceId]);
    };
    const account = identity();
    if (!account) return;
    if (visibleChatEditor() !== id) revealEditorChat();
    const inChat = () => current() && visibleChatEditor() === id && identity() === account;
    if (!inChat()) return;
    const messageId = newMessageId();
    if (!register) {
      const checkout =
        workspace ??
        (await source({ action: id === "t3" ? "prepare" : "editorPrepare", id })).workspace;
      if (!inChat()) return;
      if (!checkout) throw new Error(m(msg("Could not load the listing.")));
      await rememberSourceDraft(
        checkout,
        messageId,
        id,
        undefined,
        ref.threadId,
        true,
        selectedChange,
      );
    }
    const shell = conversation(ref);
    if (!inChat() || !shell) return;
    if (shell.interactionMode !== "default" || !selection(ref, modelSelection))
      throw new Error(m(msg("Open the app’s chat to publish this mod.")));
    const record = modContext(title, instructions(messageId));
    const atom = environmentThreadDetails.quietThreadAtom(ref);
    const run = () =>
      appAtomRegistry.get(atom)?.projection.runs.find((item) => item.userMessageId === messageId);
    release = register?.(key, messageId, () => inChat() && run()?.status === "running");
    await startBoundSourceTurn(
      {
        localId: appAtomRegistry.get(localEnvironmentIdAtom),
        local: {
          ready:
            !!config &&
            readEnvironment(ref.environmentId)?.connection.phase === "connected" &&
            appAtomRegistry.get(environmentShell.hasSnapshotAtom(ref.environmentId)),
        },
        config,
        currentConfig,
        start: (request) =>
          runAtomCommand(appAtomRegistry, threadEnvironment.startTurn, request, {
            reportFailure: false,
          }),
      },
      { ref, modelSelection, runtimeMode: shell.runtimeMode },
      title,
      title + " " + formatComposerContextReference(record),
      { version: 1, records: [record], appChat: true },
      messageId,
    );
    await waitForAtomValue({
      registry: appAtomRegistry,
      atom,
      timeoutMs: 10 * 60_000,
      predicate: () => {
        const status = run()?.status;
        return (
          !!status &&
          ["completed", "failed", "cancelled", "interrupted", "rolled_back"].includes(status)
        );
      },
    });
    return run()?.status;
  } finally {
    release?.();
    starting.delete(action);
  }
}
