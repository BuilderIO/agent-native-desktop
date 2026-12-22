// oxlint-disable effecttsgo/node-builtin-import -- Export the confirmed package in a disposable repository, separate from the source workspace.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { githubDestination } from "./StorePublication.ts";
import { proposalHash } from "./CommunityModReview.ts";
import { defaultRun, type CommandRunner } from "./CommunityApps.ts";

export const modSlug = (app: string, digest: string) =>
  "store-mod-" + app + "-" + digest.slice(0, 12);
export async function publishModRepository(
  proposal: Parameters<typeof proposalHash>[0],
  digest: string,
  run: CommandRunner = defaultRun,
  destination?: string,
) {
  if (proposalHash(proposal) !== digest)
    throw new Error("The mod changed. Review it again before saving to GitHub.");
  await using tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "store-mod-"));
  const { listing, mod } = proposal;
  const slug = modSlug(mod.app, digest);
  const tiles = ["tile-1.png", "tile-2.png"];
  const manifest = {
    version: 1,
    app: mod.app,
    base: mod.base,
    appVersion: mod.appVersion,
    name: listing.title,
    description: listing.summary,
    icon: listing.extras.icon,
    tiles,
    readme: "README.md",
    patch: "change.patch",
    package: "mod.t3mod.json",
  };
  const write = (name: string, data: string | Buffer) =>
    NodeFSP.writeFile(NodePath.join(tmp.path, name), data, { flag: "wx" });
  await Promise.all([
    write("listing.json", JSON.stringify(listing, null, 2)),
    write("agent-native.json", JSON.stringify(manifest, null, 2)),
    write("mod.t3mod.json", JSON.stringify(mod, null, 2)),
    write("README.md", ["# " + listing.title, listing.summary, mod.instructions].join("\n\n")),
    write("change.patch", mod.patch),
    ...tiles.map((name, i) =>
      write(name, Buffer.from(listing.screenshots[i]?.split(",")[1] ?? "", "base64")),
    ),
  ]);
  const repo = await githubDestination(slug, tmp.path, run);
  if (destination && repo !== destination)
    throw new Error("The GitHub account changed. Review the listing again.");
  await run("git", ["init", "-q", "-b", "main"], tmp.path);
  await run(
    "git",
    [
      "add",
      "-f",
      "--",
      ...tiles,
      "listing.json",
      "agent-native.json",
      "mod.t3mod.json",
      "README.md",
      "change.patch",
    ],
    tmp.path,
  );
  await run(
    "git",
    [
      "-c",
      "user.name=Agent Native",
      "-c",
      "user.email=noreply@users.noreply.github.com",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "-qm",
      "Save reviewed mod",
    ],
    tmp.path,
  );
  // A previous attempt may have pushed successfully before the Store was reachable.
  // Only create new repos. Never change visibility or push to an existing repo.
  const tree = (await run("git", ["rev-parse", "HEAD^{tree}"], tmp.path)).trim();
  await run(
    "gh",
    ["repo", "create", "github.com/" + repo, "--public", "--source=.", "--push"],
    tmp.path,
  ).catch(() => undefined);
  const remote = (
    await run(
      "gh",
      [
        "api",
        "--hostname",
        "github.com",
        "repos/" + repo + "/commits/HEAD",
        "--jq",
        ".sha, .commit.tree.sha",
      ],
      tmp.path,
    ).catch(() => "")
  ).trim();
  const [revision, remoteTree] = remote.split(/\s+/);
  if (!revision || !/^[a-f0-9]{40}$/.test(revision) || !tree || remoteTree !== tree)
    throw new Error("Could not verify the public GitHub upload. Check GitHub access and retry.");
  return { repo, revision };
}
