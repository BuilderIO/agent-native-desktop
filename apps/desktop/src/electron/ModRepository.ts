// oxlint-disable effecttsgo/node-builtin-import -- Export the confirmed canonical package as a ZIP or in the author's personal agent-native-mods repository, separate from the source workspace.
import { editorSourceById } from "@agent-native/shell/editorSources";
import { t3Guest } from "@agent-native/shell/t3Guest";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import {
  limits,
  maxZip,
  names,
  zip,
} from "../../../../agent-native/upstream/packages/mods/src/modArchive.ts";
import { defaultRun, type CommandRunner } from "./CommunityApps.ts";
import { proposalHash } from "./CommunityModReview.ts";
import { directory } from "./ModDirectory.ts";
import { githubDestination } from "./StorePublication.ts";

type Proposal = Parameters<typeof proposalHash>[0];

export const PERSONAL_MODS_REPO = "agent-native-mods";

const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const SAFE_BRANCH = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,127}$/;

export interface CanonicalModManifest {
  readonly schemaVersion: 2;
  readonly kind: "source";
  readonly defaultOn: false;
  readonly app: string;
  readonly id: string;
  readonly version: number;
  readonly title: string;
  readonly summary: string;
  readonly description: string;
  readonly author: string;
  readonly base: string;
  readonly target: { readonly repo: string; readonly subdir: "." };
  readonly metadata: {
    readonly intent: string;
    readonly networkHosts?: readonly string[];
    readonly checks: readonly { readonly file: string; readonly includes: string }[];
  };
}

export interface CanonicalModFiles {
  readonly "mod.json": string;
  readonly "README.md": string;
  readonly "changes.patch": string;
}

export interface CanonicalModBundle {
  readonly id: string;
  readonly path: string;
  readonly manifest: CanonicalModManifest;
  readonly files: CanonicalModFiles;
}

export function modFolderSlug(proposal: Proposal, digest: string): string {
  const explicit = proposal.mod.id?.trim().toLowerCase();
  if (explicit && explicit.length <= 62 && SLUG_PATTERN.test(explicit)) return explicit;
  const fromTitle = proposal.listing.title
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 62);
  if (fromTitle && SLUG_PATTERN.test(fromTitle)) return fromTitle;
  return `mod-${digest.slice(0, 12)}`;
}

export function modFolderPath(proposal: Proposal, digest: string): string {
  return `mods/${modFolderSlug(proposal, digest)}`;
}

function githubRepoFromSource(source: string | undefined, app: string): string {
  const match =
    source &&
    /^(?:https:\/\/github\.com\/|git@github\.com:)([A-Za-z0-9._-]+\/[A-Za-z0-9._-]+?)(?:\.git)?\/?$/i.exec(
      source,
    );
  return match?.[1] ?? `local/${app}`;
}

export function targetRepoForApp(app: string): string {
  if (app === "t3") return githubRepoFromSource(t3Guest.source, "t3");
  return githubRepoFromSource(editorSourceById(app)?.source, app);
}

function sanitizeAuthor(candidate: string | undefined): string {
  const value = candidate?.trim();
  if (!value || value.length > 80 || value.includes("@") || /[\p{Cc}\uFFFD]/u.test(value)) {
    return "Community author";
  }
  return value;
}

export function declaredModHosts(mod: Proposal["mod"]): string[] {
  return (mod.compatibility?.capabilities ?? []).flatMap((capability) => {
    const host = capability.replace(/^network:/, "");
    return /^[a-z0-9.-]{1,253}(?::[0-9]{1,5})?$/i.test(host) ? [host.toLowerCase()] : [];
  });
}

export function canonicalModBundle(
  proposal: Proposal,
  digest: string,
  options?: { readonly author?: string; readonly version?: number },
): CanonicalModBundle {
  const id = modFolderSlug(proposal, digest);
  const title = proposal.listing.title.trim();
  const summary = proposal.listing.summary.trim();
  const instructions = proposal.mod.instructions.trim();
  const intent = proposal.mod.intent?.trim() || instructions || summary;
  const author = sanitizeAuthor(options?.author ?? proposal.mod.author);
  const version =
    typeof options?.version === "number" &&
    Number.isSafeInteger(options.version) &&
    options.version > 0
      ? options.version
      : 1;
  const networkHosts = declaredModHosts(proposal.mod);
  const manifest: CanonicalModManifest = {
    schemaVersion: 2,
    kind: "source",
    defaultOn: false,
    app: proposal.mod.app,
    id,
    version,
    title,
    summary,
    description: summary,
    author,
    base: proposal.mod.base,
    target: { repo: targetRepoForApp(proposal.mod.app), subdir: "." },
    metadata: { intent, checks: [], ...(networkHosts.length ? { networkHosts } : {}) },
  };
  const readmeParts = [`# ${title}`, summary];
  if (instructions && instructions !== summary) readmeParts.push(instructions);
  const readme = `${readmeParts.join("\n\n")}\n`;
  const patch = proposal.mod.patch.endsWith("\n") ? proposal.mod.patch : `${proposal.mod.patch}\n`;
  const files: CanonicalModFiles = {
    "mod.json": `${JSON.stringify(manifest, null, 2)}\n`,
    "README.md": readme,
    "changes.patch": patch,
  };
  for (const name of names) {
    if (Buffer.byteLength(files[name], "utf8") > limits[name]) {
      throw new Error(`${name} is too large to share.`);
    }
  }
  return { id, path: `mods/${id}`, manifest, files };
}

