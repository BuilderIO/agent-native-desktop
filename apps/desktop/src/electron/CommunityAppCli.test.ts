// oxlint-disable effecttsgo/node-builtin-import -- Verifies pinned CLI app handoff in disposable folders without invoking network or npm.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { expect, it, vi } from "vite-plus/test";
import { communityAppTrustNote, createCommunityAppCli } from "./CommunityAppCli.ts";

const sha = "a".repeat(40);

it("hands a pinned repo to an-mod app owner/repo@<sha> --dir <parent> --yes --json after trust confirmation", async () => {
  await using dir = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "community-cli-"),
  );
  const home = await NodeFSP.realpath(dir.path);
  const parent = NodePath.join(home, "Agent Native Source");
  const appDir = NodePath.join(parent, "acme-studio");
  const checkRevoked = vi.fn(async () => {});
  const exec = vi.fn(async (_file: string, _args: readonly string[]) => {
    await NodeFSP.mkdir(appDir, { recursive: true });
    return { stdout: JSON.stringify({ state: "started", source: appDir, root: appDir }) };
  });
  const cli = createCommunityAppCli({ checkRevoked, exec, home, tmp: home });
  const seen: unknown[] = [];

  const result = await cli.install("https://github.com/acme/studio.git", {
    revision: sha,
    name: "Studio",
    confirm: async (target) => {
      seen.push(target);
      return true;
    },
  });

  expect(result).toEqual({ outcome: "opened", folder: appDir, revision: sha });
  expect(seen).toEqual([
    {
      repo: "acme/studio",
      owner: "acme",
      name: "Studio",
      revision: sha,
      trustNote:
        "Only install if you trust @acme. This code hasn’t been independently reviewed. Community code can change any part of the app. It could read your files, run commands or send data over the internet.",
    },
  ]);
  expect(communityAppTrustNote("acme")).toBe(
    "Only install if you trust @acme. This code hasn’t been independently reviewed. Community code can change any part of the app. It could read your files, run commands or send data over the internet.",
  );
  expect(checkRevoked).toHaveBeenCalledTimes(2);
  expect(exec).toHaveBeenCalledWith(
    "npx",
    ["--yes", "an-mod@latest", "app", `acme/studio@${sha}`, "--dir", parent, "--yes", "--json"],
    expect.objectContaining({ cwd: expect.any(String) }),
  );
});

it("resolves HEAD to a verified 40-char pin and aborts revoked installs before confirmation", async () => {
  await using dir = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "community-cli-revoked-"),
  );
  const confirm = vi.fn(async () => true);
  const exec = vi.fn();
  const fetcher = vi.fn(async () => ({
    ok: true,
    status: 200,
    text: async () => `${sha}\n`,
  }));
  const checkRevoked = vi.fn(async (rev: string) => {
    if (rev === sha) throw new Error("This app revision was blocked and can’t be installed.");
  });
  const cli = createCommunityAppCli({
    checkRevoked,
    exec,
    fetcher,
    home: dir.path,
    tmp: dir.path,
  });

  await expect(cli.install("acme/studio", { confirm })).rejects.toThrow("blocked");
  expect(fetcher).toHaveBeenCalledWith(
    "https://api.github.com/repos/acme/studio/commits/HEAD",
    expect.objectContaining({ redirect: "error" }),
  );
  expect(confirm).not.toHaveBeenCalled();
  expect(exec).not.toHaveBeenCalled();
});

it("returns cancelled without spawning CLI when confirmation is declined, and constrains reported folders", async () => {
  await using dir = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "community-cli-cancel-"),
  );
  const home = await NodeFSP.realpath(dir.path);
  const parent = NodePath.join(home, "Agent Native Source");
  const exec = vi.fn(async () => ({
    stdout: JSON.stringify({ state: "source_ready", source: "/etc/passwd" }),
  }));
  const cli = createCommunityAppCli({
    checkRevoked: async () => {},
    exec,
    home,
    tmp: home,
  });

  expect(await cli.install("acme/studio", { revision: sha, confirm: async () => false })).toEqual({
    outcome: "cancelled",
    revision: sha,
  });
  expect(exec).not.toHaveBeenCalled();

  expect(await cli.install("acme/studio", { revision: sha, confirm: async () => true })).toEqual({
    outcome: "source",
    folder: parent,
    revision: sha,
  });
});
