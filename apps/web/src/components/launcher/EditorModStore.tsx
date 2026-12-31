import { useNavigateToLauncher } from "~/hooks/useNavigateToLauncher";
import { threadSelection } from "~/launcherThreadTabs";
import { connectForCustomization } from "./installSession";
import { localWebEditWorkspace } from "./localWebClient";
import { useSourceChat } from "./useSourceChat";
import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { appLink } from "./storeLinks";
import { ShareIcon, CheckIcon } from "lucide-react";
import { isExternalNativeApp } from "./nativeExternalClient";
import { HandyTranscriptTools } from "./HandyTranscriptTools";
import { NativePaneAction } from "./NativeReloadBar";
import { CustomizationPrompt } from "./SetupComposer";
import type { SetupSubmission } from "./useSourceChat";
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
import { Fragment, type ReactNode, useRef, useState } from "react";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import {
  requestModIdea,
  selectLauncherPage,
  showModsDrawer,
  usesLocalWeb,
  t3App,
  editors,
  canMatchTheme,
  toggleDrawer,
  toggleMod,
  useLibrary,
} from "./library";
import { modSummary } from "./ModArtwork";
import { hasPendingGets } from "./reviewedGetQueue";
import { usePaging } from "./FeaturedRail";
import {
  ModCard,
  ModCollection,
  ModGrid,
  type ModGridItem,
  isPromoTile,
  promosFirst,
} from "./ModCard";
import { ModAction } from "./ModListing";
import { useModReopenNotice } from "./ModReopenNotice";
import { RevokedMods } from "./RevokedMods";
import { ModRowsSkeleton } from "./StoreSkeleton";

/** Get apps that record from the microphone. A denied grant records silence with no message. */
const RECORDING_APPS = new Set([
  "anarlog",
  "audacity",
  "handy",
  "hex",
  "meetily",
  "mixxx",
  "openwhispr",
]);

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
  | {
      preparing: Parameters<typeof canMatchTheme>[0]["app"];
      retry?: (() => void) | undefined;
      resume?: (() => void) | undefined;
      failureMessage?: string | undefined;
      onDismiss?: () => void;
    }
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
function Step({ number, done, children }: { number: number; done?: boolean; children: ReactNode }) {
  return (
    <section className="relative min-w-0 ps-9 pb-8 last:pb-0 not-last:before:absolute not-last:before:inset-s-3 not-last:before:top-8 not-last:before:bottom-2 not-last:before:border-s not-last:before:border-border @md/native:ps-11">
      <span
        aria-hidden
        className={cn(
          "absolute start-0 top-0 flex size-6 items-center justify-center rounded-full border text-xs font-medium",
          number === 1 && "bg-foreground text-background",
        )}
      >
        {done ? <CheckIcon className="size-3.5" /> : number}
      </span>
      {children}
    </section>
  );
}

function SetupNavigation({ id }: { id: string }) {
  const gt = useGT();
  const home = useNavigateToLauncher();
  const link = appLink(id);
  const { copyToClipboard, isCopied } = useCopyToClipboard<void>({});
  return (
    <div className="mb-5 flex items-center justify-between">
      <Button
        size="sm"
        variant="ghost"
        aria-label={gt`Back to Apps & Mods`}
        onClick={() => {
          threadSelection.fromHome = null;
          selectLauncherPage("store");
          void home("store");
        }}
      >
        <ChevronLeftIcon />
        {gt`Apps & Mods`}
      </Button>
      {link && (
        <Button size="sm" variant="ghost-muted" onClick={() => copyToClipboard(link)}>
          <ShareIcon />
          {isCopied ? gt`Copied` : gt`Share`}
        </Button>
      )}
    </div>
  );
}

