import { AdaptMod } from "./AdaptMod";
import type { ArtcraftApp } from "@agent-native/shell/artcraftCatalog";
import { editorSourceById } from "@agent-native/shell/editorSources";
import { useGT } from "gt-react";
import { useState, type ReactNode } from "react";
import { CheckIcon } from "lucide-react";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Switch } from "../ui/switch";
import { BlenderDetailMods } from "./BlenderSurface";
import { descriptionFor } from "./storeDescriptions";
import { ModIcon } from "./ModListing";
import { ModScreenshot, type ModCapture } from "./ModScreenshot";
import { artworkForDigest, artworkRank, T3ModArtwork } from "./T3ModCard";
import type { ReviewedMod, ReviewedMods } from "./useReviewedMods";
import { useReviewedAction } from "./ReviewedAction";
import { SourceMods } from "./StoreMods";
import {
  canLaunch,
  canMatchTheme,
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

function ReviewedCards({
  mods,
  app,
  open,
  children,
}: {
  mods: ReviewedMods;
  app: ArtcraftApp;
  open: boolean;
  children: ReactNode;
}) {
  const gt = useGT();
  const items = mods.items.filter((item) => item.appId === app.id);
  if (app.id === t3App.id) {
    items.sort((a, b) => artworkRank(guestArt(a.id)) - artworkRank(guestArt(b.id)));
  }
  const cost = !items.some((item) => item.installed)
    ? items.find((item) => !item.installed && !item.disabledReason && item.setupGB)?.setupGB
    : undefined;
  const undoable = items.filter((item) => item.canUndo);
  return (
    <>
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
      {!children && !items.length && !mods.error && (
        <p className="text-sm text-muted-foreground">{gt("No mods yet.")}</p>
      )}
      <div className="grid gap-x-6 gap-y-7 empty:hidden @2xl:grid-cols-2">
        {items.map((item) => (
          <ReviewedCard key={item.id} item={item} mods={mods} singleUndo={undoable.length === 1} />
        ))}
        {children}
      </div>
      {undoable.length > 1 && (
        <div className="flex flex-wrap items-center gap-3 text-sm">
          <span>{undoable.map((item) => item.name).join(", ")}</span>
          <Button
            size="sm"
            variant="outline"
            disabled={mods.busy || undoable.some((item) => !!item.disabledReason)}
            onClick={() => void mods.undo(app.id)}
          >
            {gt("Undo last change")}
          </Button>
        </div>
      )}
      {open && undoable.length > 0 && (
        <p role="status" className="text-sm text-muted-foreground">
          {gt("If {app} was already open, save your work and reopen it to apply the change.", {
            app: app.name,
          })}
        </p>
      )}
    </>
  );
}

function ReviewedCard({
  item,
  mods,
  singleUndo,
}: {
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
  const kind = appId === "t3" ? guestArt(id) : null;
  const capture =
    kind === "simple-sidebar" ||
    kind === "browser-element-picker" ||
    kind === "inbox" ||
    kind === "sidebar"
      ? kind
      : pin && id === appId + ":" + pin
        ? screenshots.get(appId)
        : undefined;
  const summary =
    kind === "simple-sidebar"
      ? gt("Keep pinned chats in place and spot replies at a glance.")
      : kind === "browser-element-picker"
        ? gt("Point to a page element to show your agent what to change.")
        : (kind && descriptionFor(kind)) || item.description;
  return (
    <article className="min-w-0 space-y-2.5" aria-label={name}>
      {capture && <ModScreenshot id={capture} name={name} />}
      <div className="flex flex-wrap items-center gap-2">
        {kind && !capture && <T3ModArtwork kind={kind} />}
        <h3 className="mr-auto font-semibold wrap-anywhere">{name}</h3>
        <span
          role="status"
          className="flex items-center gap-1 text-xs font-medium text-muted-foreground"
        >
          {working ? (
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
            disabled={!!disabledReason || (retry && (!mods.canRetry || mods.busy))}
            aria-label={retry ? gt("Retry {name}", { name }) : gt("Add {name}", { name })}
            onClick={action.run}
          >
            {action.label}
          </Button>
        ) : installed ? (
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
      <p className="text-sm leading-relaxed wrap-anywhere text-muted-foreground">{summary}</p>
      {capture === "figcraft-classic" && (
        <p className="text-xs text-muted-foreground">
          {gt(
            "Find Classic tools under View → Panels. On narrow canvases, the toolbar stays at the bottom.",
          )}
        </p>
      )}
      {item.canAdapt && <AdaptMod item={item} controller={mods} />}
      {item.error ? (
        <p role="alert" className="text-sm wrap-anywhere text-destructive">
          {item.error}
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
          <p className="text-sm text-muted-foreground">{summary}</p>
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

  if (isNativeApp(app) && canLaunch(app)) return <BlenderDetailMods />;
  const included = fig || photo ? <CommentPreview photo={photo} /> : null;
  if (!reviewed && !included && !theme)
    return <p className="text-sm text-muted-foreground">{gt("No mods yet.")}</p>;
  return (
    <>
      {reviewed ? (
        <ReviewedCards mods={reviewed} app={app} open={!!current}>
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
