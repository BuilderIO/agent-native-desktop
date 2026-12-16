import { ModReopenNotice } from "./ModReopenNotice";
import type { ArtcraftApp } from "@agent-native/shell/artcraftCatalog";
import { editorSourceById } from "@agent-native/shell/editorSources";
import { useGT } from "gt-react";
import { useState, type ReactNode } from "react";
import { CheckIcon } from "lucide-react";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Switch } from "../ui/switch";
import { AppFlowyDetailMods } from "./AppFlowySurface";
import { GitDesktopDetailMods } from "./GitDesktopMods";
import { BlenderDetailMods } from "./BlenderSurface";
import { MailspringDetailMods } from "./MailspringSurface";
import { DBeaverDetailMods } from "./DBeaverSurface";
import { summaryFor } from "./storeDescriptions";
import { ModIcon } from "./ModListing";
import { ModScreenshot, type ModCapture } from "./ModScreenshot";
import { artworkForDigest, artworkRank, T3ModArtwork } from "./T3ModCard";
import type { ReviewedMod, ReviewedMods } from "./useReviewedMods";
import { SourceMods, T3CatalogStatus } from "./StoreMods";
import { AdaptationAction, ReviewedGroupUndo, useReviewedAction } from "./ReviewedAction";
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

const screenshots = new Map<string, ModCapture>([
  ["figcraft", "figcraft-classic"],
  ["photocraft", "photocraft-history"],
  ["squoosh", "squoosh-batch"],
  ["excalidraw", "excalidraw-code"],
  ["pdfcraft", "pdfcraft-ocr"],
  ["hyperframes", "hyperframes-narration"],
  ["super-productivity", "super-productivity-focus3"],
]);
const modScreenshots = new Map<string, ModCapture>([
  [
    "super-productivity:968e3d506a0742875fb12c54e8b189af58acc323cc51ee49b1aaa3b88159e692",
    "super-productivity-alltasks",
  ],
  [
    "super-productivity:8f598d5d909fa2ae74c3b04ba59638a56f0a90639a5b585f4bcb17d7fedebaaf",
    "super-productivity-freshstart",
  ],
]);

