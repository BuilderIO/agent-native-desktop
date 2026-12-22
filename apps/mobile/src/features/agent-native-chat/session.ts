import { createAgentKitClient, type AgentKitController } from "@agent-native/agentkit";
import { createAgentNativeAgentKitTransport } from "@agent-native/core/client/agentkit-chat/transport";
import { fetch as expoFetch } from "expo/fetch";
import * as SecureStore from "expo-secure-store";

import { signInWithGoogle } from "../workspace-apps/googleSignIn";
import {
  installAbortSignalAny,
  installUrlCanParse,
  installWindowEventStubs,
  installTextDecoderStreamMarker,
  withDecodedEventStream,
} from "./streamShims";
import { msg } from "gt-react-native";
import { m } from "../../i18n/messages";

installAbortSignalAny();
installUrlCanParse();
installTextDecoderStreamMarker();

/** Agent Native's hosted chat: the default backend, with no server of your own. */
export const AGENT_NATIVE_URL = "https://labs.agent-native.com/dispatch";
const CHAT_PATH = "/_agent-native/agent-chat";
const TOKEN_KEY = "agent-native-chat-session";

// oxlint-disable-next-line effecttsgo/extends-native-error -- surfaces to React callers as a native Error.
export class AgentNativeAuthError extends Error {}

export const readToken = () => SecureStore.getItemAsync(TOKEN_KEY);
export const saveToken = (token: string) => SecureStore.setItemAsync(TOKEN_KEY, token);
export const clearToken = () =>
  SecureStore.deleteItemAsync(TOKEN_KEY).then(() => {
    // Imported on demand: the warm-up module itself reads the token from this file.
    void import("../workspace-apps/warmRuntime").then((warmUp) => warmUp.onAgentNativeSignedOut());
  });

/** Google sign-in in the system browser; resolves true once a session token is stored. */
export async function signInToAgentNative(): Promise<boolean> {
  const token = await signInWithGoogle(
    `${AGENT_NATIVE_URL}/_agent-native/google/auth-url?redirect=%2F`,
  );
  if (token === null) return false;
  await saveToken(token);
  resetClient();
  // Imported on demand: the warm-up module itself reads the token from this file.
  void import("../workspace-apps/warmRuntime").then((warmUp) => warmUp.onAgentNativeSignedIn());
  return true;
}

async function authHeaders(): Promise<Record<string, string>> {
  const token = await readToken();
  if (!token) throw new AgentNativeAuthError("Sign in to chat");
  return {
    Authorization: `Bearer ${token}`,
    Accept: "application/json",
    "Content-Type": "application/json",
  };
}

async function transportFetch(
  input: Parameters<typeof expoFetch>[0],
  init?: Parameters<typeof expoFetch>[1],
) {
  // Without window.location the client falls back to a bare path for its status check.
  const target =
    typeof input === "string" && input.startsWith("/") ? `${AGENT_NATIVE_URL}${input}` : input;
  const response = await expoFetch(target, init);
  if (response.ok || response.status === 404 || response.status === 409) {
    return withDecodedEventStream(response);
  }
  if (response.status === 401) throw new AgentNativeAuthError("Sign in to chat");
  const body = await response
    .clone()
    .text()
    .catch(() => "");
  let message = body.slice(0, 300) || `HTTP ${response.status}`;
  try {
    const parsed = JSON.parse(body) as { error?: unknown; message?: unknown };
    if (typeof parsed.error === "string") message = parsed.error;
    else if (typeof parsed.message === "string") message = parsed.message;
  } catch {
    // The raw body is the message when it is not JSON.
  }
  throw new Error(message);
}

const unsupported = async (): Promise<never> => {
  throw new Error("Attachments and app actions are not available in this chat yet.");
};

let client: AgentKitController | null = null;

export function chatClient(): AgentKitController {
  if (client) return client;
  installWindowEventStubs(new URL(AGENT_NATIVE_URL).origin);
  const transport = createAgentNativeAgentKitTransport({
    apiUrl: `${AGENT_NATIVE_URL}${CHAT_PATH}`,
    fetch: transportFetch,
    headers: authHeaders,
    operations: {
      createUpload: unsupported,
      completeUpload: unsupported,
      cancelUpload: async () => {},
      invokeAction: unsupported,
    },
  });
  client = createAgentKitClient({
    transport,
    transportOwnership: "owned",
    reconnect: { attempts: 3 },
  } as Parameters<typeof createAgentKitClient>[0]);
  return client;
}

export function resetClient() {
  const old = client;
  client = null;
  void old?.dispose();
}

export interface ChatThreadSummary {
  readonly id: string;
  readonly title: string;
  readonly updatedAt: number;
}

export const newThreadId = () =>
  `thread-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

export async function listThreads(): Promise<ChatThreadSummary[]> {
  const response = await expoFetch(`${AGENT_NATIVE_URL}${CHAT_PATH}/threads?limit=50`, {
    headers: await authHeaders(),
  });
  if (response.status === 401) throw new AgentNativeAuthError("Sign in to chat");
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const data = (await response.json()) as { threads?: unknown[] };
  return (data.threads ?? []).flatMap((raw) => {
    if (!raw || typeof raw !== "object") return [];
    const r = raw as Record<string, unknown>;
    if (typeof r.id !== "string") return [];
    const updated =
      typeof r.updatedAt === "number"
        ? r.updatedAt
        : typeof r.updatedAt === "string"
          ? Date.parse(r.updatedAt) || 0
          : 0;
    return [
      {
        id: r.id,
        title: typeof r.title === "string" && r.title ? r.title : m(msg("New chat")),
        updatedAt: updated,
      },
    ];
  });
}

/** The hosted chat's web app: sign in there once and connect Builder.io (or an AI key). */
export const AI_SETUP_URL = AGENT_NATIVE_URL;
