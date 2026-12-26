import { Star, X } from "lucide-react";
import { useGT } from "gt-react";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";

import { Button } from "~/components/ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { PreviewFaviconIcon } from "~/components/preview/PreviewFaviconIcon";
import { cn } from "~/lib/utils";

import { displayHost, isBookmarked, libraryUrl } from "@t3tools/shared/browserLibrary";
import { useBrowserLibraryStore } from "./library/browserLibraryStore";

/** Bookmarks or removes the page the tab shows. */
export function BrowserBookmarkButton({ url, title }: { url: string; title: string }) {
  const gt = useGT();
  const bookmarked = useBrowserLibraryStore((state) => isBookmarked(state.bookmarks, url));
  const toggle = useBrowserLibraryStore((state) => state.toggleBookmark);
  if (libraryUrl(url) === null) return null;
  const label = bookmarked ? gt`Remove bookmark` : gt`Bookmark this page`;
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            variant="ghost"
            size="icon-xs"
            type="button"
            aria-label={label}
            aria-pressed={bookmarked}
            onClick={() => toggle({ url, title })}
          />
        }
      >
        <Star className={cn(bookmarked && "fill-current text-primary")} />
      </TooltipTrigger>
      <TooltipPopup>{label}</TooltipPopup>
    </Tooltip>
  );
}

/** Bookmarks in a slim row under the address bar. A modifier click or middle click opens a new tab. */
export function BrowserBookmarksBar({
  threadRef,
  onOpen,
  onOpenInNewTab,
}: {
  threadRef: ScopedThreadRef;
  onOpen: (url: string) => void;
  onOpenInNewTab: (url: string) => void;
}) {
  const gt = useGT();
  const bookmarks = useBrowserLibraryStore((state) => state.bookmarks);
  const remove = useBrowserLibraryStore((state) => state.removeBookmark);
  if (bookmarks.length === 0) return null;
  return (
    <nav
      aria-label={gt`Bookmarks`}
      className="flex h-8 min-h-8 shrink-0 items-center gap-0.5 overflow-x-auto border-b border-border/60 px-2 [scrollbar-width:none]"
    >
      {bookmarks.map((bookmark) => (
        <div key={bookmark.id} className="group/bookmark relative flex shrink-0 items-center">
          <Tooltip>
            <TooltipTrigger
              render={
                <button
                  type="button"
                  onClick={(event) =>
                    event.metaKey || event.ctrlKey
                      ? onOpenInNewTab(bookmark.url)
                      : onOpen(bookmark.url)
                  }
                  onAuxClick={(event) => {
                    if (event.button === 1) onOpenInNewTab(bookmark.url);
                  }}
                  className="flex h-6 max-w-40 cursor-pointer items-center gap-1.5 rounded-md px-2 text-xs text-foreground/90 hover:bg-accent/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                />
              }
            >
              <span className="flex size-3.5 shrink-0 items-center justify-center">
                <PreviewFaviconIcon threadRef={threadRef} url={bookmark.url} className="size-3.5" />
              </span>
              <span className="truncate">{bookmark.title || displayHost(bookmark.url)}</span>
            </TooltipTrigger>
            <TooltipPopup>{bookmark.url}</TooltipPopup>
          </Tooltip>
          <button
            type="button"
            aria-label={gt`Remove bookmark`}
            onClick={() => remove(bookmark.id)}
            className="absolute -right-0.5 hidden size-4 items-center justify-center rounded-full bg-background text-muted-foreground shadow-xs hover:text-foreground focus-visible:flex focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring group-hover/bookmark:flex"
          >
            <X className="size-3" />
          </button>
        </div>
      ))}
    </nav>
  );
}
