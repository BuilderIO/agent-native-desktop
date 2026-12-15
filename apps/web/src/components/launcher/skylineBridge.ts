import * as Shell from "@agent-native/shell";
import {
  decodeAlwaysOnDiscussionMention,
  type EnvironmentId,
  type ProviderInstanceId,
} from "@t3tools/contracts";
import { randomUUID } from "~/lib/utils";
import { readPrimaryEnvironmentId } from "~/state/environments";

export const SKYLINE_ID = "skyline";
const ASSISTANT_NAME = "claude";
const DISCUSSION_LABEL = "Private Claude";
const MAX_PROMPT = 8000;
const CHANNEL = "agent-native:telegram";
const READY = "agent-native:telegram-ready";
const PROBE = "agent-native:telegram-probe";

type Recipient = {
  readonly handle: string;
  readonly name: string;
  readonly editorProvider: ProviderInstanceId;
};

export interface SkylineMentionTarget {
  readonly editorRecipients?: readonly Recipient[];
  readonly deliver: (
    appId: string,
    appKey: string,
    mention: ReturnType<typeof decodeAlwaysOnDiscussionMention> & {
      readonly editorProvider: ProviderInstanceId;
      readonly prompt: string;
      readonly response: {
        readonly signal: AbortSignal;
        readonly send: (text: string) => void;
      };
    },
  ) => Promise<boolean>;
}

export interface SkylineDeps {
  readonly environment: () => EnvironmentId | null;
  readonly roster: (environment: EnvironmentId | null) => SkylineMentionTarget | null;
  readonly subscribe: (listener: () => void) => () => void;
  readonly newId: () => string;
}

function defaultDeps(): SkylineDeps {
  return {
    environment: readPrimaryEnvironmentId,
    roster: (environment) =>
      Shell.workspaceAppAssistantMentions(environment, true) as SkylineMentionTarget | null,
    subscribe: Shell.subscribeWorkspaceAppAssistantMentions,
    newId: randomUUID,
  };
}

export function isSkylineUrl(id: string, url: string) {
  return id === SKYLINE_ID && url === window.location.protocol + "//skyline.artcraft.invalid/";
}

// A fresh request typed in Skyline's own panel is the only thing that crosses. The guest never
// supplies the recipient, a source label, selection or capture data, and replies go back to the
// panel only. This module never publishes a selection or registers a capture target.
export function attachSkylineBridge(
  guest: Window,
  url: string,
  isActive: () => boolean,
  deps: SkylineDeps = defaultDeps(),
) {
  if (!isSkylineUrl(SKYLINE_ID, url)) return undefined;
  const origin = url.slice(0, -1);
  const environment = deps.environment();
  const session = deps.newId();
  const lifetime = new AbortController();
  const channel = new MessageChannel();
  const port = channel.port1;
  let connected = false;
  let busy = false;

  const recipient = () => {
    const target = deps.roster(environment);
    const found = target?.editorRecipients?.find(
      (entry) => entry.name.toLowerCase() === ASSISTANT_NAME,
    );
    return target && found ? { target, found } : null;
  };
  const sync = () => {
    if (!connected) return;
    port.postMessage({
      type: "availability",
      available: environment !== null && environment === deps.environment() && recipient() !== null,
    });
  };
  const stop = deps.subscribe(sync);

  async function request(raw: unknown) {
    if (!raw || typeof raw !== "object") return;
    const { id, prompt } = raw as Record<string, unknown>;
    if (typeof id !== "string" || id.length === 0 || id.length > 64) return;
    const fail = () => port.postMessage({ type: "reply", id });
    const ready = recipient();
    if (
      busy ||
      !ready ||
      typeof prompt !== "string" ||
      !prompt.trim() ||
      prompt.length > MAX_PROMPT ||
      !isActive() ||
      environment !== deps.environment()
    ) {
      fail();
      return;
    }
    busy = true;
    try {
      const mention = decodeAlwaysOnDiscussionMention({
        handle: ready.found.handle,
        deliveryId: deps.newId(),
        source: { conversationId: session, label: DISCUSSION_LABEL },
      });
      const delivered = await ready.target.deliver(SKYLINE_ID, "editor:" + SKYLINE_ID, {
        ...mention,
        editorProvider: ready.found.editorProvider,
        prompt: prompt.trim(),
        response: {
          signal: lifetime.signal,
          send(text) {
            if (!lifetime.signal.aborted && environment === deps.environment())
              port.postMessage({ type: "reply", id, text });
          },
        },
      });
      if (!delivered) fail();
    } catch {
      fail();
    } finally {
      busy = false;
    }
  }

  port.onmessage = ({ data }) => {
    if (data?.type === "request") void request(data);
  };
  const connect = () => {
    if (connected || lifetime.signal.aborted) return;
    connected = true;
    guest.postMessage({ channel: CHANNEL }, origin, [channel.port2]);
    sync();
  };
  window.addEventListener(
    "message",
    (event) => {
      if (event.source === guest && event.origin === origin && event.data?.channel === READY)
        connect();
    },
    { signal: lifetime.signal },
  );
  guest.postMessage({ channel: PROBE }, origin);
  return () => {
    lifetime.abort();
    stop();
    port.close();
  };
}
