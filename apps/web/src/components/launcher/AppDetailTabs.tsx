import { AgentNativeIntegration } from "./AgentNativeIntegration";
import { Tabs } from "@base-ui/react/tabs";
import { useGT } from "gt-react";
import {
  type ComponentProps,
  type ReactNode,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import { StoreShare } from "./StoreShare";
import { StoreTitle } from "./StoreTitle";

type Section = "overview" | "mods";

const tabStyle =
  "inline-flex min-h-10 items-center rounded-lg px-5 text-sm font-semibold text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring data-active:bg-background data-active:text-foreground data-active:shadow-sm";

// An open mod fills the Mods section, so the page's own navigation steps aside.
const whileModOpen = "group-has-[[data-mod-detail]:not(:empty)]/detail:hidden";
// How long a programmatic scroll may keep the pill from following the scroll position.
const SETTLE_MS = 900;

function scrollParent(node: HTMLElement) {
  let parent = node.parentElement;
  while (parent && !/auto|scroll/.test(getComputedStyle(parent).overflowY))
    parent = parent.parentElement;
  return parent;
}

const smooth = () =>
  matchMedia("(prefers-reduced-motion: reduce)").matches ? ("auto" as const) : ("smooth" as const);

export function AppDetailTabs({
  app,
  name,
  children,
  mods,
}: {
  app?: ComponentProps<typeof AgentNativeIntegration>["app"];
  name: string;
  children: ReactNode;
  mods: ReactNode;
}) {
  const gt = useGT();
  const store = useContext(StoreShare);
  const [active, setActive] = useState<Section>(store?.mod ? "mods" : "overview");
  const root = useRef<HTMLDivElement>(null);
  const section = useRef<HTMLElement>(null);
  const settling = useRef<number | undefined>(undefined);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The scroll position lives in the DOM. The active pill follows it.
  useEffect(() => {
    const page = root.current;
    const target = section.current;
    const scroller = page && scrollParent(page);
    if (!page || !target || !scroller) return;
    let frame = 0;
    function settle() {
      window.clearTimeout(settling.current);
      settling.current = undefined;
    }
    function follow() {
      frame = 0;
      if (settling.current !== undefined || !target || !scroller) return;
      const top = target.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
      const atEnd =
        scroller.scrollTop > 0 &&
        scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 2;
      setActive(top <= scroller.clientHeight * 0.4 || atEnd ? "mods" : "overview");
    }
    function onScroll() {
      if (!frame) frame = requestAnimationFrame(follow);
    }
    scroller.addEventListener("scroll", onScroll, { passive: true });
    scroller.addEventListener("scrollend", settle);
    return () => {
      scroller.removeEventListener("scroll", onScroll);
      scroller.removeEventListener("scrollend", settle);
      cancelAnimationFrame(frame);
      settle();
    };
  }, []);

  const linked = !!store?.mod;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- A link to one mod opens the page already scrolled to the Mods.
  useEffect(() => {
    if (linked) section.current?.scrollIntoView({ block: "start" });
  }, [linked]);

  function go(next: Section) {
    store?.clearMod();
    setActive(next);
    window.clearTimeout(settling.current);
    settling.current = window.setTimeout(() => {
      settling.current = undefined;
    }, SETTLE_MS);
    if (next === "mods") section.current?.scrollIntoView({ block: "start", behavior: smooth() });
    else if (root.current) scrollParent(root.current)?.scrollTo({ top: 0, behavior: smooth() });
  }

  return (
    <Tabs.Root
      value={active}
      onValueChange={(next) => go(next === "mods" ? "mods" : "overview")}
      className="group/detail space-y-5"
    >
      {app && <AgentNativeIntegration app={app} showMods={() => go("mods")} />}
      <div ref={root} className={`sticky top-0 z-20 -mb-1 bg-background py-2 ${whileModOpen}`}>
        <Tabs.List
          aria-label={name}
          activateOnFocus
          className="flex w-fit max-w-full rounded-xl bg-muted p-1"
        >
          <Tabs.Tab value="overview" className={tabStyle}>
            {gt`Overview`}
          </Tabs.Tab>
          <Tabs.Tab value="mods" className={tabStyle}>
            {gt`Mods`}
          </Tabs.Tab>
        </Tabs.List>
      </div>
      <div className={`space-y-5 ${whileModOpen}`}>{children}</div>
      <section id="mods" ref={section} className="scroll-mt-16 space-y-5">
        <h2 className={`border-t pt-6 text-lg font-semibold tracking-tight ${whileModOpen}`}>
          <StoreTitle>{gt`Mods`}</StoreTitle>
        </h2>
        {mods}
      </section>
    </Tabs.Root>
  );
}
