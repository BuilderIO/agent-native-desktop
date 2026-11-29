import { useEffect, useRef } from "react";

import { useBrowserLibraryStore } from "./library/browserLibraryStore";

/** Adds the page the tab has loaded to the library history, and keeps its title current. */
export function useRecordBrowserVisit(input: {
  readonly enabled: boolean;
  readonly url: string | null;
  readonly title: string | null;
}) {
  const { enabled, url, title } = input;
  const visit = useBrowserLibraryStore((state) => state.visit);
  const retitle = useBrowserLibraryStore((state) => state.retitle);
  const recordedUrl = useRef<string | null>(null);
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
}
