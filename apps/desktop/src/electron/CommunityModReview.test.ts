// oxlint-disable effecttsgo/node-builtin-import -- Receipts and ZIP archives live in a disposable profile.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { expect, it, vi } from "vite-plus/test";
import { unzip } from "../../../../agent-native/upstream/packages/mods/src/modArchive.ts";
import { defaultRun, type CommandRunner } from "./CommunityApps.ts";
import { createModReview, proposalHash } from "./CommunityModReview.ts";
import {
  PERSONAL_MODS_REPO,
  buildModZip,
  canonicalModBundle,
  exportModZip,
  publishModRepository,
} from "./ModRepository.ts";
import { createSourceModStore } from "./SourceModStore.ts";

const github = {
  repo: `owner/${PERSONAL_MODS_REPO}`,
  revision: "c".repeat(40),
  path: "mods/focus",
};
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

it("exports a deterministic canonical ZIP via shared modArchive whose intent, patch, title and author match preview and published bytes", async () => {
  await using dir = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "mod-zip-"));
  const digest = proposalHash(proposal);
  await expect(exportModZip(proposal, "wrong", async () => undefined)).rejects.toThrow(/changed/);
  const zipPath = NodePath.join(dir.path, "focus.zip");
  const exported = await exportModZip(
    proposal,
    digest,
    async (defaultName) => {
      expect(defaultName).toBe("focus.zip");
      return zipPath;
    },
    { author: "owner" },
  );
  expect(exported).toEqual({ exported: true, file: zipPath, id: "focus" });

  const bytes = await NodeFSP.readFile(zipPath);
  const preview = canonicalModBundle(proposal, digest, { author: "owner" });
  expect(bytes.equals(buildModZip(preview.files))).toBe(true);
  const unpacked = unzip(bytes);
  expect(Object.keys(unpacked)).toEqual(["mod.json", "README.md", "changes.patch"]);
  expect(unpacked["mod.json"].toString("utf8")).toBe(preview.files["mod.json"]);
  expect(unpacked["changes.patch"].toString("utf8")).toBe(preview.files["changes.patch"]);
  expect(unpacked["README.md"].toString("utf8")).toBe(preview.files["README.md"]);
  const manifest = JSON.parse(unpacked["mod.json"].toString("utf8")) as Record<string, unknown>;
  expect(manifest).toMatchObject({
    schemaVersion: 2,
    kind: "source",
    defaultOn: false,
    app: "t3",
    id: "focus",
    version: 1,
    title: "Focus",
    author: "owner",
    summary: "Collapse the sidebar",
    description: "Collapse the sidebar",
    base: proposal.mod.base,
    target: { repo: "pingdotgg/t3code", subdir: "." },
    metadata: { intent: proposal.mod.intent ?? proposal.mod.instructions, checks: [] },
  });
  expect(unpacked["changes.patch"].toString("utf8")).toBe(proposal.mod.patch);
  expect(unpacked["README.md"].toString("utf8")).toContain("# Focus");
  expect(unpacked["README.md"].toString("utf8")).toContain("Collapse the sidebar");
});

it("reviews the exact package and assets and retrieves its decision after restarting", async () => {
  await using dir = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "review-"));
  const transport = vi
    .fn()
    .mockResolvedValueOnce({ status: 200, json: { id: "first", status: "approved" } })
    .mockResolvedValueOnce({
      status: 200,
      json: { id: "first", status: "blocked", reason: "Private data" },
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
    status: "approved",
  });
  expect(transport).toHaveBeenCalledWith(
    expect.objectContaining({ method: "POST", body: proposal }),
  );
  const next = createModReview(dir.path, transport);
  expect(await next.status(changed)).toBeUndefined();
  expect(await next.status(proposal)).toMatchObject({ status: "blocked", reason: "Private data" });
  expect(await next.list()).toMatchObject([{ listing: proposal.listing, ...github }]);
});

it("invalidates consent after a tile, account or receipt changes", async () => {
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
  const target = {
    account: "b".repeat(64),
    receiptId: "one",
    repo: github.repo,
    path: github.path,
  };
  await expect(client.submit(changed, digest, target.account)).rejects.toThrow("changed");
  expect(transport).not.toHaveBeenCalled();
  await client.submit(proposal, digest, target.account);
  await expect(client.publish(changed, digest, push, target)).rejects.toThrow("changed");
  await expect(
    client.publish(proposal, digest, push, { ...target, receiptId: "other" }),
  ).rejects.toThrow("receipt changed");
  expect(push).not.toHaveBeenCalled();
  const run = vi.fn<CommandRunner>(async () => "another-account");
  await expect(
    publishModRepository(proposal, digest, run, { repo: target.repo, path: target.path }),
  ).rejects.toThrow("account changed");
  expect(run).toHaveBeenCalledOnce();
});

