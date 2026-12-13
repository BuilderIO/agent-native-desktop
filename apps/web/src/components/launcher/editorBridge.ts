import { decodeAlwaysOnDiscussionMention } from "@t3tools/contracts";
import {
  publishAppSelection,
  currentAppSelection,
  subscribeWorkspaceAppAssistantMentions,
  workspaceAppAssistantMentions,
} from "@agent-native/shell";
import { readPrimaryEnvironmentId } from "~/state/environments";
import { activeEditor, openPhotoCopy } from "./library";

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
  const sync = () =>
    port.postMessage({ type: "assistants", assistants: roster()?.assistants ?? [] }, []);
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
      prompt.length > 8000 ||
      !target.assistants.some((a) => a.handle === handle)
    )
      return false;
    const layer = app === "photocraft" ? currentAppSelection(key) : null;
    const label =
      layer &&
      layer.kind === "layer" &&
      source.endsWith(":" + layer.documentId + ":layer-" + layer.id)
        ? name + " · " + layer.title
        : name;
    const message = decodeAlwaysOnDiscussionMention({
      handle,
      deliveryId,
      source: { conversationId: source, label: label.slice(0, 120) },
    });
    const assistant = target.assistants.find((a) => a.handle === message.handle);
    if (!assistant) return false;
    return target.deliver(app, key, {
      ...message,
      prompt: prompt.trim(),
      response: {
        signal: lifetime.signal,
        send(text) {
          if (environment === readPrimaryEnvironmentId() && !lifetime.signal.aborted)
            port.postMessage(
              {
                type: "reply",
                deliveryId: message.deliveryId,
                text: app === "photocraft" ? text : assistant.name + " · " + text,
              },
              [],
            );
        },
      },
    });
  }
  port.onmessage = ({ data }) => {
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
    if (data?.type === "selection") publishAppSelection(key, id, name, data.item);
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
    publishAppSelection(key, id, name, null);
  };
}
