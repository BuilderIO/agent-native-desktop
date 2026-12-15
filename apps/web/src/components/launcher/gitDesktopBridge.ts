import * as Shell from "@agent-native/shell";
import { decodeAlwaysOnDiscussionMention, type EnvironmentId } from "@t3tools/contracts";
import { msg } from "gt-react";
import { useEffect, useEffectEvent, useRef, useSyncExternalStore } from "react";
import { m } from "~/i18n/messages";
import { readPrimaryEnvironmentId } from "~/state/environments";
import {
  gitAction,
  gitStatus,
  type GitDesktopContext,
  type GitDesktopRequest,
  type GitDesktopSelection,
  type GitDesktopStatus,
} from "./gitDesktopClient";
import {
  clearGitShares,
  confirmGitReview,
  dropGitShare,
  reconcileGitShares,
  shareGitRequest,
} from "./gitReviewShare";

export const GIT_SELECTION_KEY = "editor:agent-native-git";
const GIT_APP_ID = "agent-native-git";
const GIT_APP_LABEL = msg("Agent Native Git");
const maxPromptChars = 64_000;

export interface GitAssistant {
  readonly handle: string;
  readonly name: string;
}

export interface GitMentionTarget {
  readonly environmentId: EnvironmentId;
  readonly assistants: readonly GitAssistant[];
  readonly deliver: (
    appId: string,
    appKey: string,
    mention: ReturnType<typeof decodeAlwaysOnDiscussionMention> & {
      readonly prompt: string;
      readonly response?: {
        readonly signal: AbortSignal;
        readonly send: (text: string) => void;
      };
    },
  ) => Promise<boolean>;
}

export interface GitShellApis {
  readonly publishAppSelection?: (
    key: string,
    appId: string,
    appName: string,
    value: unknown,
  ) => void;
  readonly workspaceAppAssistantMentions?: (
    environmentId: EnvironmentId | null,
    editor?: boolean,
  ) => GitMentionTarget | null;
  readonly subscribeWorkspaceAppAssistantMentions?: (listener: () => void) => () => void;
}

function defaultShellApis(): GitShellApis {
  return Shell as unknown as GitShellApis;
}

function clean(value: unknown, max: number): string {
  if (typeof value !== "string") return "";
  if (/[\p{Cc}\p{Cf}]/u.test(value)) return "";
  const trimmed = value.trim();
  return trimmed.length <= max ? trimmed : trimmed.slice(0, max);
}

/** Claude when the roster has it, otherwise the first assistant. */
export function pickGitAssistant(roster: readonly GitAssistant[]): GitAssistant | null {
  const usable = roster
    .slice(0, 32)
    .map((entry) => ({ handle: clean(entry.handle, 80), name: clean(entry.name, 80) }))
    .filter((entry) => entry.handle && entry.name);
  return usable.find((entry) => /claude/i.test(entry.name)) ?? usable[0] ?? null;
}

/** Same encoding the web chat panel uses, so the thread shows the diff as context. */
function withContext(message: string, label: string, context: string) {
  const escape = (text: string) =>
    text.replaceAll("&", "&amp;").replace(/<(?=\/?context\b)/gi, "&lt;");
  return `${escape(message)}\n\n<context data-agentkit-context-encoding="entities-v1">\n${escape(`${label}\n${context}`)}\n</context>`;
}

const findingsInstruction =
  'Report line-specific findings only for lines in this diff. End your reply with one fenced ```json block shaped {"findings":[{"filePath":"<repo-relative path>","side":"new"|"old","line":<number>,"severity":"info"|"warning"|"error","title":"<short>","body":"<what and why>"}]}, or an empty list. Findings stay on this computer; nothing is posted to GitHub.';

const fullTextHint =
  "If the diff below looks cut off, call agent_native_git_context for its full text. It returns only this shared diff and ends when the repository, selection or revision changes or the review closes.";

