import type { ArtcraftApp } from "@agent-native/shell/artcraftCatalog";
import { useGT } from "gt-react";
import { ReviewedProgress } from "./ReviewedProgress";
import { useGetStage } from "./getProgress";
import { StoreActionButton } from "./StoreActionButton";
import { acquire } from "./library";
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
