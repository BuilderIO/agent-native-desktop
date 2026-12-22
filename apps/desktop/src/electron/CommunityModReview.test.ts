// oxlint-disable effecttsgo/node-builtin-import -- Receipts live in a disposable profile.
import { defaultRun, type CommandRunner } from "./CommunityApps.ts";
import { publishModRepository } from "./ModRepository.ts";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { expect, it, vi } from "vite-plus/test";
import { createModReview, proposalHash } from "./CommunityModReview.ts";
import { createSourceModStore } from "./SourceModStore.ts";
const github = { repo: "owner/one", revision: "c".repeat(40) };
const proposal = {
  mod: createSourceModStore().list()[0]!,
  listing: {
    title: "Focus",
    summary: "Collapse the sidebar",
    tags: [],
    screenshots: ["data:image/png;base64,AQ==", "data:image/png;base64,Ag=="],
    extras: { icon: "🔍" },
  },
};
it("reviews the exact package and assets and retrieves its decision after restarting", async () => {
  await using dir = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "review-"));
  const transport = vi
    .fn()
    .mockResolvedValueOnce({ status: 200, json: { id: "first", status: "pending" } })
    .mockResolvedValueOnce({
      status: 200,
      json: { id: "first", status: "rejected", reason: "Private data" },
    })
    .mockResolvedValueOnce({
      status: 200,
      json: {
        mods: [
          { ...proposal, id: "hidden" },
          { ...proposal, ...github, revision: "main" },
          { ...proposal, ...github, repo: "malformed/.." },
          { ...proposal, id: "first", ...github },
        ],
      },
    });
  const client = createModReview(dir.path, transport);
  const changed = { ...proposal, listing: { ...proposal.listing, title: "Changed" } };
  await expect(client.submit(changed, proposalHash(proposal))).rejects.toThrow(/changed/);
  expect(transport).not.toHaveBeenCalled();
  expect(await client.submit(proposal, proposalHash(proposal))).toEqual({
    id: "first",
    status: "pending",
  });
  expect(transport).toHaveBeenCalledWith(
    expect.objectContaining({ method: "POST", body: proposal }),
  );
  const next = createModReview(dir.path, transport);
  expect(await next.status(changed)).toBeUndefined();
  expect(await next.status(proposal)).toMatchObject({ status: "rejected", reason: "Private data" });
  expect(await next.list()).toMatchObject([{ listing: proposal.listing, ...github }]);
});

it("invalidates private and public consent after a tile, account or receipt changes", async () => {
  await using dir = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "review-"));
  const transport = vi
    .fn()
    .mockResolvedValue({ status: 200, json: { id: "one", status: "approved" } });
  const client = createModReview(dir.path, transport);
  const push = vi.fn(async () => github);
  const digest = proposalHash(proposal);
  const changed = {
    ...proposal,
    listing: { ...proposal.listing, screenshots: proposal.listing.screenshots.toReversed() },
  };
  const target = { account: "b".repeat(64), receiptId: "one", repo: github.repo };
  await expect(client.submit(changed, digest, target.account)).rejects.toThrow("changed");
  expect(transport).not.toHaveBeenCalled();
  await client.submit(proposal, digest, target.account);
  await client.status(proposal);
  await client.status(proposal);
  expect(transport.mock.calls.map(([request]) => request.method)).toEqual(["POST", "GET", "GET"]);
  await expect(client.publish(changed, digest, push, target)).rejects.toThrow("changed");
  await expect(
    client.publish(proposal, digest, push, { ...target, receiptId: "other" }),
  ).rejects.toThrow("receipt changed");
  expect(push).not.toHaveBeenCalled();
  const run = vi.fn<CommandRunner>(async () => "another-account");
  await expect(publishModRepository(proposal, digest, run, target.repo)).rejects.toThrow(
    "account changed",
  );
  expect(run).toHaveBeenCalledOnce();
});

it("withdraws only the confirmed receipt and retries an interrupted response", async () => {
  await using dir = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "review-"));
  const transport = vi
    .fn()
    .mockResolvedValueOnce({ status: 200, json: { id: "one", status: "pending" } })
    .mockRejectedValueOnce(new Error("Offline"))
    .mockResolvedValueOnce({ status: 200, json: { id: "other", status: "withdrawn" } })
    .mockResolvedValueOnce({ status: 200, json: { id: "one", status: "withdrawn" } });
  const client = createModReview(dir.path, transport);
  const digest = proposalHash(proposal);
  await client.submit(proposal, digest);
  await expect(client.withdraw(digest, "other")).rejects.toThrow(/current submission/);
  expect(transport).toHaveBeenCalledTimes(1);
  await expect(client.withdraw(digest, "one")).rejects.toThrow(/Offline/);
  await expect(client.withdraw(digest, "one")).rejects.toThrow(/confirm withdrawal/);
  await expect(createModReview(dir.path, transport).withdraw(digest, "one")).resolves.toEqual({
    id: "one",
    status: "withdrawn",
  });
  expect(transport).toHaveBeenLastCalledWith({
    method: "DELETE",
    path: "/_agent-native/community-mod-review?id=one",
    headers: { "X-Agent-Native-CSRF": "1" },
  });
});

