import { editorDownloads } from "@agent-native/shell/artcraftCatalog";
import { rankStore } from "@t3tools/shared/storeSearch";
import { msg, useMessages } from "gt-react";
import { m } from "~/i18n/messages";
import { hasEditorRecommendations, runtimeModEnabled, runtimeMods } from "./runtimeMods";
import { runtimeModActions } from "./hostMods";
import { editors, useLibrary } from "./library";
import { NativeModCard } from "./NativeMods";

const title = (app: string) => msg`Agent mentions for ${{ app }}`;

export function editorRecommendations(appId: string, query = "", resolve: typeof m = m) {
  if (!hasEditorRecommendations(appId)) return [];
  const fig = appId === "figcraft";
  const choices = [
    {
      mod: runtimeMods.mentions,
      name: resolve(title(fig ? "FigCraft" : "PhotoCraft")),
      text: fig
        ? resolve(msg("Tag your local agents in comments."))
        : resolve(msg("Tag an agent in layer comments.")),
    },
    {
      mod: runtimeMods.photoFill,
      name: "AI Fill",
      text: resolve(
        msg("AI Fill sends your selected area, its surroundings and any description to ChatGPT."),
      ),
    },
    {
      mod: runtimeMods.photoCopy,
      name: resolve(msg("Edit copy in PhotoCraft")),
      text: resolve(msg("Open the selection as a separate PNG.")),
    },
    {
      mod: runtimeMods.colorVariants,
      name: resolve(msg("Preview color variant")),
      text: resolve(msg("Right-click an unlocked frame to compare it with a recolored copy.")),
    },
    {
      mod: runtimeMods.tabs,
      name: resolve(msg("Use Agent-Native tabs")),
      text: resolve(msg("Open each file in its own tab.")),
    },
  ].filter(
    ({ mod }) =>
      mod.supports(appId) && (mod !== runtimeMods.photoFill || !!editorDownloads.photocraft),
  );
  return rankStore(choices, query, (item) => ({ ...item, modFor: appId }));
}

export function enabledEditorModNames(
  appId: string,
  flags: readonly string[],
  resolve: typeof m = m,
) {
  return editorRecommendations(appId, "", resolve)
    .filter(({ mod }) => runtimeModEnabled(mod, flags))
    .map(({ name }) => name);
}

export function EditorRecommendation({
  appId,
  choice,
  compact = false,
  sidebar = false,
}: {
  appId: string;
  choice: ReturnType<typeof editorRecommendations>[number];
  compact?: boolean;
  sidebar?: boolean;
}) {
  const { library } = useLibrary();
  const app = editors.find((entry) => entry.id === appId);
  if (!app) return null;
  const install = library.installed[appId];
  const { mod, name, text } = choice;
  return (
    <NativeModCard
      appId={appId}
      compact={compact}
      sidebar={sidebar}
      mod={{
        id: mod.id,
        name,
        summary: text,
        installed: !!install && runtimeModEnabled(mod, install.mods),
        requiresApp: !sidebar && !install ? app.name : undefined,
        ...runtimeModActions(appId, mod.id),
      }}
    />
  );
}

export function EditorRecommendations({ appId }: { appId: string }) {
  const resolve = useMessages();
  return editorRecommendations(appId, "", resolve).map((choice) => (
    <EditorRecommendation compact key={choice.mod.id} choice={choice} appId={appId} />
  ));
}
