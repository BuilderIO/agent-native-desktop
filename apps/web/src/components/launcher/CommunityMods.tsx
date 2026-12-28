import { ModImportDialog } from "./GitHubModImport";
import { SharedModArtwork } from "./ModArtwork";
import { useStoreGet, useRequestedStoreGet } from "./storeGet";
import { useRouter } from "@tanstack/react-router";
import { openModChat } from "./modAppChat";
import { installImportedMod, useModReviewThread } from "./ModInstallReview";
import { ModRowsSkeleton } from "./StoreSkeleton";
import { rankStore } from "@t3tools/shared/storeSearch";
import { StoreActionButton } from "./StoreActionButton";
import { ModCard } from "./ModCard";
import { communityInstallItem } from "./StoreInstallCount";
import { ScreenshotGallery } from "./StoreGallery";
import { ReviewedProgress } from "./ReviewedProgress";
import { useStoreDirectory } from "./StoreDirectory";
import { useGT } from "gt-react";
import { useState } from "react";
import { Button } from "../ui/button";
import { t3Guest } from "@agent-native/shell/t3Guest";
import { editorSourceById } from "@agent-native/shell/editorSources";
import { canLaunch, editors, showModListing } from "./library";
import { StoreListingPane } from "./StoreListingPane";
import { ReportListing } from "./ReportListing";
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

/** An app a community mod can be added to. Another version is adapted and tried before it is kept. */
export function installTarget({ mod }: Pick<PublishedMod, "mod">) {
  return editors.find((app) => app.id === mod.app && canLaunch(app));
}

function CommunityModProgress({ mod }: { mod: PublishedMod }) {
  const gt = useGT();
  const router = useRouter();
  const thread = useModReviewThread(mod.digest);
  return thread ? (
    <Button
      size="sm"
      variant="outline"
      onClick={() => void openModChat(router, thread)}
    >{gt`Continue in chat`}</Button>
  ) : (
    <ReviewedProgress label={gt`Preparing…`} name={mod.listing.title} />
  );
}

function sourceUrl(m: Pick<PublishedMod, "repo" | "revision" | "path">) {
  return "https://github.com/" + m.repo + "/tree/" + m.revision + (m.path ? "/" + m.path : "");
}

export function CommunityMods({ query, active = "all" }: { query: string; active?: string }) {
  const gt = useGT();
  const router = useRouter();
  const { data, failure } = useStoreDirectory("modDirectory");
  const mods = data?.publicMods?.filter((m) => m.repo && m.revision) ?? [];
  const [preparing, setPreparing] = useState<ReadonlySet<string>>(() => new Set());
  const [errors, setErrors] = useState<Record<string, string | undefined>>({});
  const [feedback, setFeedback] = useState<{ digest: string; text: string } | null>(null);
  const [reviewLink, setReviewLink] = useState<string>();
  const matches = rankStore(
    [...mods, ...(data?.linkedMods ?? [])].filter(
      (m) =>
        (active === "all" || m.mod.app === active) && (!query || "linked" in m || installTarget(m)),
    ),
    query,
    (m) => ({
      name: m.listing.title,
      modFor: m.mod.app,
      text: m.mod.app + " " + m.listing.summary + " " + m.repo,
    }),
  );
  function start(m: (typeof matches)[number]) {
    if ("linked" in m) return setReviewLink(sourceUrl(m));
    if (preparing.has(m.digest)) return;
    setFeedback(null);
    setPreparing((current) => new Set(current).add(m.digest));
    setErrors((current) => ({ ...current, [m.digest]: undefined }));
    void installImportedMod(m, router)
      .then((error) => {
        if (error) setErrors((current) => ({ ...current, [m.digest]: error }));
      })
      .finally(() =>
        setPreparing((current) => {
          const next = new Set(current);
          next.delete(m.digest);
          return next;
        }),
      );
  }
  const request = useRequestedStoreGet();
  const target = matches.find((item) => request?.id === "community:" + item.digest);
  useStoreGet(
    target && "community:" + target.digest,
    target && !preparing.has(target.digest) && ("linked" in target || installTarget(target))
      ? () => start(target)
      : undefined,
  );
  if (!matches.length && !failure) return query && !data ? <ModRowsSkeleton /> : null;
  return (
    <section className="space-y-3">
      <h2 className="text-lg font-semibold">{gt`Community mods`}</h2>
      {failure}
      {reviewLink && (
        <ModImportDialog initialUrl={reviewLink} close={() => setReviewLink(undefined)} />
      )}
      <div className="grid gap-4 @3xl:grid-cols-2">
        {matches.map((m) => (
          <div key={m.digest} className="min-w-0">
            <ModCard
              name={m.listing.title}
              appName={
                "linked" in m ? m.mod.app : editors.find((app) => app.id === m.mod.app)?.name
              }
              creator={m.repo.split("/")[0]}
              installItem={communityInstallItem(m.id)}
              summary={m.listing.summary}
              error={errors[m.digest]}
              fallbackGallery={
                <ScreenshotGallery name={m.listing.title} images={m.listing.screenshots} />
              }
              icon={
                <SharedModArtwork
                  id={"community:" + m.digest}
                  glyph={"linked" in m ? undefined : m.listing.extras?.icon}
                />
              }
              feedback={
                feedback?.digest === m.digest && (
                  <p role="status" className="text-sm">
                    {feedback.text}
                  </p>
                )
              }
              action={
                !("linked" in m) && preparing.has(m.digest) ? (
                  <CommunityModProgress mod={m} />
                ) : (
                  ("linked" in m || installTarget(m)) && (
                    <StoreActionButton
                      installed={false}
                      aria-label={gt`Get ${{ name: m.listing.title }}`}
                      onClick={() => start(m)}
                    >
                      {gt`Get`}
                    </StoreActionButton>
                  )
                )
              }
            >
              <a
                className="block text-xs text-muted-foreground hover:text-foreground wrap-anywhere"
                href={sourceUrl(m)}
                target="_blank"
                rel="noreferrer"
              >
                {gt`View source on GitHub`} ↗
              </a>
              {!("linked" in m) && installTarget(m) && !(m.installable && reviewTarget(m)) && (
                <p className="text-xs text-muted-foreground">
                  {gt`Not tested on your version yet. You check it before keeping it.`}
                </p>
              )}
              <div className="flex flex-wrap gap-2">
                <ReportListing
                  repo={m.repo}
                  revision={m.revision}
                  {...(m.id && { receiptId: m.id })}
                />
                {!("linked" in m) && (
                  <Button
                    disabled={preparing.has(m.digest)}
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
                            text: gt`Open the app and choose Import mod to preview your download.`,
                          });
                      } catch {
                        if (trigger.isConnected)
                          setFeedback({
                            digest: m.digest,
                            text: gt`Could not download this mod. Reopen Apps & Mods and try again.`,
                          });
                      }
                    }}
                  >
                    {gt`Download mod`}
                  </Button>
                )}
              </div>
            </ModCard>
          </div>
        ))}
      </div>
    </section>
  );
}