it("withdraws only the confirmed receipt and retries an interrupted response", async () => {
  await using dir = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "review-"));
  const transport = vi
    .fn()
    .mockResolvedValueOnce({ status: 200, json: { id: "one", status: "approved" } })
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

it("publishes the canonical bundle into the author's personal agent-native-mods repo under mods/<id>", async () => {
  let files: string[] = [];
  let manifestText = "";
  let patch = "";
  let readme = "";
  let revision = "";
  let tree = "";
  const run = vi.fn<CommandRunner>(async (file, args, cwd) => {
    if (file === "git") return defaultRun(file, args, cwd);
    if (args.includes("user")) return "owner";
    if (args[0] === "api" && args.includes(`repos/owner/${PERSONAL_MODS_REPO}`)) {
      throw new Error("HTTP 404: Not Found");
    }
    if (args[0] === "repo") {
      const git = (...command: string[]) => defaultRun("git", command, cwd);
      files = (await git("ls-tree", "-r", "--name-only", "HEAD")).trim().split("\n");
      manifestText = await git("show", "HEAD:mods/focus/mod.json");
      patch = await git("show", "HEAD:mods/focus/changes.patch");
      readme = await git("show", "HEAD:mods/focus/README.md");
      revision = (await git("rev-parse", "HEAD")).trim();
      tree = (await git("rev-parse", "HEAD^{tree}")).trim();
    }
    return revision + "\n" + tree;
  });
  await expect(publishModRepository(proposal, "other", run)).rejects.toThrow(/changed/);
  expect(run).not.toHaveBeenCalled();
  const digest = proposalHash(proposal);
  const preview = canonicalModBundle(proposal, digest, { author: "owner" });
  const pushed = await publishModRepository(proposal, digest, run);
  expect(pushed).toEqual({
    repo: `owner/${PERSONAL_MODS_REPO}`,
    revision,
    path: "mods/focus",
  });
  expect(files).toEqual([
    "mods/focus/README.md",
    "mods/focus/changes.patch",
    "mods/focus/mod.json",
  ]);
  expect(manifestText).toBe(preview.files["mod.json"]);
  expect(patch).toBe(preview.files["changes.patch"]);
  expect(readme).toBe(preview.files["README.md"]);
  expect(JSON.parse(manifestText)).toMatchObject({
    schemaVersion: 2,
    kind: "source",
    defaultOn: false,
    id: "focus",
    app: "t3",
    author: "owner",
    version: 1,
    title: "Focus",
    summary: "Collapse the sidebar",
    metadata: { intent: proposal.mod.intent ?? proposal.mod.instructions, checks: [] },
  });
  expect(run).toHaveBeenCalledWith(
    "gh",
    [
      "repo",
      "create",
      `github.com/owner/${PERSONAL_MODS_REPO}`,
      "--public",
      "--source=.",
      "--push",
    ],
    expect.any(String),
  );
});

