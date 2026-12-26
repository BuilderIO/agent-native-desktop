import {
  isOrchestrationV2WorkActive,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";

import { capToolItemForStorage } from "./toolItemStorage.ts";

export const CODEX_APP_CALL_TOOL = "t3-code.agent_native_app_call";
export const MCP_APP_CALL_TOOL = "mcp__t3-code__agent_native_app_call";

const isAppCall = (item: OrchestrationV2TurnItem) =>
  item.type === "dynamic_tool" &&
  (item.toolName === CODEX_APP_CALL_TOOL || item.toolName === MCP_APP_CALL_TOOL);

/**
 * Caps a provider's tool item, except the input of an app call that is still open: TurnGrants
 * compares it with the live call before reusing the turn's permission.
 */
export function capProviderItemForStorage(item: OrchestrationV2TurnItem): OrchestrationV2TurnItem {
  const capped = capToolItemForStorage(item);
  return capped !== item &&
    item.type === "dynamic_tool" &&
    isAppCall(item) &&
    isOrchestrationV2WorkActive(item.status)
    ? ({ ...capped, input: item.input } as OrchestrationV2TurnItem)
    : capped;
}

/**
 * Caps an app call the server itself ends, such as after a restart, since that save copies the
 * open item. An Undo re-saves a call that ended earlier, so it leaves the stored text alone.
 */
export function capEndedAppCall(event: OrchestrationV2DomainEvent): OrchestrationV2DomainEvent {
  if (event.type !== "turn-item.updated") return event;
  const item = event.payload;
  if (
    item.type !== "dynamic_tool" ||
    !isAppCall(item) ||
    item.receiptUndone === true ||
    isOrchestrationV2WorkActive(item.status)
  ) {
    return event;
  }
  const payload = capToolItemForStorage(item);
  return payload === item ? event : { ...event, payload };
}
