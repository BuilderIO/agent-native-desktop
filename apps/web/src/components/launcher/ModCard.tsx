import { storePalettes, type StorePalette } from "./storePalette";
import { cn } from "~/lib/utils";
import { ModChatLink } from "./ModChatLink";
import { StoreTitle } from "./StoreTitle";
import { useGT, useMessages } from "gt-react";
import { createContext, Fragment, useContext, useRef, useState, type ReactNode } from "react";
import { useStableCallback } from "~/hooks/useStableCallback";
import { createPortal } from "react-dom";
import { StoreShare, StoreDetailHeader } from "./StoreShare";
import { modLink } from "./storeLinks";
import { useStoreGet } from "./storeGet";
import { ModAction, ModAppLabel, ModListing } from "./ModListing";
import { ModBatchRow, ModDetailOpen } from "./ModManageMenu";
import { ReviewedProgress } from "./ReviewedProgress";
import { ModArtwork, modDescription, modImages, modSummary, recommendedMod } from "./ModArtwork";
import { isExternalNativeApp } from "./nativeExternalClient";
import { modAppBadge } from "./StoreArt";
import { ScreenshotGallery, StoreScreenshot, StoreScreenshotImage } from "./StoreGallery";
import styles from "./launcher-art.module.css";

const SetupCards = createContext(false);
const DetailHost = createContext<HTMLDivElement | null>(null);

// Keep the list mounted, including its subscriptions, while a card fills the same pane.
export function ModCollection({
  children,
  setup = false,
}: {
  children: ReactNode;
  setup?: boolean;
}) {
  const [host, setHost] = useState<HTMLDivElement | null>(null);
  return (
    <DetailHost.Provider value={host}>
      <div ref={setHost} data-mod-detail="" className="empty:hidden [&:not(:empty)+*]:hidden" />
      <SetupCards value={setup}>
        <div className="min-w-0 space-y-4">{children}</div>
      </SetupCards>
    </DetailHost.Provider>
  );
}

type ModCardProps = {
  name: string;
  summary: string;
  // Replaces the description while it runs, so the card keeps its size.
  setupNote?: ReactNode;
  screenshotName?: string | undefined;
  icon?: ReactNode;
  compact?: boolean;
  batchRow?: boolean;
  sidebar?: boolean;
  installedStatus?: ReactNode;
  appId?: string;
  // Store cards say which app the mod changes. Sidebars inside that app leave it out.
  appName?: string | undefined;
  grouped?: boolean;
  requiresApp?: string | undefined;
  // Blocks Get and Manage only. People can still read a mod while the installer is busy.
  actionsDisabled?: boolean | undefined;
  promoId?: string | undefined;
  palette?: StorePalette | undefined;
  detailOnly?: boolean;
  error?: string | undefined;
  feedback?: ReactNode;
  children?: ReactNode;
  onDetailChange?: ((showing: boolean) => void) | undefined;
  onDetail?: (() => void) | undefined;
  fallbackGallery?: ReactNode;
} & (
  | { action: ReactNode }
  | {
      installed: boolean;
      pending?: boolean | undefined;
      viewProgress?: (() => Promise<void>) | undefined;
      disabled?: boolean | undefined;
      onGet: () => void;
      onRemove?: (() => void) | undefined;
      onCancel?: (() => void) | undefined;
    }
);

/** Whether a card renders as a big promo tile, rather than a compact row. */
export function isPromoTile(
  props: Pick<ModCardProps, "appId" | "promoId" | "compact" | "installedStatus" | "sidebar"> & {
    installed?: boolean;
  },
) {
  return (
    !!props.promoId &&
    !!modImages(props.promoId)[0] &&
    !props.compact &&
    !props.installedStatus &&
    (!props.sidebar ||
      !props.installed ||
      (props.appId !== undefined && isExternalNativeApp({ id: props.appId })))
  );
}

