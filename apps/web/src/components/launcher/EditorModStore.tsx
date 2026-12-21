import { isExternalNativeApp } from "./nativeExternalClient";
import { NativePaneAction } from "./NativeReloadBar";
import { NativeCustomizeButton } from "./NativeExternalMods";
import { NativeRollback } from "./NativeRollback";
import { hasLocalWebMods, useHostModCards } from "./LocalWebMods";
import { NativeModCard } from "./NativeMods";
import { EditorRecommendation, editorRecommendations } from "./EditorRecommendations";
import { runtimeModEnabled } from "./runtimeMods";
import { useStableCallback } from "~/hooks/useStableCallback";
import { cn } from "~/lib/utils";
import { isSourceEditableEditor } from "@agent-native/shell/editorSources";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../ui/input-group";
import { hasSource, type SourceMod } from "./sourceClient";
import { isPending, useReviewedMods, type ReviewedMods } from "./useReviewedMods";
import { ReviewedGroupUndo, ReviewedPreviewNotice } from "./ReviewedAction";
import { InstalledMod, artworkRank, currentT3Revision, reviewedT3Id } from "./T3ModCard";
import { SidebarModCard, sidebarListing } from "./SidebarModCard";
import { useGT, useMessages } from "gt-react";
import { ChevronLeftIcon, ChevronRightIcon, XIcon, SearchIcon, PencilIcon } from "lucide-react";
import { type ReactNode, useRef, useState } from "react";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import { t3App, editors, canMatchTheme, toggleDrawer, toggleMod, useLibrary } from "./library";
import { modSummary } from "./ModArtwork";
import { hasPendingGets } from "./reviewedGetQueue";
import { ModCard, ModCollection, ModGrid, isPromoTile } from "./ModCard";
import { ModAction } from "./ModListing";
import { useModReopenNotice } from "./ModReopenNotice";
import { ModRowsSkeleton } from "./StoreSkeleton";

function useAppearanceMod() {
  const gt = useGT();
  return {
    id: "independent-theme" as const,
    name: gt`Match launcher theme`,
    summary: gt`Follow the launcher’s light or dark appearance.`,
    inverted: true,
  };
}

type Props =
  | { tab: Parameters<typeof canMatchTheme>[0]; onGoToApp?: () => void }
  | { preparing: Parameters<typeof canMatchTheme>[0]["app"]; onDismiss?: () => void }
  | {
      t3: {
        requested: SourceMod | null;
        privateMod: boolean;
        review: boolean;
        busy: boolean;
        reopenRequired: boolean;
        back: () => void;
      };
      renderTools: (mods: ReviewedMods, stayInTools: () => void) => ReactNode;
    };
