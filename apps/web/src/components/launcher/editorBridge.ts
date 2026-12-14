import { markStoreStep } from "~/lib/storeMilestones";
import { hasSelectionChip } from "~/lib/selectedItem";
import { requestConfirmDialog } from "~/confirmDialog";
import { randomUUID } from "~/lib/utils";
import { type EditorSelectionRequest, decodeAlwaysOnDiscussionMention } from "@t3tools/contracts";
import {
  publishAppSelection,
  currentAppSelection,
  subscribeWorkspaceAppAssistantMentions,
  workspaceAppAssistantMentions,
} from "@agent-native/shell";
import { readPrimaryEnvironmentId } from "~/state/environments";
import { activeEditor, activeEditorChat, openPhotoCopy } from "./library";

type SelectionEdit = typeof EditorSelectionRequest.Type;
const editors = new Map<string, (input: SelectionEdit) => Promise<boolean>>();

export async function editVisibleSelection(input: SelectionEdit, visible: () => boolean) {
  const id = activeEditorChat();
  if (!id || !visible()) return false;
  const send = editors.get(id);
  const item = currentAppSelection("editor:" + id);
  if (
    !send ||
    !item ||
    !hasSelectionChip(item) ||
    item.metadata.count !== 1 ||
    item.metadata.editTarget !== input.target
  )
    return false;
  if (input.fill !== undefined && id !== "figcraft") return false;
  if (input.confirm) {
    const expires = Date.now() + 50000;
    const details = [
      input.name !== undefined ? item.title + " → " + input.name : item.title,
      input.fill,
      input.opacity !== undefined ? Math.round(input.opacity * 100) + "%" : null,
    ]
      .filter(Boolean)
      .join(" · ");
    const approved = await requestConfirmDialog(item.appName + "\n" + details);
    if (!approved || Date.now() > expires) return false;
  }
  if (
    !visible() ||
    id !== activeEditorChat() ||
    send !== editors.get(id) ||
    !hasSelectionChip(item) ||
    item !== currentAppSelection(item.key)
  )
    return false;
  const applied = await send(input);
  if (applied) markStoreStep("selection-applied");
  return applied;
}

export function attachEditorBridge(guest: Window, id: string, name: string, url: string) {
  const app = id.startsWith("photo-copy-") ? "photocraft" : id;
  if (
    (app !== "figcraft" && app !== "photocraft") ||
    url !== window.location.protocol + "//" + app + ".artcraft.invalid/"
  )
    return;
  const key = "editor:" + id;
  const lifetime = new AbortController();
  const channel = new MessageChannel();
  const port = channel.port1;
  const environment = readPrimaryEnvironmentId();
  const roster = () => workspaceAppAssistantMentions(environment, true);
  const sync = () => {
    const target = roster();
    const assistants = target
      ? [...target.assistants, ...(target.editorRecipients ?? [])].map(({ handle, name }) => ({
          handle,
          name,
        }))
      : [];
    port.postMessage({ type: "assistants", assistants }, []);
  };
  const stop = subscribeWorkspaceAppAssistantMentions(sync);
  async function mention(raw: unknown) {
    if (
      activeEditor() !== id ||
      environment !== readPrimaryEnvironmentId() ||
      !raw ||
      typeof raw !== "object"
    )
      return false;
    const { handle, source, deliveryId, prompt } = raw as Record<string, unknown>;
    const target = roster();
    if (
      !target ||
      typeof source !== "string" ||
      typeof prompt !== "string" ||
      !prompt.trim() ||
      prompt.length > 8000
    )
      return false;
    const layer = app === "photocraft" ? currentAppSelection(key) : null;
    if (
      app === "photocraft" &&
      (!layer ||
        layer.kind !== "layer" ||
        !source.endsWith(":" + layer.documentId + ":layer-" + layer.id))
    )
      return false;
    const label = layer ? name + " · " + layer.title : name;
    const message = decodeAlwaysOnDiscussionMention({
      handle,
      deliveryId,
      source: { conversationId: source, label: label.slice(0, 120) },
    });
    const provider = target.editorRecipients?.find((a) => a.handle === message.handle);
    const assistant = provider ?? target.assistants.find((a) => a.handle === message.handle);
    if (!assistant) return false;
    return target.deliver(app, key, {
      ...message,
      ...(provider ? { editorProvider: provider.editorProvider } : {}),
      prompt: prompt.trim(),
      response: {
        signal: lifetime.signal,
        send(text) {
          if (environment === readPrimaryEnvironmentId() && !lifetime.signal.aborted)
            port.postMessage(
              {
                type: "reply",
                deliveryId: message.deliveryId,
                text,
              },
              [],
            );
        },
      },
    });
  }
  let inFlight: { id: string; finish: (ok: boolean) => void } | undefined;
  const edit = (input: SelectionEdit) =>
    new Promise<boolean>((resolve) => {
      if (inFlight || lifetime.signal.aborted || environment !== readPrimaryEnvironmentId()) {
        resolve(false);
        return;
      }
      const requestId = randomUUID();
      const timeout = setTimeout(() => inFlight?.finish(false), 5000);
      inFlight = {
        id: requestId,
        finish(ok) {
          clearTimeout(timeout);
          inFlight = undefined;
          resolve(ok);
        },
      };
      port.postMessage(
        {
          type: "editSelection",
          id: requestId,
          target: input.target,
          name: input.name,
          opacity: input.opacity,
          fill: input.fill,
          expires: Date.now() + 4000,
        },
        [],
      );
    });
  editors.set(id, edit);
  port.onmessage = ({ data }) => {
    if (data?.type === "editResult" && inFlight && data.id === inFlight.id)
      inFlight.finish(data.ok === true);
    if (
      data?.type === "photo" &&
      id === "figcraft" &&
      activeEditor() === id &&
      data.file instanceof File &&
      data.file.type === "image/png" &&
      data.file.size <= 24000000
    ) {
      void openPhotoCopy(data.file).catch(() => port.postMessage({ type: "importFailed" }, []));
    }
    // The guest's Edit > Paste cannot read the system clipboard itself (no clipboard-read
    // permission is granted). Re-issue the user's click as a native paste so the focused editor
    // frame receives a trusted DOM paste event with the clipboard text or image.
    if (
      data?.type === "paste" &&
      id === "figcraft" &&
      activeEditor() === id &&
      navigator.userActivation?.isActive
    ) {
      void window.desktopBridge?.pasteAsText();
    }
    if (data?.type === "selection") {
      const doc = app === "photocraft" ? data.documentId : undefined;
      if (
        doc === undefined ||
        doc === null ||
        (typeof doc === "string" && /^[0-9]{1,20}$/.test(doc))
      ) {
        publishAppSelection(key, id, name, data.item, doc);
      } else {
        publishAppSelection(key, id, name, null);
      }
    }
    if (data?.type === "mention" && Number.isSafeInteger(data.id)) {
      void mention(data.mention)
        .catch(() => false)
        .then((ok) => port.postMessage({ type: "result", id: data.id, ok }, []));
    }
  };
  guest.postMessage({ channel: "agent-native:editor" }, url.slice(0, -1), [channel.port2]);
  sync();
  return () => {
    lifetime.abort();
    stop();
    port.close();
    inFlight?.finish(false);
    if (editors.get(id) !== edit) return;
    editors.delete(id);
    publishAppSelection(key, id, name, null);
  };
}
