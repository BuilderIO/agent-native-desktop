import { T, useGT } from "gt-react";
import {
  ChevronLeftIcon,
  EllipsisIcon,
  ShareIcon,
  PinIcon,
  PinOffIcon,
  Trash2Icon,
  LinkIcon,
} from "lucide-react";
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
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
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
  appActions,
}: {
  link: string | undefined;
  back: () => void;
  appActions?: {
    pin?: { pinned: boolean; toggle: () => void } | undefined;
    uninstall?: (() => void) | undefined;
    busy?: boolean;
  };
  modBack?: Ref<HTMLButtonElement>;
}) {
  const store = useContext(StoreShare);
  const gt = useGT();
  const copy = link && store ? () => store.copy(link) : undefined;
  const pin = appActions?.pin;
  return (
    <div className="flex items-center justify-between gap-2">
      <Button size="sm" variant="ghost" onClick={back} ref={modBack}>
        <ChevronLeftIcon />
        {modBack ? gt`Back to mods` : <T>Back</T>}
      </Button>
      {appActions
        ? (pin || copy || appActions.uninstall) && (
            <Menu>
              <MenuTrigger
                render={<Button size="icon-sm" variant="ghost" aria-label={gt`More actions`} />}
              >
                <EllipsisIcon />
              </MenuTrigger>
              <MenuPopup align="end" width="content">
                {pin && (
                  <MenuItem onClick={pin.toggle}>
                    {pin.pinned ? <PinOffIcon /> : <PinIcon />}
                    {pin.pinned ? gt`Unpin` : gt`Pin`}
                  </MenuItem>
                )}
                {copy && (
                  <MenuItem onClick={copy}>
                    <LinkIcon />
                    {gt`Copy link`}
                  </MenuItem>
                )}
                {appActions.uninstall && (
                  <>
                    {(pin || copy) && <MenuSeparator />}
                    <MenuItem
                      variant="destructive"
                      disabled={!!appActions.busy}
                      onClick={appActions.uninstall}
                    >
                      <Trash2Icon />
                      {gt`Uninstall`}
                    </MenuItem>
                  </>
                )}
              </MenuPopup>
            </Menu>
          )
        : copy && (
            <Button size="sm" variant="outline" title={gt`Copy link`} onClick={copy}>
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
    onCopy: () => toastManager.add({ type: "success", title: gt`URL copied` }),
    onError: () => toastManager.add({ type: "error", title: gt`Could not copy` }),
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
