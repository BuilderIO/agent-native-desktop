import { useStoreGet, useRequestedStoreGet } from "./storeGet";
import { ModRowsSkeleton } from "./StoreSkeleton";
import { rankStore } from "@t3tools/shared/storeSearch";
import { StoreActionButton } from "./StoreActionButton";
import { ModCard } from "./ModCard";
import { ScreenshotGallery } from "./StoreGallery";
import { ReviewedProgress } from "./ReviewedProgress";
import { useStoreDirectory } from "./StoreDirectory";
import { useGT } from "gt-react";
import { useRef, useState } from "react";
import { Button } from "../ui/button";
import { t3Guest } from "@agent-native/shell/t3Guest";
import { editorSourceById } from "@agent-native/shell/editorSources";
import { canLaunch, editors, openEditorMods, selectSourceMod, showModListing } from "./library";
import { StoreListingPane } from "./StoreListingPane";
import { source, type PublishedMod } from "./sourceClient";

export function ReviewMod({ id, workspace }: { id: string; workspace: string }) {
  return <StoreListingPane id={id} workspace={workspace} close={() => showModListing(workspace)} />;
}
export function reviewTarget({ mod }: Pick<PublishedMod, "mod">) {
  const id = mod.app;
  const pin = id === "t3" ? t3Guest.revision : editorSourceById(id)?.revision;
  if (!pin || pin !== mod.base) return;
  return editors.find((app) => app.id === id && canLaunch(app));
}

async function reviewMod(entry: PublishedMod, trigger: HTMLElement) {
  const app = reviewTarget(entry);
  if (!app) return;
  if (app.id === "t3") {
    const current = async () => {
      const directory = await source({ action: "modDirectory" });
      const match = directory.publicMods?.find(
        (row) => row.digest === entry.digest && row.mod.app === app.id,
      );
      if (!match) throw new Error("Refresh the Mod Store.");
      return match;
    };
    await current();
    if (!trigger.isConnected) return;
    await openEditorMods(app);
    const reviewed = await current();
    selectSourceMod(reviewed.mod, reviewed.digest);
  } else {
    const result = await source({
      action: "editorStageCommunity",
      id: app.id,
      reviewedDigest: entry.digest,
    });
    if (result.setupIssue === "cancelled") return;
    if (!result.patch) throw new Error("This change is unavailable.");
    // The editor's existing Review changes action reads the staged draft before any build.
    if (trigger.isConnected) await openEditorMods(app);
  }
}

export function CommunityMods({ query, active = "all" }: { query: string; active?: string }) {
  const gt = useGT();
  const { data, failure } = useStoreDirectory("modDirectory");
  const mods = data?.publicMods?.filter((m) => m.repo && m.revision) ?? [];
  // A detail is portaled outside the row. Keep the originating listing through Back and Get.
  const rows = useRef(new Map<string, HTMLDivElement>());
  const [preparing, setPreparing] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ digest: string; text: string } | null>(null);
  const matches = rankStore(
    mods.filter((m) => (active === "all" || m.mod.app === active) && (!query || reviewTarget(m))),
    query,
    (m) => ({
      name: m.listing.title,
      modFor: m.mod.app,
      text: m.mod.app + " " + m.listing.summary,
    }),
  );
  function start(m: PublishedMod) {
    const trigger = rows.current.get(m.digest);
    if (!trigger) return;
    setFeedback(null);
    setPreparing(m.digest);
    void reviewMod(m, trigger)
      .catch(() => {
        if (trigger.isConnected)
          setFeedback({
            digest: m.digest,
            text: gt("Couldn’t finish this step. Try again or review your changes."),
          });
      })
      .finally(() => setPreparing(null));
  }
  const request = useRequestedStoreGet();
  const target = matches.find((item) => request?.id === "community:" + item.digest);
  useStoreGet(
    target && "community:" + target.digest,
    target && !preparing && reviewTarget(target) ? () => start(target) : undefined,
  );
  if (!matches.length && !failure) return query && !data ? <ModRowsSkeleton /> : null;
  return (
    <section className="space-y-3">
      <h2 className="text-lg font-semibold">{gt("Community mods")}</h2>
      {failure}
      <div className="grid gap-4 @3xl:grid-cols-2">
        {matches.map((m) => (
          <div
            key={m.digest}
            ref={(row) => {
              if (row) rows.current.set(m.digest, row);
              else rows.current.delete(m.digest);
            }}
            className="min-w-0"
          >
            <ModCard
              name={m.listing.title}
              appName={editors.find((app) => app.id === m.mod.app)?.name}
              summary={m.listing.summary}
              fallbackGallery={
                <ScreenshotGallery name={m.listing.title} images={m.listing.screenshots} />
              }
              icon={m.listing.extras?.icon}
              feedback={
                feedback?.digest === m.digest && (
                  <p role="status" className="text-sm">
                    {feedback.text}
                  </p>
                )
              }
              action={
                preparing === m.digest ? (
                  <ReviewedProgress label={gt("Preparing…")} name={m.listing.title} />
                ) : (
                  reviewTarget(m) && (
                    <StoreActionButton
                      installed={false}
                      aria-label={gt("Get {name}", { name: m.listing.title })}
                      disabled={preparing !== null}
                      onClick={() => start(m)}
                    >
                      {gt("Get")}
                    </StoreActionButton>
                  )
                )
              }
            >
              <a
                className="block text-xs text-muted-foreground hover:text-foreground wrap-anywhere"
                href={"https://github.com/" + m.repo + "/tree/" + m.revision}
                target="_blank"
                rel="noreferrer"
              >
                {gt("View source on GitHub")} · {m.repo}
              </a>
              <div className="flex flex-wrap gap-2">
                <Button
                  disabled={preparing !== null}
                  variant="outline"
                  size="sm"
                  onClick={async (event) => {
                    const trigger = event.currentTarget;
                    setFeedback(null);
                    try {
                      const result = await source({
                        action: "modDownload",
                        reviewedDigest: m.digest,
                      });
                      if (trigger.isConnected && result.downloaded)
                        setFeedback({
                          digest: m.digest,
                          text: gt("Open the app and choose Import mod to preview your download."),
                        });
                    } catch {
                      if (trigger.isConnected)
                        setFeedback({
                          digest: m.digest,
                          text: gt("Could not download this mod. Reopen the Store and try again."),
                        });
                    }
                  }}
                >
                  {gt("Download mod")}
                </Button>
              </div>
            </ModCard>
          </div>
        ))}
      </div>
    </section>
  );
}
