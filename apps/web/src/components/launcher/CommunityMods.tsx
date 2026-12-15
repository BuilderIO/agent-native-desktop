import { useGT } from "gt-react";
import { useEffect, useState } from "react";
import { Button } from "../ui/button";
import { showModListing } from "./library";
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
export function CommunityMods({ query }: { query: string }) {
  const gt = useGT();
  const [mods, setMods] = useState<PublishedMod[]>([]);
  const [message, setMessage] = useState("");
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Read the approved directory when the Mod Store opens.
  useEffect(() => {
    let live = true;
    void source({ action: "modDirectory" }).then(
      (r) => {
        if (live) setMods(r.publicMods?.filter((m) => m.repo && m.revision) ?? []);
      },
      () => {
        if (live) setMessage(gt("Could not load Community mods."));
      },
    );
    return () => {
      live = false;
    };
  }, [gt]);
  const matches = mods.filter((m) =>
    [m.mod.app, m.listing.title, m.listing.summary].some((s) => s.toLowerCase().includes(query)),
  );
  if (!matches.length && !message) return null;
  return (
    <section className="space-y-3">
      <h2 className="text-lg font-semibold">{gt("Community mods")}</h2>
      {message && (
        <p role="status" className="text-sm">
          {message}
        </p>
      )}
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
            <Button
              variant="outline"
              size="sm"
              onClick={async () => {
                try {
                  const result = await source({ action: "modDownload", reviewedDigest: m.digest });
                  if (result.downloaded)
                    setMessage(gt("Open the app and choose Import mod to preview your download."));
                } catch {
                  setMessage(gt("Could not download this mod. Reopen the Store and try again."));
                }
              }}
            >
              {gt("Download mod")}
            </Button>
          </article>
        ))}
      </div>
    </section>
  );
}
