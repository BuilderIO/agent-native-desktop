import { useStoreDirectory } from "./StoreDirectory";
import { useGT } from "gt-react";
import { useState } from "react";
import { Button } from "../ui/button";
import { t3Guest } from "@agent-native/shell/t3Guest";
import { editorSourceById } from "@agent-native/shell/editorSources";
import { canLaunch, editors, openEditorMods, selectSourceMod, showModListing } from "./library";
import { StoreListingPane } from "./StoreListingPane";
import { source, type ProposedMod, type PublishedMod } from "./sourceClient";

function ModCard({ entry }: { entry: ProposedMod }) {
  const { listing, mod } = entry;
  return (
    <div className="space-y-2 text-sm">
      <h3 className="font-semibold wrap-anywhere">
        {listing.extras?.icon} {listing.title}
      </h3>
      <p className="text-xs text-muted-foreground">
        {mod.app} · {mod.base.slice(0, 12)}
      </p>
      <p className="wrap-anywhere">{listing.summary}</p>
      <div className="grid grid-cols-2 gap-2">
        {listing.screenshots.map((src, i) => (
          <img
            key={i === 0 ? "before" : "after"}
            src={src}
            alt=""
            className="aspect-video w-full rounded-lg bg-muted object-contain"
          />
        ))}
      </div>
    </div>
  );
}

export function ReviewMod({ id, workspace }: { id: string; workspace: string }) {
  return <StoreListingPane id={id} workspace={workspace} close={() => showModListing(workspace)} />;
}
function reviewTarget({ mod }: PublishedMod) {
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
  const [preparing, setPreparing] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ digest: string; text: string } | null>(null);
  const matches = mods.filter(
    (m) =>
      (active === "all" || m.mod.app === active) &&
      [m.mod.app, m.listing.title, m.listing.summary].some((s) => s.toLowerCase().includes(query)),
  );
  if (!matches.length && !failure) return null;
  return (
    <section className="space-y-3">
      <h2 className="text-lg font-semibold">{gt("Community mods")}</h2>
      {failure}
      <div className="grid gap-4 @3xl:grid-cols-2">
        {matches.map((m) => (
          <article key={m.digest} className="space-y-3 rounded-xl border p-4">
            <ModCard entry={m} />
            <a
              className="block text-xs text-muted-foreground hover:underline wrap-anywhere"
              href={"https://github.com/" + m.repo + "/tree/" + m.revision}
              target="_blank"
              rel="noreferrer"
            >
              {gt("View source on GitHub")} · {m.repo}
            </a>
            <div className="flex flex-wrap gap-2">
              {reviewTarget(m) && (
                <Button
                  size="sm"
                  aria-label={gt("Get {name}", { name: m.listing.title })}
                  aria-busy={preparing === m.digest}
                  disabled={preparing !== null}
                  onClick={(event) => {
                    const trigger = event.currentTarget;
                    setFeedback(null);
                    setPreparing(m.digest);
                    void reviewMod(m, trigger)
                      .catch(() => {
                        if (trigger.isConnected)
                          setFeedback({
                            digest: m.digest,
                            text: gt(
                              "Couldn’t finish this step. Try again or review your changes.",
                            ),
                          });
                      })
                      .finally(() => setPreparing(null));
                  }}
                >
                  {preparing === m.digest ? gt("Preparing…") : gt("Get")}
                </Button>
              )}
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
            {feedback?.digest === m.digest && (
              <p role="status" className="text-sm">
                {feedback.text}
              </p>
            )}
          </article>
        ))}
      </div>
    </section>
  );
}
