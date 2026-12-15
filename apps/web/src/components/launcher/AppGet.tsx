import type { ArtcraftApp } from "@agent-native/shell/artcraftCatalog";
import { useGT } from "gt-react";
import { useEffect, useState } from "react";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogAction,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Spinner } from "../ui/spinner";
import { ReviewedCard, reviewedCardsForApp } from "./AppDetailMods";
import { AppTile } from "./StoreArt";
import { acquire, canOpenSourceEdition } from "./library";
import type { ReviewedMods } from "./useReviewedMods";

export function AppGet({
  app,
  reviewed,
  installed,
  actionLabel,
  busyAppId,
}: {
  app: ArtcraftApp;
  reviewed: ReviewedMods;
  installed: boolean;
  actionLabel: string;
  busyAppId: string | null;
}) {
  const gt = useGT();
  const [choice, setChoice] = useState<PromiseWithResolvers<void> | null>(null);
  const [ready, setReady] = useState(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Release an outstanding launch if the Store leaves the tree.
  useEffect(() => {
    if (choice) return () => choice.resolve();
  }, [choice]);

  const items = reviewedCardsForApp(reviewed, app).filter(
    (item) => !item.disabledReason && !item.canAdapt,
  );
  const cost = items.find((item) => item.setupGB)?.setupGB;
  const started = items.some((item) => item.installed || item.submitting || item.phase !== "idle");
  function start() {
    if (busyAppId || choice) return;
    if (installed) {
      void acquire(app, "open");
      return;
    }
    if (reviewed.error || !items.length) {
      void acquire(app, "get");
      return;
    }
    const gate = Promise.withResolvers<void>();
    setReady(false);
    setChoice(gate);
    // A hosted editor can open its stock URL immediately. Only an explicit mod needs a checkout.
    const action = app.url && canOpenSourceEdition(app) ? "open" : "get";
    void acquire(app, action, undefined, false, () => {
      setReady(true);
      return gate.promise;
    }).finally(() => setChoice(null));
  }
  function proceed() {
    choice?.resolve();
    setChoice(null);
  }
  return (
    <>
      <Button
        size="sm-pill"
        variant={installed ? "outline" : "default"}
        disabled={!!busyAppId}
        aria-label={gt("{action} {name}", { action: actionLabel, name: app.name })}
        onClick={start}
      >
        {busyAppId === app.id ? gt("Preparing…") : actionLabel}
      </Button>
      {choice && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) proceed();
          }}
        >
          <DialogPopup className="max-w-xl" showCloseButton={false}>
            <DialogHeader>
              <div className="flex items-center gap-3">
                <AppTile app={app} />
                <div className="min-w-0">
                  <DialogTitle>{gt("Add mods")}</DialogTitle>
                  <DialogDescription role="status">
                    {ready ? (
                      app.name
                    ) : (
                      <span className="flex items-center gap-2">
                        <Spinner size="sm" />
                        {gt("Preparing {app}…", { app: app.name })}
                      </span>
                    )}
                  </DialogDescription>
                </div>
              </div>
            </DialogHeader>
            <DialogPanel>
              <div className="space-y-4">
                <div className="divide-y [&>article]:py-4 [&>article:first-child]:pt-0 [&>article:last-child]:pb-0">
                  {items.map((item) => (
                    <ReviewedCard
                      onboarding
                      key={item.id}
                      item={item}
                      mods={reviewed}
                      singleUndo={false}
                    />
                  ))}
                </div>
                {cost !== undefined && (
                  <p className="text-xs text-muted-foreground">
                    {gt(
                      "Adding your first mod downloads tools and builds {app} locally. Allow {size} GB of free space.",
                      { app: app.name, size: cost },
                    )}
                  </p>
                )}
                {reviewed.error && (
                  <p role="alert" className="text-sm text-destructive">
                    {reviewed.error}
                  </p>
                )}
              </div>
            </DialogPanel>
            <DialogFooter>
              <DialogAction onClick={proceed}>
                {ready
                  ? gt("Open {name}", { name: app.name })
                  : started
                    ? gt("Continue")
                    : gt("Skip for now")}
              </DialogAction>
            </DialogFooter>
          </DialogPopup>
        </Dialog>
      )}
    </>
  );
}
