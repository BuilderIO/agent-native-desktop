// Port acceptance for the startup-recovery page, written before the port so it fails first on the property that changes.
// This package runs vitest, so the assertions use its runner.
import { describe, expect, it } from "vite-plus/test";
import { surfaceStyles } from "@agent-native/native/meeting-surface-styles";
import { buildStartupRecoveryHtml } from "./DesktopStartupRecovery.ts";

const html = () =>
  buildStartupRecoveryHtml({
    appVersion: "0.2.384",
    failure: { reason: "The backend did not start", output: "boom" } as never,
    offer: { _tag: "Releases" },
    logDir: "/tmp/agent-native-logs",
  });

describe("startup recovery page", () => {
  it("embeds the shared surface stylesheet", () => {
    expect(html()).toContain(surfaceStyles);
  });

  it("keeps its own contract: strict CSP, one reason, actions, log block and version line", () => {
    const page = html();
    expect(page).toContain("default-src 'none'");
    expect(page.match(/<pre>/g)?.length ?? 0).toBe(1);
    expect(page).toContain("The backend did not start");
    expect(page).toContain("Copy details");
    expect(page).toContain("Version 0.2.384");
  });
});
