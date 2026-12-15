import { useWorkspaceAppEntriesSettled } from "@agent-native/shell";
import { useGT, useMessages } from "gt-react";
import { ChevronRightIcon } from "lucide-react";

import { useNavigateToLauncher } from "~/hooks/useNavigateToLauncher";
import { cn } from "~/lib/utils";
import { Button } from "../ui/button";
import {
  canGet,
  canImportEditor,
  canLaunch,
  editors,
  requestStoreDetail,
  useLibrary,
} from "./library";
import { galleryImages } from "./StoreGallery";
import { AppTile } from "./StoreArt";
import { emptyDiscoverIds, featuredPitch } from "./storeFeatured";

const PREVIEW_COUNT = 4;

/**
 * A small Store window for the New chat page: the Store's own picks, each opening its page.
 * It waits for the desktop to report its apps and stays out once anything is installed.
 */
export default function StorePreview({ className }: { readonly className?: string }) {
  const gt = useGT();
  const resolveMessage = useMessages();
  const store = useNavigateToLauncher();
  const settled = useWorkspaceAppEntriesSettled();
  const installed = useLibrary().library.installed;
  const apps = emptyDiscoverIds
    .flatMap((id) => editors.find((app) => app.id === id) ?? [])
    .filter((app) => (canGet(app) || canImportEditor(app)) && canLaunch(app))
    .slice(0, PREVIEW_COUNT);
  if (!settled || Object.keys(installed).length > 0 || apps.length === 0) return null;
  return (
    <section
      aria-label={gt("Featured apps")}
      data-slot="store-preview"
      className={cn("flex w-full flex-col gap-2", className)}
    >
      <div className="flex items-center justify-between gap-3 ps-2">
        <h2 className="min-w-0 truncate text-lg font-semibold tracking-tight text-foreground">
          {gt("Featured apps")}
        </h2>
        <Button
          size="xs"
          variant="ghost-muted"
          onClick={() => {
            requestStoreDetail(null);
            void store();
          }}
        >
          {gt("Discover")}
          <ChevronRightIcon />
        </Button>
      </div>
      <ul className="grid grid-cols-2 gap-2 @2xl:grid-cols-4">
        {apps.map((app) => {
          const image = galleryImages(app.id)?.[0];
          const pitch = featuredPitch(app.id);
          return (
            <li key={app.id} className="flex min-w-0">
              <button
                type="button"
                aria-label={gt("View {name}", { name: app.name })}
                onClick={() => {
                  requestStoreDetail(app.id);
                  void store();
                }}
                className="group flex w-full min-w-0 flex-col overflow-hidden rounded-xl border border-border/65 bg-card text-left shadow-xs/5 transition-colors hover:bg-accent/50 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
              >
                {image ? (
                  <img
                    alt=""
                    src={image}
                    className="hidden aspect-[16/9] w-full border-b border-border/65 object-cover object-top @2xl:[@media(min-height:50rem)]:block"
                  />
                ) : null}
                <span className="flex min-w-0 items-start gap-2.5 p-2.5">
                  <AppTile app={app} small />
                  <span className="min-w-0">
                    <span className="block truncate text-sm font-semibold tracking-tight">
                      {app.name}
                    </span>
                    <span className="line-clamp-2 text-xs text-muted-foreground">
                      {pitch ? resolveMessage(pitch) : app.summary}
                    </span>
                  </span>
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
