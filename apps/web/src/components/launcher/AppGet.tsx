import { useStoreGet } from "./storeGet";
import { useRouter } from "@tanstack/react-router";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { formatComposerContextReference } from "@t3tools/shared/composerContextReferences";
import { modContext } from "~/lib/appViewContext";
import { modJobGateway } from "./modJobGateway";
import { openModChat } from "./modAppChat";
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
  const router = useRouter();

  // Get completes on its own. Mods are installed any time from the app's page or the Mods panel.
  function start() {
    if (busyAppId) return;
    if (installed) return void acquire(app, "storeOpen");
    const location = router?.state.location;
    void acquire(app, {
      async startInstallChat(issue, current) {
        if (!router || router.state.location !== location || !current()) return false;
        const title = gt("Install {name}", { name: app.name });
        const thread = await modJobGateway.createThread(title, null);
        if (!thread || !current() || router.state.location !== location) return false;
        // This tool targets the visible chat. Reveal its own scratch thread first.
        await openModChat(router, thread as ScopedThreadRef);
        const context = modContext(
          app.name,
          [
            issue,
            `Use agent_native_app_get with app ${app.id} and action get. Search for that tool if deferred.`,
            "Keep setup in the managed app. Preserve existing mods, user files and system settings. Respect cancellation and approvals.",
            "If blocked, diagnose the missing prerequisite and fix it locally before retrying. Never repeat an unchanged failure.",
            "Confirm the app opened before reporting success. Explain any remaining blocker briefly.",
          ].join(" "),
        );
        await modJobGateway.sendTurn(
          thread,
          title + " " + formatComposerContextReference(context),
          { version: 1, records: [context] },
        );
        return true;
      },
    });
  }
  useStoreGet(app.id, !busyAppId && !installed ? start : undefined);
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