function FullCatalog() {
  const gt = useGT();
  const [expanded, setExpanded] = useState(false);
  return (
    <details onToggle={(e) => setExpanded(e.currentTarget.open)} className="border-t pt-4">
      <summary className="cursor-pointer text-sm font-medium">
        {gt("Browse all T3 patches")}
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

export function reviewedCardsForApp(mods: ReviewedMods, app: ArtcraftApp) {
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
  const cost = !items.some((item) => item.installed)
    ? items.find((item) => !item.installed && !item.disabledReason && item.setupGB)?.setupGB
    : undefined;
  const undoable = items.filter((item) => item.canUndo);
  return (
    <>
      {app.id === t3App.id && !mods.error && <T3CatalogStatus loading={!!mods.loading} />}
      <ModReopenNotice appId={app.id} items={items} />
      {mods.error && (
        <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-destructive">
          <span className="min-w-0 wrap-anywhere">{mods.error}</span>
          <Button size="sm" variant="outline" onClick={() => void mods.refresh()}>
            {gt("Refresh")}
          </Button>
        </div>
      )}
      {cost !== undefined && (
        <p className="text-sm text-muted-foreground">
          {gt(
            "Adding your first mod downloads tools and builds {app} locally. Allow {size} GB of free space.",
            { app: app.name, size: cost },
          )}
        </p>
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
  item,
  mods,
  singleUndo,
}: {
  onboarding?: boolean;
  item: ReviewedMod;
  mods: ReviewedMods;
  singleUndo: boolean;
}) {
  const gt = useGT();
  const { id, appId, name, phase, installed, disabledReason } = item;
  const action = useReviewedAction(item, mods)!;
  const working = action.pending;
  const pin = editorSourceById(appId)?.reviewedPatchSha256;
  const retry = phase === "cancelled" || phase === "failed";
  const canQueueRetry = onboarding && phase === "failed" && item.operation === "install";
  const kind = appId === "t3" ? guestArt(id) : null;
  const capture =
    kind === "simple-sidebar" ||
    kind === "browser-element-picker" ||
    kind === "inbox" ||
    kind === "sidebar"
      ? kind
      : (modScreenshots.get(id) ??
        (pin && id === appId + ":" + pin ? screenshots.get(appId) : undefined));
  const summary = (kind && summaryFor(kind)) || item.description;
  return (
    <article className="min-w-0 space-y-2.5" aria-label={name}>
      {capture && !onboarding && <ModScreenshot id={capture} name={name} />}
      <div className={onboarding ? "flex items-center gap-3" : "flex flex-wrap items-center gap-2"}>
        {kind && (onboarding || !capture) && <T3ModArtwork kind={kind} />}
        <div className="mr-auto min-w-0">
          <h3 className="font-semibold wrap-anywhere">{name}</h3>
          {onboarding && (
            <p className="mt-0.5 text-sm wrap-anywhere text-muted-foreground">{summary}</p>
          )}
        </div>
        <div className={onboarding ? "flex shrink-0 flex-col-reverse items-end gap-1" : "contents"}>
          <span
            role="status"
            className="flex items-center gap-1 text-xs font-medium text-muted-foreground"
          >
            {working || item.submitting ? (
              phase === "waiting" ? (
                gt("Queued")
              ) : (
                action.label
              )
            ) : phase === "cancelled" ? (
              gt("Cancelled")
            ) : phase === "failed" ? (
              gt("Failed")
            ) : installed ? (
              <>
                {!disabledReason && <CheckIcon className="size-4 text-success" />}
                {disabledReason ? gt("Installed") : action.label}
              </>
            ) : null}
          </span>
          {working ? (
            <Button
              size="sm-pill"
              variant="outline"
              aria-label={gt("Cancel {name}", { name })}
              onClick={() => void mods.cancel(id)}
            >
              {gt("Cancel")}
            </Button>
          ) : action.run ? (
            <Button
              size="sm-pill"
              variant={retry ? "outline" : "default"}
              disabled={
                !!disabledReason || (retry && (!mods.canRetry || (mods.busy && !canQueueRetry)))
              }
              aria-label={
                retry
                  ? gt("Retry {name}", { name })
                  : onboarding
                    ? gt("Get {name}", { name })
                    : gt("Add {name}", { name })
              }
              onClick={action.run}
            >
              {onboarding && !retry ? gt("Get") : action.label}
            </Button>
          ) : installed && !onboarding ? (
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
          {singleUndo && item.canUndo && !working && (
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
      </div>
      {!onboarding && (
        <p className="line-clamp-1 text-sm leading-relaxed wrap-anywhere text-muted-foreground">
          {summary}
        </p>
      )}
      {capture === "figcraft-classic" && (
        <p className="text-xs text-muted-foreground">
          {gt(
            "Find Classic tools under View → Panels. On narrow canvases, the toolbar stays at the bottom.",
          )}
        </p>
      )}
      <AdaptationAction item={item} controller={mods} />
      {item.error && !item.submitting ? (
        <p role="alert" className="text-sm wrap-anywhere text-destructive">
          {!onboarding
            ? item.error
            : /download|fetch failed|network/i.test(item.error)
              ? gt("Check your connection and try again.")
              : gt("The install did not finish.")}
        </p>
      ) : (
        disabledReason && (
          <p className="text-sm wrap-anywhere text-muted-foreground">{disabledReason}</p>
        )
      )}
    </article>
  );
}

function CommentPreview({ photo }: { photo: boolean }) {
  const gt = useGT();
  const title = photo ? gt("Layer comments") : gt("Comment tool");
  return (
    <article className="min-w-0 space-y-3">
      <ModScreenshot id={photo ? "photocraft-comments" : "figcraft-comments"} name={title} />
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="font-semibold">{title}</h3>
        <Badge variant="secondary">{gt("Included")}</Badge>
      </div>
      <p className="text-sm leading-relaxed text-muted-foreground">
        {photo
          ? gt(
              "Open Layers → Layer comments to leave a note on the selected layer. Comments last for this session.",
            )
          : gt(
              "Choose Comment in the toolbar, then click the canvas to start a thread there.",
            )}{" "}
        {gt("An @agent reply requires a ready provider.")}
      </p>
    </article>
  );
}

export function AppDetailMods({
  app,
  reviewed,
}: {
  app: ArtcraftApp;
  reviewed: ReviewedMods | undefined;
}) {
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
      <article className="flex min-w-0 items-center gap-3 py-4">
        <ModIcon id={id} />
        <div className="min-w-0 flex-1">
          <h3 className="text-sm font-semibold">{name}</h3>
          <p className="line-clamp-1 text-sm text-muted-foreground">{summary}</p>
        </div>
        {installed ? (
          <Switch
            aria-label={name}
            checked={!installed.mods.includes(id)}
            onCheckedChange={(enabled) => toggleMod(app.id, id, !enabled)}
          />
        ) : null}
      </article>
    );
  }

  if (isNativeApp(app) && canLaunch(app)) {
    if (isGitDesktopApp(app)) return <GitDesktopDetailMods />;
    if (app.id === "mailspring") return <MailspringDetailMods />;
    return app.id === "appflowy" ? (
      <AppFlowyDetailMods />
    ) : app.id === "dbeaver" ? (
      <DBeaverDetailMods />
    ) : (
      <BlenderDetailMods />
    );
  }
  const included = fig || photo ? <CommentPreview photo={photo} /> : null;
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
      {(fig || theme) && (
        <section>
          <h2 className="text-lg font-semibold tracking-tight">{gt("On by default")}</h2>
          <div className="divide-y">
            {fig &&
              preference(
                "original-tabs",
                gt("Use Agent Native tabs"),
                gt("Open each file in a tab at the top of the launcher."),
              )}
            {theme &&
              preference(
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
