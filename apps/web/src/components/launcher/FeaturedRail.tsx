import { Radio as RadioPrimitive } from "@base-ui/react/radio";
import { shuffled } from "@agent-native/shell/storeShuffle";
import { StoreVideo, type StoreClip } from "./StoreVideo";
import { GalleryPopup } from "./StoreGallery";
import { Dialog, DialogTrigger } from "../ui/dialog";
import { StoreTitle } from "./StoreTitle";
import { useGT, T } from "gt-react";
import { ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import {
  Children,
  useEffect,
  useLayoutEffect,
  useId,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
  type Ref,
} from "react";
import { useStableCallback } from "~/hooks/useStableCallback";
import { observeResize } from "~/lib/observeResize";
import { cn } from "~/lib/utils";
import { Button } from "../ui/button";
import styles from "./launcher-art.module.css";

const ROTATE_MS = 6000;

function reducedMotion() {
  return typeof window.matchMedia === "function"
    ? window.matchMedia("(prefers-reduced-motion: reduce)").matches
    : false;
}

// A return from an app resumes the same shelves, including their order and height.
export function usePromoShuffle(previousSeed?: number) {
  const [seed] = useState(() =>
    import.meta.env.MODE === "test"
      ? undefined
      : (previousSeed ?? Math.floor(Math.random() * 2 ** 32)),
  );
  const shuffle = <T,>(items: readonly T[]): readonly T[] =>
    seed === undefined ? items : shuffled(items, seed);
  return { seed, shuffle };
}

function advance(track: HTMLElement, direction: number) {
  const gap = parseFloat(getComputedStyle(track).columnGap);
  const stride = (track.firstElementChild?.getBoundingClientRect().width ?? 0) + gap;
  const sign = getComputedStyle(track).direction === "rtl" ? -1 : 1;
  const page = Math.max(1, Math.round((track.clientWidth + gap) / stride));
  track.scrollBy({ left: sign * direction * page * stride });
}

export function usePaging(count: number, label?: string) {
  const gt = useGT();
  const rail = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ first: true, last: true });
  const measure = useStableCallback((track: HTMLElement) => {
    if (!track.clientWidth) return;
    const offset = Math.abs(track.scrollLeft);
    const first = offset < 1;
    const last = offset + track.clientWidth >= track.scrollWidth - 1;
    setEdges((old) => (old.first === first && old.last === last ? old : { first, last }));
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Scroll limits also change when the pane resizes or the catalog arrives.
  useLayoutEffect(() => {
    const track = rail.current;
    if (!track || count < 2) return;
    measure(track);
    return observeResize(track, () => measure(track));
  }, [count, measure]);
  function control(previous: boolean) {
    if (count < 2 || (edges.first && edges.last)) return null;
    const blocked = previous ? edges.first : edges.last;
    const Icon = previous ? ChevronLeftIcon : ChevronRightIcon;
    return (
      <Button
        size="icon-sm"
        variant="ghost"
        aria-disabled={blocked}
        aria-label={
          previous
            ? label
              ? gt`Previous in ${{ name: label }}`
              : gt`Previous featured app`
            : label
              ? gt`Next in ${{ name: label }}`
              : gt`Next featured app`
        }
        onClick={() => {
          if (!blocked && rail.current) advance(rail.current, previous ? -1 : 1);
        }}
      >
        <Icon className="rtl:rotate-180" />
      </Button>
    );
  }
  return {
    rail,
    previous: control(true),
    next: control(false),
    onScroll: (event: React.UIEvent<HTMLDivElement>) => measure(event.currentTarget),
  };
}

const columns = "auto-cols-[100%] gap-x-6 @2xl:auto-cols-[calc((100%-1.5rem)/2)]";

export function FeaturedRail({
  children,
  interval = ROTATE_MS,
  title,
  onSeeAll,
  rows,
}: {
  readonly children: ReactNode;
  readonly interval?: number;
  readonly title?: string;
  readonly onSeeAll?: () => void;
  readonly rows?: ReactNode;
}) {
  const gt = useGT();
  const count = Children.count(children);
  const { rail, previous, next, onScroll } = usePaging(count);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Rotate only while Featured is visible and idle.
  useEffect(() => {
    const track = rail.current;
    if (!track || count < 2 || reducedMotion()) return;
    const timer = window.setInterval(() => {
      if (
        document.hidden ||
        !track.clientWidth ||
        track.parentElement?.matches(":hover, :focus-within, :has([aria-expanded=true])")
      )
        return;
      const bounds = track.getBoundingClientRect();
      if (bounds.bottom <= 0 || bounds.top >= window.innerHeight) return;
      if (Math.abs(track.scrollLeft) + track.clientWidth >= track.scrollWidth - 1)
        track.scrollTo({ left: 0 });
      else advance(track, 1);
    }, interval);
    return () => window.clearInterval(timer);
  }, [count, interval, rail]);
  return (
    <section aria-label={title ?? gt`Featured`} className="min-w-0">
      <div className="mb-3 flex min-h-8 flex-wrap items-center justify-between gap-2 sm:min-h-7">
        <h2 className="text-lg font-semibold tracking-tight">{title ?? <T>Featured</T>}</h2>
        <div className="flex shrink-0 items-center gap-1">
          {onSeeAll && (
            <Button size="sm" variant="ghost-muted" onClick={onSeeAll}>
              {gt`See all`}
            </Button>
          )}
          {previous}
          {next}
        </div>
      </div>
      <div
        ref={rail}
        onScroll={onScroll}
        className={cn(
          columns,
          "grid grid-flow-col snap-x snap-mandatory overflow-x-auto motion-safe:scroll-smooth [scrollbar-width:none]",
        )}
      >
        {children}
      </div>
      {rows}
    </section>
  );
}

export function HighlightGrid({ children }: { children: ReactNode }) {
  return (
    <div className="grid min-w-0 gap-x-6 gap-y-4 empty:hidden @2xl:grid-cols-2">{children}</div>
  );
}

export function DiscoverGrid({ children, label }: { children: ReactNode; label: string }) {
  const count = Children.count(children);
  const { rail, previous, next, onScroll } = usePaging(count, label);
  return (
    <div className="relative grid min-w-0 grid-cols-2 @xl:block">
      <div className="justify-self-end @xl:absolute @xl:top-1/2 @xl:-start-8 @xl:z-10 @xl:-translate-y-1/2 @3xl:-start-9">
        {previous}
      </div>
      <div
        ref={rail}
        data-discover-grid=""
        onScroll={onScroll}
        className={cn(
          columns,
          "@5xl:auto-cols-[calc((100%-3rem)/3)]",
          "relative col-span-full row-start-1 grid grid-flow-col snap-x snap-mandatory overflow-x-auto motion-safe:scroll-smooth [scrollbar-width:none] [&>*]:snap-start",
          count > 2 ? "grid-rows-3" : count === 2 ? "grid-rows-2" : "grid-rows-1",
          count <= 2 ? "@2xl:grid-rows-1" : count <= 4 && "@2xl:grid-rows-2",
          count <= 3 ? "@5xl:grid-rows-1" : count <= 6 && "@5xl:grid-rows-2",
        )}
      >
        {children}
      </div>
      <div className="@xl:absolute @xl:top-1/2 @xl:-end-8 @xl:z-10 @xl:-translate-y-1/2 @3xl:-end-9">
        {next}
      </div>
    </div>
  );
}

// A poster adds media above the same listing row, with separate zoom and detail targets.
export function StoreTile({
  id,
  mod = false,
  name,
  pitch,
  image,
  video,
  badge,
  titleBadge,
  cta,
  ctaVisible = false,
  icon,
  onSelect,
  triggerRef,
  action,
  radio = false,
}: {
  readonly id?: string | undefined;
  readonly mod?: boolean;
  readonly name: string;
  readonly pitch: ReactNode;
  readonly image?: string | undefined;
  readonly video?: StoreClip | undefined;
  readonly badge?: ReactNode;
  readonly titleBadge?: ReactNode;
  readonly cta?: ReactNode;
  readonly ctaVisible?: boolean;
  readonly icon?: ReactNode;
  readonly onSelect?: (trigger: HTMLElement) => void;
  readonly triggerRef?: Ref<HTMLButtonElement> | undefined;
  readonly action?: ReactNode;
  readonly radio?: boolean;
}) {
  const dom = useId();
  const gt = useGT();
  const text = (
    <>
      {badge ? (
        <span className={styles.modIcon}>
          {icon}
          {badge}
        </span>
      ) : (
        icon
      )}
      <span className="min-w-0 flex-1">
        <span className="flex flex-wrap items-center gap-x-2">
          <StoreTitle
            id={`${dom}-name`}
            className={cn("max-w-full text-balance font-semibold tracking-tight", mod && "text-sm")}
          >
            {name}
          </StoreTitle>
          {titleBadge}
        </span>
        {pitch && (
          <span
            id={`${dom}-pitch`}
            data-store-summary=""
            className="block truncate text-xs text-muted-foreground"
          >
            {pitch}
          </span>
        )}
      </span>
    </>
  );
  const trigger = cn(
    "flex min-w-0 flex-1 cursor-pointer items-center gap-3 rounded-xl text-start focus-visible:inset-ring-2 focus-visible:inset-ring-ring",
    mod && "basis-36 @max-3xs/listing:basis-full",
    id && styles.feature,
  );
  const row = (
    <div
      data-store-row={id ? "featured" : "compact"}
      className={cn(
        "flex min-w-0 items-center gap-2",
        mod ? "@container/listing flex-wrap" : styles.appRow,
        id ? "pt-2 pb-3" : mod && !pitch ? "py-1" : "py-3",
        !radio && "relative",
      )}
    >
      {radio ? (
        <RadioPrimitive.Root
          value={id}
          className={trigger}
          aria-labelledby={`${dom}-name`}
          aria-describedby={`${dom}-pitch`}
        >
          {text}
        </RadioPrimitive.Root>
      ) : (
        <button
          type="button"
          ref={triggerRef}
          className={trigger}
          aria-labelledby={
            cta ? `${dom}-name ${dom}-action` : mod || image ? `${dom}-name` : undefined
          }
          aria-describedby={(image || mod) && pitch ? `${dom}-pitch` : undefined}
          onClick={(event) => onSelect?.(event.currentTarget)}
        >
          {text}
        </button>
      )}
      {cta && (
        <span id={`${dom}-action`} className={ctaVisible ? styles.previewLink : "sr-only"}>
          {cta}
        </span>
      )}
      {id && action ? (
        <div className="z-20 flex max-w-full items-center gap-2">{action}</div>
      ) : (
        action
      )}
    </div>
  );
  if (!id) return row;
  return (
    <div className={cn(styles.tile, "group")} {...(mod ? { "data-mod": id } : { "data-art": id })}>
      {image && (
        <div className={styles.picture}>
          <TilePicture src={image} video={video} />
          {!radio && (
            <Dialog>
              <DialogTrigger
                render={
                  <button
                    type="button"
                    className="absolute inset-0 z-10 size-full cursor-zoom-in rounded-[inherit] focus-visible:inset-ring-2 focus-visible:inset-ring-ring"
                  />
                }
                aria-label={gt`Zoom in`}
                aria-describedby={`${dom}-name`}
              />
              <GalleryPopup name={name} images={[image]} video={video} />
            </Dialog>
          )}
        </div>
      )}
      {row}
    </div>
  );
}

/** A tile's picture or clip, whole. */
export function TilePicture({ src, video }: { src: string; video?: StoreClip | undefined }) {
  return video ? (
    <StoreVideo clip={video} poster={src} alt="" tile />
  ) : (
    <img className="block h-auto w-full rounded-[inherit]" src={src} alt="" />
  );
}

export function PromoCard(props: ComponentProps<typeof StoreTile>) {
  return (
    <article className="@container flex min-w-0 snap-start">
      <StoreTile {...props} />
    </article>
  );
}
