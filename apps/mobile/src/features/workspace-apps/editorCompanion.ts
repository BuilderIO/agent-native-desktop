import type { EnvironmentId, PhoneApp } from "@t3tools/contracts";
import type { CatalogApp } from "./mobileApps";

export type EditorTarget = {
  readonly id: string;
  readonly reference?: boolean;
  readonly macApp?: PhoneApp;
  readonly macId?: EnvironmentId;
};

/** A local identity, never a WebView address. Keep each Mac's live page separate. */
export function editorApp(target: EditorTarget): CatalogApp {
  const baseUrl = `agent-native://editor/${target.macId ? "mac/" + encodeURIComponent(target.macId) : "web"}/${encodeURIComponent(target.id)}`;
  return {
    app: baseUrl,
    name: target.macApp?.name ?? "T3 Code",
    baseUrl,
    icon: target.id === "t3" || target.id === "posthog" ? target.id : "square.grid.2x2",
    ready: true,
    editor: target,
  };
}
