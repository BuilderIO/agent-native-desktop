import type { ChatTabsRequest } from "@t3tools/contracts/agentNativeApps";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import {
  selectThreadRightPanelState,
  useRightPanelStore,
  type RightPanelSurface,
} from "../../rightPanelStore";

export interface ChatTabResult {
  readonly status: "ok" | "not_found" | "unavailable";
  readonly message?: string;
  readonly activeId: string | null;
  readonly tabs: ReadonlyArray<{ id: string; kind: string }>;
}

/** The chat view's own tab-strip actions, so the agent drives the same paths a click does. */
export interface ChatTabController {
  readonly threadRef: ScopedThreadRef;
  readonly activate: (surface: RightPanelSurface) => void;
  readonly close: (surface: RightPanelSurface) => void;
  /** Resolves false when this chat does not offer the action. */
  readonly openBrowser: () => boolean | Promise<boolean>;
  readonly openSideChat: () => boolean | Promise<boolean>;
}

const controllers = new Map<string, ChatTabController>();

export function registerChatTabController(controller: ChatTabController): () => void {
  const key = scopedThreadKey(controller.threadRef);
  controllers.set(key, controller);
  return () => {
    if (controllers.get(key) === controller) controllers.delete(key);
  };
}

function snapshot(controller: ChatTabController) {
  const state = selectThreadRightPanelState(
    useRightPanelStore.getState().byThreadKey,
    controller.threadRef,
  );
  return {
    activeId: state.activeSurfaceId ?? null,
    tabs: state.surfaces.map((surface) => ({ id: surface.id, kind: surface.kind })),
  };
}

async function settled(controller: ChatTabController, changed: () => boolean) {
  for (let attempt = 0; attempt < 40 && !changed(); attempt += 1)
    await new Promise((resolve) => setTimeout(resolve, 100));
  return snapshot(controller);
}

export async function runChatTabAction(
  threadKey: string,
  input: typeof ChatTabsRequest.Type,
): Promise<ChatTabResult> {
  const controller = controllers.get(threadKey);
  if (!controller)
    // oxlint-disable-next-line t3code/no-untranslated-copy -- tool result read by the agent
    return { status: "unavailable", message: "This chat is not open.", activeId: null, tabs: [] };
  const before = snapshot(controller);
  if (input.action === "list") return { status: "ok", ...before };
  if (input.action === "openBrowser" || input.action === "openSideChat") {
    const open = input.action === "openBrowser" ? controller.openBrowser : controller.openSideChat;
    const known = new Set(before.tabs.map((tab) => tab.id));
    if (!(await open()))
      // oxlint-disable-next-line t3code/no-untranslated-copy -- tool result read by the agent
      return { status: "unavailable", message: "Not available in this chat.", ...before };
    const after = await settled(controller, () =>
      snapshot(controller).tabs.some((tab) => !known.has(tab.id)),
    );
    return after.tabs.some((tab) => !known.has(tab.id))
      ? { status: "ok", ...after }
      : // oxlint-disable-next-line t3code/no-untranslated-copy -- tool result read by the agent
        { status: "unavailable", message: "The tab did not open.", ...after };
  }
  const state = selectThreadRightPanelState(
    useRightPanelStore.getState().byThreadKey,
    controller.threadRef,
  );
  const surface = state.surfaces.find((candidate) => candidate.id === input.surfaceId);
  // oxlint-disable-next-line t3code/no-untranslated-copy -- tool result read by the agent
  if (!surface) return { status: "not_found", message: "No tab with that id.", ...before };
  if (input.action === "activate") {
    controller.activate(surface);
    return { status: "ok", ...snapshot(controller) };
  }
  controller.close(surface);
  // A browser or terminal close may wait on the person's confirmation; report what is true now.
  const after = await settled(
    controller,
    () => snapshot(controller).tabs.length < before.tabs.length,
  );
  return after.tabs.some((tab) => tab.id === surface.id)
    ? // oxlint-disable-next-line t3code/no-untranslated-copy -- tool result read by the agent
      { status: "ok", message: "Waiting for the person to confirm closing this tab.", ...after }
    : { status: "ok", ...after };
}
