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

it("retains legacy single-mod commits when a whole stack is removed", async () => {
  await using root = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "stack-"));
  const revision = "d".repeat(40);
  const client = createCommunitySafety(root.path, async () => ({
    status: 200,
    json: { revoked: [revision] },
  }));
  await client.begin("figcraft", {
    sha: patchSha("original"),
    finalSha: patchSha("fitted"),
    title: "First",
    revision,
  });
  await client.keep("figcraft", "first");
  await client.begin("figcraft", { sha: patchSha("second"), title: "Second" });
  await client.keep("figcraft", "second");
  await client.archive("figcraft", patchSha("both"));
  await client.removed("figcraft");
  for (const patch of ["original", "fitted", "both"])
    await expect(client.checkRestore("figcraft", patch)).rejects.toThrow("blocked");
  await expect(client.checkRestore("figcraft", "second")).resolves.toBeTypeOf("function");
});

it("shares withdrawal reads and reuses the answer for banners while new launches check again", async () => {
  await using root = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "mod-ledger-"));
  const origin = { title: "Board", sha: patchSha("board") };
  let revoked: string[] = [];
  const fetchList = vi.fn(async () => ({ status: 200, json: { revoked } }));
  const client = createCommunitySafety(root.path, fetchList);
  await client.begin("board", origin);
  await client.keep("board", "saved");
  const show = () => client.revokedInstalls(async () => "saved", "board");
  await Promise.all([show(), show()]);
  await show();
  expect(fetchList).toHaveBeenCalledTimes(1);
  revoked = [origin.sha];
  await expect(client.assertAllowed("board")).rejects.toThrow("A mod was blocked");
  await expect(show()).resolves.toMatchObject([{ latest: true }]);
  expect(fetchList).toHaveBeenCalledTimes(2);
  // A stale row cannot block a reinstalled stock app. Viewing the original temporarily
  // doesn't change the saved version, which must remain protected when selected again.
  await expect(client.revokedInstalls(async () => undefined)).resolves.toEqual([]);
  await expect(show()).resolves.toMatchObject([{ latest: true }]);
  using _later = vi.spyOn(performance, "now").mockReturnValue(performance.now() + 61_000);
  await show();
  expect(fetchList).toHaveBeenCalledTimes(3);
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
