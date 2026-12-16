import { useGT, useMessages } from "gt-react";
import { ChevronLeftIcon } from "lucide-react";
import { createContext, useContext, useRef, useState, type ReactNode } from "react";
import { useStableCallback } from "~/hooks/useStableCallback";
import { createPortal } from "react-dom";
import { Button } from "../ui/button";
import { ModAction, ModListing } from "./ModListing";
import { ReviewedProgress } from "./ReviewedProgress";
import { ModArtwork, modImages, modPromo, modSummary } from "./ModArtwork";
import { ScreenshotGallery } from "./StoreGallery";

const DetailHost = createContext<HTMLDivElement | null>(null);

// Keep the list mounted, including its subscriptions, while a card fills the same pane.
export function ModCollection({ children }: { children: ReactNode }) {
  const [host, setHost] = useState<HTMLDivElement | null>(null);
  return (
    <DetailHost.Provider value={host}>
      <div ref={setHost} className="empty:hidden [&:not(:empty)+*]:hidden" />
      <div className="min-w-0 space-y-4">{children}</div>
    </DetailHost.Provider>
  );
}

type ModCardProps = {
  name: string;
  summary: string;
  icon?: ReactNode;
  promoId?: string | undefined;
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
      disabled?: boolean | undefined;
      onGet: () => void;
      onRemove?: (() => void) | undefined;
      onCancel?: (() => void) | undefined;
    }
);

export function ModCard(props: ModCardProps) {
  const gt = useGT();
  const resolve = useMessages();
  const host = useContext(DetailHost);
  const [detail, setDetail] = useState(false);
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
  const icon = promoId ? <ModArtwork id={promoId} /> : props.icon;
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
    node.focus({ preventScroll: true });
    node.scrollIntoView({ block: "nearest" });
  });
  function back() {
    props.onDetailChange?.(false);
    setDetail(false);
  }
  const action =
    "action" in props ? (
      props.action
    ) : props.pending ? (
      <ReviewedProgress
        name={name}
        label={props.installed ? gt("Removing…") : gt("Installing…")}
        onCancel={props.onCancel}
      />
    ) : props.installed && !props.onRemove ? (
      <span className="text-xs font-medium text-muted-foreground">{gt("Installed")}</span>
    ) : (
      <ModAction
        name={name}
        installed={props.installed}
        disabled={!!props.disabled}
        onChange={(enable) => (enable ? props.onGet() : props.onRemove?.())}
      />
    );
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
    const images = promoId && modImages(promoId);
    const body = (
      <article
        aria-label={name}
        className="min-w-0 space-y-4 py-2"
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
          <Button size="sm" variant="ghost" onClick={back} ref={focusBack}>
            <ChevronLeftIcon />
            {gt("Back to mods")}
          </Button>
        )}
        <div className="flex flex-wrap items-center gap-3">
          {icon}
          <h3 className="min-w-0 flex-1 text-lg font-semibold tracking-tight wrap-anywhere">
            {name}
          </h3>
          {action}
        </div>
        {message}
        <p className="text-sm leading-relaxed wrap-anywhere text-muted-foreground">{summary}</p>
        {images && images.length > 0 ? (
          <ScreenshotGallery name={name} images={images} />
        ) : (
          props.fallbackGallery
        )}
        {children}
      </article>
    );
    return detail && host ? createPortal(body, host) : body;
  }
  if (promoId) {
    const promo = modPromo(promoId);
    const tagline = modSummary(promoId, resolve) || summary;
    return (
      <article aria-label={name} data-mod-card={promoId} className="@container min-w-0">
        <div className="relative isolate overflow-hidden rounded-2xl border bg-background shadow-xs transition-shadow hover:shadow-md focus-within:border-ring">
          {promo && <img alt="" src={promo} className="block aspect-[2.9] w-full object-cover" />}
          <div className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-2 gap-y-2 p-3 @xs:gap-x-3 @sm:p-4">
            <span className="flex size-12 shrink-0 items-center justify-center @sm:row-span-2 [&>*]:size-full @xs:size-14 @sm:size-16">
              {icon}
            </span>
            <button
              type="button"
              ref={restoreTrigger}
              aria-label={name}
              onClick={showDetails}
              className="min-w-0 cursor-pointer @sm:self-end text-start outline-none after:absolute after:inset-0 after:rounded-2xl focus-visible:after:inset-ring-2 focus-visible:after:inset-ring-ring"
            >
              <span className="block text-sm leading-tight font-semibold tracking-tight wrap-anywhere @xs:text-base @sm:text-lg">
                {name}
              </span>
            </button>
            <div className="relative z-10 flex max-w-24 flex-wrap items-center justify-end gap-1 @sm:row-span-2 @sm:max-w-36">
              {action}
            </div>
            <span
              data-mod-summary=""
              className="col-span-full truncate text-xs text-muted-foreground @xs:text-sm @sm:col-span-1 @sm:col-start-2 @sm:row-start-2 @sm:self-start"
            >
              {tagline}
            </span>
            {message && <div className="col-span-full">{message}</div>}
          </div>
        </div>
      </article>
    );
  }
  return (
    <div className="min-w-0">
      <ModListing
        name={name}
        summary={summary}
        icon={icon}
        action={action}
        triggerRef={restoreTrigger}
        onSelect={showDetails}
      />
      {message}
    </div>
  );
}