export function EditorModStore(props: Props & { fullPane?: boolean }) {
  const t3 = "t3" in props ? props.t3 : null;
  const tab = "tab" in props ? props.tab : null;
  const preparing = "preparing" in props ? props.preparing : null;
  const gt = useGT();
  const m = useMessages();
  const { library, setupDraft, composeMod, panel, sideChat, customMods, active } = useLibrary();
  const app = tab?.photo
    ? editors.find((editor) => editor.id === "photocraft")!
    : (preparing ?? tab?.app ?? t3App);
  const [selection, select] = useState<string | null>(null);
  const selected = customMods && active === app.id ? "tools" : selection;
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
    if (customMods && active === app.id) showModsDrawer();
    select(null);
    batchTrigger.current?.focus({ preventScroll: true });
    batchTrigger.current = null;
  }
  const showCustomFooter =
    browsing && !preparing && !tab?.photo && (available || (hasSource && app.web));
  const onGoToApp = "tab" in props ? props.onGoToApp : undefined;
  const localEdit = usesLocalWeb(app.id);
  const chat = useSourceChat(true);
  const hasChoices = count > 0 || host.loading || reviewed.loading || reviewed.error || host.error;
  const canCustomize = external ? !!host.nativeStatus?.editableWorkspace : available || localEdit;
  const steps =
    !!fullPane &&
    browsing &&
    (external ||
      !!preparing ||
      (!!onGoToApp && !tab?.photo && canCustomize && (!hasChoices || setupDraft?.id === app.id)));
  // Keep one keyed list as a card moves from Get to Installed.
  const availableCards: ModGridItem[] = [];
  const installedCards: ModGridItem[] = [];
  const grid = fullPane && !steps;
  // Keep each card in its original group until the panel is reopened, even after Get.
  const [arrival, setArrival] = useState(() => new Map<string, boolean>());
  const additions = new Map<string, boolean>();
  function addCard(key: string, promoId: string, enabled: boolean, node: ReactNode) {
    const id = app.id + ":" + key;
    if (grid && !arrival.has(id)) additions.set(id, enabled);
    const installed = grid ? (arrival.get(id) ?? enabled) : enabled;
    const group = installed && !steps ? installedCards : availableCards;
    group.push({ key, promo: !!grid && !installed && isPromoTile({ promoId }), node });
  }
  for (const row of results) {
    addCard(
      row.item.id,
      row.promoId,
      row.item.installed,
      <SidebarModCard
        hideReopen={hideReopen}
        listing={row}
        mods={reviewed}
        onSelect={() => select(row.item.id)}
      />,
    );
  }
  if (!external || steps) {
    for (const mod of hostResults) {
      addCard(
        mod.id,
        app.id + ":" + mod.id,
        mod.installed,
        <NativeModCard
          sidebar
          appId={app.id}
          mod={mod}
          busy={external && (restoring || (!steps && editing))}
        />,
      );
    }
  }
  for (const choice of recommendations) {
    const install = library.installed[app.id];
    addCard(
      choice.mod.id,
      app.id + ":" + choice.mod.id,
      !!install && runtimeModEnabled(choice.mod, install.mods),
      <EditorRecommendation sidebar appId={app.id} choice={choice} />,
    );
  }
  if (additions.size) setArrival(new Map([...arrival, ...additions]));
  const renderCards = (cards: ModGridItem[]) =>
    grid ? promosFirst(cards) : cards.map(({ key, node }) => <Fragment key={key}>{node}</Fragment>);
  const cardsInOrder = renderCards(availableCards);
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
  cardsInOrder.push(...renderCards(installedCards));
  const { rail, onScroll, previous, next } = usePaging(steps ? cardsInOrder.length : 0, title);
  async function customize(idea: SetupSubmission) {
    if (preparing || editing) return;
    if (available) return requestModIdea(app.id, idea);
    setEditing(true);
    try {
      if (await connectForCustomization(app.id, app.name)) {
        const { workspace, prompt } = await localWebEditWorkspace(app.id);
        await chat(workspace, prompt, undefined, idea);
      }
    } catch {
      toastManager.add({
        type: "error",
        title: gt`Could not open the mod chat. Check your local server and try again.`,
      });
    }
    setEditing(false);
  }
  const retry = "preparing" in props ? props.retry : undefined;
  const resume = "preparing" in props ? props.resume : undefined;
  const failureMessage = "preparing" in props ? props.failureMessage : undefined;
  const revoked = available && !preparing && <RevokedMods key={app.id} appId={app.id} />;
  const header = (
    <header className={cn("space-y-3", !steps && "px-4 py-3", !fullPane && "border-b")}>
      <div className="flex flex-wrap items-center gap-2">
        {steps ? (
          <>
            <div className="min-w-0 flex-[1_1_210px]">
              <div className="flex flex-wrap items-baseline gap-2">
                <h2 className="text-lg font-semibold tracking-tight">{gt`Let’s add some mods`}</h2>
                <span className="ms-1 text-xs font-normal tracking-normal text-muted-foreground">{gt`Optional`}</span>
              </div>
              <p className="mt-1 text-sm text-muted-foreground">
                {preparing
                  ? gt`Choose now. Your mods will start when ${{ name: app.name }} is ready.`
                  : gt`Choose the features you’d like to add.`}
              </p>
            </div>
            {next && (
              <div className="flex shrink-0 items-center gap-1 self-start">
                {previous}
                {next}
              </div>
            )}
          </>
        ) : (
          <>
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
              {custom ? gt`Custom mods` : fullPane ? gt`Mods` : title}
            </h2>
          </>
        )}
        {dismiss && (
          <Button variant="ghost" size="icon-xs" aria-label={gt`Close mods`} onClick={dismiss}>
            <XIcon />
          </Button>
        )}
      </div>
      {!steps && revoked}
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
  );
  const contents = (
    <>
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
          {reviewed.busy ? gt`Reconnecting…` : gt`Could not load mods.`}
          <Button size="sm" variant="outline" onClick={() => void reviewed.refresh()}>
            {gt`Refresh`}
          </Button>
        </div>
      )}
      <div
        hidden={!browsing}
        inert={steps && editing}
        className={steps ? "mt-4" : "min-h-0 flex-1 overflow-y-auto px-4 pb-4"}
      >
        <ModCollection setup={!!steps}>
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
            search &&
            !(available && reviewed.error) && (
              <p role="status" className="py-4 text-muted-foreground">
                {gt`No results found.`}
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
            {steps && cardsInOrder.length > 0 ? (
              <div
                role="region"
                aria-label={title}
                ref={rail}
                onScroll={onScroll}
                className="col-span-full grid min-w-0 gap-4 py-1 [&>*]:min-w-0 snap-x snap-mandatory auto-cols-[88%] grid-flow-col overflow-x-auto motion-safe:scroll-smooth [scrollbar-width:none] @[580px]/native:auto-cols-[calc((100%-1rem)/2)] @[840px]/native:auto-cols-[calc((100%-2rem)/3)] [&>*]:snap-start"
              >
                {cardsInOrder}
              </div>
            ) : (
              cardsInOrder
            )}
            {!steps && external && hostResults.length > 0 && (
              <div className="col-span-full">
                <ModGrid
                  items={hostResults.map((mod) => ({
                    key: mod.id,
                    promo: isPromoTile({ promoId: app.id + ":" + mod.id }),
                    node: (
                      <NativeModCard sidebar appId={app.id} mod={mod} busy={restoring || editing} />
                    ),
                  }))}
                />
              </div>
            )}
            {!steps &&
              external &&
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
    </>
  );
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
      {!steps && header}
      {steps ? (
        <div className="min-h-0 flex-1 overflow-y-auto scrollbar-gutter-both">
          <div data-store-steps="" className="mx-auto max-w-5xl px-4 py-5 @lg/native:px-8">
            {revoked}
            <SetupNavigation id={app.id} />
            <Step number={1} done={!preparing}>
              <div inert={editing}>
                <NativePaneAction
                  app={app}
                  state={host.nativeStatus}
                  preparing={!!preparing}
                  retry={retry}
                  resume={resume}
                  failureMessage={failureMessage}
                  open={onGoToApp}
                  restoring={restoring}
                />
              </div>
              {RECORDING_APPS.has(app.id) && !preparing && host.nativeStatus?.installed && (
                <p className="mt-3 text-xs text-muted-foreground">
                  {gt`Recordings silent? Turn on ${{ name: app.name }} in System Settings > Privacy & Security > Microphone.`}
                  {app.id === "anarlog" && (
                    <>
                      {" "}
                      {gt`If Anarlog still asks for system audio after you allow it, quit Anarlog (⌘Q) and reopen it here.`}
                    </>
                  )}
                </p>
              )}
            </Step>
            {app.id === "handy" && !preparing && host.nativeStatus && (
              <HandyTranscriptTools status={host.nativeStatus} />
            )}
            {hasChoices && (
              <Step number={2}>
                {header}
                {contents}
              </Step>
            )}
            {canCustomize && !(sideChat && !preparing && panel === "chat") && (
              <Step number={hasChoices ? 3 : 2}>
                <h2 className="text-lg font-semibold tracking-tight">{gt`Customize ${{ name: app.name }} any way you like`}</h2>
                <p className="mt-1 mb-4 text-sm text-muted-foreground">{gt`Describe a change and work with an agent to make it yours.`}</p>
                {external && host.nativeStatus ? (
                  <NativeCustomizeButton
                    key={app.id}
                    state={host.nativeStatus}
                    appName={app.name}
                    mode="build"
                    disabled={!!preparing || restoring || pending}
                    onStatus={host.setStatus}
                    onBusyChange={setEditing}
                    onError={(title) => toastManager.add({ type: "error", title })}
                  />
                ) : (
                  <CustomizationPrompt
                    appId={app.id}
                    busy={editing || !!composeMod}
                    disabled={!!preparing}
                    onContinue={(idea) => void customize(idea)}
                  />
                )}
              </Step>
            )}
          </div>
        </div>
      ) : (
        contents
      )}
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
      {(showCustomFooter || (onGoToApp && !steps)) && (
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
          {onGoToApp && !steps && (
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
