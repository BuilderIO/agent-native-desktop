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
  if (allowLocal && record?.mode === "custom" && record.localPreview)
    return record.localPreview.url;
  if (record?.mode !== "custom") return prodUrl;
  return record.deployedUrl ?? (record.build.state === "success" ? record.url : prodUrl);
}

export function customAppMenuState(record: CustomAppRecord | undefined) {
  const missingReason = "Ask the AI to change this app";
  const ready =
    record?.build.state === "success" ||
    Boolean(record?.deployedUrl) ||
    Boolean(record?.localPreview);
  const conflicts = record?.conflicts ?? [];
  return {
    conflicts,
    showSwitchToProduction: record?.mode === "custom",
    rowStatus:
      record?.build.state === "pending" ? "Updating…" : conflicts.length ? "Conflicts" : null,
    status: !record
      ? "No custom version"
      : `My version · ${
          record.localPreview
            ? "editing locally"
            : record.build.state === "pending"
              ? "building…"
              : record.build.state === "success"
                ? "live"
                : record.build.state === "failure"
                  ? "build failed"
                  : "not built"
        }`,
    customDisabledReason: !record
      ? missingReason
      : !ready
        ? m(msg("Wait for a successful custom build"))
        : null,
    changesDisabledReason: !record
      ? missingReason
      : record.build.state === "pending"
        ? m(msg("Wait for the current build to finish"))
        : null,
  };
}

export function isCustomAppActive(record: CustomAppRecord | undefined): boolean {
  return record?.mode === "custom";
}
