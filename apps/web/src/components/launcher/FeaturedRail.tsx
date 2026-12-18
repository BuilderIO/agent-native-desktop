import { StoreTitle } from "./StoreTitle";
import { useGT, T } from "gt-react";
import { ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import { Children, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { cn } from "~/lib/utils";
import { Button } from "../ui/button";
import styles from "./launcher-art.module.css";

const ROTATE_MS = 6000;

function reducedMotion() {
  return typeof window.matchMedia === "function"
    ? window.matchMedia("(prefers-reduced-motion: reduce)").matches
    : false;
}

function mulberry32(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function shuffled<T>(items: readonly T[], seed: number): T[] {
  const next = mulberry32(seed);
  const result = [...items];
  for (let index = result.length - 1; index > 0; index--) {
    const other = Math.floor(next() * (index + 1));
    [result[index], result[other]] = [result[other]!, result[index]!];
  }
  return result;
}

// A return from an app resumes the same shelves, including their order and height.
export function usePromoShuffle(previousSeed?: number) {
  const [seed] = useState(() =>
    import.meta.env.MODE === "test" || reducedMotion()
      ? undefined
      : (previousSeed ?? Math.floor(Math.random() * 2 ** 32)),
  );
  const shuffle = <T,>(items: readonly T[]): readonly T[] =>
    seed === undefined ? items : shuffled(items, seed);
  return { seed, shuffle };
}

function scrollBySlot(track: HTMLElement, direction: number) {
  const slot = track.children[1]?.getBoundingClientRect().left;
  const start = track.firstElementChild?.getBoundingClientRect().left;
  if (slot === undefined || start === undefined) return;
  track.scrollBy({ left: (slot - start) * direction });
}

export function FeaturedRail({
  children,
  label,
  title,
  action,
  below,
  hero = false,
  interval = ROTATE_MS,
}: {
  readonly children: ReactNode;
  readonly label?: string;
  readonly title?: ReactNode;
  readonly action?: ReactNode;
  readonly below?: ReactNode;
  readonly hero?: boolean;
  readonly interval?: number;
}) {
  const gt = useGT();
  const rail = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ first: true, last: false });
  const [paused, setPaused] = useState(false);
  const count = Children.count(children);
  function scrollCards(direction: number) {
    if (rail.current) scrollBySlot(rail.current, direction);
  }
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The timer is an external clock that stops on hover, focus, hidden tabs and reduced motion.
  useEffect(() => {
    if (count < 2 || paused || reducedMotion()) return;
    const timer = window.setInterval(() => {
      const track = rail.current;
      if (!track?.clientWidth || document.hidden) return;
      const end = Math.abs(track.scrollLeft) + track.clientWidth >= track.scrollWidth - 1;
      if (end) track.scrollTo({ left: 0 });
      else scrollBySlot(track, 1);
    }, interval);
    return () => window.clearInterval(timer);
  }, [count, paused, interval]);
  return (
    <section
      aria-label={label ?? gt("Featured")}
      className="space-y-3"
      onPointerEnter={() => setPaused(true)}
      onPointerLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setPaused(false);
      }}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-semibold tracking-tight">{title ?? <T>Featured</T>}</h2>
        <div className="flex items-center gap-1">
          {action}
          <div
            className={cn("flex gap-1", hero ? count < 2 && "hidden" : count <= 2 && "@3xl:hidden")}
          >
            <Button
              size="icon-sm"
              variant="ghost"
              disabled={edges.first}
              aria-label={
                label ? gt("Previous in {name}", { name: label }) : gt("Previous featured app")
              }
              onClick={() => scrollCards(-1)}
            >
              <ChevronLeftIcon />
            </Button>
            <Button
              size="icon-sm"
              variant="ghost"
              disabled={edges.last}
              aria-label={label ? gt("Next in {name}", { name: label }) : gt("Next featured app")}
              onClick={() => scrollCards(1)}
            >
              <ChevronRightIcon />
            </Button>
          </div>
        </div>
      </div>
      <div
        ref={rail}
        onScroll={(event) => {
          const { scrollLeft, scrollWidth, clientWidth } = event.currentTarget;
          const first = Math.abs(scrollLeft) < 1;
          const last = Math.abs(scrollLeft) + clientWidth >= scrollWidth - 1;
          if (first !== edges.first || last !== edges.last) setEdges({ first, last });
        }}
        className={cn(
          "grid grid-flow-col snap-x snap-mandatory gap-4 overflow-x-auto motion-safe:scroll-smooth [scrollbar-width:none]",
          hero ? styles.hero : "auto-cols-[92%] @3xl:auto-cols-[calc(50%-8px)]",
        )}
      >
        {children}
      </div>
      {below}
    </section>
  );
}

// The one promo tile for apps and mods: Discover, Apps and Mods all render this.
export function PromoCard({
  id,
  name,
  pitch,
  image,
  modBadge,
  cta,
  ctaVisible = false,
  onSelect,
  action,
}: {
  readonly id: string;
  readonly name: string;
  readonly pitch?: string | undefined;
  readonly image?: string | undefined;
  readonly modBadge?: ReactNode;
  readonly cta: ReactNode;
  readonly ctaVisible?: boolean;
  readonly onSelect: (trigger: HTMLElement) => void;
  readonly action?: ReactNode;
}) {
  const dom = useId();
  return (
    <article className="@container flex min-w-0 snap-start">
      <div
        className={cn(styles.cover, "w-full")}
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
          {image && modBadge ? (
            <span className={styles.screen}>
              <img className="block w-full rounded-[inherit]" src={image} alt="" />
              {modBadge}
            </span>
          ) : image ? (
            <img className={styles.screen} src={image} alt="" />
          ) : null}
        </button>
        {action ? <div className={styles.action}>{action}</div> : null}
      </div>
    </article>
  );
}