export function buildGitPrompt(request: GitDesktopRequest): string | null {
  const selection = request.selection;
  if (request.kind !== "review-since-last-pass" && selection) {
    const lines =
      selection.startLine === selection.endLine
        ? `line ${selection.startLine}`
        : `lines ${selection.startLine}-${selection.endLine}`;
    const subject = selection.kind === "line" ? `${lines} (${selection.side} side)` : "this hunk";
    const message = `Review ${subject} of ${selection.filePath} in ${selection.repoName}. Explain what it changes, then point out bugs, risks and missing tests. ${fullTextHint} ${findingsInstruction}`;
    const context = [
      `Repository: ${selection.repoName}`,
      `Branch: ${selection.revision.branch ?? "(detached)"}`,
      `HEAD: ${selection.revision.headSha}`,
      selection.revision.commitSha
        ? `Commit: ${selection.revision.commitSha}`
        : "Working tree changes",
      `File: ${selection.filePath}`,
      `Hunk: ${selection.hunkHeader}`,
      ...(selection.truncated ? ["(hunk text was shortened)"] : []),
      "",
      selection.hunkText,
    ].join("\n");
    return withContext(message, "Selected diff", context).slice(0, maxPromptChars);
  }
  const review = request.review;
  if (request.kind === "review-since-last-pass" && review) {
    if (review.files.length === 0) return null;
    const scope =
      review.mode === "since-last-pass"
        ? "Review only what changed since the last agent pass."
        : "Review all current changes.";
    const message = `${scope} ${review.note ? `${review.note} ` : ""}${fullTextHint} ${findingsInstruction}`;
    const context = [
      `Repository: ${request.repoName}`,
      `Files: ${review.files.map((file) => `${file.status} ${file.path}`).join(", ")}`,
      ...(review.truncated ? ["(patch was shortened)"] : []),
      "",
      review.patch,
    ].join("\n");
    return withContext(message, "Changes to review", context).slice(0, maxPromptChars);
  }
  return null;
}

export interface ParsedFinding {
  readonly filePath: string;
  readonly side: "old" | "new";
  readonly line: number;
  readonly severity: "info" | "warning" | "error";
  readonly title: string;
  readonly body: string;
}

/** Reads the last fenced json block of a reply; the bridge still validates every finding. */
export function parseGitFindings(reply: string): readonly Record<string, unknown>[] {
  const blocks = [...reply.matchAll(/```json\s*([\s\S]*?)```/g)];
  const last = blocks.at(-1)?.[1];
  if (!last) return [];
  try {
    const parsed = JSON.parse(last) as { findings?: unknown };
    return Array.isArray(parsed.findings)
      ? parsed.findings
          .filter((item): item is Record<string, unknown> => !!item && typeof item === "object")
          .slice(0, 100)
      : [];
  } catch {
    return [];
  }
}

/** Bounded, inert chip metadata; the hunk text itself travels in the message. */
export function gitSelectionChip(selection: GitDesktopSelection | null | undefined) {
  if (!selection) return null;
  const file = selection.filePath.split("/").at(-1) ?? selection.filePath;
  const lines =
    selection.startLine === selection.endLine
      ? `${selection.startLine}`
      : `${selection.startLine}-${selection.endLine}`;
  const metadata: Record<string, string | number | boolean> = {
    repository: clean(selection.repoName, 120) || "repository",
    file: clean(selection.filePath, 256),
    side: selection.side,
    startLine: selection.startLine,
    endLine: selection.endLine,
    revision: selection.revision.headSha.slice(0, 12),
  };
  if (selection.revision.branch) metadata.branch = clean(selection.revision.branch, 120);
  return {
    id: `${selection.kind}:${selection.filePath}:${selection.hunkHeader}:${lines}`.slice(0, 256),
    title: clean(`${file}:${lines}`, 200) || file,
    documentId: `git:${clean(selection.repoName, 120)}@${selection.revision.headSha.slice(0, 12)}`,
    kind: selection.kind,
    metadata,
  };
}

export function publishGitSelection(
  selection: GitDesktopSelection | null,
  shellApis: GitShellApis = defaultShellApis(),
) {
  shellApis.publishAppSelection?.(
    GIT_SELECTION_KEY,
    GIT_APP_ID,
    m(GIT_APP_LABEL),
    gitSelectionChip(selection),
  );
}

