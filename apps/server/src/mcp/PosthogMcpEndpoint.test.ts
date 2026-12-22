// oxlint-disable effecttsgo/node-builtin-import -- A temporary state directory.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it } from "vite-plus/test";
import { readPosthogMcpEndpoint } from "./PosthogMcpEndpoint.ts";

const base = "http://127.0.0.1:4321/abc_DEF-1234567890";
const stateDir = (content?: string) => {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "posthog-endpoint-"));
  if (content !== undefined) NodeFS.writeFileSync(NodePath.join(dir, "posthog-mcp.json"), content);
  return dir;
};
const status = (signedIn: boolean) =>
  (async () => Response.json({ signedIn })) as unknown as typeof fetch;

describe("readPosthogMcpEndpoint", () => {
  it("returns the MCP endpoint while Desktop is signed in to PostHog", async () => {
    const dir = stateDir(JSON.stringify({ url: base }));
    expect(await readPosthogMcpEndpoint(dir, status(true))).toBe(`${base}/mcp`);
  });

  it("returns nothing when signed out, so the provider's own sign-in is untouched", async () => {
    const dir = stateDir(JSON.stringify({ url: base }));
    expect(await readPosthogMcpEndpoint(dir, status(false))).toBeUndefined();
  });

  it("returns nothing without Desktop's file, with a stale proxy, or with a non-loopback URL", async () => {
    expect(await readPosthogMcpEndpoint(stateDir(), status(true))).toBeUndefined();
    const refused = (async () => {
      throw new Error("ECONNREFUSED");
    }) as unknown as typeof fetch;
    expect(
      await readPosthogMcpEndpoint(stateDir(JSON.stringify({ url: base })), refused),
    ).toBeUndefined();
    const remote = stateDir(JSON.stringify({ url: "https://evil.example/abc_DEF-1234567890" }));
    expect(await readPosthogMcpEndpoint(remote, status(true))).toBeUndefined();
    expect(await readPosthogMcpEndpoint(stateDir("not json"), status(true))).toBeUndefined();
  });
});
