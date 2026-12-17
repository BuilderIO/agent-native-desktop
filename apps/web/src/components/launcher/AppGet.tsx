import { workspaceAppName } from "@agent-native/shell/appNames";
import type { ShellAppEntry } from "@agent-native/shell";
import type { ArtcraftApp } from "@agent-native/shell/artcraftCatalog";
import { useGT } from "gt-react";
import type { ReactNode } from "react";
import { Button } from "../ui/button";
import { Sheet, SheetHeader, SheetTitle, SheetDescription, SheetPopup } from "../ui/sheet";
import { ModCollection } from "./ModCard";
import { ReviewedProgress } from "./ReviewedProgress";
import { GetProgressText, useGetStage } from "./getProgress";
import { StoreActionButton } from "./StoreActionButton";
import { Spinner } from "../ui/spinner";
import { AppTile } from "./StoreArt";
import { acquire } from "./library";
import { source } from "./sourceClient";
import type { ReviewedMods } from "./useReviewedMods";

export function AppGet({
  app,
  installed,
  actionLabel,
  busyAppId,
  prominent = false,
}: {
  app: ArtcraftApp;
  /** Kept so callers can pass what they already hold; Get never waits on a mod choice. */
  reviewed?: ReviewedMods;
  installed: boolean;
  actionLabel: string;
  busyAppId: string | null;
  prominent?: boolean;
}) {
  const gt = useGT();
  const progress = useGetStage(app.id);

  // Get completes on its own. Mods are installed any time from the app's page or the Mods panel.
  function start() {
    if (busyAppId) return;
    void acquire(app, installed ? "storeOpen" : "storeGet");
  }
  return busyAppId === app.id ? (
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
