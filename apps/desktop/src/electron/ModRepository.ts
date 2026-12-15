// @effect-diagnostics nodeBuiltinImport:off -- Export the confirmed package in a disposable repository, separate from the source workspace.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { proposalHash } from "./CommunityModReview.ts";
import { defaultRun, type CommandRunner } from "./CommunityApps.ts";

export async function saveModRepository(
  proposal: Parameters<typeof proposalHash>[0],
  digest: string,
  run: CommandRunner = defaultRun,
) {
  if (proposalHash(proposal) !== digest)
    throw new Error("The mod changed. Review it again before saving to GitHub.");
  await using tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "store-mod-"));
  const { listing, mod } = proposal;
  const slug = "mod-" + mod.app + "-" + digest.slice(0, 12);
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
    write("agent-native.json", JSON.stringify(manifest, null, 2)),
    write("mod.t3mod.json", JSON.stringify(mod, null, 2)),
    write("README.md", ["# " + listing.title, listing.summary, mod.instructions].join("\n\n")),
    write("change.patch", mod.patch),
    ...tiles.map((name, i) =>
      write(name, Buffer.from(listing.screenshots[i]?.split(",")[1] ?? "", "base64")),
    ),
  ]);
  await run("gh", ["auth", "status", "--hostname", "github.com"], tmp.path).catch(() => {
    throw new Error("Sign in to GitHub CLI to save a private copy.");
  });
  await run("git", ["init", "-q", "-b", "main"], tmp.path);
  await run(
    "git",
    [
      "add",
      "-f",
      "--",
      ...tiles,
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
  await run("gh", ["repo", "create", slug, "--private", "--source=.", "--push"], tmp.path).catch(
    () => {
      throw new Error("Check GitHub access and whether the private repository already exists.");
    },
  );
  return slug;
}
