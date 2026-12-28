// oxlint-disable effecttsgo/node-builtin-import -- Exercise the desktop ledger in a disposable profile.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { expect, it, vi } from "vite-plus/test";
import { createCommunitySafety, patchSha } from "./CommunitySafety.ts";

it("blocks the original, fitted bytes and Git revision across restart until that edition is removed", async () => {
  await using root = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "mod-ledger-"));
  const origin = {
    title: "Inbox",
    sha: patchSha("upstream"),
    finalSha: patchSha("fitted"),
    revision: "c".repeat(40),
  };
  let revoked: unknown = [];
  const launch = () =>
    createCommunitySafety(root.path, async () => ({ status: 200, json: { revoked } }));
  const client = launch();
  await client.begin("t3", origin);
  await client.keep("t3", "inbox");
  const reopened = launch();
  for (const token of [origin.sha, origin.finalSha, origin.revision]) {
    revoked = [token];
    await expect(reopened.assertAllowed("t3")).rejects.toThrow("blocked");
    await expect(reopened.assertAllowed("other")).resolves.toBeUndefined();
  }
  expect(await reopened.revokedInstalls(async () => "later-edit")).toMatchObject([
    { latest: false },
  ]);
  expect(await reopened.revokedInstalls(async () => "inbox")).toMatchObject([{ latest: true }]);
  await reopened.rolledBack("t3", "later-edit");
  await expect(reopened.assertAllowed("t3")).rejects.toThrow("blocked");
  revoked = ["invalid"];
  await expect(reopened.assertAllowed("t3")).rejects.toThrow("Could not check");
  await reopened.rolledBack("t3", "inbox");
  await expect(launch().assertAllowed("t3")).resolves.toBeUndefined();
});

it("reopens offline from the last validated revocations, installs never do, and there is no bypass without valid history", async () => {
  await using root = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "mod-ledger-"));
  const origin = { title: "Inbox", sha: patchSha("upstream") };
  let mode: "empty" | "revoked" | "down" | "invalid" = "down";
  const client = createCommunitySafety(root.path, async () => {
    if (mode === "down") throw new Error("offline");
    return {
      status: 200,
      json: { revoked: mode === "revoked" ? [origin.sha] : mode === "invalid" ? ["bogus"] : [] },
    };
  });
  await client.begin("t3", origin);
  await client.keep("t3", "inbox");
  // No successful check yet, so offline reopen fails closed.
  await expect(client.assertAllowed("t3")).rejects.toThrow("Could not check");
  mode = "empty";
  await expect(client.assertAllowed("t3")).resolves.toBeUndefined();
  mode = "down";
  await expect(client.assertAllowed("t3")).resolves.toBeUndefined();
  // Installs always require the fresh check, even with a clean cached list.
  await expect(client.check("patch", origin)).rejects.toThrow("Could not check");
  mode = "revoked";
  await expect(client.assertAllowed("t3")).rejects.toThrow("blocked");
  // The withdrawal is now known, so offline reopen still honors it.
  mode = "down";
  await expect(client.assertAllowed("t3")).rejects.toThrow("blocked");
  await expect(client.revokedInstalls(async () => "inbox")).resolves.toMatchObject([
    { ...origin, latest: true },
  ]);
  // A malformed fresh answer fails closed instead of falling back to the cache.
  mode = "invalid";
  await expect(client.assertAllowed("t3")).rejects.toThrow("Could not check");
  // Corrupted history is no history: offline reopen must not bypass.
  const file = NodePath.join(root.path, "community-mods.json");
  const ledger = JSON.parse(await NodeFSP.readFile(file, "utf8")) as { lastRevoked: string[] };
  ledger.lastRevoked = ["bogus"];
  await NodeFSP.writeFile(file, JSON.stringify(ledger));
  mode = "down";
  await expect(
    createCommunitySafety(root.path, async () => {
      throw new Error("offline");
    }).assertAllowed("t3"),
  ).rejects.toThrow("Could not check");
});

it("shows an undeclared host as a warning but still refuses withdrawn or invalid patches", async () => {
  await using root = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "mod-ledger-"));
  const patch = [
    "diff --git a/src/app.ts b/src/app.ts",
    "--- a/src/app.ts",
    "+++ b/src/app.ts",
    "@@ -1 +1 @@",
    "-load();",
    '+fetch("https://example.com/news");',
    "",
  ].join("\n");
  const origin = { title: "News", sha: patchSha(patch), hosts: [] };
  const revoked: string[] = [];
  const client = createCommunitySafety(root.path, async () => ({ status: 200, json: { revoked } }));
  const result = await client.check(patch, origin);
  expect(result.hosts).toEqual(["example.com"]);
  expect(result.warnings).toContain(
    "src/app.ts: references an undeclared or non-HTTPS address, example.com",
  );
  await expect(client.check("not a patch", origin)).rejects.toThrow("No source changes");
  revoked.push(origin.sha);
  await expect(client.check(patch, origin)).rejects.toThrow("blocked");
});

it("reports the selected mod when a commit contains several listings", async () => {
  const repo = "owner/mods";
  const revision = "a".repeat(40);
  const transport = vi.fn(async () => ({
    status: 200,
    json: { mods: ["one", "two"].map((id) => ({ repo, revision, id })) },
  }));
  const client = createCommunitySafety("unused", transport);
  await expect(client.report(repo, revision, "ambiguous")).rejects.toThrow("Could not send");
  expect(transport).toHaveBeenCalledOnce();
  await client.report(repo, revision, "reason", "two");
  expect(transport).toHaveBeenCalledWith(
    expect.objectContaining({ method: "POST", body: { id: "two", revision, reason: "reason" } }),
  );
});
