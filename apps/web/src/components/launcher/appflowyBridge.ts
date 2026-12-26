import * as Shell from "@agent-native/shell";
import { decodeAlwaysOnDiscussionMention } from "@t3tools/contracts/alwaysOn";
import { type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { msg } from "gt-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { m } from "~/i18n/messages";
import { readPrimaryEnvironmentId } from "~/state/environments";
import { uniqueBlenderAssistants, type BlenderMentionTarget } from "./blenderBridge";
import {
  appflowyAction,
  appflowySelectedText,
  appflowyStatus,
  type AppFlowyAssistant,
  type AppFlowyPendingMention,
  type AppFlowyStatus,
} from "./appflowyClient";

export const APPFLOWY_SELECTION_KEY = "editor:appflowy";
const APPFLOWY_APP_LABEL = msg("AppFlowy");
const APPFLOWY_SUPPORTED_ASSISTANT_VERSION = "1.0.0";
const MAX_TEXT = 6000;
const MAX_QUESTION = 500;
const APPFLOWY_DELIVERY_FAILED = msg(
  "Could not deliver this question to the assistant. Please try again.",
);

export interface AppFlowyShellApis {
  readonly publishHighlightedText?: (
    key: string,
    appId: string,
    appName: string,
    value: string,
  ) => void;
  readonly workspaceAppAssistantMentions?: (
    environmentId: EnvironmentId | null,
    editor?: boolean,
  ) => BlenderMentionTarget | null;
  readonly subscribeWorkspaceAppAssistantMentions?: (listener: () => void) => () => void;
}

function shellApis(): AppFlowyShellApis {
  return Shell as unknown as AppFlowyShellApis;
}

function text(value: unknown, max: number, layout = false): string | null {
  if (typeof value !== "string" || value.length > max) return null;
  for (const char of value) {
    const code = char.codePointAt(0)!;
    const isLayout = code === 10 || code === 13 || code === 9;
    if ((code < 32 || code === 127) && !(layout && isLayout)) return null;
  }
  return value;
}

/**
 * Accepts only the fields a document question may carry. Anything else the bridge sends, such as a page
 * title, other pages or the workspace, is dropped here and never reaches the assistant.
 */
export function parseAppFlowyMention(raw: unknown): AppFlowyPendingMention | null {
  if (!raw || typeof raw !== "object") return null;
  const item = raw as Record<string, unknown>;
  const deliveryId = text(item.deliveryId, 80);
  const threadId = text(item.threadId, 80);
  const handle = text(item.handle, 80)?.trim();
  const assistantName = text(item.assistantName, 80)?.trim();
  const selection = text(item.text, MAX_TEXT, true);
  const question = item.question === undefined ? "" : text(item.question, MAX_QUESTION);
  if (
    !deliveryId ||
    !threadId ||
    !handle ||
    !assistantName ||
    !selection ||
    !selection.trim() ||
    question === null
  ) {
    return null;
  }
  return {
    deliveryId,
    threadId,
    handle,
    assistantName,
    text: selection,
    question: question.trim(),
  };
}

/** The whole prompt: fixed framing, the user's question and the selected text. Nothing else is added. */
export function buildAppFlowyPrompt(mention: AppFlowyPendingMention): string {
  const longestRun = Math.max(0, ...(mention.text.match(/`+/g) ?? []).map((run) => run.length));
  const fence = "`".repeat(Math.max(3, longestRun + 1));
  return [
    "A person selected this text in an AppFlowy document and asked you about it.",
    "Answer in plain text. You cannot see the rest of the document or any other page, and you cannot edit anything.",
    "",
    `Question: ${mention.question || "Improve this text and point out any problems."}`,
    "",
    `${fence}text`,
    mention.text,
    fence,
  ].join("\n");
}

/** Delivers one explicit question to the chosen local assistant and writes its reply back to AppFlowy. */
export async function deliverAppFlowyMention(
  rawMention: unknown,
  options: {
    readonly signal: AbortSignal;
    readonly environmentId?: EnvironmentId | null;
    readonly apis?: AppFlowyShellApis;
    readonly postReply?: (payload: {
      readonly deliveryId: string;
      readonly threadId: string;
      readonly text: string;
      readonly assistantName: string;
      readonly error?: boolean;
    }) => Promise<unknown>;
  },
): Promise<boolean> {
  const mention = parseAppFlowyMention(rawMention);
  if (!mention) return false;
  const apis = options.apis ?? shellApis();
  const target =
    apis.workspaceAppAssistantMentions?.(
      options.environmentId ?? readPrimaryEnvironmentId(),
      true,
    ) ?? null;
  const postReply =
    options.postReply ??
    (async (payload) => {
      await appflowyAction("post_thread_reply", { ...payload, error: payload.error === true });
    });
  const assistant = target
    ? uniqueBlenderAssistants(target.assistants).find(
        (entry) =>
          entry.handle === mention.handle ||
          entry.name.toLowerCase() === mention.assistantName.toLowerCase(),
      )
    : undefined;
  if (!target || !assistant) {
    await postReply({
      deliveryId: mention.deliveryId,
      threadId: mention.threadId,
      text: m(APPFLOWY_DELIVERY_FAILED),
      assistantName: mention.assistantName,
      error: true,
    }).catch(() => {});
    return false;
  }
  const decoded = decodeAlwaysOnDiscussionMention({
    handle: assistant.handle,
    deliveryId: mention.deliveryId,
    source: {
      conversationId: `appflowy:${mention.threadId}`,
      label: `${m(APPFLOWY_APP_LABEL)} · ${assistant.name}`,
    },
  });
  const ok = await target.deliver("appflowy", APPFLOWY_SELECTION_KEY, {
    ...decoded,
    prompt: buildAppFlowyPrompt(mention),
    response: {
      signal: options.signal,
      send(reply: string) {
        if (options.signal.aborted) return;
        const body = reply.trim().slice(0, 8_000);
        if (!body) return;
        void postReply({
          deliveryId: mention.deliveryId,
          threadId: mention.threadId,
          text: body,
          assistantName: assistant.name,
        }).catch(() => {});
      },
    },
  });
  if (!ok && !options.signal.aborted) {
    await postReply({
      deliveryId: mention.deliveryId,
      threadId: mention.threadId,
      text: m(APPFLOWY_DELIVERY_FAILED),
      assistantName: assistant.name,
      error: true,
    }).catch(() => {});
  }
  return ok;
}

/** While AppFlowy runs with the assistant on: keeps its assistant list current and delivers its questions. */
export function useAppFlowyBridge(
  status: AppFlowyStatus | null,
  onStatus: (next: AppFlowyStatus) => void,
) {
  const [assistants, setAssistants] = useState<readonly AppFlowyAssistant[]>([]);
  const active = Boolean(
    (status?.assistantEnabled || status?.mentionsEnabled) &&
    status.running &&
    status.bridge?.ok &&
    status.bridge.modVersion === APPFLOWY_SUPPORTED_ASSISTANT_VERSION,
  );
  const handleStatus = useEffectEvent(onStatus);
  const lastRoster = useRef("");

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Subscribes to the external shell assistant registry and mirrors the roster into AppFlowy.
  useEffect(() => {
    const apis = shellApis();
    const push = () => {
      const target = apis.workspaceAppAssistantMentions?.(readPrimaryEnvironmentId(), true) ?? null;
      const next = uniqueBlenderAssistants(target?.assistants);
      setAssistants(next);
      if (!active) return;
      const key = JSON.stringify(next);
      if (key === lastRoster.current) return;
      lastRoster.current = key;
      void appflowyAction("sync_assistants", { assistants: next }).catch(() => {});
    };
    push();
    const unsubscribe = apis.subscribeWorkspaceAppAssistantMentions?.(push);
    return () => {
      unsubscribe?.();
      if (!active) lastRoster.current = "";
    };
  }, [active]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Polls the live loopback bridge for explicit questions while AppFlowy is open.
  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    let inFlight = false;
    const tick = async () => {
      if (inFlight || controller.signal.aborted) return;
      inFlight = true;
      try {
        const next = await appflowyStatus();
        if (controller.signal.aborted) return;
        handleStatus(next);
        if ((next.bridge?.pendingMentionCount ?? 0) > 0) {
          const claimed = await appflowyAction("claim_pending_mentions");
          const mentions = Array.isArray(claimed.mentions) ? claimed.mentions : [];
          for (const mention of mentions) {
            if (controller.signal.aborted) break;
            await deliverAppFlowyMention(mention, { signal: controller.signal });
          }
        }
      } catch {
        // AppFlowy may have closed between ticks.
      }
      inFlight = false;
    };
    const timer = window.setInterval(() => void tick(), 1_500);
    return () => {
      controller.abort();
      window.clearInterval(timer);
    };
  }, [active]);

  return { assistants };
}

/**
 * While AppFlowy runs: shows what is highlighted in its window as the chat's "Selected text" chip.
 * Reading it needs macOS Accessibility; without it the read is empty and no chip appears.
 */
export function useAppFlowySelection(running: boolean, apis: AppFlowyShellApis = shellApis()) {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Polls the native AppFlowy window's selection while it runs and clears the shell chip when it stops.
  useEffect(() => {
    if (!running) return;
    const controller = new AbortController();
    let inFlight = false;
    let last = "";
    const tick = async () => {
      if (inFlight || controller.signal.aborted) return;
      inFlight = true;
      try {
        const next = await appflowySelectedText();
        if (!controller.signal.aborted && next !== last) {
          last = next;
          apis.publishHighlightedText?.(
            APPFLOWY_SELECTION_KEY,
            "appflowy",
            m(APPFLOWY_APP_LABEL),
            next,
          );
        }
      } catch {
        // AppFlowy may have closed between ticks.
      }
      inFlight = false;
    };
    void tick();
    const timer = window.setInterval(() => void tick(), 1_000);
    return () => {
      controller.abort();
      window.clearInterval(timer);
      apis.publishHighlightedText?.(APPFLOWY_SELECTION_KEY, "appflowy", m(APPFLOWY_APP_LABEL), "");
    };
  }, [running, apis]);
}
