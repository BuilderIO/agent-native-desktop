import { useEffect, useRef } from "react";

import { useBrowserLibraryStore } from "./library/browserLibraryStore";

/** Sends a visit to browsing memory, which the user turned on. */
export type RememberVisit = (visit: { readonly url: string; readonly title: string }) => void;

/** Adds the page the tab has loaded to the library history, and keeps its title current. */
export function useRecordBrowserVisit(input: {
  readonly enabled: boolean;
  readonly url: string | null;
  readonly title: string | null;
  /** Null when browsing memory is off, or this tab is private. */
  readonly remember: RememberVisit | null;
}) {
  const { enabled, url, title, remember } = input;
  const visit = useBrowserLibraryStore((state) => state.visit);
  const retitle = useBrowserLibraryStore((state) => state.retitle);
  const recordedUrl = useRef<string | null>(null);
  const rememberedUrl = useRef<string | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- records a committed navigation in the persisted history; a page titles itself after it commits
  useEffect(() => {
    if (!enabled || url === null) {
      recordedUrl.current = null;
      return;
    }
    if (recordedUrl.current !== url) {
      recordedUrl.current = url;
      visit({ url, title: title ?? "" });
    } else if (title) {
      retitle({ url, title });
    }
  }, [enabled, url, title, visit, retitle]);
  // Once per page, when its title is known: a page titles itself after it commits, and a second
  // send for the new title would count one visit twice.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hands a committed navigation to the server's memory, once per page
  useEffect(() => {
    if (!enabled || remember === null || url === null) {
      rememberedUrl.current = null;
      return;
    }
    if (!title || rememberedUrl.current === url) return;
    rememberedUrl.current = url;
    remember({ url, title });
  }, [enabled, remember, url, title]);
}
