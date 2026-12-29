// oxlint-disable effecttsgo/node-builtin-import -- Verifies pinned CLI app handoff and process-group abort cleanup in disposable folders without invoking network or npm.
import * as NodeNet from "node:net";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { expect, it, vi } from "vite-plus/test";
import {
  AN_MOD_CLI_PACKAGE,
  cliError,
  execCliProcess,
  communityAppTrustNote,
  createCommunityAppCli,
} from "./CommunityAppCli.ts";
import type { GitHubFetcher } from "./GitHubProvenance.ts";

const sha = "a".repeat(40);
const forkSha = "f".repeat(40);

function ancestryFetcher(approvedSha = sha): GitHubFetcher {
  return vi.fn<GitHubFetcher>(async (url) => {
    if (url === `https://api.github.com/repos/acme/studio/compare/HEAD...${approvedSha}?per_page=1`)
      return {
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({
            status: "identical",
            ahead_by: 0,
            behind_by: 0,
            merge_base_commit: { sha: approvedSha },
          }),
      };
    return { ok: false, status: 404, text: async () => "" };
  });
}

it("verifies default-branch ancestry and hands a pinned repo to an-mod@^0.2.7 after trust confirmation", async () => {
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
  const fetcher = ancestryFetcher(sha);
  const cli = createCommunityAppCli({ checkRevoked, exec, fetcher, home, tmp: home });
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
  expect(fetcher).toHaveBeenCalledWith(
    `https://api.github.com/repos/acme/studio/compare/HEAD...${sha}?per_page=1`,
    expect.objectContaining({ redirect: "manual" }),
  );
  expect(exec).toHaveBeenCalledWith(
    "npx",
    ["--yes", AN_MOD_CLI_PACKAGE, "app", `acme/studio@${sha}`, "--dir", parent, "--yes", "--json"],
    expect.objectContaining({ cwd: expect.any(String), signal: expect.any(AbortSignal) }),
  );
});

it("refuses a fork commit SHA that is not on the repository's public default branch", async () => {
  await using dir = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "community-cli-fork-"),
  );
  const confirm = vi.fn(async () => true);
  const exec = vi.fn();
  const fetcher: GitHubFetcher = async () => ({
    ok: true,
    status: 200,
    text: async () =>
      JSON.stringify({
        status: "diverged",
        ahead_by: 1,
        behind_by: 0,
        merge_base_commit: { sha },
      }),
  });
  const cli = createCommunityAppCli({
    checkRevoked: async () => {},
    exec,
    fetcher,
    home: dir.path,
    tmp: dir.path,
  });

  await expect(cli.install("acme/studio", { revision: forkSha, confirm })).rejects.toThrow(
    "not on the public default branch",
  );
  expect(confirm).not.toHaveBeenCalled();
  expect(exec).not.toHaveBeenCalled();
});

it("resolves HEAD to a verified 40-char pin and aborts revoked installs before confirmation", async () => {
  await using dir = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "community-cli-revoked-"),
  );
  const confirm = vi.fn(async () => true);
  const exec = vi.fn();
  const fetcher = vi.fn<GitHubFetcher>(async () => ({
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
    expect.objectContaining({ redirect: "manual" }),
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
    fetcher: ancestryFetcher(sha),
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

it.each(["cancel", "quit"])("stops the npx process group on %s", async (action) => {
  await using dir = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "community-cli-abort-"),
  );
  const home = await NodeFSP.realpath(dir.path);
  const bin = NodePath.join(home, "bin");
  await using server = NodeNet.createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("Expected a test port");
  const connected = new Promise<NodeNet.Socket>((resolve) => server.once("connection", resolve));
  await NodeFSP.mkdir(bin);
  await NodeFSP.writeFile(
    NodePath.join(bin, "npx"),
    `#!/bin/sh\n(trap '' TERM; exec /usr/bin/nc -d 127.0.0.1 ${addr.port}) &\nwait "$!"\n`,
    { mode: 0o755 },
  );
  const controller = new AbortController();
  const cli = createCommunityAppCli({
    checkRevoked: async () => {},
    env: (h) => ({ HOME: h, PATH: `${bin}:/usr/bin:/bin`, GIT_TERMINAL_PROMPT: "0" }),
    fetcher: ancestryFetcher(sha),
    home,
    tmp: home,
  });

  const running = cli.install("acme/studio", {
    revision: sha,
    confirm: async () => true,
    signal: controller.signal,
  });

  // The child holds a connection independently of its launcher. Closing only
  // the launcher would leave this connection open after cancellation.
  const socket = await connected;
  const closed = new Promise<void>((resolve) => socket.once("close", () => resolve()));
  if (action === "quit") cli.dispose();
  else controller.abort();
  await expect(running).resolves.toEqual({ outcome: "cancelled", revision: sha });
  await closed;
});

it("explains an unavailable installer without exposing npm diagnostics", async () => {
  const result = execCliProcess(
    process.execPath,
    [
      "-e",
      'console.error("npm error code ETARGET\\nnpm error notarget No matching version found for an-mod@^0.2.7. Private details"); process.exitCode = 1;',
    ],
    { cwd: NodeOS.tmpdir(), env: {}, timeout: 5000, maxBuffer: 1024 },
  );
  await expect(result.catch(cliError)).resolves.toBe(
    "This install needs an-mod 0.2.7 or a compatible update. That version is unavailable from npm. Try again later.",
  );
});
