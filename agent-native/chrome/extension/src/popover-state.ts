import type { App } from "../../protocol/bridge.ts";
export function selectedApp(apps: readonly App[], selected: unknown): App | null {
  return typeof selected === "string" ? (apps.find((app) => app.id === selected) ?? null) : null;
}
export function stickyKey(context: {
  authority: string;
  workspace: string;
  accountEpoch: string;
}): string {
  return `lastApp:${JSON.stringify([context.authority, context.workspace, context.accountEpoch])}`;
}
