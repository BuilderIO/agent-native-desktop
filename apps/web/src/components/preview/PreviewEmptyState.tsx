import { T } from "gt-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { parseUrl } from "@t3tools/shared/url";
import { Globe, History, RadioTower, Star, TrendingUp } from "lucide-react";

import type { BrowserHistoryEntry } from "~/browserHistoryStore";
import { Empty, EmptyDescription, EmptyMedia, EmptyTitle } from "~/components/ui/empty";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { DiscoveryList } from "../ui/discovery-list";
import type {
  BrowserBookmark,
  BrowserHistoryEntry as LibraryHistoryEntry,
} from "@t3tools/shared/browserLibrary";
import { displayHost } from "@t3tools/shared/browserLibrary";
import { PreviewFaviconIcon } from "./PreviewFaviconIcon";

import { PreviewLocalServerCard } from "./PreviewLocalServerCard";
import { PreviewRecentUrlCard } from "./PreviewRecentUrlCard";
import { useDiscoveredLocalServers } from "./useDiscoveredLocalServers";

interface Props {
  threadRef: ScopedThreadRef;
  environmentId: EnvironmentId;
  configuredUrls?: ReadonlyArray<string> | undefined;
  recentEntries: ReadonlyArray<BrowserHistoryEntry>;
  onRemoveRecent: (url: string) => void;
  onOpenUrl: (url: string) => void;
  openDisabled: boolean;
  /** The browser's new tab page: saved and most visited pages across every chat. */
  library?:
    | {
        readonly bookmarks: ReadonlyArray<BrowserBookmark>;
        readonly topSites: ReadonlyArray<LibraryHistoryEntry>;
      }
    | null
    | undefined;
}

function SiteTile(props: {
  threadRef: ScopedThreadRef;
  url: string;
  title: string;
  disabled: boolean;
  onOpen: () => void;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            disabled={props.disabled}
            onClick={props.onOpen}
            className="flex w-24 cursor-pointer flex-col items-center gap-2 rounded-lg p-2 text-center hover:bg-accent/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          />
        }
      >
        <span className="flex size-10 items-center justify-center rounded-xl bg-muted">
          <PreviewFaviconIcon threadRef={props.threadRef} url={props.url} className="size-5" />
        </span>
        <span className="w-full truncate text-xs text-foreground">
          {props.title || displayHost(props.url)}
        </span>
      </TooltipTrigger>
      <TooltipPopup>{props.url}</TooltipPopup>
    </Tooltip>
  );
}

export function PreviewEmptyState({
  threadRef,
  environmentId,
  configuredUrls,
  recentEntries,
  onRemoveRecent,
  onOpenUrl,
  library,
  openDisabled,
}: Props) {
  const servers = useDiscoveredLocalServers({
    environmentId,
    configuredUrls,
  });
  const recents: BrowserHistoryEntry[] = [];
  for (const entry of recentEntries) {
    if (parseUrl(entry.url) !== null) recents.push(entry);
    if (recents.length === 8) break;
  }

  const bookmarks = library?.bookmarks.slice(0, 12) ?? [];
  const topSites = library?.topSites ?? [];

  if (
    servers.length === 0 &&
    recents.length === 0 &&
    bookmarks.length === 0 &&
    topSites.length === 0
  ) {
    return (
      <Empty>
        <EmptyMedia variant="icon">
          <Globe className="size-4.5 text-muted-foreground" />
        </EmptyMedia>
        <EmptyTitle>
          <T>No preview yet</T>
        </EmptyTitle>
        <EmptyDescription>
          <T>
            Type a URL above, or run a dev script. Local servers this thread starts will show up
            here automatically.
          </T>
        </EmptyDescription>
      </Empty>
    );
  }

  return (
    <div className="scrollbar-gutter-both flex h-full min-h-0 overflow-y-auto px-5 py-8">
      <div className="mx-auto flex w-full max-w-xl flex-col gap-6">
        {bookmarks.length > 0 ? (
          <div className="flex flex-col gap-3">
            <div className="flex items-center gap-2 text-sm text-muted-foreground">
              <Star className="size-4 shrink-0" />
              <h2 className="font-medium">
                <T>Bookmarks</T>
              </h2>
            </div>
            <div className="flex flex-wrap gap-1">
              {bookmarks.map((bookmark) => (
                <SiteTile
                  disabled={openDisabled}
                  key={bookmark.id}
                  threadRef={threadRef}
                  url={bookmark.url}
                  title={bookmark.title}
                  onOpen={() => onOpenUrl(bookmark.url)}
                />
              ))}
            </div>
          </div>
        ) : null}
        {topSites.length > 0 ? (
          <div className="flex flex-col gap-3">
            <div className="flex items-center gap-2 text-sm text-muted-foreground">
              <TrendingUp className="size-4 shrink-0" />
              <h2 className="font-medium">
                <T>Most visited</T>
              </h2>
            </div>
            <div className="flex flex-wrap gap-1">
              {topSites.map((site) => (
                <SiteTile
                  disabled={openDisabled}
                  key={site.url}
                  threadRef={threadRef}
                  url={site.url}
                  title={site.title}
                  onOpen={() => onOpenUrl(site.url)}
                />
              ))}
            </div>
          </div>
        ) : null}
        {recents.length > 0 ? (
          <div className="flex flex-col gap-3">
            <div className="flex items-center gap-2 text-sm text-muted-foreground">
              <History className="size-4 shrink-0" />
              <h2 className="font-medium">
                <T>Recently used</T>
              </h2>
            </div>
            <DiscoveryList>
              {recents.map((entry) => (
                <PreviewRecentUrlCard
                  key={entry.url}
                  threadRef={threadRef}
                  entry={entry}
                  disabled={openDisabled}
                  onOpen={() => onOpenUrl(entry.url)}
                  onRemove={() => onRemoveRecent(entry.url)}
                />
              ))}
            </DiscoveryList>
          </div>
        ) : null}
        {servers.length > 0 ? (
          <div className="flex flex-col gap-3">
            <div className="flex items-center gap-2 text-sm text-muted-foreground">
              <RadioTower className="size-4 shrink-0" />
              <h2 className="font-medium">
                <T>Local servers</T>
              </h2>
            </div>
            <DiscoveryList>
              {servers.map((server) => (
                <PreviewLocalServerCard
                  key={`${server.host}:${server.port}`}
                  threadRef={threadRef}
                  server={server}
                  disabled={openDisabled}
                  onOpen={() => onOpenUrl(server.requestedUrl)}
                />
              ))}
            </DiscoveryList>
            <p className="px-1 text-xs text-muted-foreground">
              <T>Select a live local server to open it in this browser tab.</T>
            </p>
          </div>
        ) : null}
      </div>
    </div>
  );
}
