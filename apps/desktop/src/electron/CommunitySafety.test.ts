// oxlint-disable effecttsgo/node-builtin-import -- Exercise the desktop ledger in a disposable profile.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { expect, it } from "vite-plus/test";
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
