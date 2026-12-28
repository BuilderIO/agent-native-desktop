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

it("restores local edits offline without requesting the community list", async () => {
  await using root = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "local-only-"));
  const offline = vi.fn(async () => {
    throw new Error("offline");
  });
  const safety = createCommunitySafety(root.path, offline);
  await safety.checkRestore("t3", "local edits", [], false);
  expect(offline).not.toHaveBeenCalled();
  await expect(safety.checkRestore("t3", "unknown download", [], true)).rejects.toThrow(
    "Could not check",
  );
});

it("allows offline legacy History only on a profile without community mods", async () => {
  await using root = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "legacy-local-"),
  );
  const offline = async () => {
    throw new Error("offline");
  };
  const safety = createCommunitySafety(root.path, offline);
  await safety.checkRestore("t3", "old local edit", undefined, false);
  await expect(safety.checkRestore("t3", "other machine", undefined, true)).rejects.toThrow(
    "Could not check",
  );
  await safety.begin("t3", { sha: patchSha("mod"), title: "Theme" });
  await safety.removed("t3");
  await expect(
    createCommunitySafety(root.path, offline).checkRestore("t3", "old edit", undefined, false),
  ).rejects.toThrow("Could not check");
});

it("keeps offline Undo local for an unrelated app", async () => {
  await using root = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "local-undo-"));
  const offline = async () => {
    throw new Error("offline");
  };
  const safety = createCommunitySafety(root.path, offline);
  await safety.begin("t3", { sha: patchSha("mod"), title: "Theme" });
  await safety.removed("t3");
  const cold = createCommunitySafety(root.path, offline);
  await cold.checkRestore("excalidraw", "local edit", undefined, false);
  const previous = { id: "old", sourceDigest: patchSha("local") };
  const next = { saved: previous };
  await cold.snapshot("excalidraw", { saved: { id: "new", origins: [] }, previous }, next);
  expect(next.saved).toMatchObject({ origins: [] });
});

it("keeps a legacy withdrawal after a crash before the repaired pointer is renamed", async () => {
  await using root = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "repair-crash-"),
  );
  const row = { app: "t3", sha: patchSha("mod"), title: "Theme", edition: "before" };
  await NodeFSP.writeFile(
    NodePath.join(root.path, "community-mods.json"),
    JSON.stringify({
      installed: [row],
      switching: { app: "t3", edition: "same", origins: [] },
      lastRevoked: [row.sha],
    }),
  );
  const open = (committed: boolean) =>
    createCommunitySafety(root.path, undefined, async () => ({
      id: "same",
      ...(committed ? { origins: [] } : {}),
    })).assertAllowed("t3");
  await expect(open(false)).rejects.toThrow("blocked");
  await expect(open(true)).resolves.toBeUndefined();
});

it("selects the protected stack on restart only if the edition pointer switched", async () => {
  await using root = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "switched-"));
  const revision = "b".repeat(40);
  const row = { sha: patchSha("mod"), title: "Board", revision };
  await NodeFSP.writeFile(
    NodePath.join(root.path, "community-mods.json"),
    JSON.stringify({
      switching: { app: "t3", edition: "new", origins: [row] },
      lastRevoked: [revision],
    }),
  );
  const open = (id: string, origins = [row]) =>
    createCommunitySafety(root.path, undefined, async () => ({ id, origins })).assertAllowed("t3");
  await expect(open("new", [])).resolves.toBeUndefined();
  await expect(open("new")).rejects.toThrow("blocked");
  await expect(open("old")).resolves.toBeUndefined();
});

it.each(["two", "later-edit"])(
  "separates the legacy browser MailCraft stack under %s",
  async (tip) => {
    await using root = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "browser-"));
    const revision = "b".repeat(40);
    const safety = createCommunitySafety(root.path, async () => ({
      status: 200,
      json: { revoked: [revision] },
    }));
    for (const edition of [undefined, "one", "two", "mac"]) {
      await safety.begin("mailcraft", {
        sha: patchSha(edition ?? "legacy"),
        title: edition ?? "Legacy",
        ...(!edition || edition === "one" || edition === "two" ? { revision } : {}),
      });
      await safety.keep("mailcraft", edition);
    }
    await safety.separateBrowserMail(tip, "mac", tip === "two" ? "one" : "two");
    await safety.assertAllowed("mailcraft");
    await safety.removed("mailcraft");
    await expect(safety.assertAllowed("mailcraft-browser")).rejects.toThrow("blocked");
    const rows = await safety.revokedInstalls(async () => tip);
    expect(rows.map((row) => row.title)).toEqual(["Legacy", "one", "two"]);
    expect(rows.at(-1)?.latest).toBe(tip === "two");
  },
);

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

it("shares one short deadline for a stalled list and keeps known withdrawals blocked", async () => {
  await using root = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "slow-list-"));
  const sha = patchSha("withdrawn");
  await NodeFSP.writeFile(
    NodePath.join(root.path, "community-mods.json"),
    JSON.stringify({
      installed: [
        { app: "blocked", sha, title: "Bad" },
        { app: "clean", sha: patchSha("good"), title: "Good" },
      ],
      lastRevoked: [sha],
    }),
  );
  const started = Promise.withResolvers<void>();
  const response = Promise.withResolvers<{ status: number; json: { revoked: string[] } }>();
  const request = vi.fn(() => {
    started.resolve();
    return response.promise;
  });
  const client = createCommunitySafety(root.path, request);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const open = client.assertAllowed("clean");
    await started.promise;
    await vi.advanceTimersByTimeAsync(3100);
    await open;
    await expect(client.assertAllowed("blocked")).rejects.toThrow("blocked");
    await client.assertAllowed("clean");
    expect(request).toHaveBeenCalledOnce();
  } finally {
    vi.useRealTimers();
    const updated = client.checkRevoked("good", { sha: patchSha("good"), title: "Good" });
    response.resolve({ status: 200, json: { revoked: [sha] } });
    await updated;
  }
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
