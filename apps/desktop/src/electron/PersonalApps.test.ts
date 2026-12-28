import { describe, expect, it, vi } from "vite-plus/test";
import { personalApps } from "./PersonalApps.ts";
// oxlint-disable effecttsgo/node-builtin-import -- Use the real local ledger in a disposable directory.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { createCommunitySafety, type CommunityModOrigin } from "./CommunitySafety.ts";
import * as Schema from "effect/Schema";
import { personalRequest, type PersonalRequest } from "@t3tools/shared/personalApps";

const app = "t3";
const owner = "a".repeat(64);
const revision = "638a2a25-200d-4601-87aa-2283eae80e49";
const secondRevision = "738a2a25-200d-4601-87aa-2283eae80e49";
const unknownRevision = "838a2a25-200d-4601-87aa-2283eae80e49";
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
    expect(restore).toHaveBeenCalledWith(app, { base: remote.base, patch: remote.patch }, "");
    expect(result).toEqual({ status: "restored", item, mods: remote.mods });
  });

  it("strips local mod origins from uploads and records them only on verified save", async () => {
    await using root = await NodeFSP.mkdtempDisposable(
      NodePath.join(NodeOS.tmpdir(), "saved-app-"),
    );
    const store = createCommunitySafety(root.path);
    const origin = {
      sha: "1".repeat(64),
      title: "Theme",
      revision: "c".repeat(40),
      repo: "example/theme",
    };
    const local = await inspect(remote);
    const item = { app, revision, updatedAt: "2026-12-21", digest: local };
    const save = (account: string, origins?: CommunityModOrigin[]) =>
      personalApps(
        { ...request, operation: "save", local, mods: [...remote.mods] },
        async (req) => {
          expect(req.body).toEqual({ owner, app, expected: null, edition: remote });
          return { status: 200, json: { owner: account, item } };
        },
        async () => ({ base, patch: remote.patch, ...(origins && { origins }) }),
        vi.fn(),
        store,
      );
    await expect(save("c".repeat(64), [origin])).resolves.toEqual({ status: "failed" });
    expect(await store.personalOrigins(owner, app, revision)).toBeUndefined();
    await expect(save(owner, [origin])).resolves.toEqual({ status: "saved", item });
    expect(await createCommunitySafety(root.path).personalOrigins(owner, app, revision)).toEqual([
      origin,
    ]);
    await expect(save(owner)).resolves.toEqual({ status: "saved", item });
    expect(await store.personalOrigins(owner, app, revision)).toEqual([]);
  });

  it("binds downloaded origins by revision for identical patches and ignores server injections", async () => {
    const withdrawnOrigin: CommunityModOrigin = {
      sha: "3".repeat(64),
      title: "Same Patch Mod",
      revision: "d".repeat(40),
    };
    const cleanOrigin: CommunityModOrigin = {
      sha: "3".repeat(64),
      title: "Same Patch Mod",
      revision: "e".repeat(40),
    };
    const patch = remote.patch;
    const patchDigest = await inspect({ base, patch, mods: [] });
    const emptyDigest = await inspect({ base, patch: "", mods: [] });
    await using root = await NodeFSP.mkdtempDisposable(
      NodePath.join(NodeOS.tmpdir(), "restore-app-"),
    );
    const store = createCommunitySafety(root.path);
    await store.rememberPersonal(owner, app, revision, [withdrawnOrigin]);
    const restore = vi.fn(async () => true);
    const restoreRevision = async (
      rev: string,
      local: { base: string; patch: string; origins?: readonly CommunityModOrigin[] },
      injected?: unknown,
      overrideOwner = owner,
    ) => {
      const item = { app, revision: rev, updatedAt: "2026-12-21", digest: patchDigest };
      const read = vi.fn().mockResolvedValueOnce(local).mockResolvedValueOnce({ base, patch });
      const localHash = local.patch ? patchDigest : emptyDigest;
      return personalApps(
        { ...request, owner: overrideOwner, operation: "restore", local: localHash, expected: rev },
        async () => ({
          status: 200,
          json: {
            owner: overrideOwner,
            item,
            edition: {
              base,
              patch,
              mods: [],
              ...(injected !== undefined ? { origins: injected } : {}),
            },
          },
        }),
        read,
        restore,
        store,
      );
    };

    // Local store wins over server-injected empty origins for the withdrawn revision.
    await expect(
      restoreRevision(revision, { base, patch: "", origins: [] }, []),
    ).resolves.toMatchObject({ status: "restored" });
    expect(restore).toHaveBeenLastCalledWith(app, { base, patch, origins: [withdrawnOrigin] }, "");

    // Restoring withdrawn revision over the identical local patch still invokes restore.
    await expect(
      restoreRevision(revision, { base, patch, origins: [cleanOrigin] }),
    ).resolves.toMatchObject({ status: "restored" });
    expect(restore).toHaveBeenLastCalledWith(
      app,
      { base, patch, origins: [withdrawnOrigin] },
      patch,
    );

    // Unknown revision or different owner avoids false association and strips injected origins.
    for (const [rev, acct, injected] of [
      [unknownRevision, owner, []],
      [unknownRevision, owner, [withdrawnOrigin]],
      [revision, "f".repeat(64), [cleanOrigin]],
    ] as const) {
      await expect(
        restoreRevision(rev, { base, patch: "", origins: [] }, injected, acct),
      ).resolves.toMatchObject({ status: "restored" });
      expect(restore).toHaveBeenLastCalledWith(app, { base, patch }, "");
    }

    await store.rememberPersonal(owner, app, secondRevision, [cleanOrigin]);
    // Second revision with identical patch binds its own distinct origin.
    await expect(
      restoreRevision(secondRevision, { base, patch: "", origins: [] }),
    ).resolves.toMatchObject({ status: "restored" });
    expect(restore).toHaveBeenLastCalledWith(app, { base, patch, origins: [cleanOrigin] }, "");

    // A delayed delete for the old revision cannot erase its replacement.
    const remove = (expected: string, status: number) =>
      personalApps(
        { ...request, operation: "remove", expected },
        async () => ({ status, json: { owner, removed: true } }),
        vi.fn(),
        vi.fn(),
        store,
      );
    await expect(remove(secondRevision, 409)).resolves.toEqual({ status: "changed" });
    await expect(remove(revision, 200)).resolves.toEqual({ status: "removed" });
    expect(await store.personalOrigins(owner, app, secondRevision)).toEqual([cleanOrigin]);
    await expect(remove(secondRevision, 200)).resolves.toEqual({ status: "removed" });
    expect(await store.personalOrigins(owner, app, secondRevision)).toBeUndefined();
  });
});