export function buildModZip(files: CanonicalModFiles): Buffer {
  const archive = zip({
    "mod.json": Buffer.from(files["mod.json"], "utf8"),
    "README.md": Buffer.from(files["README.md"], "utf8"),
    "changes.patch": Buffer.from(files["changes.patch"], "utf8"),
  });
  if (archive.length > maxZip) throw new Error("The mod archive exceeds 4 MiB.");
  return archive;
}

async function defaultSaveZip(defaultPath: string): Promise<string | undefined> {
  const { dialog } = await import("electron");
  const result = await dialog.showSaveDialog({
    title: "Export mod ZIP",
    defaultPath,
    filters: [{ name: "Agent-Native mod archive", extensions: ["zip"] }],
  });
  return result.canceled ? undefined : result.filePath;
}

export async function exportModZip(
  proposal: Proposal,
  digest: string,
  saveDialog: (defaultPath: string) => Promise<string | undefined> = defaultSaveZip,
  options?: { readonly author?: string },
): Promise<{ readonly exported: boolean; readonly file?: string; readonly id: string }> {
  if (proposalHash(proposal) !== digest) {
    throw new Error("The mod changed. Review it again before exporting.");
  }
  const bundle = canonicalModBundle(proposal, digest, options);
  const archive = buildModZip(bundle.files);
  const target = await saveDialog(`${bundle.id}.zip`);
  if (!target) return { exported: false, id: bundle.id };
  await directory(NodePath.dirname(target));
  try {
    await NodeFSP.writeFile(target, archive, { flag: "wx", mode: 0o600 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") {
      throw new Error("A file with that name already exists. Choose a different name.", {
        cause: error,
      });
    }
    throw error;
  }
  return { exported: true, file: target, id: bundle.id };
}

export type PublishModDestination =
  | string
  | { readonly repo: string; readonly path?: string | undefined };

async function readExistingText(file: string): Promise<string | undefined> {
  return NodeFSP.readFile(file, "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return undefined;
    throw error;
  });
}

async function verifyRemoteCommit(
  repo: string,
  ref: string,
  expectedTree: string,
  cwd: string,
  run: CommandRunner,
): Promise<string> {
  const remote = (
    await run(
      "gh",
      [
        "api",
        "--hostname",
        "github.com",
        `repos/${repo}/commits/${ref}`,
        "--jq",
        ".sha, .commit.tree.sha",
      ],
      cwd,
    ).catch(() => "")
  ).trim();
  const [revision, remoteTree] = remote.split(/\s+/);
  if (
    !revision ||
    !/^[a-f0-9]{40}$/.test(revision) ||
    !expectedTree ||
    remoteTree !== expectedTree
  ) {
    throw new Error("Could not verify the public GitHub upload. Check GitHub access and retry.");
  }
  return revision;
}

