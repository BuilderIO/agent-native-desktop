import { T3_APP_NAME } from "@agent-native/shell/appNames";
import { AgentMentionsMod } from "./AgentMentionsMod";
import { ModReopenNotice } from "./ModReopenNotice";
import type { ArtcraftApp } from "@agent-native/shell/artcraftCatalog";
import { useGT } from "gt-react";
import { useState, type ReactNode } from "react";
import { CheckIcon } from "lucide-react";
import { CommentPreview } from "./CommentPreview";
import { Button } from "../ui/button";
import { ModCard, ModCollection } from "./ModCard";
import { AppFlowyDetailMods } from "./AppFlowySurface";
import { GitDesktopDetailMods } from "./GitDesktopMods";
import { MailspringDetailMods } from "./MailspringSurface";
import { LocalWebDetailMods } from "./LocalWebMods";
import { isDeveloperToolApp } from "./developerToolsCatalog";
import { isLocalWebId } from "@t3tools/shared/localWebApps";
import { DBeaverDetailMods } from "./DBeaverSurface";
import { NativeExternalDetailMods } from "./NativeExternalMods";
import { isExternalNativeApp } from "./nativeExternalClient";
import { sidebarListing, ReviewedModDetails } from "./SidebarModCard";
import { artworkForDigest, artworkRank } from "./T3ModCard";
import type { ReviewedMod, ReviewedMods } from "./useReviewedMods";
import { SourceMods, T3CatalogStatus } from "./StoreMods";
import {
  ReviewedButton,
  useReviewedError,
  ReviewedGroupUndo,
  ReviewedPreviewNotice,
  useFirstSetupNote,
  useReviewedAction,
} from "./ReviewedAction";
import {
  canLaunch,
  canMatchTheme,
  isGitDesktopApp,
  isNativeApp,
  localPackage,
  t3App,
  toggleMod,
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
  const undoable = items.filter((item) => item.canUndo);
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
      <div className="grid gap-x-6 gap-y-7 empty:hidden @2xl:grid-cols-2">
        {items.map((item) => (
          <ReviewedCard key={item.id} item={item} mods={mods} singleUndo={undoable.length === 1} />
        ))}
        {children}
      </div>
      <ReviewedGroupUndo controller={mods} appId={app.id} />
    </>
  );
}

export function ReviewedCard({
  onboarding = false,
  onDetailChange,
  item,
  mods,
  singleUndo,
}: {
  onboarding?: boolean;
  onDetailChange?: (showing: boolean) => void;
  item: ReviewedMod;
  mods: ReviewedMods;
  singleUndo: boolean;
}) {
  const gt = useGT();
  const { id, appId, name, phase, installed, disabledReason } = item;
  const action = useReviewedAction(item, mods)!;
  const working = action.pending;
  const listing = sidebarListing(item);
  const error = useReviewedError(item);
  const setupNote = useFirstSetupNote(item);
  const controls = (
    <div
      className={
        onboarding
          ? "flex shrink-0 flex-col-reverse items-end gap-1"
          : "flex flex-wrap items-center gap-2"
      }
    >
      <span
        role="status"
        className="flex items-center gap-1 text-xs font-medium text-muted-foreground"
      >
        {working || action.adapt ? null : phase === "cancelled" ? (
          gt("Cancelled")
        ) : phase === "failed" ? (
          gt("Failed")
        ) : action.reopen ? (
          action.label
        ) : action.ready ? (
          <>
            {!disabledReason && <CheckIcon className="size-4 text-success" />}
            {action.label}
          </>
        ) : null}
      </span>
      {action.run || working ? (
        <ReviewedButton item={item} action={action} />
      ) : installed && !action.adapt && !working && !onboarding ? (
        <Button
          size="sm-pill"
          variant="outline"
          disabled={mods.busy || !!disabledReason}
          aria-label={gt("Remove {name}", { name })}
          onClick={() => void mods.remove(id)}
        >
          {gt("Remove")}
        </Button>
      ) : null}
      {appId !== "t3" && singleUndo && item.canUndo && !working && !action.adapt && (
        <Button
          size="sm-pill"
          variant="secondary"
          disabled={mods.busy || !!disabledReason}
          onClick={() => void mods.undo(appId)}
        >
          {gt("Undo")}
        </Button>
      )}
    </div>
  );
  return (
    <ModCard
      onDetailChange={onDetailChange}
      name={name}
      summary={listing.summary}
      appId={item.appId}
      promoId={listing.promoId}
      compact={item.installed || !!working || !!item.reopenRequired}
      action={controls}
      setupNote={setupNote}
      error={error}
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
      <ModCard
        name={name}
        summary={summary}
        appId={app.id}
        promoId={app.id + ":" + id}
        installed={!!installed && !installed.mods.includes(id)}
        disabled={!installed}
        onGet={() => toggleMod(app.id, id, false)}
        onRemove={() => toggleMod(app.id, id, true)}
      />
    );
  }

  if ((isLocalWebId(app.id) || isDeveloperToolApp(app.id)) && canLaunch(app))
    return <LocalWebDetailMods appId={app.id} />;
  if (isNativeApp(app) && canLaunch(app)) {
    if (isExternalNativeApp(app))
      return <NativeExternalDetailMods key={app.id} appId={app.id} appName={app.name} />;
    if (isGitDesktopApp(app)) return <GitDesktopDetailMods />;
    if (app.id === "mailspring") return <MailspringDetailMods />;
    return app.id === "appflowy" ? <AppFlowyDetailMods /> : <DBeaverDetailMods />;
  }
  const included =
    fig || photo ? (
      <>
        {photo && <CommentPreview />}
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
