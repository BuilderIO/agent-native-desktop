import * as Shell from "@agent-native/shell";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Effect from "effect/Effect";
import { PrimaryEnvironmentHttpClient } from "~/environments/primary/httpClient";
import { runPrimaryHttp } from "~/lib/runtime";
import { readPrimaryEnvironmentId } from "~/state/environments";

export const SKYLINE_ID = "skyline";
const ASSISTANT_NAME = "claude";
const MAX_PROMPT = 8000;
const CHANNEL = "agent-native:telegram";
const READY = "agent-native:telegram-ready";
const PROBE = "agent-native:telegram-probe";

type Recipient = {
  readonly name: string;
  readonly editorProvider: ProviderInstanceId;
};

export interface SkylineRoster {
  readonly editorRecipients?: readonly Recipient[];
}

export interface SkylineDeps {
  readonly environment: () => EnvironmentId | null;
  readonly roster: (environment: EnvironmentId | null) => SkylineRoster | null;
  readonly subscribe: (listener: () => void) => () => void;
  // Resolves with the reply text; anything else, including a refusal by the server, rejects or is null.
  readonly reply: (
    editorProvider: ProviderInstanceId,
    prompt: string,
    signal: AbortSignal,
  ) => Promise<string | null>;
}

function defaultDeps(): SkylineDeps {
  return {
    environment: readPrimaryEnvironmentId,
    roster: (environment) => Shell.workspaceAppAssistantMentions(environment, true),
    subscribe: Shell.subscribeWorkspaceAppAssistantMentions,
    reply: async (editorProvider, prompt, signal) =>
      (
        await runPrimaryHttp(
          PrimaryEnvironmentHttpClient.pipe(
            Effect.flatMap((client) =>
              client.assistants.privateReply({
                headers: {},
                payload: { editorProvider, text: prompt },
              }),
            ),
          ),
          { signal },
        )
      ).text,
  };
}

export function isSkylineUrl(id: string, url: string) {
  return id === SKYLINE_ID && url === window.location.protocol + "//skyline.artcraft.invalid/";
}

// A fresh request typed in Skyline's own panel is the only thing that crosses. It becomes one
// stateless private request to the connected Claude: no chat, tools, history, page or selection.
// The guest never supplies the recipient, and the reply goes back to the panel only. This module
// never publishes a selection, registers a capture target or opens an Agent-Native chat.
export function attachSkylineBridge(
  guest: Window,
  url: string,
  isActive: () => boolean,
  deps: SkylineDeps = defaultDeps(),
) {
  if (!isSkylineUrl(SKYLINE_ID, url)) return undefined;
  const origin = url.slice(0, -1);
  const environment = deps.environment();
  const lifetime = new AbortController();
  const channel = new MessageChannel();
  const port = channel.port1;
  let connected = false;
  let busy = false;

  const recipient = () =>
    deps
      .roster(environment)
      ?.editorRecipients?.find((entry) => entry.name.toLowerCase() === ASSISTANT_NAME) ?? null;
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
    const fail = () => {
      if (!lifetime.signal.aborted) port.postMessage({ type: "reply", id });
    };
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
      const text = await deps.reply(ready.editorProvider, prompt.trim(), lifetime.signal);
      if (typeof text !== "string" || lifetime.signal.aborted || environment !== deps.environment())
        fail();
      else port.postMessage({ type: "reply", id, text });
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
