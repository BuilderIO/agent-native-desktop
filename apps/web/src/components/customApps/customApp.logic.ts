import { LABS_WORKSPACE_ID, type ShellAppEntry } from "@agent-native/shell";
import type { CustomAppRecord } from "@t3tools/contracts";
import { msg } from "gt-react";
import { m } from "~/i18n/messages";

// Customize forks Labs apps only; other workspaces' apps have no custom record to look up.
export function customAppRecordId(
  entry: Pick<ShellAppEntry, "workspaceId" | "appId" | "catalogId">,
): string | undefined {
  return entry.workspaceId === LABS_WORKSPACE_ID ? entry.catalogId : undefined;
}

export function localPreviewAvailable(environmentUrl: string | null | undefined): boolean {
  if (!environmentUrl) return false;
  try {
    return ["127.0.0.1", "localhost", "[::1]"].includes(new URL(environmentUrl).hostname);
  } catch {
    return false;
  }
}

export function customAppUrl(
  prodUrl: string,
  record: CustomAppRecord | undefined,
  allowLocal = true,
): string {
  if (allowLocal && record?.mode === "custom" && record.localPreview) {
    return record.localPreview.url;
  }
  return prodUrl;
}

export function customAppMenuState(record: CustomAppRecord | undefined) {
  const missingReason = "Ask the AI to change this app";
  const ready = Boolean(record?.localPreview) || record?.build.state === "success";
  const conflicts = record?.conflicts ?? [];
  return {
    conflicts,
    showSwitchToProduction: record?.mode === "custom",
    status: !record
      ? "No custom version"
      : `My version · ${
          record.localPreview
            ? record.previewMode === "local-server"
              ? "running a local server"
              : "running locally"
            : record.build.state === "success"
              ? "saved locally"
              : "unsaved"
        }`,
    customDisabledReason: !record
      ? missingReason
      : !ready
        ? m(msg("Start local editing or save changes first"))
        : null,
    changesDisabledReason: !record ? missingReason : null,
  };
}

export function editWithAgentAvailable(
  appId: string | undefined,
  record: CustomAppRecord | undefined,
  hasLabsAccess: boolean,
): boolean {
  return Boolean(appId && hasLabsAccess && record?.localPreview);
}

// No `originApp`: that scopes the chat to the app's data, and this chat edits its source.
export function editWithAgentDraft(appName: string, appPath: string) {
  return {
    fresh: true,
    localSource: true,
    envMode: "local",
    startFromOrigin: false,
    prompt: `I want to change the source code of my ${appName} app (not its data). Its code is at ${appPath}. `,
  } as const;
}
