import { vi } from "vite-plus/test";
import type { AppInstall } from "../src/components/launcher/installChat";

// Component suites exercise the native claim as a connected provider. The actual
// connection, thread authorization and turn lifecycle have their own integration tests.
vi.mock("../src/components/launcher/installSession", () => ({
  claimInstallApp: () => undefined,
  isInstallThread: () => false,
  startAppInstall(_id: string, current: () => boolean): AppInstall {
    const controller = new AbortController();
    return {
      signal: controller.signal,
      current,
      cancel: () => controller.abort(),
      thread: Promise.resolve(null),
      connect: async () => undefined,
      finish: vi.fn(),
      run: async (resume) => {
        if (!resume || controller.signal.aborted) return false;
        const result = await resume(current);
        if (
          result.status === "failed" &&
          !controller.signal.aborted &&
          /download failed/i.test(result.detail ?? "")
        )
          await resume(current);
        return !controller.signal.aborted;
      },
    };
  },
}));
