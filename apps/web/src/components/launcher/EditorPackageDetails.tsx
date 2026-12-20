import { editorDownloads, type ArtcraftApp } from "@agent-native/shell/artcraftCatalog";
import { editorSourceById } from "@agent-native/shell/editorSources";
import { useGT, useMessages } from "gt-react";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { editorRecommendations } from "./EditorRecommendations";
import { canMatchTheme, setEditorTheme, useLibrary } from "./library";
import { editorTheme, runtimeModEnabled } from "./runtimeMods";
import type { ReviewedMods } from "./useReviewedMods";

export function EditorPackageDetails({
  app,
  reviewed,
}: {
  app: ArtcraftApp;
  reviewed: ReviewedMods;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const { library, tabs } = useLibrary();
  const installed = library.installed[app.id];
  const spec = editorSourceById(app.id);
  if (!app.web || spec?.kind !== "rust-trunk") return null;
  // Describe the offered download. A restored or locally edited copy can differ.
  const built = Object.hasOwn(editorDownloads, app.id);
  const changes = !built
    ? undefined
    : app.id === "figcraft"
      ? gt`Desktop connects selections to chat and supports native save, paste and variable import.`
      : app.id === "photocraft"
        ? gt`Desktop connects layers to chat, supports native save and includes a fallback font for Japanese text.`
        : app.id === "filmcraft"
          ? gt`Desktop disables video codec threads in the web build for H.264 compatibility.`
          : undefined;
  const selected = installed
    ? editorRecommendations(app.id, "", resolve)
        .filter(({ mod }) => runtimeModEnabled(mod, installed.mods))
        .map(({ name }) => name)
    : [];
  const installedMods = [
    ...selected,
    ...reviewed.items
      .filter((item) => item.appId === app.id && item.installed)
      .map((item) => item.name),
  ];
  const tab = tabs.find((item) => item.app.id === app.id);
  const theme = editorTheme(installed?.mods ?? []);
  const labels = {
    default: gt`Use Desktop setting`,
    own: gt`Use editor theme`,
    match: gt`Match Desktop`,
  };
  return (
    <details className="text-sm">
      <summary className="cursor-pointer font-medium">{gt`Source and Desktop changes`}</summary>
      <div className="mt-2 space-y-2 text-muted-foreground">
        <p>
          {built
            ? gt`Desktop builds this download from ${{ name: app.name }} ${{ version: app.web.version }}.`
            : gt`This download comes from the publisher of ${{ name: app.name }} ${{ version: app.web.version }}.`}
          {built && spec.version === app.web.version && (
            <>
              {" "}
              <a
                className="underline underline-offset-2"
                href={spec.source + "/tree/" + spec.revision}
                target="_blank"
                rel="noreferrer"
              >
                {spec.revision.slice(0, 12)}
              </a>
            </>
          )}
        </p>
        {changes && <p>{changes}</p>}
        {installedMods.length > 0 && (
          <p>{gt`Installed mods · ${{ names: installedMods.join(", ") }}`}</p>
        )}
        {installed &&
          app.web.matchTheme &&
          (tab ? canMatchTheme(tab) : installed.version === app.web.version) && (
            <div className="flex flex-wrap items-center gap-2">
              {gt`Appearance`}
              <Select
                value={theme}
                onValueChange={(value) => {
                  if (value !== "default" && value !== "own" && value !== "match") return;
                  setEditorTheme(app.id, value);
                }}
              >
                <SelectTrigger size="sm" aria-label={gt`Editor appearance`}>
                  <SelectValue>{labels[theme]}</SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  <SelectItem value="default">{labels.default}</SelectItem>
                  <SelectItem value="match">{labels.match}</SelectItem>
                  <SelectItem value="own">{labels.own}</SelectItem>
                </SelectPopup>
              </Select>
            </div>
          )}
      </div>
    </details>
  );
}
