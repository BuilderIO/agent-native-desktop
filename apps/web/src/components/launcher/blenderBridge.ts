import * as Shell from "@agent-native/shell";
import { decodeAlwaysOnDiscussionMention, type EnvironmentId } from "@t3tools/contracts";
import { msg } from "gt-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { m } from "~/i18n/messages";
import { readPrimaryEnvironmentId } from "~/state/environments";
import {
  blenderAction,
  blenderStatus,
  type BlenderAssistant,
  type BlenderBridgeContext,
  type BlenderPendingMention,
  type BlenderSelection,
  type BlenderStatus,
} from "./blenderClient";

export const BLENDER_SELECTION_KEY = "editor:blender";
const BLENDER_SUPPORTED_MOD_VERSION = "1.0.4";
const BLENDER_APP_LABEL = msg("Blender");
const BLENDER_DELIVERY_FAILED = msg(
  "Could not deliver this comment to the assistant. Please try again.",
);

export interface BlenderMentionTarget {
  readonly environmentId: EnvironmentId;
  readonly assistants: readonly BlenderAssistant[];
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

export interface BlenderShellApis {
  readonly publishAppSelection?: (
    key: string,
    appId: string,
    appName: string,
    value: unknown,
  ) => void;
  readonly workspaceAppAssistantMentions?: (
    environmentId: EnvironmentId | null,
    editor?: boolean,
  ) => BlenderMentionTarget | null;
  readonly subscribeWorkspaceAppAssistantMentions?: (listener: () => void) => () => void;
}

function defaultShellApis(): BlenderShellApis {
  return Shell as unknown as BlenderShellApis;
}

function cleanField(value: unknown, max: number): string {
  if (typeof value !== "string") return "";
  if (/[\p{Cc}\p{Cf}]/u.test(value)) return "";
  const trimmed = value.trim();
  return trimmed.length <= max ? trimmed : trimmed.slice(0, max);
}

/** Matches PhotoCraft assistant filtering: keep non-empty, case-insensitively unique names. */
export function uniqueBlenderAssistants(
  raw: readonly BlenderAssistant[] | undefined,
): BlenderAssistant[] {
  if (!raw || raw.length === 0) return [];
  const cleaned = raw
    .slice(0, 32)
    .map((entry) => ({
      handle: cleanField(entry.handle, 80),
      name: cleanField(entry.name, 80),
    }))
    .filter((entry) => entry.handle.length > 0 && entry.name.length > 0);
  return cleaned.filter(
    (entry) =>
      cleaned.filter((other) => other.name.toLowerCase() === entry.name.toLowerCase()).length === 1,
  );
}

/** Detects an explicit `@AssistantName` tag in draft text to visibly turn Send to assistant on. */
export function matchMentionedAssistant(
  text: string,
  assistants: readonly BlenderAssistant[],
): BlenderAssistant | null {
  if (!text || assistants.length === 0) return null;
  const lower = text.toLowerCase();
  for (const assistant of assistants) {
    const token = `@${assistant.name.toLowerCase()}`;
    const idx = lower.indexOf(token);
    if (idx === -1) continue;
    const beforeOk = idx === 0 || !/[a-z0-9]/i.test(lower[idx - 1] ?? "");
    const end = idx + token.length;
    const afterOk = end === lower.length || !/[a-z0-9]/i.test(lower[end] ?? "");
    if (beforeOk && afterOk) return assistant;
  }
  return null;
}

/** Extracts bounded, inert AppSelection metadata from a verified v1.0.4 Blender bridge snapshot. */
export function blenderSelectionFromBridge(
  bridge: BlenderBridgeContext | null | undefined,
): BlenderSelection | null {
  if (!bridge?.ok || bridge.modVersion !== BLENDER_SUPPORTED_MOD_VERSION) return null;
  const raw = bridge.selection;
  if (raw) {
    const id = cleanField(raw.id, 256);
    const title = cleanField(raw.title, 200);
    const documentId = cleanField(raw.documentId, 256);
    const kind = raw.kind === "object" || raw.kind === "scene" ? raw.kind : null;
    if (id && title && documentId && kind) {
      const metadata: Record<string, string | number | boolean> = {};
      for (const [k, v] of Object.entries(raw.metadata ?? {}).slice(0, 12)) {
        if (!/^[a-zA-Z][a-zA-Z0-9_.-]{0,47}$/.test(k)) continue;
        if (typeof v === "boolean" || (typeof v === "number" && Number.isFinite(v))) {
          metadata[k] = v;
        } else if (typeof v === "string") {
          const clean = cleanField(v, 256);
          if (clean) metadata[k] = clean;
        }
      }
      return { id, title, documentId, kind, metadata };
    }
  }
  const sceneName = cleanField(bridge.scene ?? "Scene", 120) || "Scene";
  const active = cleanField(bridge.activeObject ?? "", 200);
  if (active) {
    return {
      id: `object:${active}`,
      title: active,
      documentId: `unsaved:${sceneName}`,
      kind: "object",
      metadata: {
        scene: sceneName,
        selectedCount: Math.max(1, bridge.selectedObjects?.length ?? 1),
      },
    };
  }
  return {
    id: `scene:${sceneName}`,
    title: sceneName,
    documentId: `unsaved:${sceneName}`,
    kind: "scene",
    metadata: {
      scene: sceneName,
      objectCount: bridge.objectCount ?? 0,
    },
  };
}

export function publishBlenderSelection(
  selection: BlenderSelection | null,
  shellApis: BlenderShellApis = defaultShellApis(),
) {
  shellApis.publishAppSelection?.(
    BLENDER_SELECTION_KEY,
    "blender",
    m(BLENDER_APP_LABEL),
    selection,
  );
}

/** Delivers an explicit Blender mention to the active roster and writes the final reply back. */
export async function deliverBlenderMention(
  mention: BlenderPendingMention,
  options: {
    readonly signal: AbortSignal;
    readonly environmentId?: EnvironmentId | null;
    readonly shellApis?: BlenderShellApis;
    readonly postReply?: (payload: {
      readonly deliveryId: string;
      readonly threadId: string;
      readonly text: string;
      readonly assistantName: string;
      readonly error?: boolean;
    }) => Promise<unknown>;
  },
): Promise<boolean> {
  const shellApis = options.shellApis ?? defaultShellApis();
  const envId = options.environmentId ?? readPrimaryEnvironmentId();
  const target = shellApis.workspaceAppAssistantMentions?.(envId, true) ?? null;
  if (!target) return false;
  const roster = uniqueBlenderAssistants(target.assistants);
  const assistant = roster.find(
    (entry) =>
      entry.handle === mention.handle ||
      entry.name.toLowerCase() === mention.assistantName.toLowerCase(),
  );
  if (!assistant) return false;

  const trimmedPrompt = mention.prompt.trim().slice(0, 8_000);
  if (!trimmedPrompt) return false;

  const postReply =
    options.postReply ??
    (async (payload) => {
      await blenderAction("post_thread_reply", {
        deliveryId: payload.deliveryId,
        threadId: payload.threadId,
        text: payload.text,
        assistantName: payload.assistantName,
        error: payload.error === true,
      });
    });

  const decoded = decodeAlwaysOnDiscussionMention({
    handle: assistant.handle,
    deliveryId: mention.deliveryId,
    source: {
      conversationId: mention.source.slice(0, 240),
      label:
        cleanField(mention.label || `${m(BLENDER_APP_LABEL)} · ${assistant.name}`, 120) ||
        m(BLENDER_APP_LABEL),
    },
  });

  const ok = await target.deliver("blender", BLENDER_SELECTION_KEY, {
    ...decoded,
    prompt: trimmedPrompt,
    response: {
      signal: options.signal,
      send(text: string) {
        if (options.signal.aborted) return;
        const body = text.trim().slice(0, 8_000);
        if (!body) return;
        void postReply({
          deliveryId: decoded.deliveryId,
          threadId: mention.threadId,
          text: body,
          assistantName: assistant.name,
        }).catch(() => {});
      },
    },
  });

  if (!ok && !options.signal.aborted) {
    await postReply({
      deliveryId: decoded.deliveryId,
      threadId: mention.threadId,
      text: m(BLENDER_DELIVERY_FAILED),
      assistantName: assistant.name,
      error: true,
    }).catch(() => {});
  }
  return ok;
}

/** Syncs opt-in v1.0.4 Blender selection chips, dynamic assistant roster, and explicit mentions. */
export function useBlenderBridge(
  status: BlenderStatus | null,
  shareSelection: boolean,
  onStatus: (next: BlenderStatus) => void,
) {
  const [assistants, setAssistants] = useState<readonly BlenderAssistant[]>([]);
  const active = Boolean(
    status?.modAvailable &&
    status.running &&
    status.bridge?.ok &&
    status.bridge.modVersion === BLENDER_SUPPORTED_MOD_VERSION,
  );
  const handleStatus = useEffectEvent(onStatus);
  const lastRosterKeyRef = useRef("");

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Syncs opted-in Blender object/scene selection with the external shell selection registry while mounted.
  useEffect(() => {
    if (!active || !shareSelection) {
      publishBlenderSelection(null);
      return;
    }
    publishBlenderSelection(blenderSelectionFromBridge(status?.bridge));
    return () => {
      publishBlenderSelection(null);
    };
  }, [active, shareSelection, status?.bridge]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Subscribes to the external shell assistant mention registry and syncs the dynamic roster into Blender.
  useEffect(() => {
    const shellApis = defaultShellApis();
    const readRoster = () => {
      const target =
        shellApis.workspaceAppAssistantMentions?.(readPrimaryEnvironmentId(), true) ?? null;
      const next = uniqueBlenderAssistants(target?.assistants);
      setAssistants(next);
      return next;
    };

    const pushRoster = () => {
      const next = readRoster();
      if (!active) return;
      const key = JSON.stringify(next);
      if (key === lastRosterKeyRef.current) return;
      lastRosterKeyRef.current = key;
      void blenderAction("sync_assistants", { assistants: next }).catch(() => {});
    };

    pushRoster();
    const unsubscribe = shellApis.subscribeWorkspaceAppAssistantMentions?.(pushRoster);
    return () => {
      unsubscribe?.();
      if (!active) lastRosterKeyRef.current = "";
    };
  }, [active]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Polls the live opt-in Blender loopback bridge while mounted for selection updates and explicit mentions.
  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    let inFlight = false;

    const tick = async () => {
      if (inFlight || controller.signal.aborted) return;
      inFlight = true;
      try {
        const next = await blenderStatus();
        if (!controller.signal.aborted) {
          handleStatus(next);
          if (
            next.modAvailable &&
            next.running &&
            next.bridge?.modVersion === BLENDER_SUPPORTED_MOD_VERSION &&
            (next.bridge.pendingMentionCount ?? 0) > 0
          ) {
            const claimed = await blenderAction("claim_pending_mentions");
            const mentions = Array.isArray(claimed.mentions)
              ? (claimed.mentions as readonly BlenderPendingMention[])
              : [];
            for (const mention of mentions) {
              if (controller.signal.aborted) break;
              await deliverBlenderMention(mention, { signal: controller.signal });
            }
            if (!controller.signal.aborted && mentions.length > 0) {
              handleStatus(await blenderStatus());
            }
          }
        }
      } catch {
        // Keep companion quiet if Blender closed between ticks.
      }
      inFlight = false;
    };

    const timer = window.setInterval(() => {
      void tick();
    }, 1_500);
    return () => {
      controller.abort();
      window.clearInterval(timer);
    };
  }, [active]);

  return { assistants };
}
