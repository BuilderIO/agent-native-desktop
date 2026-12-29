import { T3_APP_NAME } from "@agent-native/shell/appNames";
import { EditorRecommendations } from "./EditorRecommendations";
import { runtimeModActions } from "./hostMods";
import { NativeModCard } from "./NativeMods";
import { ModReopenNotice } from "./ModReopenNotice";
import type { ArtcraftApp } from "@agent-native/shell/artcraftCatalog";
import { useGT } from "gt-react";
import { useState } from "react";
import { Button } from "../ui/button";
import { isPromoTile, ModCollection, ModGrid } from "./ModCard";
import { AppFlowyDetailMods } from "./AppFlowySurface";
import { MailspringDetailMods } from "./MailspringSurface";
import { LocalWebDetailMods } from "./LocalWebMods";
import { isDeveloperToolApp } from "./developerToolsCatalog";
import { DBeaverDetailMods } from "./DBeaverSurface";
import { NativeExternalDetailMods } from "./NativeExternalMods";
import { isExternalNativeApp } from "./nativeExternalClient";
import { ReviewedCard, reviewedCardProps } from "./SidebarModCard";
import { artworkForDigest, artworkRank } from "./T3ModCard";
import type { ReviewedMods } from "./useReviewedMods";
import { SourceMods, T3CatalogStatus } from "./StoreMods";
import { ReviewedGroupUndo, ReviewedPreviewNotice } from "./ReviewedAction";
import { canLaunch, usesLocalWeb, isNativeApp, localPackage, t3App, useLibrary } from "./library";

function FullCatalog() {
  const gt = useGT();
  const [expanded, setExpanded] = useState(false);
  return (
    <details onToggle={(e) => setExpanded(e.currentTarget.open)} className="border-t pt-4">
      <summary className="cursor-pointer text-sm font-medium">
        {gt`Browse all ${{ appName: T3_APP_NAME }} patches`}
      </summary>
      {expanded && (
        <div className="pt-4">
          <SourceMods query="" />
        </div>
      )}
    </details>
  );
}

function guestArt(id: string) {
  return artworkForDigest(id.slice("t3:".length));
}

function reviewedCardsForApp(mods: ReviewedMods, app: ArtcraftApp) {
  const items = mods.items.filter((item) => item.appId === app.id);
  if (app.id === t3App.id) {
    items.sort((a, b) => artworkRank(guestArt(a.id)) - artworkRank(guestArt(b.id)));
  }
  return items;
}

function ReviewedCards({
  mods,
  app,
  hasRecommendations,
}: {
  mods: ReviewedMods;
  app: ArtcraftApp;
  hasRecommendations: boolean;
}) {
  const gt = useGT();
  const items = reviewedCardsForApp(mods, app);
  return (
    <>
      {app.id === t3App.id && !mods.error && <T3CatalogStatus loading={!!mods.loading} />}
      <ModReopenNotice
        appId={app.id}
        controller={mods}
        undo={<ReviewedGroupUndo controller={mods} appId={app.id} />}
      />
      <ReviewedPreviewNotice items={items} />
      {mods.error && (
        <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-destructive">
          <span className="min-w-0 wrap-anywhere">{gt`Could not load mods.`}</span>
          <Button size="sm" variant="outline" onClick={() => void mods.refresh()}>
            {gt`Refresh`}
          </Button>
        </div>
      )}
      {!hasRecommendations && !items.length && !mods.error && !mods.loading && (
        <p className="text-sm text-muted-foreground">{gt`No mods yet.`}</p>
      )}
      <ModGrid
        items={items.map((item) => ({
          key: item.id,
          promo: isPromoTile({ promoId: reviewedCardProps(item).promoId }),
          node: <ReviewedCard item={item} mods={mods} />,
        }))}
      />
    </>
  );
}

export { ReviewedCard } from "./SidebarModCard";

type DetailModsProps = {
  app: ArtcraftApp;
  reviewed: ReviewedMods | undefined;
  customizeSlot?: HTMLSpanElement | null;
};
export function AppDetailMods(props: DetailModsProps) {
  return (
    <ModCollection>
      <AppModList {...props} />
    </ModCollection>
  );
}

function AppModList({ app, reviewed, customizeSlot }: DetailModsProps) {
  const gt = useGT();
  const { library } = useLibrary();
  const installed = library.installed[app.id];
  const t3 = app.id === t3App.id && canLaunch(app);
  const recommended = localPackage(app) && (app.id === "figcraft" || app.id === "photocraft");
  if (
    (usesLocalWeb(app.id) || isDeveloperToolApp(app.id) || app.id === "plannotator") &&
    canLaunch(app)
  )
    return <LocalWebDetailMods appId={app.id} />;
  if (app.id !== "mailcraft" && app.id !== "genoffice" && isNativeApp(app) && canLaunch(app)) {
    if (isExternalNativeApp(app))
      return (
        <NativeExternalDetailMods
          key={app.id}
          appId={app.id}
          appName={app.name}
          customizeSlot={customizeSlot}
        />
      );
    if (app.id === "mailspring") return <MailspringDetailMods />;
    return app.id === "appflowy" ? <AppFlowyDetailMods /> : <DBeaverDetailMods />;
  }
  if (!reviewed && !recommended && !t3)
    return <p className="text-sm text-muted-foreground">{gt`No mods yet.`}</p>;
  return (
    <>
      {recommended && (
        <section>
          <h2 className="text-sm font-medium text-muted-foreground">{gt`Recommended`}</h2>
          <div className="mt-3 grid gap-4 @2xl:grid-cols-2">
            <EditorRecommendations appId={app.id} />
          </div>
        </section>
      )}
      {reviewed && <ReviewedCards mods={reviewed} app={app} hasRecommendations={recommended} />}
      {t3 && (
        <NativeModCard
          appId={app.id}
          mod={{
            id: "independent-theme",
            name: gt`Match launcher theme`,
            summary: gt`Follow the launcher’s light or dark appearance.`,
            installed: !!installed && !installed.mods.includes("independent-theme"),
            requiresApp: installed ? undefined : app.name,
            ...runtimeModActions(app.id, "independent-theme"),
          }}
        />
      )}
      {t3 && <FullCatalog />}
    </>
  );
}