/** Keep the Store artwork and grid positions stable as Get turns into Manage. */
export function ModGrid({
  items,
}: {
  items: readonly { key: string; promo: boolean; node: ReactNode }[];
}) {
  const ordered = [...items.filter((item) => item.promo), ...items.filter((item) => !item.promo)];
  const split = items.some((item) => item.promo) && items.some((item) => !item.promo);
  const divider = ordered.findIndex((item) => !item.promo);
  return (
    <div
      className={cn(
        "grid gap-x-6 gap-y-6 empty:hidden",
        "@2xl:grid-cols-2",
        (divider === 3 || (divider === -1 && items.length === 3)) && "@2xl/native:grid-cols-3",
      )}
    >
      {ordered.map((item, index) => (
        <Fragment key={item.key}>
          {split && index === divider && (
            <div aria-hidden className="col-span-full -mb-2 border-t" />
          )}
          <div className="min-w-0">{item.node}</div>
        </Fragment>
      ))}
    </div>
  );
}

export function ModCard(props: ModCardProps) {
  const gt = useGT();
  const resolve = useMessages();
  const host = useContext(DetailHost);
  const setup = useContext(SetupCards);
  const store = useContext(StoreShare);
  const [selected, setDetail] = useState(false);
  const detail = selected || (!props.batchRow && !!props.promoId && props.promoId === store?.mod);
  const origin = useRef<{ scroller?: HTMLElement | undefined; top: number } | null>(null);
  // Restore focus when React has actually remounted the listing button.
  const restoreTrigger = useStableCallback((button: HTMLButtonElement | null) => {
    const saved = origin.current;
    if (!button || !saved) return;
    origin.current = null;
    button.focus({ preventScroll: true });
    if (saved.scroller) saved.scroller.scrollTop = saved.top;
  });
  const { name, summary, children, error, onDetail, promoId } = props;
  useStoreGet(
    promoId,
    "onGet" in props &&
      !props.installed &&
      !props.pending &&
      !props.disabled &&
      !props.actionsDisabled
      ? props.onGet
      : undefined,
  );
  const setupNote =
    props.setupNote ??
    ("pending" in props && props.pending && !props.installed && props.requiresApp
      ? gt`Installing ${{ name: props.requiresApp }}`
      : undefined);
  const images = promoId ? modImages(promoId) : [];
  const badge = images.length && props.appId ? modAppBadge(props.appId) : null;
  const pitch = promoId ? modSummary(promoId, resolve) : undefined;
  const app =
    props.sidebar || (props.grouped && !detail && !props.detailOnly) ? undefined : props.appName;
  const icon = promoId ? (
    <ModArtwork id={promoId} small={!images.length || (!detail && !props.detailOnly)} />
  ) : (
    props.icon
  );
  const showDetails =
    onDetail ??
    (() => {
      let scroller = host?.parentElement;
      while (scroller && !/auto|scroll/.test(getComputedStyle(scroller).overflowY))
        scroller = scroller.parentElement;
      origin.current = { scroller: scroller ?? undefined, top: scroller?.scrollTop ?? 0 };
      props.onDetailChange?.(true);
      setDetail(true);
    });
  const focusBack = useStableCallback((node: HTMLButtonElement | null) => {
    if (!node || !host) return;
    if (!node.closest("[inert], [aria-hidden=true]")) node.focus({ preventScroll: true });
    node.scrollIntoView({ block: "nearest" });
  });
  function back() {
    store?.clearMod();
    props.onDetailChange?.(false);
    setDetail(false);
  }
  const control =
    "action" in props ? (
      props.action
    ) : props.pending ? (
      <ReviewedProgress
        name={name}
        label={props.installed ? gt`Removing…` : gt`Installing…`}
        onCancel={props.onCancel}
      />
    ) : props.installed && !props.onRemove ? (
      <span className="text-xs font-medium text-muted-foreground">{gt`Installed`}</span>
    ) : (
      <ModAction
        name={name}
        installed={props.installed}
        disabled={!!props.disabled}
        onChange={(enable) => (enable ? props.onGet() : props.onRemove?.())}
      />
    );
  const action = props.actionsDisabled ? (
    <fieldset disabled className="contents">
      {control}
    </fieldset>
  ) : (
    control
  );
  const viewProgress = "viewProgress" in props ? props.viewProgress : undefined;
  const tile = isPromoTile({ ...props, promoId });
  const chat = viewProgress ? (
    <ModChatLink
      progress={"pending" in props && !!props.pending}
      showLabel={tile || detail}
      onClick={() => void viewProgress()}
    />
  ) : null;
  const message = (props.feedback || error) && (
    <>
      {props.feedback}
      {error && (
        <p role="alert" className="text-xs wrap-anywhere text-destructive">
          {error}
        </p>
      )}
    </>
  );
  if (detail || props.detailOnly) {
    const description = (promoId && modDescription(promoId)) || summary;
    const showDescription = !images.length || description !== pitch;
    const body = (
      <article
        aria-label={name}
        data-store-mod={store ? (promoId ?? "") : undefined}
        className={cn(
          props.sidebar ? "@container" : "@container/mod-detail",
          "min-w-0",
          images.length ? "space-y-4 py-2" : "max-w-2xl space-y-3",
        )}
        onKeyDown={(event) => {
          if (
            detail &&
            event.key === "Escape" &&
            !event.defaultPrevented &&
            event.currentTarget.contains(event.target as Node)
          ) {
            event.preventDefault();
            event.stopPropagation();
            back();
          }
        }}
      >
        {!props.detailOnly && (
          <StoreDetailHeader link={modLink(promoId)} back={back} modBack={focusBack} />
        )}
        <div className="flex flex-wrap items-center gap-3">
          {icon}
          <div className="min-w-0 flex-1">
            <h3 className="text-lg font-semibold tracking-tight">
              <StoreTitle>{name}</StoreTitle>
            </h3>
            {app && (
              <p className="text-sm text-muted-foreground">
                <ModAppLabel app={app} />
              </p>
            )}
          </div>
          <div
            className={
              props.sidebar
                ? "flex w-full flex-wrap items-center gap-2"
                : "flex min-w-0 flex-wrap items-center gap-2 @max-md:w-full"
            }
          >
            <ModDetailOpen
              value={props.appId && !props.sidebar ? store?.modTarget(props.appId) : null}
            >
              <ModBatchRow value={null}>{action}</ModBatchRow>
              {chat}
            </ModDetailOpen>
          </div>
        </div>
        {message}
        {images.length > 0 && (
          <ScreenshotGallery
            key={promoId}
            name={props.screenshotName ?? name}
            images={images}
            heading={pitch}
            stacked={props.sidebar}
            badge={badge}
          />
        )}
        {!images.length && props.fallbackGallery}
        {(showDescription || setupNote) && (
          <div className="grid">
            {showDescription && (
              <p
                aria-hidden={!!setupNote}
                className={`col-start-1 row-start-1 max-w-prose text-base leading-relaxed wrap-anywhere whitespace-pre-line text-foreground/85 ${setupNote ? "invisible" : ""}`}
              >
                {description}
              </p>
            )}
            {setupNote && (
              <p
                role="status"
                className="col-start-1 row-start-1 max-w-prose text-base leading-relaxed text-muted-foreground"
              >
                {setupNote}
              </p>
            )}
          </div>
        )}
        {children}
      </article>
    );
    return detail && host ? createPortal(body, host) : body;
  }
  if (props.batchRow) {
    return (
      <>
        <button
          type="button"
          ref={restoreTrigger}
          onClick={showDetails}
          className="flex min-w-0 cursor-pointer items-center gap-2 rounded-md py-1 text-start focus-visible:outline-2 focus-visible:outline-ring"
        >
          {promoId && <ModArtwork id={promoId} small="mini" />}
          <span className="min-w-0 wrap-anywhere font-medium">{name}</span>
        </button>
        <div className="max-w-1/2 shrink-0 empty:hidden">{action}</div>
      </>
    );
  }
  if (setup && promoId)
    return (
      <article
        aria-label={name}
        data-mod-card={promoId}
        className="relative flex h-full min-w-0 flex-col gap-2"
      >
        <div className="flex aspect-2/1 items-center justify-center overflow-hidden rounded-xl bg-muted px-2">
          {images[0] ? (
            <span className="mt-3 h-[calc(100%-0.75rem)] w-full overflow-hidden rounded-t-md shadow-sm">
              <StoreScreenshotImage src={images[0]} modId={promoId} alt="" />
            </span>
          ) : (
            <ModArtwork id={promoId} />
          )}
        </div>
        <div className="mt-1 flex items-center gap-2">
          {images[0] && icon}
          <div className="min-w-0">
            {!("installed" in props ? props.installed : props.installedStatus) &&
              recommendedMod(promoId) && (
                <span className="block text-xs font-medium text-info-foreground">{gt`Recommended`}</span>
              )}
            <button
              type="button"
              ref={restoreTrigger}
              onClick={showDetails}
              className="cursor-pointer text-start font-semibold tracking-tight outline-none after:absolute after:inset-0 after:rounded-xl focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-ring"
            >
              <StoreTitle>{name}</StoreTitle>
            </button>
          </div>
        </div>
        <span data-mod-summary="" className="text-ui leading-5 text-muted-foreground">
          {pitch || summary}
        </span>
        <div className="relative mt-auto flex flex-wrap items-center gap-2 pt-1">
          {action}
          {chat}
          {!chat && setupNote && (
            <span role="status" className="text-xs text-muted-foreground">
              {setupNote}
            </span>
          )}
        </div>
        {message}
      </article>
    );
  if (images[0] && tile) {
    const palette = props.palette ?? storePalettes([promoId!])[0]!;
    return (
      <article
        aria-label={name}
        data-mod-card={promoId}
        className="@container flex h-full min-w-0 flex-col"
      >
        <div
          className={styles.cover}
          data-mod={promoId}
          data-palette={palette.family}
          style={palette.style}
        >
          <div className={styles.modFeature}>
            {icon}
            <button
              type="button"
              ref={restoreTrigger}
              aria-label={name}
              onClick={showDetails}
              className="cursor-pointer text-start outline-none after:absolute after:inset-0 after:z-10 after:rounded-2xl focus-visible:after:inset-ring-2 focus-visible:after:inset-ring-current"
            >
              <StoreTitle className={styles.coverName}>{name}</StoreTitle>
            </button>
            {app && (
              <span className="mt-1 text-xs">
                <ModAppLabel app={app} />
              </span>
            )}
            <span data-mod-summary="" className={styles.coverPitch}>
              <StoreTitle>{pitch || summary}</StoreTitle>
            </span>
            <div className={styles.modActions}>
              {action}
              {chat}
              {!chat && setupNote && (
                <span role="status" className="min-w-0 truncate text-xs font-medium">
                  {setupNote}
                </span>
              )}
            </div>
            <StoreScreenshot src={images[0]} modId={promoId} alt="" badge={badge} />
          </div>
        </div>
        {message}
      </article>
    );
  }
  return (
    <div className="min-w-0">
      <ModListing
        name={name}
        summary={props.installedStatus ? undefined : summary}
        setupNote={setupNote}
        app={app}
        icon={icon}
        action={
          props.installedStatus ||
          ("viewProgress" in props ? (
            <span className="inline-flex shrink-0 items-center gap-1">
              {chat ?? <span aria-hidden className="size-7" />}
              {action}
            </span>
          ) : (
            action
          ))
        }
        triggerRef={restoreTrigger}
        onSelect={showDetails}
      />
      {message}
    </div>
  );
}
