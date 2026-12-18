import { findingMods, modMentions } from "./composerMods";
import {
  appEntryForTag,
  appTagMenuItems,
  collectAppTags,
  openWorkspaceApp,
  taggedAppEntries,
  workspaceAppEntries,
  workspaceRpcAppId,
  type AppTagEntry,
  type ShellAppEntry,
} from "@agent-native/shell";
import { createStoreSearch } from "@t3tools/shared/storeSearch";
import { firstPartyStoreApps } from "@t3tools/shared/storeLink";
import type {
  AppAcquireRequest,
  ScopedThreadRef,
  OrchestrationMessageContext,
} from "@t3tools/contracts";
import { msg } from "gt-react";
import { m } from "~/i18n/messages";
import { requestConfirmDialog } from "../../confirmDialog";
import { readLauncherPreview } from "../../lib/appLauncher";
import { artcraftIcons } from "../launcher/icons";
import { openAppArtwork } from "../launcher/openAppIcons";
import {
  editors,
  canGet,
  canImportEditor,
  canLaunch,
  isAppInstalled,
  isLauncherApp,
  isWorkspaceApp,
  isWorkspaceInstalled,
} from "../launcher/library";
import { matchesInstallRun } from "../launcher/installSession";
import { acquireFromChat, isInstallThread } from "../launcher/installChat";

const catalogs = new WeakMap<readonly ShellAppEntry[], readonly AppTagEntry[]>();

export function composerApps(workspaces: readonly ShellAppEntry[]): readonly AppTagEntry[] {
  if (!readLauncherPreview()) return workspaces;
  const cached = catalogs.get(workspaces);
  if (cached) return cached;
  const entries: AppTagEntry[] = workspaces.filter(isLauncherApp);
  const ids = new Set(entries.map(workspaceRpcAppId));
  for (const app of editors) {
    if (ids.has(app.id) || !canLaunch(app)) continue;
    entries.push({
      appId: app.id,
      displayName: app.name,
      workspaceId: "editor",
      workspaceName: "",
      available: canGet(app) || canImportEditor(app),
      artwork: openAppArtwork(app.id) ?? artcraftIcons[app.id],
    });
    ids.add(app.id);
  }
  catalogs.set(workspaces, entries);
  return entries;
}

function isTagInstalled(entry: AppTagEntry) {
  return "profileId" in entry
    ? !isWorkspaceApp(entry) ||
        !firstPartyStoreApps.has(entry.catalogId ?? "") ||
        isWorkspaceInstalled(entry)
    : isAppInstalled(entry.appId);
}

function matchesTarget(entry: AppTagEntry, id: string) {
  return (
    workspaceRpcAppId(entry) === id ||
    ("profileId" in entry && isWorkspaceApp(entry) && entry.catalogId === id)
  );
}

// A tag identifies an app. Only an agent Get can ask to install it, and a Store
// session already has its own approval and claim checks.
export async function acquireAppForMessage(
  thread: ScopedThreadRef,
  input: typeof AppAcquireRequest.Type,
  current: () => boolean,
  readMessage: () =>
    | {
        id: string;
        text: string;
        runId?: string | null;
        context?: OrchestrationMessageContext | undefined;
      }
    | undefined,
) {
  if (readLauncherPreview() && input.action !== "pin_to_dock" && !isInstallThread(thread)) {
    const message = readMessage();
    if (input.action === "get" && input.installRunId && message?.runId !== input.installRunId)
      return { status: "unavailable" as const };
    if (
      message &&
      (findingMods(message.text) || (input.action === "get" && modMentions(message).length))
    )
      return { status: "unavailable" as const };
    if (message?.text.includes("](app:")) {
      const requested = explicitAppOpen(message.text);
      if (requested && !matchesTarget(requested, input.app))
        return { status: "unavailable" as const };
      const target = taggedAppEntries(message.text, composerApps(workspaceAppEntries())).find(
        (entry) => matchesTarget(entry, input.app),
      );
      if (target && !isTagInstalled(target)) {
        if (input.action !== "get" || !current()) return { status: "unavailable" as const };
        const confirmed = await requestConfirmDialog(
          m(msg("Install {name}"), { name: target.displayName }),
          {
            confirmLabel: m(msg("Get")),
          },
        );
        if (
          !confirmed ||
          (input.installRunId && !(await matchesInstallRun(thread, input.installRunId))) ||
          !current() ||
          readMessage()?.id !== message.id
        )
          return { status: "declined" as const };
      }
    }
  }
  return acquireFromChat(thread, input.app, input.action, current);
}

function createAppSearch(entries: readonly AppTagEntry[]) {
  return createStoreSearch(entries, (entry) => ({
    id: "profileId" in entry ? (isWorkspaceApp(entry) ? entry.catalogId : undefined) : entry.appId,
    name: entry.displayName,
    text: entry.appId,
  }));
}
const searches = new WeakMap<readonly AppTagEntry[], ReturnType<typeof createAppSearch>>();

export function composerAppItems(
  workspaces: readonly ShellAppEntry[],
  query: string,
  label: string,
) {
  const entries = composerApps(workspaces);
  if (entries === workspaces) return appTagMenuItems(entries, query, label);
  const eligible = (entry: AppTagEntry) =>
    "profileId" in entry || entry.available || isTagInstalled(entry);
  const owned = (entry: AppTagEntry) =>
    "profileId" in entry ? isWorkspaceInstalled(entry) : isAppInstalled(entry.appId);
  const ranked = entries.filter(eligible).toSorted((a, b) => Number(owned(b)) - Number(owned(a)));
  const named = appTagMenuItems(ranked, query, label);
  if (named.length || query.length < 3 || /[/.\\]/u.test(query)) return named;
  const search = searches.get(entries) ?? createAppSearch(entries);
  searches.set(entries, search);
  return appTagMenuItems(search(query).filter(eligible), "", label);
}

export function explicitAppOpen(prompt: string) {
  if (!readLauncherPreview()) return;
  const tags = collectAppTags(prompt);
  const tag = tags[0];
  if (
    tags.length !== 1 ||
    !tag ||
    !/^\s*(?:please\s+)?(?:open|launch|show)\s+$/iu.test(prompt.slice(0, tag.start)) ||
    !/^\s*[.!]?\s*$/u.test(prompt.slice(tag.end))
  )
    return;
  const entry = appEntryForTag(composerApps(workspaceAppEntries()), tag.app);
  if (entry?.displayName === tag.name) return entry;
}

export async function openTaggedApp(
  entry: AppTagEntry,
  ref: ScopedThreadRef | null,
  current: () => boolean,
) {
  if (!current()) return;
  if (!readLauncherPreview() && "profileId" in entry) {
    await openWorkspaceApp(entry, "panel");
    return;
  }
  if (!isTagInstalled(entry)) return "store";
  if ("profileId" in entry) {
    await openWorkspaceApp(entry, "panel", { persist: false, canCommit: current });
  } else if (ref) {
    await acquireFromChat(ref, entry.appId, "open", current);
  }
}
