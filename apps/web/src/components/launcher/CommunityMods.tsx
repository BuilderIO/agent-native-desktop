import { useGT } from "gt-react";
import { useEffect, useState } from "react";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogPopup,
  DialogTitle,
  DialogDescription,
  DialogPanel,
  DialogHeader,
  DialogFooter,
} from "../ui/dialog";
import { source, type ProposedMod, type ReviewReceipt } from "./sourceClient";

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
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [view, setView] = useState<{ proposal: ProposedMod; digest: string }>();
  const [receipt, setReceipt] = useState<ReviewReceipt>();
  async function request(submit: boolean) {
    if (busy) return;
    setOpen(true);
    setBusy(true);
    setError("");
    try {
      if (submit && view) {
        const result = await source({
          action: "modSubmit",
          id,
          workspace,
          reviewedDigest: view.digest,
        });
        if (!result.receipt) {
          setError(gt("Could not confirm submission."));
          setBusy(false);
          return;
        }
        setReceipt(result.receipt);
      } else {
        setView(undefined);
        setReceipt(undefined);
        const result = await source({ action: "modProposal", id, workspace });
        if (!result.modDraft || !result.proposalDigest) {
          setError(gt("Ask your agent to prepare a mod first."));
          setBusy(false);
          return;
        }
        setView({ proposal: result.modDraft, digest: result.proposalDigest });
        setReceipt(result.receipt);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : gt("Could not load mod review."));
    }
    setBusy(false);
  }
  const state = receipt?.status;
  return (
    <>
      <Button size="sm" variant="outline" onClick={() => void request(false)}>
        {gt("Review mod listing")}
      </Button>
      <Dialog
        open={open}
        onOpenChange={(v) => {
          if (!busy) setOpen(v);
        }}
      >
        <DialogPopup showCloseButton={!busy}>
          <DialogHeader>
            <DialogTitle>{gt("Publish to Mod Store")}</DialogTitle>
            <DialogDescription>
              {gt(
                "The listing and exact changes below go to a private queue for scanning and approval.",
              )}
            </DialogDescription>
          </DialogHeader>
          <DialogPanel>
            {view && (
              <>
                <ModCard entry={view.proposal} />
                <details>
                  <summary className="text-sm">{gt("Package details")}</summary>
                  <pre className="max-h-40 overflow-auto whitespace-pre-wrap text-xs">
                    {JSON.stringify(
                      {
                        ...view.proposal.mod,
                        patch: undefined,
                        listing: { ...view.proposal.listing, screenshots: undefined },
                      },
                      null,
                      2,
                    )}
                  </pre>
                </details>
                <pre className="max-h-56 overflow-auto rounded-lg bg-muted p-3 text-xs">
                  {view.proposal.mod.patch}
                </pre>
              </>
            )}
            {state && (
              <p role="status" className="text-sm">
                {state === "approved"
                  ? gt("Approved")
                  : state === "pending"
                    ? gt("Pending review")
                    : state === "blocked"
                      ? gt("Blocked by scan")
                      : gt("Rejected")}{" "}
                {receipt?.reason}
              </p>
            )}
            {error && (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            )}
          </DialogPanel>
          <DialogFooter>
            <Button variant="ghost" disabled={busy} onClick={() => setOpen(false)}>
              {gt("Close")}
            </Button>
            {view && !receipt && !error ? (
              <Button disabled={busy} onClick={() => void request(true)}>
                {gt("Submit for review")}
              </Button>
            ) : (
              <Button variant="outline" disabled={busy} onClick={() => void request(false)}>
                {gt("Refresh")}
              </Button>
            )}
          </DialogFooter>
        </DialogPopup>
      </Dialog>
    </>
  );
}

export function CommunityMods({ query }: { query: string }) {
  const gt = useGT();
  const [mods, setMods] = useState<(ProposedMod & { digest: string })[]>([]);
  const [message, setMessage] = useState("");
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Read the approved directory when the Mod Store opens.
  useEffect(() => {
    let live = true;
    void source({ action: "modDirectory" }).then(
      (r) => {
        if (live) setMods(r.publicMods ?? []);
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
