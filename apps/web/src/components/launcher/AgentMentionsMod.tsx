import { rankStore } from "@t3tools/shared/storeSearch";
import { runtimeMods } from "./runtimeMods";
import { runtimeModActions } from "./hostMods";
import { msg, useMessages } from "gt-react";
import { m } from "~/i18n/messages";
import { editors, useLibrary } from "./library";
import { InstalledMod } from "./T3ModCard";
import { NativeModCard } from "./NativeMods";

const title = msg("Agent mentions for {app}");
const layer = msg("Select a layer, open Comments beside Layers and type @ to choose an assistant.");
const pin = msg(
  "Tag your local agents, like Claude or Codex, in a canvas comment. No need to use built-in agents.",
);

export function agentMentionsListing(appId: string, resolve: typeof m) {
  if (!runtimeMods.mentions.supports(appId)) return;
  const name = resolve(title, { app: appId === "figcraft" ? "FigCraft" : "PhotoCraft" });
  return { modFor: appId, name, text: resolve(appId === "figcraft" ? pin : layer) };
}

export function matchesAgentMentions(appId: string, query: string) {
  const listing = agentMentionsListing(appId, m);
  return !!listing && rankStore([listing], query, (item) => item).length > 0;
}

export function AgentMentionsMod({
  appId,
  compact = false,
  sidebar = false,
}: {
  appId: string;
  compact?: boolean;
  sidebar?: boolean;
}) {
  const { library } = useLibrary();
  const message = useMessages();
  const app = editors.find((entry) => entry.id === appId);
  if (!app || !matchesAgentMentions(appId, "")) return null;
  const install = library.installed[appId];
  const installed = !!install?.mods.includes("agent-mentions");
  const name = message(title, { app: app.name });
  return (
    <NativeModCard
      appId={appId}
      compact={compact}
      sidebar={sidebar}
      installedStatus={sidebar && installed && <InstalledMod />}
      mod={{
        id: "agent-mentions",
        name,
        summary: message(appId === "figcraft" ? pin : layer),
        installed,
        requiresApp: !sidebar && !install ? app.name : undefined,
        ...runtimeModActions(appId, "agent-mentions"),
      }}
    />
  );
}