it("publishes only the reviewed mod, listing and assets at the verified commit", async () => {
  let files: string[] = [];
  let listing = "";
  let patch = "";
  let revision = "";
  let tree = "";
  const run = vi.fn<CommandRunner>(async (file, args, cwd) => {
    if (file === "git") return defaultRun(file, args, cwd);
    if (args.includes("user")) return "owner";
    if (args[0] === "repo") {
      const git = (...command: string[]) => defaultRun("git", command, cwd);
      files = (await git("ls-tree", "--name-only", "HEAD")).trim().split("\n");
      listing = await git("show", "HEAD:listing.json");
      patch = await git("show", "HEAD:change.patch");
      revision = (await git("rev-parse", "HEAD")).trim();
      tree = (await git("rev-parse", "HEAD^{tree}")).trim();
    }
    return revision + "\n" + tree;
  });
  await expect(publishModRepository(proposal, "other", run)).rejects.toThrow(/changed/);
  expect(run).not.toHaveBeenCalled();
  const pushed = await publishModRepository(proposal, proposalHash(proposal), run);
  expect(pushed).toMatchObject({ revision, repo: expect.stringMatching(/^owner\/store-mod-/) });
  expect(files).toEqual([
    "README.md",
    "agent-native.json",
    "change.patch",
    "listing.json",
    "mod.t3mod.json",
    "tile-1.png",
    "tile-2.png",
  ]);
  expect(JSON.parse(listing)).toEqual(proposal.listing);
  expect(patch).toBe(proposal.mod.patch);
  expect(run).toHaveBeenCalledWith(
    "gh",
    ["repo", "create", "github.com/" + pushed.repo, "--public", "--source=.", "--push"],
    expect.any(String),
  );
});

it("requires approval of this digest before pushing and verifies the exact public receipt on retry", async () => {
  await using dir = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "publish-"));
  const pending = { id: "review", status: "pending" };
  const approved = { ...pending, status: "approved" };
  const linked = { ...approved, ...github };
  const transport = vi.fn().mockResolvedValue({ status: 200, json: pending });
  const client = createModReview(dir.path, transport);
  const push = vi.fn(async () => github);
  const hash = proposalHash(proposal);
  await client.submit(proposal, hash);
  await expect(client.publish(proposal, hash, push)).rejects.toThrow(/approved/);
  await expect(client.publish(proposal, "other", push)).rejects.toThrow(/changed/);
  expect(push).not.toHaveBeenCalled();
  transport
    .mockResolvedValueOnce({ status: 200, json: approved })
    .mockResolvedValueOnce({ status: 200, json: { ...linked, revision: "e".repeat(40) } });
  await expect(client.publish(proposal, hash, push)).rejects.toThrow(/Retry/);
  expect(transport).toHaveBeenLastCalledWith(
    expect.objectContaining({ method: "POST", body: { id: approved.id, ...github } }),
  );
  transport.mockResolvedValue({ status: 200, json: linked });
  expect(await createModReview(dir.path, transport).publish(proposal, hash, push)).toEqual(linked);
  expect(push).toHaveBeenCalledTimes(1);
});
it("recovers only an identical GitHub tree after an interrupted publication", async () => {
  const tree = "f".repeat(40);
  let remoteTree = "e".repeat(40);
  const run = vi.fn(async (_file: string, args: readonly string[]) => {
    if (args.includes("user")) return "owner";
    if (args[0] === "repo") throw Error("already exists");
    if (args[0] === "rev-parse") return tree;
    if (args[0] === "api") return github.revision + "\n" + remoteTree;
    return "";
  });
  await expect(publishModRepository(proposal, proposalHash(proposal), run)).rejects.toThrow(
    /verify/,
  );
  remoteTree = tree;
  expect((await publishModRepository(proposal, proposalHash(proposal), run)).revision).toBe(
    github.revision,
  );
  expect(run.mock.calls.some(([, args]) => args[0] === "push" || args.includes("edit"))).toBe(
    false,
  );
});
