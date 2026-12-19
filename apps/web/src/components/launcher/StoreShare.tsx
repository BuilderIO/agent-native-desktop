import { T, useGT } from "gt-react";
import { ChevronLeftIcon, ShareIcon } from "lucide-react";
import {
  createContext,
  useContext,
  useEffect,
  type ReactNode,
  type Ref,
  type RefObject,
} from "react";
import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { isEditableFocused } from "~/lib/editableFocus";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import { collectionLink, modLink } from "./storeLinks";

export const StoreShare = createContext<{
  modTarget: (appId: string) => ReactNode;
  copy: (link: string) => void;
  mod: string | undefined;
  clearMod: () => void;
  filter: string | undefined;
} | null>(null);

export function StoreDetailHeader({
  link,
  back,
  modBack,
}: {
  link: string | undefined;
  back: () => void;
  modBack?: Ref<HTMLButtonElement>;
}) {
  const store = useContext(StoreShare);
  const gt = useGT();
  return (
    <div className="flex items-center justify-between gap-2">
      <Button size="sm" variant="ghost" onClick={back} ref={modBack}>
        <ChevronLeftIcon />
        {modBack ? gt("Back to mods") : <T>Back</T>}
      </Button>
      {link && store && (
        <Button
          size="sm"
          variant="outline"
          title={gt("Copy link")}
          onClick={() => store.copy(link)}
        >
          <ShareIcon />
          <T>Share</T>
        </Button>
      )}
    </div>
  );
}

// A detail renders in a portal while its listing stays mounted.
export function visibleStoreMod(main: HTMLElement) {
  return [...main.querySelectorAll<HTMLElement>("[data-store-mod]")].find((item) =>
    item.checkVisibility(),
  );
}

export function useStoreCopy(
  scroller: RefObject<HTMLElement | null>,
  tab: string | null,
  app: string | undefined,
  search: string,
  category: string | null,
) {
  const gt = useGT();
  const { copyToClipboard } = useCopyToClipboard({
    onCopy: () => toastManager.add({ type: "success", title: gt("URL copied") }),
    onError: () => toastManager.add({ type: "error", title: gt("Could not copy") }),
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The keyboard shortcut belongs only to the visible Store.
  useEffect(() => {
    if (!tab) return;
    function onKeyDown(event: KeyboardEvent) {
      const main = scroller.current;
      if (
        !main ||
        !tab ||
        event.defaultPrevented ||
        event.repeat ||
        event.isComposing ||
        event.key.toLowerCase() !== "l" ||
        !event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        event.shiftKey ||
        isEditableFocused(event.target) ||
        !main.checkVisibility() ||
        main.closest("[inert], [aria-hidden=true]") ||
        (event.target instanceof Element &&
          event.target !== document.body &&
          !main.contains(event.target) &&
          !event.target.closest('[aria-current="page"]'))
      )
        return;
      event.preventDefault();
      const mod = visibleStoreMod(main);
      const filter = main.querySelector<HTMLElement>("[data-store-filter]")?.dataset.storeFilter;
      const link = mod
        ? (modLink(mod.dataset.storeMod) ?? app ?? collectionLink("mods", "", null))
        : (app ?? collectionLink(tab, search, category, filter));
      copyToClipboard(link, undefined);
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [scroller, tab, app, search, category, copyToClipboard]);
  return (link: string) => copyToClipboard(link, undefined);
}
