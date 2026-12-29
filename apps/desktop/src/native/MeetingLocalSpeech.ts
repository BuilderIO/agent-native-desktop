// oxlint-disable effecttsgo/global-fetch -- Called from the meeting recorder's promise-based capture code.
import { AuthWebSocketTicketResult } from "@t3tools/contracts/auth";
import { EnvironmentSpeechModels, SPEECH_MEETING_STREAM_PATH } from "@t3tools/contracts/speech";
import {
  connectLocalSpeech,
  type OpenLocalSpeech,
} from "@agent-native/native/meeting-desktop-electron";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";

const decodeModels = Schema.decodeUnknownSync(Schema.toCodecJson(EnvironmentSpeechModels));
const decodeTicket = Schema.decodeUnknownSync(Schema.toCodecJson(AuthWebSocketTicketResult));

/** Meeting preview streams on the bundled backend, offered only while a streaming model is installed. */
export function createMeetingLocalSpeech(
  backend: () => Promise<{ httpBaseUrl: URL; token: string } | undefined>,
): OpenLocalSpeech {
  return async (handlers) => {
    const target = await backend();
    if (!target) return undefined;
    const request = async (path: string, method: "GET" | "POST") => {
      const response = await fetch(new URL(path, target.httpBaseUrl), {
        method,
        headers: { authorization: `Bearer ${target.token}` },
        signal: AbortSignal.timeout(10_000),
      });
      if (!response.ok) throw new Error(`Local speech request failed (${response.status})`);
      return response.json();
    };
    const { models } = decodeModels(await request("/api/voice/models", "GET"));
    if (!models.some((model) => model.supportsStreaming && model.state === "installed"))
      return undefined;
    const { ticket } = decodeTicket(await request("/api/auth/websocket-ticket/media", "POST"));
    const url = new URL(SPEECH_MEETING_STREAM_PATH, target.httpBaseUrl);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    url.searchParams.set("wsTicket", Redacted.value(ticket));
    return connectLocalSpeech(url.href, handlers);
  };
}
