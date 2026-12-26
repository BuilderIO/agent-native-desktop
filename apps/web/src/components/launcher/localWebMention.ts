import * as Shell from "@agent-native/shell";
import { decodeAlwaysOnDiscussionMention } from "@t3tools/contracts/alwaysOn";
import { type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { type ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { LocalWebId } from "@t3tools/shared/localWebApps";
import { randomUUID } from "~/lib/utils";
import { readPrimaryEnvironmentId } from "~/state/environments";

const MAX_PROMPT = 8_000;

export interface LocalWebAssistant {
  readonly handle: string;
  readonly name: string;
  readonly editorProvider?: ProviderInstanceId;
}

interface MentionTarget {
  readonly assistants: readonly LocalWebAssistant[];
  readonly editorRecipients?: readonly LocalWebAssistant[];
  readonly deliver: (
    appId: string,
    appKey: string,
    mention: ReturnType<typeof decodeAlwaysOnDiscussionMention> & {
      readonly prompt: string;
      readonly editorProvider?: ProviderInstanceId;
    },
  ) => Promise<boolean>;
}

interface ShellMentionApis {
  readonly workspaceAppAssistantMentions?: (
    environmentId: EnvironmentId | null,
    editor?: boolean,
  ) => MentionTarget | null;
  readonly subscribeWorkspaceAppAssistantMentions?: (listener: () => void) => () => void;
}

const shellApis = () => Shell as unknown as ShellMentionApis;
const EMPTY: readonly LocalWebAssistant[] = [];
let cachedTarget: MentionTarget | null = null;
let cachedRoster = EMPTY;

/** The opted-in assistants an editor-style app may tag, each handle once. */
export function localWebAssistants(apis?: ShellMentionApis): readonly LocalWebAssistant[] {
  const target =
    (apis ?? shellApis()).workspaceAppAssistantMentions?.(readPrimaryEnvironmentId(), true) ?? null;
  if (!target) return EMPTY;
  if (!apis && target === cachedTarget) return cachedRoster;
  const seen = new Set<string>();
  const roster: LocalWebAssistant[] = [];
  for (const entry of target.editorRecipients?.length
    ? target.editorRecipients
    : target.assistants) {
    const key = entry.handle.trim().toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    roster.push(entry);
  }
  if (!apis) {
    cachedTarget = target;
    cachedRoster = roster;
  }
  return roster;
}

export function subscribeLocalWebAssistants(listener: () => void, apis = shellApis()) {
  return apis.subscribeWorkspaceAppAssistantMentions?.(listener) ?? (() => {});
}

/**
 * Sends one prompt the person has just reviewed and confirmed. It opens the answer in the chat beside
 * the app through the same path every editor mention uses.
 */
export async function deliverLocalWebMention(
  app: { readonly id: LocalWebId; readonly name: string },
  assistant: LocalWebAssistant,
  prompt: string,
  apis = shellApis(),
): Promise<boolean> {
  const body = prompt.trim().slice(0, MAX_PROMPT);
  const target = apis.workspaceAppAssistantMentions?.(readPrimaryEnvironmentId(), true) ?? null;
  if (!body || !target) return false;
  const deliveryId = randomUUID();
  const decoded = decodeAlwaysOnDiscussionMention({
    handle: assistant.handle,
    deliveryId,
    source: { conversationId: `${app.id}:${deliveryId}`, label: `${app.name} · ${assistant.name}` },
  });
  return target.deliver(app.id, `editor:${app.id}`, {
    ...decoded,
    ...(assistant.editorProvider ? { editorProvider: assistant.editorProvider } : {}),
    prompt: body,
  });
}
