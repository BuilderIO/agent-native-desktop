import type { Context } from "./bridge.ts";
export { parseInventory } from "./bridge.ts";
/** Identical app IDs from two connections never share UI or selection identity. */
export function inventoryAppKey(context: Context, appId: string): string {
  return JSON.stringify([context.authority, context.workspace, context.accountEpoch, appId]);
}