export function EditorModStore(props: Props & { fullPane?: boolean }) {
  const t3 = "t3" in props ? props.t3 : null;
  const tab = "tab" in props ? props.tab : null;
  const preparing = "preparing" in props ? props.preparing : null;
  const gt = useGT();
  const m = useMessages();
  const { library } = useLibrary();
  const app = tab?.photo
    ? editors.find((editor) => editor.id === "photocraft")!
    : (preparing ?? tab?.app ?? t3App);
  const [selected, select] = useState<string | null>(null);
  const theme = useAppearanceMod();
  const mods = t3 ? [theme] : [];
  const external = isExternalNativeApp(app);
  const fullPane = external || props.fullPane;
  const dismiss = "preparing" in props ? props.onDismiss : external ? undefined : toggleDrawer;
  const local = hasSource && (external || hasLocalWebMods(app.id));
  const host = useHostModCards(app.id, local);
  const [restoring, setRestoring] = useState(false);
  const [editing, setEditing] = useState(false);
  const available = hasSource && (!!t3 || isSourceEditableEditor(app.id));
  const reviewed = useReviewedMods(available, app.id);
  const listings = reviewed.items.filter((item) => item.appId === app.id).map(sidebarListing);
  if (t3)
    listings.sort((a, b) => artworkRank(a.kind ?? "custom") - artworkRank(b.kind ?? "custom"));
  const working = listings.some(({ item }) => isPending(item));
  const batchTrigger = useRef<HTMLElement | null>(null);
  const focusBack = useStableCallback((button: HTMLButtonElement | null) => {
    if (batchTrigger.current) button?.focus({ preventScroll: true });
  });
  const notice = useModReopenNotice({
    appId: app.id,
    controller: reviewed,
    onSelect: (id) => {
      batchTrigger.current =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
      select(id);
    },
    reopenRequired: t3?.reopenRequired,
  });
  const pending = !t3 && (working || hasPendingGets(app.id));
  const showReopen = !pending && !!notice;
  // Keep the row hint when there is no actionable banner (for example, a photo copy).
  const hideReopen = pending || (showReopen && !tab?.photo && !t3);
  const [query, setQuery] = useState("");
  const count =
    listings.length +
    mods.length +
    (local ? host.mods.length : 0) +
    editorRecommendations(app.id, "", m).length;
  const searchable = count >= 8;
  if (!searchable && query) setQuery("");
  const search = searchable ? query.toLocaleLowerCase().trim() : "";
  const matches = (name: string, summary: string, promoId: string) =>
    !search ||
    [name, summary, modSummary(promoId, m)].some((text) =>
      text?.toLocaleLowerCase().includes(search),
    );
  const recommendations = editorRecommendations(app.id, search, m);
  const results = listings.filter(({ item, summary, promoId }) =>
    matches(item.name, summary, promoId),
  );
  const hostResults = local
    ? host.mods.filter((mod) => matches(mod.name, mod.summary, app.id + ":" + mod.id))
    : [];
  // Keep one keyed list as a card moves from Get to Installed.
  const cardsInOrder: ReactNode[] = [];
  const installedCards: ReactNode[] = [];
  const group = (installed: boolean) => (installed ? installedCards : cardsInOrder);
  for (const row of results) {
    group(row.item.installed).push(
      <SidebarModCard
        hideReopen={hideReopen}
        key={row.item.id}
        listing={row}
        mods={reviewed}
        onSelect={() => select(row.item.id)}
      />,
    );
  }
  if (!external) {
    for (const mod of hostResults) {
      group(mod.installed).push(<NativeModCard key={mod.id} sidebar appId={app.id} mod={mod} />);
    }
  }
  for (const choice of recommendations) {
    const install = library.installed[app.id];
    group(!!install && runtimeModEnabled(choice.mod, install.mods)).push(
      <EditorRecommendation key={choice.mod.id} sidebar appId={app.id} choice={choice} />,
    );
  }
  if (installedCards.length && cardsInOrder.length) {
    cardsInOrder.push(
      <h3
        key="installed"
        className="col-span-full border-t pt-4 text-xs font-medium text-muted-foreground"
      >
        {gt`Installed`}
      </h3>,
    );
  }
  cardsInOrder.push(...installedCards);
  const options = mods.filter((mod) => matches(mod.name, mod.summary, app.id + ":" + mod.id));
  const requested =
    t3?.requested && !t3.privateMod
      ? currentT3Revision(reviewedT3Id(t3.requested), reviewed)
      : undefined;
  const selectedId = requested?.id ?? (t3 && currentT3Revision(selected, reviewed)?.id) ?? selected;
  const listing = listings.find(({ item }) => item.id === selectedId);
  const custom =
    selected === "tools" ||
    !!t3?.review ||
    !!(t3?.requested && !requested && (!reviewed.loading || t3.privateMod));
  const detail = mods.find((mod) => mod.id === selected);
  const browsing = !custom && !listing && !detail;
  const title = gt`${{ name: app.name }} mods`;
  function optionActions({ id, name, inverted }: (typeof mods)[number]) {
    const installed = !!library.installed[app.id]?.mods.includes(id) !== inverted;
    return {
      installedStatus: installed && <InstalledMod />,
      action: (
        <ModAction
          name={name}
          installed={installed}
          onChange={(enable) => toggleMod(app.id, id, enable !== inverted)}
        />
      ),
    };
  }
  function back() {
    if (t3?.requested || (custom && t3?.review)) {
      t3.back();
      if (!requested) return;
    }
    select(null);
    batchTrigger.current?.focus({ preventScroll: true });
    batchTrigger.current = null;
  }
  const showCustomFooter =
    browsing && !preparing && !tab?.photo && (available || (hasSource && app.web));
  const onGoToApp = "tab" in props ? props.onGoToApp : undefined;
  return (
    <aside
      aria-label={title}
      className={cn(
        "flex w-(--launcher-pane) max-w-full shrink-0 flex-col border-l bg-background text-sm",
        fullPane && "@container/native size-full border-l-0",
        !fullPane && !t3 && "absolute inset-y-0 right-0 z-40 shadow-md md:static md:shadow-none",
        !fullPane &&
          tab &&
          "@max-[680px]/editor:static @max-[680px]/editor:h-1/2 @max-[680px]/editor:w-full @max-[680px]/editor:border-t @max-[680px]/editor:border-l-0",
      )}
    >
      {(external || (fullPane && preparing)) && (
        <NativePaneAction
          app={app}
          state={host.nativeStatus}
          preparing={!!preparing}
          restoring={restoring || editing}
        />
      )}
      <header className={cn("space-y-3 px-4 py-3", !fullPane && "border-b")}>
        <div className="flex items-center gap-2">
          {!browsing && (
            <Button
              variant="ghost"
              size="icon-xs"
              disabled={custom && t3?.busy}
              ref={focusBack}
              aria-label={gt`Back to mods`}
              onClick={back}
            >
              <ChevronLeftIcon />
            </Button>
          )}
          <h2 className="min-w-0 flex-1 truncate font-semibold tracking-tight">
            {custom
              ? gt`Custom mods`
              : external && !preparing && browsing && host.mods.length > 0
                ? gt`Customize ${{ name: app.name }} with mods`
                : fullPane
                  ? gt`Mods`
                  : title}
          </h2>
          {external &&
            tab &&
            browsing &&
            host.nativeStatus?.installed &&
            host.nativeStatus.editableWorkspace && (
              <NativeCustomizeButton
                key={app.id}
                state={host.nativeStatus}
                appName={app.name}
                mode="build"
                disabled={restoring || pending}
                onStatus={host.setStatus}
                onBusyChange={setEditing}
                onError={(title) => toastManager.add({ type: "error", title })}
              />
            )}
          {dismiss && (
            <Button variant="ghost" size="icon-xs" aria-label={gt`Close mods`} onClick={dismiss}>
              <XIcon />
            </Button>
          )}
        </div>
        {browsing && searchable && (
          <InputGroup>
            <InputGroupAddon>
              <SearchIcon />
            </InputGroupAddon>
            <InputGroupInput
              type="search"
              placeholder={gt`Search mods`}
              aria-label={gt`Search mods`}
              value={query}
              onChange={(event) => setQuery(event.currentTarget.value)}
            />
            {query && (
              <InputGroupAddon align="inline-end">
                <Button
                  size="icon-xs"
                  variant="ghost"
                  aria-label={gt`Clear search`}
                  onClick={() => setQuery("")}
                >
                  <XIcon />
                </Button>
              </InputGroupAddon>
            )}
          </InputGroup>
        )}
      </header>
      <fieldset
        data-editor-update=""
        hidden={custom || !!t3}
        disabled={working}
        className="min-w-0 px-4 not-empty:pt-3 empty:hidden"
      />
      <div className="px-4 not-empty:pt-3">{notice}</div>
      {available && reviewed.error && !custom && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-2 px-4 pt-3 text-xs text-destructive"
        >
          {gt`Could not load mods.`}
          <Button size="sm" variant="outline" onClick={() => void reviewed.refresh()}>
            {gt`Refresh`}
          </Button>
        </div>
      )}
      <div hidden={!browsing} className="min-h-0 flex-1 overflow-y-auto px-4 pb-4">
        <ModCollection>
          {local && host.error ? (
            <p role="alert" className="py-3 text-destructive">
              {host.error}
            </p>
          ) : (local && host.loading) || (available && reviewed.loading && !listings.length) ? (
            <ModRowsSkeleton />
          ) : (
            !hostResults.length &&
            !results.length &&
            !options.length &&
            !recommendations.length &&
            !(available && reviewed.error) && (
              <p role="status" className="py-4 text-muted-foreground">
                {search ? gt`No results found.` : gt`No mods yet.`}
              </p>
            )
          )}
          <div
            className={
              fullPane
                ? "grid grid-cols-1 gap-x-6 gap-y-4 pb-4 @2xl/native:grid-cols-2"
                : "space-y-4 not-empty:py-4"
            }
          >
            {cardsInOrder}
            {external && hostResults.length > 0 && (
              <div className="col-span-full">
                <ModGrid
                  items={hostResults.map((mod) => {
                    const card = {
                      appId: app.id,
                      sidebar: true,
                      installed: mod.installed,
                      promoId: app.id + ":" + mod.id,
                    };
                    return {
                      key: mod.id,
                      promo: isPromoTile(card),
                      node: (
                        <NativeModCard
                          sidebar
                          appId={app.id}
                          mod={mod}
                          busy={restoring || editing}
                        />
                      ),
                    };
                  })}
                />
              </div>
            )}
            {external &&
              tab &&
              host.nativeStatus?.installed &&
              host.nativeStatus.verified &&
              host.nativeStatus.source === "managed" && (
                <div className="col-span-full flex flex-wrap items-center gap-2 border-t pt-3 empty:hidden">
                  <NativeRollback
                    appId={host.nativeStatus.id}
                    state={host.nativeStatus}
                    disabled={editing}
                    onBusyChange={setRestoring}
                    onStatus={host.setStatus}
                    onRestored={() => {
                      toastManager.add({
                        type: "success",
                        title: gt`Restored previous ${{ name: app.name }} profile files.`,
                      });
                    }}
                  />
                </div>
              )}
            {results.some(({ item }) => item.canUndo) && (
              <ReviewedGroupUndo controller={reviewed} appId={app.id} />
            )}
          </div>
          {options.length > 0 && (
            <section className="border-t pt-4 first:border-0">
              <h3 className="text-xs font-medium text-muted-foreground">{gt`Built-in options`}</h3>
              <div className="grid gap-4 pt-3">
                {options.map((mod) => (
                  <ModCard
                    key={mod.id}
                    appId={app.id}
                    promoId={app.id + ":" + mod.id}
                    name={mod.name}
                    summary={mod.summary}
                    {...optionActions(mod)}
                    onDetail={() => select(mod.id)}
                  />
                ))}
              </div>
            </section>
          )}
        </ModCollection>
      </div>
      {!custom && listing && (
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4">
          <SidebarModCard
            hideReopen={hideReopen}
            key={listing.item.id}
            listing={listing}
            mods={reviewed}
          />
          {listing.item.canUndo && <ReviewedGroupUndo controller={reviewed} appId={app.id} />}
        </div>
      )}
      {detail && (
        <div className="space-y-4 overflow-y-auto p-4">
          <ModCard
            detailOnly
            sidebar
            appId={app.id}
            promoId={app.id + ":" + detail.id}
            name={detail.name}
            summary={detail.summary}
            {...optionActions(detail)}
          />
        </div>
      )}
      <div hidden={!custom} className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4">
        {"t3" in props ? (
          custom && props.renderTools(reviewed, () => select("tools"))
        ) : (
          <div data-style-controls={app.id} />
        )}
      </div>
      {(showCustomFooter || onGoToApp) && (
        <div className="space-y-2 border-t p-3">
          {showCustomFooter && (
            <>
              <ReviewedPreviewNotice
                items={reviewed.items.filter((item) => item.appId === app.id)}
              />
              <Button className="w-full" variant="outline" onClick={() => select("tools")}>
                <PencilIcon />
                {gt`Custom mods`}
                <ChevronRightIcon className="ms-auto" />
              </Button>
            </>
          )}
          {onGoToApp && (
            <Button
              className="w-full"
              variant={showReopen ? "outline" : "default"}
              onClick={onGoToApp}
            >
              {gt`Go to app`}
              <ChevronRightIcon />
            </Button>
          )}
        </div>
      )}
    </aside>
  );
}
