import { rankStore } from "@t3tools/shared/storeSearch";
import { runtimeMods } from "./runtimeMods";
import { useState } from "react";
import { msg, useMessages } from "gt-react";
import { m } from "~/i18n/messages";
import { acquire, editors, toggleMod, useLibrary } from "./library";
import { InstalledMod } from "./T3ModCard";
import { ModCard } from "./ModCard";
import { InstallsAppNote } from "./InstallsAppNote";

const title = msg("Agent mentions for {app}");
const layer = msg("Select a layer, open Comments beside Layers and type @ to choose an assistant.");
const pin = msg(
  "Tag your local agents, like Claude or Codex, in a canvas comment. No need to use built-in agents.",
);

export function matchesAgentMentions(appId: string, query: string) {
  if (!runtimeMods.mentions.supports(appId)) return false;
  const name = m(title, { app: appId === "figcraft" ? "FigCraft" : "PhotoCraft" });
  return (
    rankStore([appId], query, (id) => ({
      modFor: id,
      name,
      text: m(id === "figcraft" ? pin : layer),
    })).length > 0
  );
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
      note={!sidebar && !install && <InstallsAppNote appId={appId} name={app.name} />}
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
