import { useState } from "react";
import { msg, useMessages } from "gt-react";
import { m } from "~/i18n/messages";
import { acquire, editors, toggleMod, useLibrary } from "./library";
import { ModCard } from "./ModCard";
import { AppTile } from "./StoreArt";
import { StoreGallery } from "./StoreGallery";

const title = msg("Agent mentions for {app}");
const layer = msg("Type @ in Layer comments, choose a local agent and check Send before posting.");
const pin = msg("Type @ in a pinned comment and choose a local agent to reply on the canvas.");

export function matchesAgentMentions(appId: string, query: string) {
  if (appId !== "figcraft" && appId !== "photocraft") return false;
  const name = m(title, { app: appId === "figcraft" ? "FigCraft" : "PhotoCraft" });
  return [name, m(appId === "figcraft" ? pin : layer)].some((text) =>
    text.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()),
  );
}

export function AgentMentionsMod({ appId, compact = false }: { appId: string; compact?: boolean }) {
  const { library, busy } = useLibrary();
  const [preparing, setPreparing] = useState<string | null>(null);
  const message = useMessages();
  const app = editors.find((entry) => entry.id === appId);
  if (!app || !matchesAgentMentions(appId, "")) return null;
  const install = library.installed[appId];
  const name = message(title, { app: app.name });
  return (
    <ModCard
      name={name}
      promoId={compact ? undefined : appId + ":agent-mentions"}
      fallbackGallery={<StoreGallery id={appId + "-mentions"} name={name} />}
      summary={message(appId === "figcraft" ? pin : layer)}
      icon={<AppTile app={app} />}
      installed={!!install?.mods.includes("agent-mentions")}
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
