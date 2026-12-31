import { useStoreGet } from "./storeGet";
import { useRouter, type AnyRouter } from "@tanstack/react-router";
import { startCatalogInstall } from "./installSession";
import { requestGuestFrameFocus } from "@agent-native/shell";
import type { ArtcraftApp } from "@agent-native/shell/artcraftCatalog";
import { msg, useGT } from "gt-react";
import { m } from "~/i18n/messages";
import { AppGetProgress, viewAppInstall } from "./AppGetProgress";
import { useGetStage } from "./getProgress";
import { Button } from "../ui/button";
import { StoreActionButton } from "./StoreActionButton";
import { useContext, useRef } from "react";
import { flushSync } from "react-dom";
import { LauncherSetupContext } from "~/lib/appLauncher";
import { isExternalNativeApp } from "./nativeExternalClient";
import { isSourceEditableEditor } from "@agent-native/shell/editorSources";
import { hasLocalWebMods } from "./LocalWebMods";
import {
  acquire,
  unreachableDownloadMessage,
  reserveInstallFailure,
  showSetupPage,
  useLibrary,
} from "./library";
import { nativeInstallRefusalMessage } from "./launcherError";
import { source } from "./sourceClient";

export function AppGet({
  app,
  installed,
  actionLabel,
  busyAppId,
  prominent = false,
}: {
  app: ArtcraftApp;
  installed: boolean;
  actionLabel: string;
  busyAppId: string | null;
  prominent?: boolean;
}) {
  const gt = useGT();
  const { getting, cancelEditorGet, installFailures, errorAppId } = useLibrary();
  const pending = busyAppId === app.id || getting.includes(app.id);
  const cardFailure =
    !pending && !installed && errorAppId !== app.id ? installFailures.get(app.id) : undefined;
  const progress = useGetStage(app.id);
  const router = useRouter();
  const showSetup = useContext(LauncherSetupContext) === "store";

  const moving = useRef(false);
  function start() {
    if (pending || moving.current) return;
    if (installed) {
      requestGuestFrameFocus(app.id);
      return void acquire(app, "storeOpen");
    }
    // A quick Get from a collection keeps the scroll position for the next selection.
    // View progress opens the same setup surface as a Get from the listing.
    const setup =
      showSetup &&
      prominent &&
      (isExternalNativeApp(app) || isSourceEditableEditor(app.id) || hasLocalWebMods(app.id));
    if (
      !setup ||
      !document.startViewTransition ||
      !CSS.supports("selector(:active-view-transition-type(store-get))") ||
      matchMedia("(prefers-reduced-motion: reduce)").matches
    )
      return getCatalogApp(app, router, setup);
    // Snapshot the listing before reserving Get. Only the update callback starts work.
    const origin = router.state.location;
    moving.current = true;
    const transition = document.startViewTransition({
      types: ["store-get"],
      update: () => {
        moving.current = false;
        if (router.state.location === origin) flushSync(() => getCatalogApp(app, router, true));
      },
    });
    void transition.ready.catch(() => undefined);
  }
  useStoreGet(app.id, !pending && !installed ? start : undefined);
  return pending ? (
    <AppGetProgress
      appId={app.id}
      prominent={prominent}
      actionLabel={actionLabel}
      label={
        progress?.stage === "approval"
          ? gt`Waiting for approval`
          : progress?.stage === "waiting"
            ? gt`Waiting for another install`
            : gt`Preparing…`
      }
      name={app.name}
      onCancel={
        progress?.stage === "approval"
          ? () => void source({ action: "cancelApproval", id: app.id }).catch(() => undefined)
          : cancelEditorGet.get(app.id)
      }
    />
  ) : cardFailure ? (
    <div className="flex shrink-0 flex-wrap items-center gap-2">
      <Button size="sm-pill" disabled={!!busyAppId} onClick={cardFailure.retry}>
        {gt`Try again`}
      </Button>
      {prominent && cardFailure.fixWithAI ? (
        <Button
          size="sm-pill"
          variant="outline"
          disabled={!!busyAppId}
          onClick={cardFailure.fixWithAI}
        >
          {gt`Connect AI`}
        </Button>
      ) : null}
    </div>
  ) : (
    <StoreActionButton
      data-store-morph={prominent ? "action" : undefined}
      installed={installed}
      prominent={prominent}
      disabled={installed && !!busyAppId}
      aria-label={gt`${{ action: actionLabel }} ${{ name: app.name }}`}
      onClick={start}
    >
      {actionLabel}
    </StoreActionButton>
  );
}

function installFailureText(
  name: string,
  outcome: Awaited<ReturnType<typeof acquire>>,
): string | undefined {
  if (outcome === "unreachable") return unreachableDownloadMessage();
  if (outcome === "spaceFailed")
    return m(msg`Not enough free space to install ${{ name }}. Free up disk space and try again.`);
  if (outcome === "downloadFailed")
    return m(msg`Could not download ${{ name }}. Check your connection and try again.`);
  return undefined;
}

export function getCatalogApp(
  app: ArtcraftApp,
  router: AnyRouter,
  showSetup: boolean,
  repair = false,
) {
  const location = router?.state.location;
  const current = () => router?.state.location === location;
  const install = startCatalogInstall(app.id, current, { router }, repair);
  const setup = showSetup ? showSetupPage(app) : undefined;
  const failInline = reserveInstallFailure(app.id);
  const result = acquire(app, { current, install });
  if (setup && !("direct" in install)) void viewAppInstall(router, app.id, install.signal);
  void result.then((outcome) => {
    if (
      outcome === "downloadFailed" &&
      app.web?.teamOnly &&
      !install.signal.aborted &&
      install.current()
    ) {
      setup?.();
      failInline(app.name, () => getCatalogApp(app, router, showSetup));
      return;
    }
    const refusal =
      outcome === "handyRunning" ||
      outcome === "handyPersonal" ||
      outcome === "handyEarlier" ||
      outcome === "handyNewer" ||
      outcome === "handyChanged" ||
      outcome === "handyLibrary" ||
      outcome === "openWhisprRunning" ||
      outcome === "openWhisprRunningShared" ||
      outcome === "openWhisprConflict" ||
      outcome === "openWhisprLookup" ||
      outcome === "openWhisprSeparate" ||
      outcome === "openWhisprNewer" ||
      outcome === "yogurtSpace" ||
      outcome === "immichMemory" ||
      outcome === "immichDownload"
        ? outcome
        : undefined;
    const failureMessage = refusal
      ? nativeInstallRefusalMessage(refusal)
      : installFailureText(app.name, outcome);
    if (setup) {
      const failed =
        outcome &&
        current() &&
        (repair || ("direct" in install && !install.signal.aborted && install.current()));
      setup(
        failed
          ? {
              retry: () => getCatalogApp(app, router, true),
              ...(!refusal && { resume: () => getCatalogApp(app, router, true, true) }),
              ...(failureMessage && { failureMessage }),
            }
          : undefined,
      );
      return;
    }
    if (outcome && "direct" in install && !install.signal.aborted && install.current()) {
      failInline(
        app.name,
        () => getCatalogApp(app, router, false),
        refusal ? undefined : () => getCatalogApp(app, router, false, true),
        failureMessage,
      );
    }
  });
}
