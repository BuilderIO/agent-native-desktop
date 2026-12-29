import { vi } from "vite-plus/test";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { type ScopedThreadRef } from "@t3tools/contracts/environment";
import type { AppInstall } from "../src/components/launcher/installChat";

// Component suites exercise the native claim as a connected provider. The actual
// connection, thread authorization and turn lifecycle have their own integration tests.
vi.mock("../src/components/launcher/installSession", () => {
  return {
    claimInstallApp: () => undefined,
    isInstallThread: (thread: ScopedThreadRef) => thread.threadId === "install",
    claimInstallMod: () => true,
    importForInstall: vi.fn(),
    pendingAppInstall: () => undefined,
    pendingModInstall: () => undefined,
    pendingInstallThread: () => undefined,
    resolveAppInstallThread: async () => null,
    subscribeInstalls: () => () => {},
    installVersion: () => 0,
    sessionForThread: () => undefined,
    connectForCustomization: async () => true,
    startCatalogInstall: startAppInstall,
    startAppInstall,
  };
  function startAppInstall(
    app: string,
    current: () => boolean,
    { modId }: { modId?: string } = {},
  ): AppInstall {
    const thread = modId
      ? { environmentId: EnvironmentId.make("local"), threadId: ThreadId.make("install") }
      : null;
    const controller = new AbortController();
    return {
      signal: controller.signal,
      failureCategory: undefined,
      firstRecovery: undefined,
      current,
      cancel: () => controller.abort(),
      thread: Promise.resolve(thread),
      connect: async () => undefined,
      finish: vi.fn(),
      run: async (resume) => {
        if (modId && thread && !controller.signal.aborted) {
          const { claimModTool } = await import("../src/components/launcher/modInstall");
          const result = await claimModTool(thread, {
            operation: "appControl",
            action: "installMod",
            app,
            mods: [modId],
          });
          // A claimed tool can release the turn for a follow-up repair.
          return result?.status === "ok" || result?.status === "busy";
        }
        if (!resume || controller.signal.aborted) return false;
        const result = await resume(current);
        if (
          result.status === "failed" &&
          !controller.signal.aborted &&
          "repairable" in result &&
          result.repairable === true
        )
          await resume(current);
        return !controller.signal.aborted;
      },
    };
  }
});