export async function publishModRepository(
  proposal: Proposal,
  digest: string,
  run: CommandRunner = defaultRun,
  destination?: PublishModDestination,
): Promise<{ readonly repo: string; readonly revision: string; readonly path: string }> {
  if (proposalHash(proposal) !== digest) {
    throw new Error("The mod changed. Review it again before saving to GitHub.");
  }
  const expectedRepo = typeof destination === "string" ? destination : destination?.repo;
  const expectedPath = typeof destination === "string" ? undefined : destination?.path;

  await using tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "store-mod-"));
  const repo = await githubDestination(PERSONAL_MODS_REPO, tmp.path, run);
  if (expectedRepo && repo !== expectedRepo) {
    throw new Error("The GitHub account changed. Review the listing again.");
  }
  const owner = repo.split("/")[0]!;
  const folder = modFolderPath(proposal, digest);
  if (expectedPath && folder !== expectedPath) {
    throw new Error("The mod changed. Review the listing again.");
  }

  const repoInfo = (
    await run(
      "gh",
      [
        "api",
        "--hostname",
        "github.com",
        `repos/${repo}`,
        "--jq",
        ".full_name, .visibility, .default_branch",
      ],
      tmp.path,
    ).catch(() => "")
  ).trim();

  const existingLines = repoInfo ? repoInfo.split(/\s+/) : [];
  const exists = existingLines.length >= 3;
  let defaultBranch = "main";
  let version = 1;

  if (exists) {
    const [fullName, visibility, branch] = existingLines;
    if (!fullName || fullName.toLowerCase() !== repo.toLowerCase()) {
      throw new Error("Could not verify your personal mods repository on GitHub.");
    }
    if (visibility !== "public") {
      throw new Error(
        `${repo} is private on GitHub. Make it public before publishing community mods.`,
      );
    }
    if (!branch || !SAFE_BRANCH.test(branch) || branch.includes("..")) {
      throw new Error("Unsupported default branch in your personal mods repository.");
    }
    defaultBranch = branch;

    await run("git", ["init", "-q"], tmp.path);
    await run("git", ["remote", "add", "origin", `https://github.com/${repo}.git`], tmp.path);
    await run(
      "git",
      [
        "-c",
        "credential.helper=",
        "-c",
        "credential.helper=!gh auth git-credential",
        "fetch",
        "--no-tags",
        "--depth=1",
        "origin",
        defaultBranch,
      ],
      tmp.path,
    );
    await run("git", ["checkout", "-q", "FETCH_HEAD"], tmp.path);

    const modDir = NodePath.join(tmp.path, folder);
    const existingManifestRaw = await readExistingText(NodePath.join(modDir, "mod.json"));
    if (existingManifestRaw !== undefined) {
      let existingManifest: { app?: unknown; id?: unknown; version?: unknown };
      try {
        existingManifest = JSON.parse(existingManifestRaw) as {
          app?: unknown;
          id?: unknown;
          version?: unknown;
        };
      } catch {
        throw new Error(`Existing ${folder}/mod.json in ${repo} is not valid JSON.`);
      }
      if (existingManifest.app !== proposal.mod.app) {
        throw new Error(
          `A mod at ${folder} for another app already exists in ${repo}. Rename this mod before publishing.`,
        );
      }
      const prevVersion =
        typeof existingManifest.version === "number" &&
        Number.isSafeInteger(existingManifest.version) &&
        existingManifest.version > 0
          ? existingManifest.version
          : 1;
      const sameCandidate = canonicalModBundle(proposal, digest, {
        author: owner,
        version: prevVersion,
      });
      const [existingReadme, existingPatch] = await Promise.all([
        readExistingText(NodePath.join(modDir, "README.md")),
        readExistingText(NodePath.join(modDir, "changes.patch")),
      ]);
      if (
        existingManifestRaw === sameCandidate.files["mod.json"] &&
        existingReadme === sameCandidate.files["README.md"] &&
        existingPatch === sameCandidate.files["changes.patch"]
      ) {
        const localTree = (await run("git", ["rev-parse", "HEAD^{tree}"], tmp.path)).trim();
        const revision = await verifyRemoteCommit(repo, defaultBranch, localTree, tmp.path, run);
        return { repo, revision, path: folder };
      }
      version = prevVersion + 1;
    }
  } else {
    await run("git", ["init", "-q", "-b", defaultBranch], tmp.path);
  }

  const bundle = canonicalModBundle(proposal, digest, { author: owner, version });
  const modDir = NodePath.join(tmp.path, bundle.path);
  await NodeFSP.mkdir(modDir, { recursive: true });
  await Promise.all(
    names.map((name) => NodeFSP.writeFile(NodePath.join(modDir, name), bundle.files[name], "utf8")),
  );

  const relativeFiles = names.map((name) => `${bundle.path}/${name}`);
  await run("git", ["--literal-pathspecs", "add", "-f", "--", ...relativeFiles], tmp.path);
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
      `Publish ${bundle.id} v${bundle.manifest.version}`,
    ],
    tmp.path,
  );

  const localTree = (await run("git", ["rev-parse", "HEAD^{tree}"], tmp.path)).trim();
  if (exists) {
    await run(
      "git",
      [
        "-c",
        "credential.helper=",
        "-c",
        "credential.helper=!gh auth git-credential",
        "push",
        "origin",
        `HEAD:refs/heads/${defaultBranch}`,
      ],
      tmp.path,
    );
    const localRevision = (await run("git", ["rev-parse", "HEAD"], tmp.path)).trim();
    const revision = await verifyRemoteCommit(repo, localRevision, localTree, tmp.path, run);
    return { repo, revision, path: bundle.path };
  }

  await run(
    "gh",
    ["repo", "create", `github.com/${repo}`, "--public", "--source=.", "--push"],
    tmp.path,
  ).catch(() => undefined);
  const revision = await verifyRemoteCommit(repo, "HEAD", localTree, tmp.path, run);
  return { repo, revision, path: bundle.path };
}
