import { rankStore } from "@t3tools/shared/storeSearch";
import { runtimeMods } from "./runtimeMods";
import { useState } from "react";
import { msg, useMessages } from "gt-react";
import { m } from "~/i18n/messages";
import { acquire, editors, toggleMod, useLibrary } from "./library";
import { InstalledMod } from "./T3ModCard";
import { ModCard } from "./ModCard";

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
  const { library, busy } = useLibrary();
  const [preparing, setPreparing] = useState<string | null>(null);
  const message = useMessages();
  const app = editors.find((entry) => entry.id === appId);
  if (!app || !matchesAgentMentions(appId, "")) return null;
  const install = library.installed[appId];
  const installed = !!install?.mods.includes("agent-mentions");
  const name = message(title, { app: app.name });
  return (
    <ModCard
      name={name}
      appId={appId}
      promoId={appId + ":agent-mentions"}
      compact={compact}
      sidebar={sidebar}
      summary={message(appId === "figcraft" ? pin : layer)}
      installed={installed}
      requiresApp={!sidebar && !install ? app.name : undefined}
      installedStatus={sidebar && installed && !preparing && <InstalledMod />}
      pending={preparing === appId}
      disabled={!install && !!busy}
      onGet={() => {
        if (install) toggleMod(appId, "agent-mentions", true);
        else {
          setPreparing(appId);
          void acquire(app, "get", "agent-mentions").finally(() => setPreparing(null));
        }
      }}
      onRemove={() => toggleMod(appId, "agent-mentions", false)}
    />
  );
}
