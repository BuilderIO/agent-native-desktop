import { runtimeModEnabled } from "./runtimeMods";
import { useEffect, useState } from "react";
import { editorRecommendations } from "./EditorRecommendations";
import { reviewTarget } from "./CommunityMods";
import { firstPartyAppName } from "@agent-native/shell/appNames";
import { modStatus, starterAvailable, storeStarterMods } from "../mods/modState";
import { useStarterModInstaller } from "../mods/useStarterModInstaller";
import {
  isPending,
  useReviewedMods,
  reviewedModsForAgent,
  type ReviewedStatus,
} from "./useReviewedMods";
import { useInstalledHostMods } from "./LocalWebMods";
import { useMessages } from "gt-react";
import { m as message } from "~/i18n/messages";
import type { StarterModOption } from "../onboarding/starterCatalog";
import { canLaunch, canGet, editors, supportsStoreMods, useLibrary } from "./library";
import { hasSource, source, type PublishedMod } from "./sourceClient";
import { useStoreDirectory } from "./StoreDirectory";
import { rankListingMods } from "./storeCatalogSearch";

export type StoreMod = {
  modId: string;
  id: string;
  name: string;
  modFor: string;
  appName: string;
  text: string;
};

export function useAvailableMods() {
  const m = useMessages();
  const { library } = useLibrary();
  const reviewed = useReviewedMods(hasSource);
  const starter = useStarterModInstaller({ observe: true });
  const host = useInstalledHostMods(Object.keys(library.installed));
  const community = useStoreDirectory("modDirectory", hasSource);
  return storeMods(m, reviewed, community.data?.publicMods ?? [], {
    starter: (mod) =>
      starter.ready &&
      starterAvailable(mod.id, starter) &&
      (!mod.requiresCatalog || !!starter.available?.some((id) => id === mod.id)) &&
      modStatus(starter.state, mod.id) === "available",
    host: (app, id) =>
      !library.installed[app] ||
      (!host.loading && !host.mods.some((mod) => mod.appId === app && mod.id === id)),
    recommendation: (app, mod) =>
      !library.installed[app] || !runtimeModEnabled(mod, library.installed[app].mods),
  });
}

function storeMods(
  m: typeof message,
  reviewed: Pick<ReviewedStatus, "items" | "error">,
  community: readonly PublishedMod[],
  include?: {
    starter: (mod: StarterModOption) => boolean;
    host: (app: string, id: string) => boolean;
    recommendation: (
      app: string,
      mod: ReturnType<typeof editorRecommendations>[number]["mod"],
    ) => boolean;
  },
) {
  const mods: StoreMod[] = [];
  for (const item of reviewed.items) {
    if (
      reviewed.error ||
      (item.installed && !!include) ||
      item.reopenRequired ||
      item.undoOnly ||
      item.connectAI ||
      item.adaptationChat ||
      isPending(item) ||
      (item.disabledReason && !item.canAdapt) ||
      ((item.phase === "failed" || item.phase === "cancelled") && !item.canAdapt)
    )
      continue;
    const app = editors.find((a) => a.id === item.appId);
    if (!app || !canLaunch(app) || !canGet(app) || !supportsStoreMods(app.id)) continue;
    mods.push({
      id: item.id,
      modId: item.id,
      name: item.name,
      modFor: app.id,
      appName: app.name,
      text: app.name + " " + item.description,
    });
  }
  for (const { app, modId, name, summary } of rankListingMods("", m)) {
    if (include && !include.host(app.id, modId)) continue;
    mods.push({
      id: app.id + ":" + modId,
      modId,
      name,
      modFor: app.id,
      appName: app.name,
      text: [app.name, app.id, summary].join(" "),
    });
  }
  for (const mod of storeStarterMods) {
    if (include && !include.starter(mod)) continue;
    const appName = firstPartyAppName(mod.appCatalogId, m(mod.appName));
    mods.push({
      id: mod.id,
      modId: mod.id,
      name: m(mod.title),
      modFor: mod.appCatalogId,
      appName,
      text: appName + " " + m(mod.tagline),
    });
  }
  for (const app of editors) {
    if (!canLaunch(app) || !supportsStoreMods(app.id)) continue;
    for (const { mod, name, text } of editorRecommendations(app.id, "", m)) {
      if (include && !include.recommendation(app.id, mod)) continue;
      mods.push({
        name,
        text,
        modFor: app.id,
        modId: mod.id,
        id: app.id + ":" + mod.id,
        appName: app.name,
      });
    }
  }
  for (const item of community) {
    const app = reviewTarget(item);
    if (!app || !item.installable || !item.repo || !item.revision) continue;
    mods.push({
      id: "community:" + item.digest,
      modId: "import:" + item.digest,
      name: item.listing.title,
      appName: app.name,
      modFor: app.id,
      text: app.name + " " + item.listing.summary,
    });
  }
  return [...new Map(mods.map((mod) => [JSON.stringify([mod.modFor, mod.modId]), mod])).values()];
}

const empty = { items: [] };

// Reading a mention must not mount the Store installer, which resumes pending jobs.
export function useMentionMods(enabled: boolean) {
  const m = useMessages();
  const [reviewed, setReviewed] = useState<Pick<ReviewedStatus, "items" | "error">>(empty);
  const community = useStoreDirectory("modDirectory", enabled && hasSource);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Load the current desktop catalog only while the mention menu is open.
  useEffect(() => {
    if (!enabled || !hasSource) return;
    let live = true;
    void reviewedModsForAgent
      .read()
      .catch(() => empty)
      .then((rows) => {
        if (live) setReviewed(rows);
      });
    return () => {
      live = false;
    };
  }, [enabled]);
  return enabled ? storeMods(m, reviewed, community.data?.publicMods ?? []) : [];
}

export async function lookupStoreMod(app: string, id: string) {
  const community = id.startsWith("import:")
    ? ((await source({ action: "modDirectory" })).publicMods ?? [])
    : [];
  const find = (reviewed: Pick<ReviewedStatus, "items" | "error">) =>
    storeMods(message, reviewed, community).find((mod) => mod.modFor === app && mod.modId === id);
  return find(empty) ?? find(await reviewedModsForAgent.read());
}
