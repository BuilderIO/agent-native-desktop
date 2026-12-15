import * as Shell from "@agent-native/shell";
import { scopedPrompt } from "@agent-native/shell";
import {
  decodeAlwaysOnDiscussionMention,
  type EnvironmentId,
  type ProviderInstanceId,
} from "@t3tools/contracts";
import { msg } from "gt-react";
import { useEffect, useEffectEvent, useRef, useSyncExternalStore } from "react";
import { m } from "~/i18n/messages";
import { readPrimaryEnvironmentId } from "~/state/environments";
import { hasMacTools } from "./library";
import { NO_FINAL_REPLY } from "./editorReply";
import {
  gitAction,
  gitStatus,
  type GitDesktopContext,
  type GitDesktopAgent,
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
// The assistant mention route cuts anything longer, which would drop the closing context tag.
export const MAX_GIT_PROMPT_CHARS = 8_000;

export interface GitAssistant {
  readonly handle: string;
  readonly name: string;
  readonly editorProvider?: ProviderInstanceId | undefined;
}

export interface GitMentionTarget {
  readonly environmentId: EnvironmentId;
  readonly assistants: readonly GitAssistant[];
  readonly editorRecipients?: readonly (GitAssistant & {
    readonly editorProvider: ProviderInstanceId;
  })[];
  readonly deliver: (
    appId: string,
    appKey: string,
    mention: ReturnType<typeof decodeAlwaysOnDiscussionMention> & {
      readonly prompt: string;
      readonly editorProvider?: ProviderInstanceId;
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

/** Every agent the person could address: named assistants and connected local providers. */
export function gitRecipients(target: GitMentionTarget | null): readonly GitAssistant[] {
  if (!target) return [];
  const seen = new Set<string>();
  const recipients: GitAssistant[] = [];
  for (const entry of [...target.assistants, ...(target.editorRecipients ?? [])].slice(0, 32)) {
    const handle = clean(entry.handle, 80);
    const name = clean(entry.name, 48);
    if (!handle || !name || name.includes("@") || seen.has(handle)) continue;
    seen.add(handle);
    recipients.push({
      handle,
      name,
      ...(entry.editorProvider ? { editorProvider: entry.editorProvider } : {}),
    });
  }
  return recipients;
}

const rosterCache = new WeakMap<object, readonly GitAssistant[]>();

function cachedRecipients(target: GitMentionTarget | null) {
  if (!target) return NO_RECIPIENTS;
  const known = rosterCache.get(target);
  if (known) return known;
  const next = gitRecipients(target);
  rosterCache.set(target, next);
  return next;
}

const NO_RECIPIENTS: readonly GitAssistant[] = [];

function readRecipients(shellApis: GitShellApis = defaultShellApis()) {
  return cachedRecipients(
    shellApis.workspaceAppAssistantMentions?.(readPrimaryEnvironmentId(), true) ?? null,
  );
}

const findingsInstruction =
  'Answer the question first. Then report line-specific findings only for lines in this diff: end your reply with one fenced ```json block shaped {"findings":[{"filePath":"<repo-relative path>","side":"new"|"old","line":<number>,"severity":"info"|"warning"|"error","title":"<short>","body":"<what and why>"}]}, or an empty list. Findings stay on this computer; nothing is posted to GitHub.';

function revisionLines(selection: GitDesktopSelection) {
  const { revision } = selection;
  return [
    `Repository: ${selection.repoName}`,
    `Branch: ${revision.branch ?? "(detached)"}`,
    `HEAD: ${revision.headSha}`,
    revision.commitSha ? `Commit: ${revision.commitSha}` : "Working tree changes",
    ...(revision.blobSha ? [`File object: ${revision.blobSha}`] : []),
  ];
}

/**
 * Builds the prompt inside `MAX_GIT_PROMPT_CHARS`. The question and the exact revision are
 * never cut; the diff text is shortened, and the prompt says so, when it does not fit.
 */
function fitPrompt(
  message: string,
  label: string,
  header: readonly string[],
  body: string,
  shortened: boolean,
) {
  const build = (text: string, cut: boolean) =>
    scopedPrompt(
      message,
      label,
      [...header, ...(cut || shortened ? ["(diff text was shortened)"] : []), "", text].join("\n"),
    );
  let lines = body.split("\n");
  let prompt = build(body, false);
  while (prompt.length > MAX_GIT_PROMPT_CHARS && lines.length > 1) {
    lines = lines.slice(0, Math.max(1, Math.floor(lines.length * 0.8)));
    prompt = build(lines.join("\n"), true);
  }
  if (prompt.length > MAX_GIT_PROMPT_CHARS) {
    // One very long line: cut characters until the closing context tag fits.
    let text = lines[0] ?? "";
    while (prompt.length > MAX_GIT_PROMPT_CHARS && text.length > 0) {
      text = text.slice(0, Math.floor(text.length * 0.8));
      prompt = build(text, true);
    }
  }
  return prompt;
}

const fullTextHint =
  "If the diff below looks cut off, call agent_native_git_context for its full text. It returns only this shared diff and ends when the repository, selection or revision changes or the review closes.";

export function buildGitPrompt(request: GitDesktopRequest, withTool = true): string | null {
  const hint = withTool ? fullTextHint + " " : "";
  const selection = request.selection;
  if (request.kind !== "review-since-last-pass" && selection) {
    const question = request.question?.trim();
    if (!question) return null;
    const lines =
      selection.startLine === selection.endLine
        ? `line ${selection.startLine}`
        : `lines ${selection.startLine}-${selection.endLine}`;
    const subject = selection.kind === "line" ? `${lines} (${selection.side} side)` : "this hunk";
    const message = `${question}\n\nAbout ${subject} of ${selection.filePath} in ${selection.repoName}. ${hint}${findingsInstruction}`;
    return fitPrompt(
      message,
      "Selected diff",
      [...revisionLines(selection), `File: ${selection.filePath}`, `Hunk: ${selection.hunkHeader}`],
      selection.hunkText,
      selection.truncated,
    );
  }
  const review = request.review;
  if (request.kind === "review-since-last-pass" && review) {
    if (review.files.length === 0) return null;
    const scope =
      review.mode === "since-last-pass"
        ? "Review only what changed since the last agent pass."
        : "Review all current changes.";
    const message = `${scope} ${review.note ? `${review.note} ` : ""}${hint}${findingsInstruction}`;
    return fitPrompt(
      message,
      "Changes to review",
      [
        `Repository: ${request.repoName}`,
        `Files: ${review.files.map((file) => `${file.status} ${file.path}`).join(", ")}`,
      ],
      review.patch,
      review.truncated,
    );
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

export type GitDelivery =
  | { readonly delivered: true }
  | { readonly delivered: false; readonly reason: string };

export interface DeliverOptions {
  readonly signal: AbortSignal;
  readonly environmentId?: EnvironmentId | null;
  readonly shellApis?: GitShellApis;
  readonly act?: typeof gitAction;
  /** The agent for requests that carry none, such as review since the last pass. */
  readonly agentHandle?: string | undefined;
}

const staleDelivery = (error: unknown) =>
  error instanceof Error && /\(409\)|\(404\)/.test(error.message);

/**
 * Hands one request to the one agent the person chose and records its line findings locally.
 * A missing or disconnected agent fails the request out loud; nothing else is tried.
 */
export async function deliverGitRequest(
  request: GitDesktopRequest,
  options: DeliverOptions,
): Promise<GitDelivery> {
  const shellApis = options.shellApis ?? defaultShellApis();
  const act = options.act ?? gitAction;
  const asked = request.kind !== "review-since-last-pass";
  const report = async (status: "delivered" | "answered" | "failed", reason?: string) => {
    if (!asked) return true;
    try {
      await act("report_request", { id: request.id, status, ...(reason ? { reason } : {}) });
      return true;
    } catch (error) {
      // The person withdrew the question while it was on its way.
      if (staleDelivery(error)) return false;
      return true;
    }
  };
  const fail = async (reason: string): Promise<GitDelivery> => {
    await report("failed", reason);
    return { delivered: false, reason };
  };

  const target =
    shellApis.workspaceAppAssistantMentions?.(
      options.environmentId ?? readPrimaryEnvironmentId(),
      true,
    ) ?? null;
  if (!target) return fail(m(msg("Agent Native is not ready to reach your agents yet.")));
  const wanted = request.agent ?? (options.agentHandle ? { handle: options.agentHandle } : null);
  if (!wanted) return fail(m(msg("Choose an agent first.")));
  const assistant = gitRecipients(target).find((entry) => entry.handle === wanted.handle);
  const name = request.agent?.name ?? assistant?.name ?? m(msg("The agent"));
  if (!assistant) {
    return fail(
      m(msg("{name} is no longer connected. Nothing was sent to another agent.", { name })),
    );
  }
  const prompt = buildGitPrompt(request, !assistant.editorProvider);
  if (!prompt) return fail(m(msg("There was nothing to send.")));

  const decoded = decodeAlwaysOnDiscussionMention({
    handle: assistant.handle,
    deliveryId: request.id,
    source: {
      conversationId: `git:${request.id}`.slice(0, 240),
      label: `${m(GIT_APP_LABEL)} · ${assistant.name}`,
    },
  });
  // The chat reads the full diff through MCP, so the share must exist before its first turn.
  const captured =
    request.selection || assistant.editorProvider
      ? null
      : await act("get_head", { tree: true }).then(
          (head) => ({
            headSha: typeof head.headSha === "string" ? head.headSha : null,
            treeSha: typeof head.treeSha === "string" ? head.treeSha : null,
          }),
          () => null,
        );
  if (options.signal.aborted) return { delivered: false, reason: m(msg("Cancelled.")) };
  if (assistant.editorProvider) clearGitShares();
  else shareGitRequest(decoded.source.conversationId, request, captured);
  const revoke = () => dropGitShare(decoded.source.conversationId);
  options.signal.addEventListener("abort", revoke, { once: true });
  let ok = false;
  try {
    ok = await target.deliver(GIT_APP_ID, GIT_SELECTION_KEY, {
      ...decoded,
      prompt,
      ...(assistant.editorProvider ? { editorProvider: assistant.editorProvider } : {}),
      response: {
        signal: options.signal,
        send(text: string) {
          if (options.signal.aborted) return;
          if (text === NO_FINAL_REPLY) {
            void report("failed", m(msg("The agent did not finish. Check its conversation.")));
            return;
          }
          const findings = parseGitFindings(text);
          void (async () => {
            if (findings.length > 0) {
              await act("add_findings", {
                findings,
                repoPath: request.repoPath,
                ...(asked ? { requestId: request.id } : {}),
              }).catch(() => {});
            }
            await report("answered");
          })();
        },
      },
    });
  } catch {
    revoke();
    return fail(m(msg("Agent Native could not reach {name}. Nothing was sent.", { name })));
  }
  if (!ok) {
    revoke();
    return fail(m(msg("Agent Native could not reach {name}. Nothing was sent.", { name })));
  }
  // A question the person withdrew in the meantime stays withdrawn.
  if (!(await report("delivered"))) {
    revoke();
    return { delivered: false, reason: m(msg("Cancelled.")) };
  }
  // A review pass counts only once the assistant actually has the diff.
  if (request.kind === "review-since-last-pass") {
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
  return { delivered: true };
}

const deliveryListeners = new Set<() => void>();
let latestDelivery: (GitDelivery & { readonly at: number }) | null = null;

function noteDelivery(result: GitDelivery) {
  latestDelivery = { ...result, at: Date.now() };
  for (const listener of deliveryListeners) listener();
}

function subscribeGitDeliveries(listener: () => void) {
  deliveryListeners.add(listener);
  return () => deliveryListeners.delete(listener);
}

const latestGitDelivery = () => latestDelivery;

export interface GitHostDeps {
  readonly status: () => Promise<GitDesktopStatus>;
  readonly act: typeof gitAction;
  readonly shellApis?: GitShellApis;
  readonly environmentId?: () => EnvironmentId | null;
}

/**
 * One consumer of the app's outbox for the whole window. It runs whether or not the Agent
 * Native Git tab is mounted, so a question asked in the fork is never left waiting on a tab.
 */
export function createGitDesktopHost(deps: GitHostDeps) {
  const shellApis = deps.shellApis ?? defaultShellApis();
  const live = new Map<string, AbortController>();
  let lastRoster = "";
  let lastPublished = 0;
  let disposed = false;

  const roster = (): readonly GitDesktopAgent[] =>
    readRecipients(shellApis).map(({ handle, name }) => ({ handle, name }));

  async function publishRoster() {
    const agents = roster();
    const key = JSON.stringify(agents);
    // The app drops a roster it has not heard again within seconds, so refresh it often.
    if (key === lastRoster && Date.now() - lastPublished < 3_000) return;
    lastRoster = key;
    lastPublished = Date.now();
    await deps.act("set_agents", { agents });
  }

  async function deliver(request: GitDesktopRequest) {
    const controller = new AbortController();
    live.set(request.id, controller);
    try {
      noteDelivery(
        await deliverGitRequest(request, {
          signal: controller.signal,
          environmentId: deps.environmentId?.() ?? null,
          shellApis,
          act: deps.act,
        }),
      );
    } finally {
      // Keep the controller until the reply is seen so a late cancel still aborts the watch.
      setTimeout(() => live.delete(request.id), 11 * 60_000);
    }
  }

  /** Returns how long to wait before the next tick. */
  async function tick(): Promise<number> {
    if (disposed) return 15_000;
    let status: GitDesktopStatus;
    try {
      status = await deps.status();
    } catch {
      return 15_000;
    }
    reconcileGitShares(status.running && !status.outdated ? status.bridge : null);
    if (!status.installed) return 15_000;
    if (!status.running || !status.bridge) return 4_000;
    if (status.outdated) return 4_000;
    try {
      await publishRoster();
      for (const id of status.bridge.cancelled ?? []) live.get(id)?.abort();
      if (status.bridge.pendingRequests > 0) {
        const claimed = await deps.act("claim_requests");
        const requests = Array.isArray(claimed.requests)
          ? (claimed.requests as readonly GitDesktopRequest[])
          : [];
        for (const request of requests) void deliver(request);
      }
    } catch {
      // The app may have closed between ticks.
    }
    return 1_500;
  }

  return {
    tick,
    dispose() {
      disposed = true;
      for (const controller of live.values()) controller.abort();
      live.clear();
    },
  };
}

/** Starts the window-wide host on supported Macs. Mount it once, outside any tab. */
export function useGitDesktopHost() {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Pumps the live loopback app's outbox for the whole window, independent of any tab.
  useEffect(() => {
    if (!hasMacTools) return;
    const host = createGitDesktopHost({
      status: gitStatus,
      act: gitAction,
      environmentId: readPrimaryEnvironmentId,
    });
    let timer: number | undefined;
    let stopped = false;
    const loop = async () => {
      const wait = await host.tick();
      if (!stopped) timer = window.setTimeout(() => void loop(), wait);
    };
    void loop();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
      host.dispose();
    };
  }, []);
}

/** Keeps the tab's chip and status fresh. Claiming questions is the host's job, not the tab's. */
export function useGitDesktopBridge(
  status: GitDesktopStatus | null,
  shareSelection: boolean,
  onStatus: (next: GitDesktopStatus) => void,
) {
  // The assistant roster lives in the shell, so read it as an external store.
  const recipients = useSyncExternalStore(
    (listener) =>
      defaultShellApis().subscribeWorkspaceAppAssistantMentions?.(listener) ?? (() => {}),
    () => readRecipients(),
  );
  const delivery = useSyncExternalStore(subscribeGitDeliveries, latestGitDelivery);
  const active = Boolean(status?.running && status.bridge);
  const handleStatus = useEffectEvent(onStatus);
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

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Polls the live loopback bridge while mounted so findings and the open repository stay current.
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
        if (!controller.signal.aborted) handleStatus(next);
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

  return { recipients, delivery };
}
