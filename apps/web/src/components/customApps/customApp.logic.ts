import { LABS_WORKSPACE_ID, type ShellAppEntry } from "@agent-native/shell";
import type { CustomAppRecord, InstalledMod } from "@t3tools/contracts/customApps";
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

// Saving reviews the running local app's own source, so it needs the same prepared app as editing.
export function saveAsModAvailable(
  appId: string | undefined,
  record: CustomAppRecord | undefined,
  hasLabsAccess: boolean,
): boolean {
  return editWithAgentAvailable(appId, record, hasLabsAccess);
}

export const SAVE_MOD_NAME_MAX_LENGTH = 200;

// Mirrors the server's summary rule: trimmed, 1 to 200 characters, one line.
export function saveModName(input: string): string | null {
  const name = input.trim();
  return name.length > 0 &&
    name.length <= SAVE_MOD_NAME_MAX_LENGTH &&
    !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(name)
    ? name
    : null;
}

const PERSONAL_MOD_PREFIX = "personal/";

// Personal mods are saved from this computer: the person's own name is the label, never the id.
export function installedModLabel(
  appId: string,
  mod: Pick<InstalledMod, "id" | "subject">,
): string {
  if (!mod.id.startsWith(PERSONAL_MOD_PREFIX)) return mod.id;
  const prefix = `custom(${appId}): `;
  const name = mod.subject.startsWith(prefix) ? mod.subject.slice(prefix.length).trim() : "";
  return name || mod.id.slice(PERSONAL_MOD_PREFIX.length);
}

export function isPersonalMod(mod: Pick<InstalledMod, "id">): boolean {
  return mod.id.startsWith(PERSONAL_MOD_PREFIX);
}

// A changed review is the one failure the person fixes by reviewing again, not by retrying.
export function saveModFailure(error: unknown): { stale: boolean; message: string } {
  const reason =
    typeof error === "object" && error !== null && "reason" in error ? error.reason : undefined;
  return {
    stale: reason === "mod_changed",
    message: error instanceof Error ? error.message : String(error),
  };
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
