import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { EditPhoneApp } from "@t3tools/contracts/desktopHandoff";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { AnyRouter } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import { rememberAppLaunch } from "~/appChatStore";
import { showThreadTab, threadSelection } from "~/launcherThreadTabs";
import { appViewContextForSend } from "~/lib/appViewContext";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { readThreadShell, waitForThreadShell } from "~/state/entities";
import { readPrimaryEnvironmentId } from "~/state/environments";
import { localEnvironmentIdAtom } from "~/state/primaryEnvironment";
import { activeEditorChat, editors, acquire, liveTab, isAppInstalled } from "./library";
import { openModChat } from "./modAppChat";
import { modJobGateway } from "./modJobGateway";
import { editorSourceBusy } from "./prepareAttachedSource";
import { sourceEditor } from "./editorFeatureRequest";

const isRequest = Schema.is(Schema.Struct({ input: EditPhoneApp, deadline: Schema.Number }));
let starting = false;

/** Only the shell receives this IPC. A phone cannot select a project, model, permission or checkout. */
export async function startPhoneEdit(router: AnyRouter, request: unknown) {
  if (starting || !isRequest(request)) return;
  const { input, deadline } = request;
  const environmentId = appAtomRegistry.get(localEnvironmentIdAtom);
  const editor = sourceEditor(input.id);
  const local = () =>
    Date.now() < deadline &&
    environmentId === readPrimaryEnvironmentId() &&
    environmentId === appAtomRegistry.get(localEnvironmentIdAtom);
  if (!environmentId || !editor || !local()) return;
  starting = true;
  try {
    const app = editors.find((candidate) => candidate.id === input.id);
    if (!app || !isAppInstalled(app.id)) return;
    if (!liveTab(app.id)) await acquire(app, "open");
    if (!local() || !liveTab(app.id)) return;
    const thread = await modJobGateway.createThread(editor.name, null);
    if (!thread || thread.environmentId !== environmentId || !local()) return;
    const ref = { environmentId, threadId: ThreadId.make(thread.threadId) };
    if (!(await waitForThreadShell(ref)) || !local()) return;
    const shell = readThreadShell(ref);
    if (
      !shell ||
      shell.worktreePath ||
      shell.runtimeMode !== "auto" ||
      editorSourceBusy(editor.id, ref)
    )
      return;
    const key = scopedThreadKey(ref);
    rememberAppLaunch(key, { editor: editor.id });
    showThreadTab(key, `editor:${editor.id}`, true, editor.name);
    await openModChat(router, ref);
    if (!local() || threadSelection.current !== key || activeEditorChat() !== editor.id) return;
    const view = appViewContextForSend(input.prompt, null, key, new Set(), {
      editor: { id: editor.id, name: editor.name, source: false, canPrepareSource: true },
    });
    if (!view) return;
    await modJobGateway.sendTurn(thread, input.prompt + "\n\n" + view.reference, {
      version: 1,
      records: [view.record],
      appChat: true,
    });
    return thread.threadId;
  } finally {
    starting = false;
  }
}
