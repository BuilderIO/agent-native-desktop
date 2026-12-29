import { INCOGNITO_BROWSER_PROFILE_ID } from "@t3tools/contracts/browserProfile";
import { type PreviewSessionSnapshot } from "@t3tools/contracts/preview";
import { type ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ReactNode } from "react";

import { PreviewFaviconIcon } from "~/components/preview/PreviewFaviconIcon";
import { useEnvironmentSettings, usePrimarySettings } from "~/hooks/useSettings";
import { browserMemoryEnvironment } from "~/state/browserMemory";
import { useAtomCommand } from "~/state/use-atom-command";
import { type DesktopPreviewOverlay } from "~/previewStateStore";

import { BrowserBookmarkButton, BrowserBookmarksBar } from "./BrowserLibraryChrome";
import {
  type OmniboxSuggestion,
  type OmniboxTab,
  libraryUrl,
  suggestOmnibox,
  topSites,
} from "@t3tools/shared/browserLibrary";
import { useBrowserLibraryStore } from "./library/browserLibraryStore";
import { useIsBrowserThread } from "./useBrowserThread";
import { useRecordBrowserVisit } from "./useRecordBrowserVisit";

interface Input {
  readonly threadRef: ScopedThreadRef;
  readonly profileId: string;
  readonly url: string;
  readonly title: string | null;
  /** True once the page has committed, so a load that failed or has not started is not recorded. */
  readonly loaded: boolean;
  readonly sessions: Readonly<Record<string, PreviewSessionSnapshot>>;
  readonly desktopByTabId: Readonly<Record<string, DesktopPreviewOverlay>>;
  readonly onNavigate: (url: string) => void;
  readonly onOpenInNewTab: (url: string) => void;
  readonly onSwitchTab: (tabId: string) => void;
}

/** The browser library's pieces of the preview chrome: the star, bookmarks bar, suggestions and new tab page. */
export function useBrowserLibraryChrome(input: Input) {
  const enabled = usePrimarySettings((settings) => settings.aiBrowserEnabled);
  const isBrowserThread = useIsBrowserThread(input.threadRef);
  const bookmarks = useBrowserLibraryStore((state) => state.bookmarks);
  const history = useBrowserLibraryStore((state) => state.history);
  const incognito = input.profileId === INCOGNITO_BROWSER_PROFILE_ID;

  const memoryOn = useEnvironmentSettings(
    input.threadRef.environmentId,
    (settings) => settings.aiBrowserMemoryEnabled,
  );
  const recordMemory = useAtomCommand(browserMemoryEnvironment.record, {
    label: "browser memory record",
  });
  useRecordBrowserVisit({
    enabled: enabled && !incognito,
    url: input.loaded ? input.url : null,
    title: input.title,
    // Only the browser app's own tabs: a dev server's preview is not the user's browsing.
    remember:
      memoryOn && isBrowserThread
        ? (visit) =>
            void recordMemory({ environmentId: input.threadRef.environmentId, input: visit })
        : null,
  });

  const openTabs = (): ReadonlyArray<OmniboxTab> =>
    Object.values(input.sessions).flatMap((session) => {
      // A private tab's pages are not offered to a normal tab, and the reverse.
      if ((session.profileId === INCOGNITO_BROWSER_PROFILE_ID) !== incognito) return [];
      const status = input.desktopByTabId[session.tabId]?.navStatus ?? session.navStatus;
      if (status._tag !== "Success") return [];
      return [{ tabId: session.tabId, url: status.url, title: status.title }];
    });

  const suggest = (query: string): ReadonlyArray<OmniboxSuggestion> =>
    suggestOmnibox({
      query,
      tabs: openTabs(),
      bookmarks,
      // Private browsing never writes history, but its suggestions still must not read it back.
      history: incognito ? [] : history,
      now: Date.now(),
    });

  const pickSuggestion = (suggestion: OmniboxSuggestion) => {
    if (suggestion.kind === "tab") input.onSwitchTab(suggestion.tabId);
    else input.onNavigate(suggestion.url);
  };

  const renderSuggestionIcon = (url: string): ReactNode => (
    <PreviewFaviconIcon threadRef={input.threadRef} url={url} className="size-4" />
  );

  return {
    enabled,
    isBrowserThread,
    omnibox: enabled
      ? { suggest, onPickSuggestion: pickSuggestion, renderSuggestionIcon }
      : { suggest: undefined, onPickSuggestion: undefined, renderSuggestionIcon: undefined },
    bookmarkButton:
      enabled && libraryUrl(input.url) !== null ? (
        <BrowserBookmarkButton url={input.url} title={input.title ?? ""} />
      ) : null,
    bookmarksBar:
      enabled && isBrowserThread ? (
        <BrowserBookmarksBar
          threadRef={input.threadRef}
          onOpen={input.onNavigate}
          onOpenInNewTab={input.onOpenInNewTab}
        />
      ) : null,
    newTabLibrary:
      enabled && isBrowserThread
        ? {
            bookmarks,
            topSites: incognito ? [] : topSites(history, history[0]?.lastVisitedAt ?? 0),
          }
        : null,
  };
}
