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
    const [preload, ...rest] = dbgate.run.args(context);
    expect(decodeURIComponent(preload!)).toContain("dbgate[.]cloud");
    expect(rest).toEqual([
      "/r/DbGate.app/Contents/Resources/app.asar/packages/api/dist/bundle.js",
      "--listen-api",
    ]);
    expect(dbgate.run.env?.(context).PORT).toBe("/tmp/s.sock");
    expect(dbgate.run.env?.(context)).not.toHaveProperty("CONNECTIONS");
  });

  it("sends nothing home and asks for this launch's password on the socket", () => {
    const env = dbgate.run.env!(context);
    expect(env).toMatchObject({ USAGE_ANALYTICS: "false", BASIC_AUTH: "1", PASSWORD: "x" });
    expect(env).not.toHaveProperty("PROD_DBGATE_CLOUD");
    expect(dbgate.run.readyHeaders?.(context)).toEqual(dbgate.run.upstreamHeaders?.(context));
    expect(dbgate.run.upstreamHeaders?.(context)).toEqual({
      authorization: "Basic " + Buffer.from("agent-native:x").toString("base64"),
    });
  });

  it("lets exports be saved", () => {
    expect(dbgate.guest?.saveExtensions).toEqual(
      expect.arrayContaining(["csv", "tsv", "json", "jsonl", "xml", "sql", "xlsx"]),
    );
  });

  it("offers both mods", () => {
    expect(dbgate.mods?.map((mod) => mod.id)).toEqual(["confirm-writes", "explain-plan"]);
  });
});
