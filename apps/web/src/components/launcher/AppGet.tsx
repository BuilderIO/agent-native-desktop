import { useStoreGet } from "./storeGet";
import { useRouter, type AnyRouter } from "@tanstack/react-router";
import { startCatalogInstall } from "./installSession";
import type { ArtcraftApp } from "@agent-native/shell/artcraftCatalog";
import { useGT } from "gt-react";
import { AppGetProgress } from "./AppGetProgress";
import { useGetStage } from "./getProgress";
import { StoreActionButton } from "./StoreActionButton";
import { acquire, showInstallFailure, useLibrary } from "./library";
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
  const { getting, cancelEditorGet } = useLibrary();
  const pending = busyAppId === app.id || getting.includes(app.id);
  const progress = useGetStage(app.id);
  const router = useRouter();

  // Get completes on its own. Mods are installed any time from the app's page or the Mods panel.
  function start() {
    if (pending) return;
    if (installed) return void acquire(app, "storeOpen");
    getCatalogApp(app, router);
  }
  useStoreGet(app.id, !pending && !installed ? start : undefined);
  return pending ? (
    <AppGetProgress
      appId={app.id}
      prominent={prominent}
      actionLabel={actionLabel}
      label={progress?.stage === "approval" ? gt`Waiting for approval` : gt`Preparing…`}
      name={app.name}
      onCancel={
        progress?.stage === "approval"
          ? () => void source({ action: "cancelApproval", id: app.id }).catch(() => undefined)
          : cancelEditorGet.get(app.id)
      }
    />
  ) : (
    <StoreActionButton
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

function getCatalogApp(app: ArtcraftApp, router: AnyRouter, repair = false) {
  const location = router?.state.location;
  const current = () => router?.state.location === location;
  const install = startCatalogInstall(app.id, current, { router }, repair);
  void acquire(app, { current, install }).then((outcome) => {
    if (outcome && "direct" in install && !install.signal.aborted && install.current()) {
      showInstallFailure(
        app.name,
        () => getCatalogApp(app, router),
        () => getCatalogApp(app, router, true),
      );
    }
  });
}
