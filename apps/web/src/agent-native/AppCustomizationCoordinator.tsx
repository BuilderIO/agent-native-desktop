import { requireReadyCustomization } from "../state/appCustomization";
import { useEffect, useEffectEvent, useRef } from "react";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { AppCustomizationAppId } from "@t3tools/contracts";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { ClientSettings } from "@t3tools/contracts";
import { useEnvironmentThread } from "../state/threads";
import { useThreadShell } from "../state/entities";
import { useClientSettings, persistClientSettingsUpdate } from "../hooks/useSettings";
import { useAppCustomization } from "./useAppCustomization";
import { toastManager } from "../components/ui/toast";

const decodeAppId = Schema.decodeUnknownSync(AppCustomizationAppId);

export function AppCustomizationCoordinator() {
  const jobs = useClientSettings((settings) => settings.appCustomizationRuns);
  return (
    <>
      {jobs.map((job) => (
        <CustomizationJob key={job.messageId} pending={job} />
      ))}
    </>
  );
}

function CustomizationJob({
  pending,
}: {
  pending: ClientSettings["appCustomizationRuns"][number];
}) {
  const environmentId = pending.environmentId;
  const detail = useEnvironmentThread(environmentId, pending?.threadId ?? null);
  const shell = useThreadShell(
    environmentId && pending ? scopeThreadRef(environmentId, pending.threadId) : null,
  );
  const projection = Option.getOrNull(detail.data);
  const run = projection?.runs.find((item) => item.userMessageId === pending?.messageId);
  const handled = useRef<string | null>(null);
  const customization = useAppCustomization();
  const apply = useEffectEvent(async () => {
    if (!pending || !environmentId || !window.desktopBridge) return;
    const toast = toastManager.add({ type: "info", title: "Building your app…", timeout: 0 });
    if (run?.status !== "completed") {
      toastManager.update(toast, {
        type: "error",
        title: "The customization stopped before it completed",
        timeout: 0,
      });
      await persistClientSettingsUpdate((current) => ({
        ...current,
        appCustomizationRuns: current.appCustomizationRuns.filter(
          (job) => job.messageId !== pending.messageId,
        ),
      }));
      return;
    }
    try {
      const appId = decodeAppId(pending.appId);
      const state = await customization.execute(environmentId, appId, "apply", {
        threadId: pending.threadId,
      });
      requireReadyCustomization(state);
      await window.desktopBridge.appPresentation({
        environmentId,
        profileId: pending.profileId,
        operation: "mine",
      });
      toastManager.update(toast, { type: "success", title: "Your app is updated", timeout: 5000 });
    } catch (cause) {
      toastManager.update(toast, {
        type: "error",
        title: "Your app was not updated",
        description: cause instanceof Error ? cause.message : String(cause),
        timeout: 0,
      });
    }
    await persistClientSettingsUpdate((current) => ({
      ...current,
      appCustomizationRuns: current.appCustomizationRuns.filter(
        (job) => job.messageId !== pending.messageId,
      ),
    }));
  });
  const settled = useEffectEvent(
    (
      messageId: string | undefined,
      status: string | undefined,
      active: string | null | undefined,
    ) => {
      if (!messageId || !status || active || handled.current === messageId) return;
      if (!["completed", "failed", "cancelled", "interrupted"].includes(status)) return;
      handled.current = messageId;
      void apply().catch((cause) =>
        toastManager.add({
          type: "error",
          title: "Could not save customization status",
          description: String(cause),
        }),
      );
    },
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- applies a durable customization job after its exact run and checkpoint settle
  useEffect(() => {
    settled(pending?.messageId, run?.status, shell?.runtime?.activeRunId);
  }, [pending?.messageId, run?.status, shell?.runtime?.activeRunId]);
  return null;
}
