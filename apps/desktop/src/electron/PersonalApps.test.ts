import { describe, expect, it, vi } from "vite-plus/test";
import { personalApps } from "./PersonalApps.ts";
import * as Schema from "effect/Schema";
import { personalRequest, type PersonalRequest } from "@t3tools/shared/personalApps";

const app = "t3";
const owner = "a".repeat(64);
const revision = "638a2a25-200d-4601-87aa-2283eae80e49";
const base = "b".repeat(40);
const remote = { base, patch: "a saved change", mods: ["match-theme"] as const };
const request = { app, owner, environment: "local" };

async function inspect(
  edition: typeof remote | { base: string; patch: string; mods?: PersonalRequest["mods"] },
) {
  const result = await personalApps(
    { ...request, operation: "inspect", mods: edition.mods ?? [] },
    vi.fn(),
    async () => edition,
    vi.fn(),
  );
  if (result.status !== "local") throw new Error("Missing local version");
  return result.digest;
}

describe("personal app transport", () => {
  it("distinguishes an expired session and a service error from an unreachable account", async () => {
    for (const [status, expected] of [
      [401, "signed-out"],
      [403, "failed"],
      [503, "failed"],
      [200, "failed"],
      [0, "offline"],
    ] as const) {
      const result = await personalApps(
        { environment: "local", operation: "list" },
        async () => ({ status, json: {} }),
        vi.fn(),
        vi.fn(),
      );
      expect(result.status).toBe(expected);
    }
  });

  it("syncs the PhotoCraft AI Fill switch without accepting a provider grant", () => {
    const input = { ...request, operation: "inspect", app: "photocraft" };
    const accepts = Schema.is(personalRequest);
    const mods = ["agent-mentions", "photo-fill"];
    expect(accepts({ ...input, mods })).toBe(true);
    expect(accepts({ ...input, mods: [...mods, "photo-fill-grant"] })).toBe(false);
  });

  it("keeps private context and changed local versions off the network", async () => {
    const send = vi.fn();
    for (const patch of [
      "-open /Users/someone/app",
      "+cookie: 'fake-test-cookie'",
      "x".repeat(2097153),
    ]) {
      const edition = { base, patch };
      const local = await inspect(edition);
      expect(
        await personalApps(
          { ...request, operation: "save", local },
          send,
          async () => edition,
          vi.fn(),
        ),
      ).toEqual({ status: "private" });
    }
    expect(
      await personalApps(
        { ...request, operation: "save", local: await inspect(remote) },
        send,
        async () => ({ base, patch: "later" }),
        vi.fn(),
      ),
    ).toEqual({ status: "changed" });
    expect(send).not.toHaveBeenCalled();
  });

  it("binds restore to the approved account, revision, bytes, base and supported settings", async () => {
    const local = { base, patch: "" };
    const input = {
      ...request,
      operation: "restore",
      local: await inspect(local),
      expected: revision,
    } as const;
    const item = { app, revision, updatedAt: "2026-12-21", digest: await inspect(remote) };
    const valid = { owner, item, edition: remote };
    const restore = vi.fn(async () => true);
    for (const json of [
      { ...valid, owner: "c".repeat(64) },
      { ...valid, item: { ...item, revision: "738a2a25-200d-4601-87aa-2283eae80e49" } },
      { ...valid, edition: { ...remote, patch: "other" } },
      ...(await Promise.all(
        [
          { ...remote, base: "d".repeat(40) },
          { ...remote, mods: ["original-tabs"] as const },
        ].map(async (edition) => ({
          ...valid,
          edition,
          item: { ...item, digest: await inspect(edition) },
        })),
      )),
    ]) {
      const result = await personalApps(
        input,
        async () => ({ status: 200, json }),
        async () => local,
        restore,
      );
      expect(["changed", "incompatible"]).toContain(result.status);
    }
    expect(restore).not.toHaveBeenCalled();
    const read = vi.fn().mockResolvedValueOnce(local).mockResolvedValueOnce(remote);
    const result = await personalApps(
      input,
      async () => ({ status: 200, json: valid }),
      read,
      restore,
    );
    expect(restore).toHaveBeenCalledWith(app, remote, "");
    expect(result).toEqual({ status: "restored", item, mods: remote.mods });
  });
});
