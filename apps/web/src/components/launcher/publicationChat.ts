import type { AnyRouter } from "@tanstack/react-router";
import { parseScopedThreadKey, scopedThreadKey } from "@t3tools/client-runtime/environment";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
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
import {
  environmentThreadShells,
  environmentThreadDetails,
  threadEnvironment,
} from "~/state/threads";
import { waitForAtomValue } from "~/state/waitForAtomValue";
import { activeEditor, editors, liveTab, revealEditorChat, visibleChatEditor } from "./library";
import { preferredAppChoice, startBoundSourceTurn } from "./sourceAgent";
import { source } from "./sourceClient";
import { rememberSourceDraft } from "./sourceTurn";

function conversation(ref: ScopedThreadRef) {
  return readThreadShell(ref) ?? useComposerDraftStore.getState().getDraftSessionByRef(ref);
}

function selection(
  ref: ScopedThreadRef | null,
  preferred?: ModelSelection,
  provider = preferred?.instanceId,
) {
  const environmentId = ref?.environmentId ?? readPrimaryEnvironmentId();
  const config =
    environmentId && appAtomRegistry.get(environmentServerConfigsAtom).get(environmentId);
  if (!config) return;
  const choice = preferredAppChoice(config, {
    instanceId: provider,
    projectId: ref ? (conversation(ref)?.projectId ?? null) : null,
  });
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

async function connect(ref: ScopedThreadRef | null, current: () => boolean, app = false) {
  const environmentId = readPrimaryEnvironmentId();
  if (!environmentId) return;
  const shell = ref && readThreadShell(ref);
  const draft = shell || !ref ? null : useComposerDraftStore.getState().getComposerDraft(ref);
  const fresh =
    app &&
    ref &&
    shell &&
    !shell.latestRun &&
    (await import("./appThread")).takeFreshAppThread(ref);
  const preferred = fresh
    ? undefined
    : (shell?.modelSelection ??
      (draft?.activeProvider ? draft.modelSelectionByProvider[draft.activeProvider] : undefined));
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
    environmentId,
    context: app
      ? m(msg("Connect AI to publish your app"))
      : m(msg("Connect AI to publish your mod")),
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
  const instanceId = connected.model?.instanceId ?? connected.provider;
  const ready = () =>
    selection(ref, preferred?.instanceId === instanceId ? preferred : connected.model, instanceId);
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

export async function connectForAppPublication(current: () => boolean) {
  return !!(await connect(null, current, true)) && current();
}

export async function prepareAppListing(id: string, host: HTMLElement) {
  await publicationTurn(
    id,
    undefined,
    host,
    m(msg("Publish app")),
    () =>
      "First call app_open_publish_app to inspect this saved app. Prepare any missing listing assets locally following that tool's instructions (specific 2-3 sentence description, actual art from upstream or a clear original icon legible at 32px, and two real synthetic-data screenshots verified at card size). Check the listing again with app_open_publish_app, then briefly explain the next step. Never sign in, upload, submit, push or publish.",
  );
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
  router?: AnyRouter,
) {
  const app = id.startsWith("local:");
  let key = threadSelection.current;
  const original = key ? parseScopedThreadKey(key) : null;
  const environmentId = readPrimaryEnvironmentId();
  if (!environmentId || (original && original.environmentId !== environmentId))
    throw new Error(m(msg("Open the app’s chat to publish.")));
  const existing = original && conversation(original) ? original : null;
  if (!existing && (register || !router))
    throw new Error(m(msg("Open the app’s chat to publish.")));
  const current = () =>
    (!register || trigger.isConnected) &&
    threadSelection.current === key &&
    activeEditor() === id &&
    appAtomRegistry.get(localEnvironmentIdAtom) === environmentId &&
    readPrimaryEnvironmentId() === environmentId;
  const action = (key ?? id) + (register ? ":submit" : ":prepare");
  if (!trigger.isConnected || !current() || starting.has(action)) return;
  starting.add(action);
  let release: (() => void) | undefined;
  try {
    const modelSelection = await connect(existing, current, app);
    if (!modelSelection || !current()) return;
    let target = existing;
    if (!target && router) {
      const [{ modJobGateway }, { showEditorMention }] = await Promise.all([
        import("./modJobGateway"),
        import("./modAppChat"),
      ]);
      if (!current()) return;
      target = (await modJobGateway.createThread(title, null, {
        environmentId,
        modelSelection,
        signal: new AbortController().signal,
      })) as ScopedThreadRef | null;
      if (!current()) return;
      if (!target) throw new Error(m(msg("The chat could not start. Try again.")));
      key = scopedThreadKey(target);
      await showEditorMention(router, target);
      await waitForAtomValue({
        registry: appAtomRegistry,
        atom: environmentThreadShells.quietThreadShellAtom(target),
        timeoutMs: 15000,
        predicate: Boolean,
      });
    }
    if (!target || !key || !current()) return;
    const ref = target;
    const currentConfig = () =>
      appAtomRegistry.get(environmentServerConfigsAtom).get(ref.environmentId);
    const config = currentConfig();
    const identity = () => {
      const chat = conversation(ref);
      const provider = preferredAppChoice(currentConfig(), {
        instanceId: modelSelection.instanceId,
        projectId: chat?.projectId ?? null,
      });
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
    if (!register && !app) {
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
      throw new Error(m(msg("Open the app’s chat to publish.")));
    const record = modContext(
      (app ? liveTab(id)?.app.name : editors.find((editor) => editor.id === id)?.name) ?? id,
      instructions(messageId),
    );
    const atom = environmentThreadDetails.quietThreadAtom(ref);
    const run = () =>
      appAtomRegistry.get(atom)?.projection.runs.find((item) => item.userMessageId === messageId);
    release = register?.(key, messageId, () => {
      const active = readThreadShell(ref);
      return (
        !!active &&
        !active.archivedAt &&
        !active.deletedAt &&
        !active.source.latestRunStopRequested &&
        inChat() &&
        run()?.status === "running"
      );
    });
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