it("reuses an existing public agent-native-mods repo, preserves sibling mods, and refuses private repos", async () => {
  await using remoteDir = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "mods-remote-"),
  );
  const remotePath = NodePath.join(remoteDir.path, "origin.git");
  const seedPath = NodePath.join(remoteDir.path, "seed");
  await NodeFSP.mkdir(seedPath, { recursive: true });
  await defaultRun("git", ["init", "--bare", "-q", "-b", "main", remotePath], remoteDir.path);
  await defaultRun("git", ["init", "-q", "-b", "main"], seedPath);
  await NodeFSP.mkdir(NodePath.join(seedPath, "mods/other-mod"), { recursive: true });
  await NodeFSP.writeFile(
    NodePath.join(seedPath, "mods/other-mod/mod.json"),
    JSON.stringify({ schemaVersion: 2, id: "other-mod", app: "t3", version: 1 }),
  );
  await defaultRun("git", ["add", "."], seedPath);
  await defaultRun(
    "git",
    [
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@localhost",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "-qm",
      "Initial sibling mod",
    ],
    seedPath,
  );
  await defaultRun("git", ["remote", "add", "origin", remotePath], seedPath);
  await defaultRun("git", ["push", "-q", "origin", "main"], seedPath);

  const privateRun = vi.fn<CommandRunner>(async (_file, args) => {
    if (args.includes("user")) return "owner";
    return `owner/${PERSONAL_MODS_REPO}\nprivate\nmain`;
  });
  await expect(publishModRepository(proposal, proposalHash(proposal), privateRun)).rejects.toThrow(
    /private/i,
  );

  const publicRun = vi.fn<CommandRunner>(async (file, args, cwd) => {
    if (file === "git") {
      const translated = args.map((arg) =>
        arg === `https://github.com/owner/${PERSONAL_MODS_REPO}.git` ? remotePath : arg,
      );
      const clean = translated.filter(
        (arg, index, list) =>
          !(arg === "-c" && list[index + 1]?.startsWith("credential.helper=")) &&
          !(list[index - 1] === "-c" && arg.startsWith("credential.helper=")),
      );
      return defaultRun(file, clean, cwd);
    }
    if (args.includes("user")) return "owner";
    if (args.includes(`repos/owner/${PERSONAL_MODS_REPO}`)) {
      return `owner/${PERSONAL_MODS_REPO}\npublic\nmain`;
    }
    const sha = (await defaultRun("git", ["rev-parse", "main"], remotePath)).trim();
    const tree = (await defaultRun("git", ["rev-parse", "main^{tree}"], remotePath)).trim();
    return `${sha}\n${tree}`;
  });

  const first = await publishModRepository(proposal, proposalHash(proposal), publicRun);
  expect(first.repo).toBe(`owner/${PERSONAL_MODS_REPO}`);
  expect(first.path).toBe("mods/focus");
  const allFiles = (await defaultRun("git", ["ls-tree", "-r", "--name-only", "main"], remotePath))
    .trim()
    .split("\n");
  expect(allFiles).toEqual([
    "mods/focus/README.md",
    "mods/focus/changes.patch",
    "mods/focus/mod.json",
    "mods/other-mod/mod.json",
  ]);

  // Repeating identical content is idempotent and does not push a duplicate commit.
  const commitsBefore = (
    await defaultRun("git", ["rev-list", "--count", "main"], remotePath)
  ).trim();
  const repeated = await publishModRepository(proposal, proposalHash(proposal), publicRun);
  expect(repeated).toEqual(first);
  const commitsAfter = (
    await defaultRun("git", ["rev-list", "--count", "main"], remotePath)
  ).trim();
  expect(commitsAfter).toBe(commitsBefore);
});

it("runs server checks directly without a human gate, blocks failed checks before pushing, and verifies the pinned receipt", async () => {
  await using dir = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "publish-"));
  const hash = proposalHash(proposal);
  const push = vi.fn(async () => github);

  // Blocked by server basic checks -> never pushes to GitHub.
  const blockedTransport = vi.fn().mockResolvedValueOnce({
    status: 200,
    json: { id: "blk", status: "blocked", reason: "Secret" },
  });
  const blockedClient = createModReview(dir.path, blockedTransport);
  expect(await blockedClient.publish(proposal, hash, push)).toEqual({
    id: "blk",
    status: "blocked",
    reason: "Secret",
  });
  expect(push).not.toHaveBeenCalled();

  // Approved by basic checks -> pushes once, binds pinned repo+revision+path, rejects mismatched path, retries verify cleanly.
  await using dir2 = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "publish2-"));
  const approved = { id: "review", status: "approved" };
  const linked = { ...approved, ...github };
  const transport = vi
    .fn()
    .mockResolvedValueOnce({ status: 200, json: approved })
    .mockResolvedValueOnce({ status: 200, json: { ...linked, revision: "e".repeat(40) } })
    .mockResolvedValueOnce({ status: 200, json: approved })
    .mockResolvedValueOnce({ status: 200, json: { ...linked, path: "mods/other" } });
  const client = createModReview(dir2.path, transport);
  await expect(client.publish(proposal, "other", push)).rejects.toThrow(/changed/);
  expect(push).not.toHaveBeenCalled();

  await expect(client.publish(proposal, hash, push)).rejects.toThrow(/Retry/);
  expect(transport).toHaveBeenLastCalledWith(
    expect.objectContaining({ method: "POST", body: { id: approved.id, ...github } }),
  );
  await expect(client.publish(proposal, hash, push)).rejects.toThrow(/Retry/);
  transport.mockResolvedValue({ status: 200, json: linked });
  expect(await createModReview(dir2.path, transport).publish(proposal, hash, push)).toEqual(linked);
  expect(push).toHaveBeenCalledTimes(2);
});

