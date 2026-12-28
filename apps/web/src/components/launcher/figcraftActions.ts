import { desktopSourcePackages } from "@agent-native/shell/sourcePackages";
import { editorRecommendations } from "./EditorRecommendations";
import { appModFlags, liveTab, subscribeEditorMod, subscribeEditorModLoad } from "./library";
import { runtimeModEnabled } from "./runtimeMods";
import { observeInstalledMods, type ReviewedMod } from "./useReviewedMods";

const packages = new Map<string, string>(
  desktopSourcePackages
    .filter(({ manifest }) => manifest.app === "figcraft")
    .map(({ patchId, manifest }) => ["figcraft:" + patchId, manifest.id] as const),
);

export function figcraftActions(items: readonly ReviewedMod[], flags: readonly string[]) {
  const tab = liveTab("figcraft");
  return [
    ...editorRecommendations("figcraft")
      .filter(({ mod }) => runtimeModEnabled(mod, flags))
      .map(({ mod, name, text }) => [mod.id, name, text]),
    ...items
      .filter(
        (item) =>
          item.appId === "figcraft" &&
          item.installed &&
          !item.reopenRequired &&
          !tab?.pendingMods?.has(item.id) &&
          !tab?.loadingMods?.has(item.id),
      )
      .map((item) => [
        item.packageId ?? packages.get(item.id) ?? item.id,
        item.name,
        item.description,
      ]),
  ];
}

export function syncFigcraftActions(port: MessagePort) {
  let previous = "";
  let items: readonly ReviewedMod[] = [];
  function send() {
    const actions = figcraftActions(items, appModFlags("figcraft"));
    const key = JSON.stringify(actions);
    if (key === previous) return;
    port.postMessage({ type: "figcraftActions", actions });
    previous = key;
  }
  const stop = editorRecommendations("figcraft").map(({ mod }) =>
    subscribeEditorMod("figcraft", mod.id, send),
  );
  stop.push(
    subscribeEditorModLoad("figcraft", send),
    observeInstalledMods("figcraft", (next) => {
      items = next;
      send();
    }),
  );
  return () => stop.forEach((off) => off());
}
