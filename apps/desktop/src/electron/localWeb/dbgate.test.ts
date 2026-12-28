import { describe, expect, it } from "vite-plus/test";
import { dbgate } from "./dbgate.ts";

const context = { socket: "/tmp/s.sock", profile: "/p", runtime: "/r", secret: "x" };

describe("DbGate manifest", () => {
  it("pins an official build for both Mac architectures", () => {
    for (const release of [dbgate.release.arm64, dbgate.release.x64!]) {
      expect(release.url).toContain("github.com/dbgate/dbgate/releases/download/v7.4.0/");
      expect(release.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(release.entrySha256).toMatch(/^[0-9a-f]{64}$/);
    }
  });

  it("serves only the private socket, with the bundled server", () => {
    expect(dbgate.run.transport).toBeUndefined();
    expect(dbgate.run.args(context)).toEqual([
      "/r/DbGate.app/Contents/Resources/app.asar/packages/api/dist/bundle.js",
      "--listen-api",
    ]);
    expect(dbgate.run.env?.(context).PORT).toBe("/tmp/s.sock");
    expect(dbgate.run.env?.(context)).not.toHaveProperty("CONNECTIONS");
  });

  it("offers both mods", () => {
    expect(dbgate.mods?.map((mod) => mod.id)).toEqual([
      "dbgate-confirm-writes",
      "dbgate-explain-plan",
    ]);
  });
});
