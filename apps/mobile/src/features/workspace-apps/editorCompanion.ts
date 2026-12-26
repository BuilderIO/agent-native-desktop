import { webApps } from "./launcherEditors";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { PhoneApp } from "@t3tools/contracts/desktopHandoff";

export type EditorTarget = {
  readonly id: string;
  readonly macApp?: PhoneApp;
  readonly macId?: EnvironmentId;
};

/** A local identity, never a WebView address. Keep each Mac's live page separate. */
export function editorApp(target: EditorTarget) {
  const baseUrl = `agent-native://editor/${target.macId ? "mac/" + encodeURIComponent(target.macId) : "web"}/${encodeURIComponent(target.id)}`;
  const hosted = webApps.find((app) => app.id === target.id);
  return {
    app: baseUrl,
    name: target.macApp?.name ?? hosted?.name ?? target.id,
    baseUrl,
    icon:
      target.id === "t3" || target.id === "posthog"
        ? target.id
        : (hosted?.icon ?? "square.grid.2x2"),
    ready: true,
    editor: target,
  };
}

export async function editOnMac(macId: EnvironmentId, text: string) {
  const { openMacAppTask } = await import("../prompt-links/newTaskPromptLink");
  await openMacAppTask(macId, text);
}
