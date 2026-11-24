import { workspaceRpcAppId, type ShellAppEntry } from "@agent-native/shell";
import { resolveWorkspaceAppPath, type MessageId, type RunId } from "@t3tools/contracts";
import { compactDynamicToolOutput } from "@t3tools/shared/toolOutput";
import type { TimelineEntry } from "../../session-logic";

export interface PostTurnAppView {
  readonly appId: string;
  readonly url: string;
}

const APP_TOOL_PATTERN = /(?:^|[.\s_])agent_native_app_(open|call)$/;

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function appOpenNavigatedOrMutated(input: unknown): boolean {
  const record = asRecord(input);
  if (!record) return false;
  return (
    (typeof record.path === "string" && record.path.trim().length > 0) ||
    asRecord(record.navigate) !== undefined ||
    (typeof record.click === "string" && record.click.trim().length > 0) ||
    (typeof record.type === "string" && record.type.trim().length > 0)
  );
}

function resolveNavigationUrl(
  appId: string,
  navigationPath: string,
  appEntries: readonly ShellAppEntry[],
): string | undefined {
  const entry = appEntries.find((candidate) => workspaceRpcAppId(candidate) === appId);
  if (!entry) return undefined;
  try {
    return resolveWorkspaceAppPath(entry.url, navigationPath);
  } catch {
    return undefined;
  }
}

// Tool outputs are immutable once completed, so each is compacted once rather than on every render.
const compactedOutputs = new WeakMap<object, ReturnType<typeof compactDynamicToolOutput>>();
function compactOnce(output: unknown) {
  if (typeof output !== "object" || output === null) return compactDynamicToolOutput(output);
  if (!compactedOutputs.has(output)) compactedOutputs.set(output, compactDynamicToolOutput(output));
  return compactedOutputs.get(output);
}

/** A run still in progress has no final answer yet, so its chip waits until it completes. */
function urlBelongsToApp(appId: string, url: string, appEntries: readonly ShellAppEntry[]) {
  const entry = appEntries.find((candidate) => workspaceRpcAppId(candidate) === appId);
  if (!entry) return false;
  try {
    const page = new URL(url);
    const base = new URL(entry.url);
    const basePath = base.pathname.replace(/\/$/, "");
    return (
      page.origin === base.origin &&
      (page.pathname === basePath || page.pathname.startsWith(`${basePath}/`))
    );
  } catch {
    return false;
  }
}

export function postTurnAppViewsByMessage(
  entries: ReadonlyArray<TimelineEntry>,
  appEntries: readonly ShellAppEntry[],
  activeRunId: RunId | null = null,
): ReadonlyMap<MessageId, PostTurnAppView> {
  const viewByRun = new Map<RunId, PostTurnAppView>();
  const finalAssistantByRun = new Map<RunId, MessageId>();

  for (const entry of entries) {
    if (entry.kind === "message") {
      if (
        entry.message.role === "assistant" &&
        entry.message.runId !== null &&
        entry.message.runId !== activeRunId &&
        !entry.message.streaming
      ) {
        finalAssistantByRun.set(entry.message.runId, entry.message.id);
      }
      continue;
    }
    if (entry.kind !== "work") continue;

    const item = entry.entry.projectedItem?.item ?? entry.entry.structuredPayload;
    if (
      item?.type !== "dynamic_tool" ||
      item.runId === null ||
      item.runId === activeRunId ||
      item.status !== "completed"
    ) {
      continue;
    }
    const match = APP_TOOL_PATTERN.exec(item.toolName ?? item.title ?? "");
    if (!match) continue;
    if (match[1] === "open" && !appOpenNavigatedOrMutated(item.input)) continue;

    const output = compactOnce(item.output);
    if (!output || output.isError) continue;

    if (output.appView) {
      // Only a page inside the named app becomes its chip; anything else would open somewhere else.
      if (urlBelongsToApp(output.appView.app, output.appView.url, appEntries)) {
        viewByRun.set(item.runId, { appId: output.appView.app, url: output.appView.url });
      }
      continue;
    }

    if (output.navigationPath) {
      const inputRecord = asRecord(item.input);
      const appId = typeof inputRecord?.app === "string" ? inputRecord.app : undefined;
      if (!appId) continue;
      const url = resolveNavigationUrl(appId, output.navigationPath, appEntries);
      if (url) viewByRun.set(item.runId, { appId, url });
    }
  }

  const byMessage = new Map<MessageId, PostTurnAppView>();
  for (const [runId, view] of viewByRun) {
    const messageId = finalAssistantByRun.get(runId);
    if (messageId !== undefined) byMessage.set(messageId, view);
  }
  return stableViews(byMessage);
}

const EMPTY_VIEWS: ReadonlyMap<MessageId, PostTurnAppView> = new Map();
let lastViews: ReadonlyMap<MessageId, PostTurnAppView> = EMPTY_VIEWS;

// The timeline recomputes this on every streamed update; handing back the same map while the
// chips are unchanged keeps the context value stable, so assistant rows do not all re-render.
function stableViews(
  next: ReadonlyMap<MessageId, PostTurnAppView>,
): ReadonlyMap<MessageId, PostTurnAppView> {
  if (next.size === 0) return EMPTY_VIEWS;
  if (next.size === lastViews.size) {
    let same = true;
    for (const [messageId, view] of next) {
      const previous = lastViews.get(messageId);
      if (previous?.appId !== view.appId || previous.url !== view.url) {
        same = false;
        break;
      }
    }
    if (same) return lastViews;
  }
  lastViews = next;
  return next;
}
