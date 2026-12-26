import * as Shell from "@agent-native/shell";
import { decodeAlwaysOnDiscussionMention } from "@t3tools/contracts/alwaysOn";
import { type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { type ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { msg } from "gt-react";
import { m } from "~/i18n/messages";
import { randomUUID } from "~/lib/utils";
import { readPrimaryEnvironmentId } from "~/state/environments";

export const CODE_SERVER_APP_KEY = "editor:code-server";
export const MAX_PROMPT = 7_500;
const MAX_SELECTION = 8_000;

interface CodeServerSelectionEvent {
  readonly id: string;
  readonly action: string;
  readonly selection: string;
}

interface LocalWebSelectionBridge {
  readonly onLocalWebSelection?: (
    listener: (event: CodeServerSelectionEvent) => void,
  ) => () => void;
}

export interface CodeServerAssistantOption {
  readonly handle: string;
  readonly name: string;
  readonly editorProvider?: ProviderInstanceId;
}

export interface CodeServerResponse {
  readonly signal: AbortSignal;
  readonly send: (text: string) => void;
}

interface MentionTarget {
  readonly assistants: readonly CodeServerAssistantOption[];
  readonly editorRecipients?: readonly CodeServerAssistantOption[];
  readonly deliver: (
    appId: string,
    appKey: string,
    mention: ReturnType<typeof decodeAlwaysOnDiscussionMention> & {
      readonly prompt: string;
      readonly response?: CodeServerResponse;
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

function shellApis(): ShellMentionApis {
  return Shell as unknown as ShellMentionApis;
}

const EMPTY_ROSTER: readonly CodeServerAssistantOption[] = [];
let cachedTarget: MentionTarget | null = null;
let cachedRoster: readonly CodeServerAssistantOption[] = EMPTY_ROSTER;

export function codeServerAssistantRoster(
  environmentId = readPrimaryEnvironmentId(),
  apis?: ShellMentionApis,
): readonly CodeServerAssistantOption[] {
  const target = (apis ?? shellApis()).workspaceAppAssistantMentions?.(environmentId, true) ?? null;
  if (!target) return EMPTY_ROSTER;
  if (!apis && target === cachedTarget) return cachedRoster;
  const raw =
    target.editorRecipients && target.editorRecipients.length > 0
      ? target.editorRecipients
      : target.assistants;
  const seen = new Set<string>();
  const out: CodeServerAssistantOption[] = [];
  for (const entry of raw) {
    const key = entry.handle.trim().toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(entry);
  }
  if (!apis) {
    cachedTarget = target;
    cachedRoster = out;
  }
  return out;
}

export function subscribeCodeServerAssistants(listener: () => void, apis = shellApis()) {
  return apis.subscribeWorkspaceAppAssistantMentions?.(listener) ?? (() => {});
}

function defaultSelectionBridge(): LocalWebSelectionBridge | undefined {
  return (globalThis as typeof globalThis & { launcherPackages?: LocalWebSelectionBridge })
    .launcherPackages;
}

export function subscribeCodeServerSelection(
  listener: (event: { readonly action: string; readonly selection: string }) => void,
  bridge: LocalWebSelectionBridge | undefined = defaultSelectionBridge(),
): () => void {
  const subscribe = bridge?.onLocalWebSelection;
  if (!subscribe) return () => {};
  return subscribe((event) => {
    if (event.id !== "code-server") return;
    const selection = event.selection.trim().slice(0, MAX_SELECTION);
    if (!selection) return;
    listener({ action: event.action, selection });
  });
}

function markdownFence(snippet: string): string {
  const runs = snippet.match(/`+/g);
  const longest = runs ? Math.max(...runs.map((run) => run.length)) : 0;
  return "`".repeat(Math.max(3, longest + 1));
}

export function formatCodeServerSelectionPrompt(action: string, selection: string): string {
  const snippet = selection.trim().slice(0, MAX_SELECTION);
  if (!snippet) return "";
  const lead =
    action === "explain"
      ? "Explain this selection:"
      : action === "review"
        ? "Review this selection for bugs or edge cases:"
        : "Regarding this selection:";
  const fence = markdownFence(snippet);
  const overhead = lead.length + fence.length * 2 + 4;
  const body = snippet.slice(0, Math.max(0, MAX_PROMPT - overhead));
  return `${lead}\n\n${fence}\n${body}\n${fence}`;
}

export function readCodeTheme(selection: string) {
  try {
    const theme: unknown = JSON.parse(selection);
    if (
      !theme ||
      typeof theme !== "object" ||
      !("background" in theme) ||
      !("foreground" in theme) ||
      !("dark" in theme)
    )
      return;
    const { background, foreground, dark } = theme;
    const color = /^#[a-f0-9]{6}([a-f0-9]{2})?$/i;
    if (
      typeof background !== "string" ||
      !color.test(background) ||
      typeof foreground !== "string" ||
      !color.test(foreground) ||
      typeof dark !== "boolean"
    )
      return;
    return { background, foreground, dark };
  } catch {
    return;
  }
}

export interface CodeReview {
  readonly requestId: string;
  readonly provider: "Claude" | "ChatGPT";
}

export function readCodeDraft(selection: string, review = false) {
  try {
    const draft: unknown = JSON.parse(selection);
    if (
      !draft ||
      typeof draft !== "object" ||
      !("location" in draft) ||
      !("question" in draft) ||
      !("code" in draft)
    )
      return;
    const { location, question, code } = draft;
    if (
      typeof location !== "string" ||
      !/^[^/\\\r\n]+:\d+(-\d+)?$/.test(location) ||
      typeof question !== "string" ||
      !question.trim() ||
      typeof code !== "string" ||
      !code.trim()
    )
      return;
    let route: CodeReview | undefined;
    if (review) {
      if (
        !("requestId" in draft) ||
        typeof draft.requestId !== "string" ||
        !/^[a-f0-9-]{36}$/.test(draft.requestId) ||
        !("provider" in draft) ||
        (draft.provider !== "Claude" && draft.provider !== "ChatGPT")
      )
        return;
      route = { requestId: draft.requestId, provider: draft.provider };
    }
    return { location, question, code, route };
  } catch {
    return;
  }
}

// Only an unambiguous complete block is a proposal. Plain text, tool output and
// multiple alternatives remain in chat.
export function reviewReplacement(answer: string) {
  const block = /^(`{3,})[^\r\n`]*\r?\n([\s\S]*?)\r?\n\1$/.exec(answer.trim());
  if (!block || !block[2]?.trim() || /^\s*`{3,}/m.test(block[2])) return "";
  return block[2];
}

export function withCodeSelection(
  question: string,
  context?: { location: string; code: string; route?: CodeReview | undefined },
) {
  if (!context) return question;
  const fence = markdownFence(context.code);
  return (
    (context.route
      ? "Propose an edit only. Do not use tools or edit files. Return exactly one fenced code block replacing the entire excerpt, preserving indentation and removing the addressed review note.\n\n"
      : "") +
    question.trim() +
    "\n\n" +
    context.location +
    "\n" +
    fence +
    "\n" +
    context.code +
    "\n" +
    fence
  );
}

export function folderBasename(projectPath: string | undefined): string {
  if (!projectPath) return "";
  const trimmed = projectPath.replace(/\/+$/, "");
  const index = trimmed.lastIndexOf("/");
  return index >= 0 ? trimmed.slice(index + 1) : trimmed;
}

export function buildCodeServerPrompt(question: string, projectPath?: string): string {
  const body = question.trim().slice(0, MAX_PROMPT);
  const folder = folderBasename(projectPath);
  if (!folder) return body;
  return `Working in Code OSS project "${folder}":\n\n${body}`.slice(0, MAX_PROMPT + 200);
}

export async function deliverCodeServerMention(
  assistant: CodeServerAssistantOption,
  question: string,
  options?: {
    readonly projectPath?: string;
    readonly environmentId?: EnvironmentId | null;
    readonly deliveryId?: string;
    readonly response?: CodeServerResponse;
    readonly apis?: ShellMentionApis;
  },
): Promise<boolean> {
  const prompt = buildCodeServerPrompt(question, options?.projectPath);
  if (!prompt.trim()) return false;
  const apis = options?.apis ?? shellApis();
  const target =
    apis.workspaceAppAssistantMentions?.(
      options?.environmentId ?? readPrimaryEnvironmentId(),
      true,
    ) ?? null;
  if (!target) return false;
  const deliveryId = options?.deliveryId ?? randomUUID();
  const folder = folderBasename(options?.projectPath) || "workspace";
  const decoded = decodeAlwaysOnDiscussionMention({
    handle: assistant.handle,
    deliveryId,
    source: {
      conversationId: `code-server:${folder}`,
      label: m(msg`VS Code (OSS) · ${{ name: assistant.name }}`),
    },
  });
  return target.deliver("code-server", CODE_SERVER_APP_KEY, {
    ...decoded,
    ...(options?.response ? { response: options.response } : {}),
    ...(assistant.editorProvider ? { editorProvider: assistant.editorProvider } : {}),
    prompt,
  });
}
