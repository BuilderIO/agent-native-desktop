import { shuffled } from "@agent-native/shell/storeShuffle";
import { storePalettes, type StorePalette } from "./storePalette";
import { StoreVideo, type StoreClip } from "./StoreVideo";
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
  type ReactNode,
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
        track.parentElement?.matches(":hover, :focus-within")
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
          onSeeAll ? "auto-cols-[100%] @2xl:auto-cols-[calc((100%-1rem)/2)]" : styles.hero,
          "grid grid-flow-col snap-x snap-mandatory gap-4 overflow-x-auto motion-safe:scroll-smooth [scrollbar-width:none]",
        )}
      >
        {children}
      </div>
      {rows}
    </section>
  );
}

export function HighlightGrid({ children }: { children: ReactNode }) {
  return <div className="grid min-w-0 gap-4 empty:hidden @2xl:grid-cols-2">{children}</div>;
}

export function DiscoverGrid({ children, label }: { children: ReactNode; label: string }) {
  const count = Children.count(children);
  const { rail, previous, next, onScroll } = usePaging(count, label);
  return (
    <div className="relative min-w-0">
      <div className="absolute top-1/2 -start-4 z-10 -translate-y-1/2 @xl:-start-8 @3xl:-start-9">
        {previous}
      </div>
      <div
        ref={rail}
        data-discover-grid=""
        onScroll={onScroll}
        className={cn(
          "relative grid auto-cols-[100%] grid-flow-col snap-x snap-mandatory gap-x-7 overflow-x-auto motion-safe:scroll-smooth [scrollbar-width:none] [&>*]:snap-start",
          "@2xl:auto-cols-[calc((100%-1.75rem)/2)] @5xl:auto-cols-[calc((100%-3.5rem)/3)]",
          count > 3 && "@max-xl:mx-4",
          count > 2 ? "grid-rows-3" : count === 2 ? "grid-rows-2" : "grid-rows-1",
          count <= 2 ? "@2xl:grid-rows-1" : count <= 4 && "@2xl:grid-rows-2",
          count <= 3 ? "@5xl:grid-rows-1" : count <= 6 && "@5xl:grid-rows-2",
        )}
      >
        {children}
      </div>
      <div className="absolute top-1/2 -end-4 z-10 -translate-y-1/2 @xl:-end-8 @3xl:-end-9">
        {next}
      </div>
    </div>
  );
}
// The one promo tile for apps and mods: Discover, Apps and Mods all render this.
export function PromoCard({
  id,
  name,
  pitch,
  image,
  video,
  modBadge,
  cta,
  palette: assigned,
  ctaVisible = false,
  onSelect,
  action,
}: {
  readonly id: string;
  readonly name: string;
  readonly pitch?: string | undefined;
  readonly image?: string | undefined;
  readonly video?: StoreClip | undefined;
  readonly modBadge?: ReactNode;
  readonly cta: ReactNode;
  readonly palette?: StorePalette | undefined;
  readonly ctaVisible?: boolean;
  readonly onSelect: (trigger: HTMLElement) => void;
  readonly action?: ReactNode;
}) {
  const dom = useId();
  const palette = assigned ?? storePalettes([id])[0]!;
  return (
    <article className="@container flex min-w-0 snap-start">
      <div
        className={cn(styles.cover, styles.promo, "w-full", video && "group")}
        data-palette={palette.family}
        style={palette.style}
        {...(modBadge ? { "data-mod": id } : { "data-art": id })}
      >
        <button
          type="button"
          className={styles.feature}
          aria-labelledby={`${dom}-name ${dom}-action`}
          aria-describedby={`${dom}-pitch`}
          onClick={(event) => onSelect(event.currentTarget)}
        >
          <StoreTitle id={`${dom}-name`} className={styles.coverName}>
            {name}
          </StoreTitle>
          <StoreTitle id={`${dom}-pitch`} className={styles.coverPitch}>
            {pitch ?? ""}
          </StoreTitle>
          <span id={`${dom}-action`} className={ctaVisible ? styles.previewLink : "sr-only"}>
            {cta}
          </span>
          {video ? null : image && modBadge ? (
            <span className={styles.screen}>
              <img className="block w-full rounded-[inherit]" src={image} alt="" />
              {modBadge}
            </span>
          ) : image ? (
            <img className={styles.screen} src={image} alt="" />
          ) : null}
        </button>
        {image && video && (
          <span className={cn(styles.screen, "pointer-events-none")}>
            <StoreVideo clip={video} poster={image} alt="" tile />
            {modBadge}
          </span>
        )}
        {action ? <div className={styles.action}>{action}</div> : null}
      </div>
    </article>
  );
}
