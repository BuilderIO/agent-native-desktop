import * as Shell from "@agent-native/shell";
import { decodeAlwaysOnDiscussionMention } from "@t3tools/contracts/alwaysOn";
import { type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { msg } from "gt-react";
import { useEffect, useEffectEvent, useState, useSyncExternalStore } from "react";
import { m } from "~/i18n/messages";
import { readPrimaryEnvironmentId } from "~/state/environments";
import { uniqueBlenderAssistants, type BlenderMentionTarget } from "./blenderBridge";
import {
  dbeaverAction,
  dbeaverStatus,
  type DBeaverAssistant,
  type DBeaverPendingMention,
  type DBeaverStatus,
} from "./dbeaverClient";

export const DBEAVER_SELECTION_KEY = "editor:dbeaver";
const DBEAVER_APP_LABEL = msg("DBeaver");
const DBEAVER_SUPPORTED_ASSISTANT_VERSION = "1.1.0";
const MAX_SQL = 6000;
const MAX_QUESTION = 500;
const DBEAVER_DELIVERY_FAILED = msg(
  "Could not deliver this question to the assistant. Please try again.",
);

interface DBeaverShellApis {
  readonly workspaceAppAssistantMentions?: (
    environmentId: EnvironmentId | null,
    editor?: boolean,
  ) => BlenderMentionTarget | null;
  readonly subscribeWorkspaceAppAssistantMentions?: (listener: () => void) => () => void;
}

function shellApis(): DBeaverShellApis {
  return Shell as unknown as DBeaverShellApis;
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
 * Accepts only the fields a SQL-editor question may carry. Anything else the bridge sends, such as a
 * connection name or result rows, is dropped here and never reaches the assistant.
 */
export function parseDBeaverMention(raw: unknown): DBeaverPendingMention | null {
  if (!raw || typeof raw !== "object") return null;
  const item = raw as Record<string, unknown>;
  const deliveryId = text(item.deliveryId, 80);
  const threadId = text(item.threadId, 80);
  const handle = text(item.handle, 80)?.trim();
  const assistantName = text(item.assistantName, 80)?.trim();
  const sql = text(item.sql, MAX_SQL, true);
  const question = item.question === undefined ? "" : text(item.question, MAX_QUESTION);
  const dialect =
    typeof item.dialect === "string" && /^[a-z0-9_.-]{1,40}$/.test(item.dialect)
      ? item.dialect
      : "";
  if (
    !deliveryId ||
    !threadId ||
    !handle ||
    !assistantName ||
    !sql ||
    !sql.trim() ||
    question === null
  ) {
    return null;
  }
  return { deliveryId, threadId, handle, assistantName, sql, dialect, question: question.trim() };
}

/** The whole prompt: fixed framing, the user's question and the selected SQL. Nothing else is added. */
export function buildDBeaverPrompt(mention: DBeaverPendingMention): string {
  const longestRun = Math.max(0, ...(mention.sql.match(/`+/g) ?? []).map((run) => run.length));
  const fence = "`".repeat(Math.max(3, longestRun + 1));
  return [
    `A person selected this SQL in DBeaver${mention.dialect ? ` (${mention.dialect} dialect)` : ""} and asked you about it.`,
    "Answer in plain text. You have no connection, query results or schema, so do not claim to run anything.",
    "",
    `Question: ${mention.question || "Explain this SQL and point out any problems."}`,
    "",
    `${fence}sql`,
    mention.sql,
    fence,
  ].join("\n");
}

/** Delivers one explicit question to the chosen local assistant and writes its reply back to DBeaver. */
export async function deliverDBeaverMention(
  rawMention: unknown,
  options: {
    readonly signal: AbortSignal;
    readonly environmentId?: EnvironmentId | null;
    readonly apis?: DBeaverShellApis;
    readonly postReply?: (payload: {
      readonly deliveryId: string;
      readonly threadId: string;
      readonly text: string;
      readonly assistantName: string;
      readonly error?: boolean;
    }) => Promise<unknown>;
  },
): Promise<boolean> {
  const mention = parseDBeaverMention(rawMention);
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
      await dbeaverAction("post_thread_reply", { ...payload, error: payload.error === true });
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
      text: m(DBEAVER_DELIVERY_FAILED),
      assistantName: mention.assistantName,
      error: true,
    }).catch(() => {});
    return false;
  }
  const decoded = decodeAlwaysOnDiscussionMention({
    handle: assistant.handle,
    deliveryId: mention.deliveryId,
    source: {
      conversationId: `dbeaver:${mention.threadId}`,
      label: `${m(DBEAVER_APP_LABEL)} · ${assistant.name}`,
    },
  });
  if (options.signal.aborted) return false;
  const ok = await target.deliver("dbeaver", DBEAVER_SELECTION_KEY, {
    ...decoded,
    prompt: buildDBeaverPrompt(mention),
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
      text: m(DBEAVER_DELIVERY_FAILED),
      assistantName: assistant.name,
      error: true,
    }).catch(() => {});
  }
  return ok;
}

function rosterKey(
  assistants: readonly { readonly handle: string; readonly name: string }[] | undefined,
): string {
  return JSON.stringify((assistants ?? []).map(({ handle, name }) => [handle, name]));
}

/** While DBeaver runs with the assistant on: keeps its assistant list current and delivers its questions. */
export function useDBeaverBridge(
  status: DBeaverStatus | null,
  onStatus: (next: DBeaverStatus) => void,
) {
  const [assistants, setAssistants] = useState<readonly DBeaverAssistant[]>([]);
  const active = Boolean(
    status?.assistantEnabled &&
    status.running &&
    status.bridge?.ok &&
    status.bridge.modVersion === DBEAVER_SUPPORTED_ASSISTANT_VERSION,
  );
  const handleStatus = useEffectEvent(onStatus);
  // What DBeaver itself reports holding. A restarted DBeaver starts empty, so the roster is re-sent
  // whenever this stops matching instead of trusting that an earlier push still stands.
  const bridgeRoster = rosterKey(status?.bridge?.assistants);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Subscribes to the external shell assistant registry and mirrors the roster into DBeaver.
  useEffect(() => {
    const apis = shellApis();
    const push = () => {
      const target = apis.workspaceAppAssistantMentions?.(readPrimaryEnvironmentId(), true) ?? null;
      const next = uniqueBlenderAssistants(target?.assistants);
      setAssistants(next);
      if (!active) return;
      if (rosterKey(next) === bridgeRoster) return;
      void dbeaverAction("sync_assistants", { assistants: next }).catch(() => {});
    };
    push();
    const unsubscribe = apis.subscribeWorkspaceAppAssistantMentions?.(push);
    return () => {
      unsubscribe?.();
    };
  }, [active, bridgeRoster]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Polls the live loopback bridge for explicit questions while DBeaver is open.
  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    let inFlight = false;
    const tick = async () => {
      if (inFlight || controller.signal.aborted) return;
      inFlight = true;
      try {
        const next = await dbeaverStatus();
        if (controller.signal.aborted) return;
        handleStatus(next);
        if ((next.bridge?.pendingMentionCount ?? 0) > 0) {
          const claimed = await dbeaverAction("claim_pending_mentions");
          const mentions = Array.isArray(claimed.mentions) ? claimed.mentions : [];
          for (const mention of mentions) {
            if (controller.signal.aborted) break;
            await deliverDBeaverMention(mention, { signal: controller.signal });
          }
        }
      } catch {
        // DBeaver may have closed between ticks.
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

let mountedSurfaces = 0;
const surfaceListeners = new Set<() => void>();
const setMountedSurfaces = (delta: number) => {
  mountedSurfaces += delta;
  for (const listener of surfaceListeners) listener();
};

/** The DBeaver surface owns the bridge while it is mounted; the app-level host covers every other moment. */
export function useDBeaverSurfaceClaim() {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Registers this surface with the module-level bridge ownership count.
  useEffect(() => {
    setMountedSurfaces(1);
    return () => setMountedSurfaces(-1);
  }, []);
}

const IDLE_STATUS_MS = 3_000;

function IdleDBeaverBridge() {
  const [status, setStatus] = useState<DBeaverStatus | null>(null);
  useDBeaverBridge(status, setStatus);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Watches the native DBeaver process while no surface is mounted.
  useEffect(() => {
    let cancelled = false;
    const tick = () =>
      void dbeaverStatus()
        .then((next) => {
          if (!cancelled) setStatus(next);
        })
        .catch(() => {});
    tick();
    const timer = window.setInterval(tick, IDLE_STATUS_MS);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, []);
  return null;
}

/** Keeps DBeaver's assistant list and questions flowing when its tab is closed or another app is shown. */
export function DBeaverBridgeHost() {
  const surfaces = useSyncExternalStore(
    (listener) => {
      surfaceListeners.add(listener);
      return () => surfaceListeners.delete(listener);
    },
    () => mountedSurfaces,
    () => 0,
  );
  return surfaces === 0 ? <IdleDBeaverBridge /> : null;
}