/** Hands one request to the chosen assistant and records its line findings locally. */
export async function deliverGitRequest(
  request: GitDesktopRequest,
  options: {
    readonly signal: AbortSignal;
    readonly environmentId?: EnvironmentId | null;
    readonly shellApis?: GitShellApis;
    readonly act?: typeof gitAction;
  },
): Promise<boolean> {
  const shellApis = options.shellApis ?? defaultShellApis();
  const act = options.act ?? gitAction;
  const target =
    shellApis.workspaceAppAssistantMentions?.(
      options.environmentId ?? readPrimaryEnvironmentId(),
      true,
    ) ?? null;
  const assistant = target ? pickGitAssistant(target.assistants) : null;
  const prompt = buildGitPrompt(request);
  if (!target || !assistant || !prompt) return false;

  const decoded = decodeAlwaysOnDiscussionMention({
    handle: assistant.handle,
    deliveryId: request.id,
    source: {
      conversationId: `git:${request.id}`.slice(0, 240),
      label: `${m(GIT_APP_LABEL)} · ${assistant.name}`,
    },
  });
  const revisionKey = request.selection?.revision.headSha;
  // The chat reads the full diff through MCP, so the share must exist before its first turn.
  const captured = request.selection
    ? null
    : await act("get_head", { tree: true }).then(
        (head) => ({
          headSha: typeof head.headSha === "string" ? head.headSha : null,
          treeSha: typeof head.treeSha === "string" ? head.treeSha : null,
        }),
        () => null,
      );
  shareGitRequest(decoded.source.conversationId, request, captured);
  const ok = await target
    .deliver(GIT_APP_ID, GIT_SELECTION_KEY, {
      ...decoded,
      prompt,
      response: {
        signal: options.signal,
        send(text: string) {
          if (options.signal.aborted) return;
          const findings = parseGitFindings(text);
          if (findings.length === 0) return;
          void act("add_findings", {
            findings,
            repoPath: request.repoPath,
            ...(revisionKey ? { revisionKey } : {}),
          }).catch(() => {});
        },
      },
    })
    .catch((error: unknown) => {
      dropGitShare(decoded.source.conversationId);
      throw error;
    });
  if (!ok) dropGitShare(decoded.source.conversationId);
  // A review pass counts only once the assistant actually has the diff.
  if (ok && request.kind === "review-since-last-pass") {
    const marked = await act("mark_reviewed", { requestId: request.id }).then(
      () => true,
      () => false,
    );
    const pass = marked
      ? await act("get_context").then(
          (context) => (context.lastPass ?? null) as GitDesktopContext["lastPass"],
          () => null,
        )
      : null;
    confirmGitReview(decoded.source.conversationId, pass);
  }
  return ok;
}

/** Keeps the chip and queued "Ask agent" requests from the fork flowing while the tab is open. */
export function useGitDesktopBridge(
  status: GitDesktopStatus | null,
  shareSelection: boolean,
  onStatus: (next: GitDesktopStatus) => void,
  onDelivery?: (delivered: boolean) => void,
) {
  // The assistant roster lives in the shell, so read it as an external store.
  const assistantName = useSyncExternalStore(
    (listener) =>
      defaultShellApis().subscribeWorkspaceAppAssistantMentions?.(listener) ?? (() => {}),
    () => {
      const target =
        defaultShellApis().workspaceAppAssistantMentions?.(readPrimaryEnvironmentId(), true) ??
        null;
      return target ? (pickGitAssistant(target.assistants)?.name ?? null) : null;
    },
  );
  const active = Boolean(status?.running && status.bridge);
  const handleStatus = useEffectEvent(onStatus);
  const handleDelivery = useEffectEvent((delivered: boolean) => onDelivery?.(delivered));
  const selection = status?.bridge?.selection ?? null;
  const lastChip = useRef("");

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Syncs the opted-in diff selection with the external shell selection registry while mounted.
  useEffect(() => {
    if (!active || !shareSelection) {
      publishGitSelection(null);
      lastChip.current = "";
      return;
    }
    const key = JSON.stringify(selection);
    if (key !== lastChip.current) {
      lastChip.current = key;
      publishGitSelection(selection);
    }
    return () => {
      publishGitSelection(null);
      lastChip.current = "";
    };
  }, [active, shareSelection, selection]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Polls the live loopback bridge while mounted for queued ask-agent requests.
  useEffect(() => {
    if (!active) {
      clearGitShares();
      return;
    }
    const controller = new AbortController();
    let inFlight = false;
    const tick = async () => {
      if (inFlight || controller.signal.aborted) return;
      inFlight = true;
      try {
        const next = await gitStatus();
        if (!controller.signal.aborted) {
          handleStatus(next);
          reconcileGitShares(next.running ? next.bridge : null);
          if (next.running && (next.bridge?.pendingRequests ?? 0) > 0) {
            const claimed = await gitAction("claim_requests");
            const requests = Array.isArray(claimed.requests)
              ? (claimed.requests as readonly GitDesktopRequest[])
              : [];
            for (const request of requests) {
              if (controller.signal.aborted) break;
              handleDelivery(await deliverGitRequest(request, { signal: controller.signal }));
            }
          }
        }
      } catch {
        // The app may have closed between ticks.
      }
      inFlight = false;
    };
    const timer = window.setInterval(() => void tick(), 1_500);
    return () => {
      controller.abort();
      window.clearInterval(timer);
      clearGitShares();
    };
  }, [active]);

  return { assistantName };
}
