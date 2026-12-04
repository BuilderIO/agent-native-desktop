import type { AgentThreadState } from "@agent-native/agentkit";
import { stripAgentKitContext } from "@t3tools/client-runtime/user-message";

import { companionKey, getCompanion } from "../workspace-apps/companionStore";
import { getAppViewControls } from "../workspace-apps/appViewSurface";
import { WORKSPACE_APP_SCREEN_LIMIT } from "../workspace-apps/guestScript";
import { getPhoneApps } from "../workspace-apps/mobileApps";
import { createThreadPaneHost } from "../workspace-apps/paneRegistry";

export function hostedAppTarget(result: unknown) {
  try {
    const value: unknown = typeof result === "string" ? JSON.parse(result) : result;
    if (!value || typeof value !== "object" || !("url" in value) || typeof value.url !== "string")
      return null;
    const url = new URL(value.url);
    const app = getPhoneApps().find((candidate) => {
      const base = new URL(candidate.baseUrl);
      const basePath = base.pathname.replace(/\/+$/, "");
      return (
        url.origin === base.origin &&
        (url.pathname === basePath || url.pathname.startsWith(`${basePath}/`))
      );
    });
    return app ? { ...app, url: url.href, wholeApp: false } : null;
  } catch {
    return null;
  }
}

const handled = new Map<string, Set<string>>();

export function followHostedApp(thread: AgentThreadState) {
  let seen = handled.get(thread.id);
  if (!seen) handled.set(thread.id, (seen = new Set()));
  for (const message of thread.messages) {
    for (const part of message.parts) {
      if (part.type !== "data" || !part.data || typeof part.data !== "object") continue;
      const data = part.data as Record<string, unknown>;
      if (
        data.type !== "tool-call" ||
        data.toolName !== "open_app" ||
        typeof data.toolCallId !== "string" ||
        data.result === undefined ||
        data.isError === true ||
        seen.has(data.toolCallId)
      )
        continue;
      seen.add(data.toolCallId);
      const target = hostedAppTarget(data.result);
      if (target)
        void createThreadPaneHost(companionKey("agent-native", thread.id))
          .show(target)
          .catch((error: unknown) => console.warn("Could not open the hosted app route", error));
    }
  }
}

export async function readHostedAppContext(threadId: string) {
  const companion = getCompanion(companionKey("agent-native", threadId));
  if (!companion) return null;
  const controls = getAppViewControls(companion.baseUrl);
  if (!controls) return null;
  try {
    return await controls.guest.evaluate(
      `window.__anWorkspace.screen(${JSON.stringify(companion.baseUrl)}, ${WORKSPACE_APP_SCREEN_LIMIT})`,
    );
  } catch {
    return null;
  }
}

const CONTEXT_START = "\n\n<mobile_app_context>\n";
const CONTEXT_END = "\n</mobile_app_context>";

export async function hostedMessage(threadId: string, text: string) {
  const context = await readHostedAppContext(threadId);
  return context ? `${text}${CONTEXT_START}${JSON.stringify(context)}${CONTEXT_END}` : text;
}

export function hostedMessageText(text: string) {
  const index = text.lastIndexOf(CONTEXT_START);
  return stripAgentKitContext(
    index >= 0 && text.endsWith(CONTEXT_END) ? text.slice(0, index) : text,
  );
}
