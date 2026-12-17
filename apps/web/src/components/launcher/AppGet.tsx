import { editorSourceById } from "@agent-native/shell/editorSources";
import { workspaceAppName } from "@agent-native/shell/appNames";
import type { ShellAppEntry } from "@agent-native/shell";
import type { ArtcraftApp } from "@agent-native/shell/artcraftCatalog";
import { useGT } from "gt-react";
import { type ReactNode, useEffect, useState } from "react";
import { Button } from "../ui/button";
import { Sheet, SheetHeader, SheetTitle, SheetDescription, SheetPopup } from "../ui/sheet";
import { ModCollection } from "./ModCard";
import { ReviewedProgress } from "./ReviewedProgress";
import { GetProgressText, useGetStage } from "./getProgress";
import { StoreActionButton } from "./StoreActionButton";
import { Spinner } from "../ui/spinner";
import { ReviewedCard, reviewedCardsForApp } from "./AppDetailMods";
import { AppTile } from "./StoreArt";
import { acquire, canOpenSourceEdition, t3App } from "./library";
import { source } from "./sourceClient";
import { useReviewedMods, type ReviewedMods } from "./useReviewedMods";

function choices(mods: ReviewedMods, app: ArtcraftApp) {
  return reviewedCardsForApp(mods, app).filter((item) => !item.disabledReason || item.canAdapt);
}
export function AppGet({
  app,
  reviewed,
  installed,
  actionLabel,
  busyAppId,
  prominent = false,
}: {
  app: ArtcraftApp;
  reviewed: ReviewedMods;
  installed: boolean;
  actionLabel: string;
  busyAppId: string | null;
  prominent?: boolean;
}) {
  const gt = useGT();
  const progress = useGetStage(app.id);
  const [choice, setChoice] = useState<PromiseWithResolvers<void> | null>(null);
  const [ready, setReady] = useState(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Release an outstanding launch if the Store leaves the tree.
  useEffect(() => {
    if (choice) return () => choice.resolve();
  }, [choice]);

  function start() {
    if (busyAppId || choice) return;
    if (installed) {
      void acquire(app, "storeOpen");
      return;
    }
    const loadingChoices =
      reviewed.loading && (app.id === t3App.id || !!editorSourceById(app.id)?.reviewedPatchSha256);
    if (!loadingChoices && (reviewed.error || !choices(reviewed, app).length)) {
      void acquire(app, "storeGet");
      return;
    }
    const gate = Promise.withResolvers<void>();
    setReady(false);
    setChoice(gate);
    // A hosted editor can open its stock URL immediately. Only an explicit mod needs a checkout.
    const action = app.url && canOpenSourceEdition(app) ? "storeOpen" : "storeGet";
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
      {busyAppId === app.id && !(choice && ready) ? (
        <ReviewedProgress
          label={progress?.stage === "approval" ? gt("Waiting for approval") : gt("Preparing…")}
          name={app.name}
          onCancel={
            progress?.stage === "approval"
              ? () => void source({ action: "cancelApproval", id: app.id }).catch(() => undefined)
              : undefined
          }
        />
      ) : (
        <StoreActionButton
          installed={installed}
          prominent={prominent}
          disabled={!!busyAppId}
          aria-label={gt("{action} {name}", { action: actionLabel, name: app.name })}
          onClick={start}
        >
          {actionLabel}
        </StoreActionButton>
      )}
      {choice && <EditorOptions app={app} ready={ready} proceed={proceed} />}
    </>
  );
}

export function OptionalMods({
  app,
  ready = true,
  started = false,
  proceed,
  children,
}: {
  app: ArtcraftApp | ShellAppEntry;
  ready?: boolean;
  started?: boolean;
  proceed: () => void;
  children: ReactNode;
}) {
  const gt = useGT();
  const name = "appId" in app ? workspaceAppName(app) : app.name;
  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open) proceed();
      }}
    >
      <SheetPopup className="w-full max-w-xl" showCloseButton={false}>
        <SheetHeader>
          <div className="flex items-center gap-3">
            <AppTile app={app} />
            <div className="min-w-0">
              <SheetTitle>{gt("Want to install any extensions as well?")}</SheetTitle>
              <SheetDescription role="status">
                {ready ? (
                  name
                ) : (
                  <span className="flex items-center gap-2">
                    <Spinner size="sm" />
                    <GetProgressText app={"appId" in app ? app.appId : app.id} name={name} />
                  </span>
                )}
              </SheetDescription>
            </div>
          </div>
        </SheetHeader>
        <div data-slot="sheet-panel" className="min-h-0 flex-1 overflow-y-auto px-6 pb-4">
          <ModCollection>{children}</ModCollection>
        </div>
        <div className="flex shrink-0 justify-end border-t px-6 py-4">
          <Button onClick={proceed}>
            {ready ? gt("Open {name}", { name }) : started ? gt("Continue") : gt("Skip for now")}
          </Button>
        </div>
      </SheetPopup>
    </Sheet>
  );
}

function EditorOptions({
  app,
  ready,
  proceed,
}: {
  app: ArtcraftApp;
  ready: boolean;
  proceed: () => void;
}) {
  const gt = useGT();
  const mods = useReviewedMods(true, app.id);
  const items = choices(mods, app);
  const started = items.some((item) => item.installed || item.submitting || item.phase !== "idle");
  return (
    <OptionalMods app={app} ready={ready} started={started} proceed={proceed}>
      <div className="space-y-4">
        <div className="grid min-w-0 gap-4">
          {items.map((item) => (
            <ReviewedCard onboarding key={item.id} item={item} mods={mods} singleUndo={false} />
          ))}
        </div>
        {!items.length && !mods.error && (
          <p role="status" className="text-sm text-muted-foreground">
            {mods.loading ? gt("Checking…") : gt("No mods yet.")}
          </p>
        )}
        {mods.error && (
          <p role="alert" className="text-sm text-destructive">
            {gt("The install did not finish.")}
          </p>
        )}
      </div>
    </OptionalMods>
  );
}
