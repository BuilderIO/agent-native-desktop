import type { ShellAppEntry } from "@agent-native/shell";
import type { ArtcraftApp } from "@agent-native/shell/artcraftCatalog";
import { firstPartyStoreApps } from "@t3tools/shared/storeLink";
import { useGT } from "gt-react";
import { ArrowDownIcon, CheckIcon } from "lucide-react";
import brand from "../../../../../agent-native/brand/assets/icon-on-light.svg";
import { Button } from "../ui/button";
import {
  canGet,
  canLaunch,
  isWorkspaceApp,
  localPackage,
  opensWebsite,
  useLibrary,
} from "./library";
import { runtimeModEnabled, runtimeMods } from "./runtimeMods";
import { hasSource } from "./sourceClient";

type Listing = ArtcraftApp | ShellAppEntry;

// App status, a selection in the composer and a mod are three independent capabilities.
// Never infer selection support from an editor port or from the presence of a Mods tab.
export function AgentNativeIntegration({ app, showMods }: { app: Listing; showMods?: () => void }) {
  const gt = useGT();
  const { library } = useLibrary();
  const workspace = "appId" in app;
  if (workspace) {
    if (!isWorkspaceApp(app) || !app.catalogId || !firstPartyStoreApps.has(app.catalogId))
      return null;
  } else if (!hasSource || !canLaunch(app) || !canGet(app) || opensWebsite(app)) return null;

  const id = workspace ? app.catalogId : app.id;
  const install = !workspace && library.installed[app.id];
  const tabs = !workspace && localPackage(app) && runtimeMods.tabs.supports(app.id);
  const shared = tabs && install && runtimeModEnabled(runtimeMods.tabs, install.mods);
  const optional = id === "appflowy" || id === "dbeaver";
  const recommend =
    (tabs && !shared) ||
    optional ||
    id === "ghostty" ||
    (!workspace &&
      localPackage(app) &&
      runtimeMods.mentions.supports(app.id) &&
      !(install && runtimeModEnabled(runtimeMods.mentions, install.mods)));
  function context() {
    if (workspace)
      return gt`Highlight text to include it in chat. You can remove it before sending.`;
    switch (id) {
      case "ghostty":
        return gt`Select terminal text, then click Attach selection in Ghostty chat. Review it before sending. Requires macOS Accessibility.`;
      case "appflowy":
        return gt`Enable Ask an assistant or Agent mentions to see highlighted text in AppFlowy chat. Requires macOS Accessibility.`;
      case "dbeaver":
        return gt`Add the SQL assistant mod to ask about selected SQL without sharing the rest of the database.`;
      case "figcraft":
        return gt`Select a frame or layer to include it in chat.`;
      case "photocraft":
        return gt`Select a layer to include it in chat. Tag an agent in layer comments with the Agent mentions mod.`;
      case "excalidraw":
        return gt`Select shapes to include them in chat. Your agent can also inspect the drawing.`;
      case "posthog":
        return gt`Open Ask on a chart to include that insight in chat.`;
      case "wordcraft":
      case "deckcraft":
      case "gridcraft":
        return gt`Ask your agent about the contents of the open document.`;
      default:
        return gt`Your agent can check app status and installed mods from chat.`;
    }
  }
  return (
    <div
      className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2 rounded-xl bg-muted/60 px-4 py-3 text-sm"
      data-app-integration={id}
    >
      <div className="min-w-0 flex-[1_1_18rem] space-y-1 wrap-anywhere">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 font-semibold">
          <span
            aria-hidden
            className="h-3 w-5 bg-current"
            style={{ mask: 'url("' + brand + '") center / contain no-repeat' }}
          />
          <span>{gt`Agent-Native`}</span>
          <span className="inline-flex items-center gap-1 text-xs font-medium text-muted-foreground">
            {optional ? (
              gt`Optional mod`
            ) : (
              <>
                <CheckIcon className="size-3.5" aria-hidden />
                {gt`Included`}
              </>
            )}
          </span>
        </div>
        <p className="text-muted-foreground">
          {context()}
          {tabs && (
            <>
              {" "}
              {shared
                ? gt`Files open in Agent-Native tabs.`
                : gt`Add the tabs mod to use one tab bar for all your files.`}
            </>
          )}
        </p>
      </div>
      {showMods && recommend && (
        <Button variant="outline" size="sm" onClick={showMods}>
          {gt`Recommended mods`}
          <ArrowDownIcon aria-hidden />
        </Button>
      )}
    </div>
  );
}