it("recovers only an identical GitHub tree after an interrupted initial repo creation", async () => {
  const tree = "f".repeat(40);
  let remoteTree = "e".repeat(40);
  const run = vi.fn(async (_file: string, args: readonly string[]) => {
    if (args.includes("user")) return "owner";
    if (args[0] === "api" && args.includes(`repos/owner/${PERSONAL_MODS_REPO}`)) throw Error("404");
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

it("keeps GitHub targets out of the editor installer and lists only checked, pinned links", async () => {
  const linked = {
    ...proposal,
    ...github,
    id: "linked",
    checks: { basic: "passed", aiScan: "not_run" },
    mod: { ...proposal.mod, app: "t3", target: { repo: "example/editor", subdir: "." } },
  };
  const client = createModReview("unused", async () => ({
    status: 200,
    json: {
      mods: [
        ...["pending", "withdrawn", "blocked", "rejected"].map((status) => ({ ...linked, status })),
        { ...linked, withdrawn: true },
        { ...linked, checks: { basic: "passed", aiScan: "pending" } },
        { ...linked, id: "x".repeat(129) },
        ...["", "x".repeat(121), "a\u202eb", "a\nb"].map((title) => ({
          ...linked,
          listing: { ...linked.listing, title },
        })),
        { ...linked, listing: { ...linked.listing, summary: "x".repeat(601) } },
        {
          ...linked,
          listing: { ...linked.listing, screenshots: Array(3).fill("data:image/png;base64,AQ==") },
        },
        {
          ...linked,
          listing: {
            ...linked.listing,
            screenshots: ["data:image/png;base64," + "A".repeat(750000)],
          },
        },
        ...["foo-/repo", "a--b/repo", "owner/repo.GIT", "owner/a..b"].map((repo) => ({
          ...linked,
          repo,
        })),
        { ...linked, revoked: true },
        { ...linked, blocked: true },
        { ...linked, checks: { basic: "failed" } },
        { ...linked, checks: { basic: "passed", aiScan: "failed" } },
        { ...linked, revision: "main" },
        { ...linked, path: "mods/../unsafe" },
        { ...linked, mod: { ...linked.mod, target: { repo: "example/editor", subdir: "lib" } } },
        { ...linked, mod: { ...linked.mod, target: { repo: "../bad", subdir: "." } } },
        { ...linked, status: "approved" },
        { ...linked, id: "duplicate" },
      ],
    },
  }));
  const result = await client.directory();
  expect(result.linkedMods).toHaveLength(1);
  expect(result.linkedMods[0]).toMatchObject({
    id: "linked",
    ...github,
    mod: { app: "example/editor" },
    listing: { title: "Focus" },
  });
  expect(result.linkedMods[0]?.mod).not.toHaveProperty("patch");
  expect(await client.list()).toEqual([]);
});

it("keeps the first valid mod per pinned folder, even beside malformed entries", async () => {
  const entry = { ...proposal, ...github, id: "focus" };
  const linked = {
    ...entry,
    id: "linked",
    checks: { basic: "passed" },
    mod: { ...entry.mod, target: { repo: "owner/app", subdir: "." } },
  };
  const client = createModReview("unused", async () => ({
    status: 200,
    json: {
      mods: [
        { ...entry, id: "broken", listing: { ...entry.listing, extras: { icon: 123 } } },
        { ...entry, id: "bad\u202e" },
        { ...entry, id: "x".repeat(101) },
        ...["../other", null, "", 123].map((path) => ({ ...entry, id: "bad-path", path })),
        entry,
        { ...entry, id: "duplicate", repo: github.repo.toUpperCase() },
        linked,
        { ...linked, path: "mods/linked" },
        { ...entry, id: "same-as-link", path: "mods/linked" },
        { ...entry, id: "older", revision: "d".repeat(40) },
        { ...entry, id: "x".repeat(100), path: undefined },
      ],
    },
  }));
  const { managed, linkedMods } = await client.directory();
  expect(managed.map((row) => row.id)).toEqual(["focus", "older", "x".repeat(100)]);
  expect(linkedMods.map((row) => row.path)).toEqual(["mods/linked"]);
});
