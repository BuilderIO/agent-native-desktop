import { T3_APP_NAME } from "@agent-native/shell/appNames";
import { AgentMentionsMod } from "./AgentMentionsMod";
import { runtimeModActions } from "./hostMods";
import { NativeModCard } from "./NativeMods";
import { ModReopenNotice } from "./ModReopenNotice";
import type { ArtcraftApp } from "@agent-native/shell/artcraftCatalog";
import { useGT } from "gt-react";
import { useState, type ReactNode } from "react";
import { Button } from "../ui/button";
import { isPromoTile, ModCard, ModCollection, ModGrid } from "./ModCard";
import { AppFlowyDetailMods } from "./AppFlowySurface";
import { MailspringDetailMods } from "./MailspringSurface";
import { LocalWebDetailMods } from "./LocalWebMods";
import { isDeveloperToolApp } from "./developerToolsCatalog";
import { DBeaverDetailMods } from "./DBeaverSurface";
import { NativeExternalDetailMods } from "./NativeExternalMods";
import { isExternalNativeApp } from "./nativeExternalClient";
import { sidebarListing, ReviewedModDetails } from "./SidebarModCard";
import { artworkForDigest, artworkRank } from "./T3ModCard";
import { isPending, type ReviewedMod, type ReviewedMods } from "./useReviewedMods";
import { SourceMods, T3CatalogStatus } from "./StoreMods";
import {
  ReviewedAction,
  ReviewedGroupUndo,
  ReviewedPreviewNotice,
  useFirstSetupNote,
} from "./ReviewedAction";
import {
  canLaunch,
  usesLocalWeb,
  canMatchTheme,
  isNativeApp,
  localPackage,
  t3App,
  useLibrary,
} from "./library";

function FullCatalog() {
  const gt = useGT();
  const [expanded, setExpanded] = useState(false);
  return (
    <details onToggle={(e) => setExpanded(e.currentTarget.open)} className="border-t pt-4">
      <summary className="cursor-pointer text-sm font-medium">
        {gt("Browse all {appName} patches", { appName: T3_APP_NAME })}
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
  children,
}: {
  mods: ReviewedMods;
  app: ArtcraftApp;
  children: ReactNode;
}) {
  const gt = useGT();
  const items = reviewedCardsForApp(mods, app);
  return (
    <>
      {app.id === t3App.id && !mods.error && <T3CatalogStatus loading={!!mods.loading} />}
      <ModReopenNotice appId={app.id} items={items} />
      <ReviewedPreviewNotice items={items} />
      {mods.error && (
        <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-destructive">
          <span className="min-w-0 wrap-anywhere">{gt("Could not load mods.")}</span>
          <Button size="sm" variant="outline" onClick={() => void mods.refresh()}>
            {gt("Refresh")}
          </Button>
        </div>
      )}
      {!children && !items.length && !mods.error && !mods.loading && (
        <p className="text-sm text-muted-foreground">{gt("No mods yet.")}</p>
      )}
      <ModGrid
        items={[
          ...items.map((item) => ({
            key: item.id,
            promo: isPromoTile(reviewedCardProps(item)),
            node: <ReviewedCard item={item} mods={mods} />,
          })),
          ...(children ? [{ key: "included", promo: false, node: children }] : []),
        ]}
      />
      <ReviewedGroupUndo controller={mods} appId={app.id} />
    </>
  );
}

function reviewedCardProps(item: ReviewedMod) {
  return {
    promoId: sidebarListing(item).promoId,
    compact: item.installed || isPending(item) || !!item.reopenRequired,
  };
}

export function ReviewedCard({ item, mods }: { item: ReviewedMod; mods: ReviewedMods }) {
  const listing = sidebarListing(item);
  const setupNote = useFirstSetupNote(item);
  return (
    <ModCard
      name={item.name}
      summary={listing.summary}
      appId={item.appId}
      promoId={listing.promoId}
      compact={reviewedCardProps(item).compact}
      action={<ReviewedAction item={item} controller={mods} />}
      setupNote={setupNote}
    >
      <ReviewedModDetails listing={listing} />
    </ModCard>
  );
}

export function AppDetailMods(props: { app: ArtcraftApp; reviewed: ReviewedMods | undefined }) {
  return (
    <ModCollection>
      <AppModList {...props} />
    </ModCollection>
  );
}

function AppModList({ app, reviewed }: { app: ArtcraftApp; reviewed: ReviewedMods | undefined }) {
  const gt = useGT();
  const { library, tabs } = useLibrary();
  const installed = library.installed[app.id];
  const current = tabs.find((tab) => tab.app.id === app.id);
  const packaged = localPackage(app);
  const fig = packaged && app.id === "figcraft";
  const photo = packaged && app.id === "photocraft";
  const t3 = app.id === t3App.id && canLaunch(app);
  const theme =
    t3 ||
    (packaged &&
      !!app.web?.matchTheme &&
      (current ? canMatchTheme(current) : !installed || installed.version === app.web.version));

  function preference(id: "original-tabs" | "independent-theme", name: string, summary: string) {
    return (
      <NativeModCard
        appId={app.id}
        mod={{
          id,
          name,
          summary,
          installed: !!installed && !installed.mods.includes(id),
          requiresApp: installed ? undefined : app.name,
          ...runtimeModActions(app.id, id),
        }}
      />
    );
  }

  if (
    (usesLocalWeb(app.id) || isDeveloperToolApp(app.id) || app.id === "plannotator") &&
    canLaunch(app)
  )
    return <LocalWebDetailMods appId={app.id} />;
  if (isNativeApp(app) && canLaunch(app)) {
    if (isExternalNativeApp(app))
      return <NativeExternalDetailMods key={app.id} appId={app.id} appName={app.name} />;
    if (app.id === "mailspring") return <MailspringDetailMods />;
    return app.id === "appflowy" ? <AppFlowyDetailMods /> : <DBeaverDetailMods />;
  }
  const included =
    fig || photo ? (
      <>
        <AgentMentionsMod appId={app.id} />
        {fig &&
          preference(
            "original-tabs",
            gt("Use Agent-Native tabs"),
            gt("Open each file in a tab at the top of the launcher."),
          )}
      </>
    ) : null;
  if (!reviewed && !included && !theme)
    return <p className="text-sm text-muted-foreground">{gt("No mods yet.")}</p>;
  return (
    <>
      {reviewed ? (
        <ReviewedCards mods={reviewed} app={app}>
          {included}
        </ReviewedCards>
      ) : (
        included
      )}
      {theme && (
        <section>
          <h2 className="text-lg font-semibold tracking-tight">{gt("On by default")}</h2>
          <div className="mt-3 grid gap-4 @2xl:grid-cols-2">
            {preference(
              "independent-theme",
              gt("Match launcher theme"),
              gt("Follow the launcher’s light or dark appearance."),
            )}
          </div>
        </section>
      )}
      {t3 && <FullCatalog />}
    </>
  );
}
