import { useStoreGet } from "./storeGet";
import { useRouter } from "@tanstack/react-router";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { formatComposerContextReference } from "@t3tools/shared/composerContextReferences";
import { modContext } from "~/lib/appViewContext";
import { modJobGateway } from "./modJobGateway";
import { dispatchInstall } from "./installChat";
import { openModChat } from "./modAppChat";
import type { ArtcraftApp } from "@agent-native/shell/artcraftCatalog";
import { useGT } from "gt-react";
import { ReviewedProgress } from "./ReviewedProgress";
import { useGetStage } from "./getProgress";
import { StoreActionButton } from "./StoreActionButton";
import { acquire, useLibrary } from "./library";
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
    const location = router?.state.location;
    void acquire(app, {
      current: () => router?.state.location === location,
      async startInstallChat(issue, current, resume) {
        if (!router) return false;
        const title = gt("Install {name}", { name: app.name });
        const thread = await modJobGateway.createThread(title, null);
        if (!thread) return false;
        const ref = thread as ScopedThreadRef;
        if (current()) await openModChat(router, ref);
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
        await dispatchInstall(
          ref,
          app.id,
          () =>
            modJobGateway.sendTurn(thread, title + " " + formatComposerContextReference(context), {
              version: 1,
              records: [context],
            }),
          resume,
        );
        return true;
      },
    });
  }
  useStoreGet(app.id, !pending && !installed ? start : undefined);
  return pending ? (
    <ReviewedProgress
      actionLabel={actionLabel}
      label={progress?.stage === "approval" ? gt("Waiting for approval") : gt("Preparing…")}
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
      aria-label={gt("{action} {name}", { action: actionLabel, name: app.name })}
      onClick={start}
    >
      {actionLabel}
    </StoreActionButton>
  );
}
