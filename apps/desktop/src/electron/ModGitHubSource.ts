// oxlint-disable effecttsgo/node-builtin-import -- A downloaded package is materialized in a disposable folder so the offline package reader can check it.
import { fetchStoreDownload } from "./StoreDownload.ts";
import { isValidCommunityRepo } from "./CommunityApps.ts";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { t3Guest } from "@agent-native/shell/t3Guest";
import { editorSourceById } from "@agent-native/shell/editorSources";
import {
  limits,
  maxZip,
  unzip,
} from "../../../../agent-native/upstream/packages/mods/src/modArchive.ts";
import {
  isModVideoPath,
  maxVideoBytes,
  readModPackage,
} from "../../../../agent-native/upstream/packages/mods/desktop/modPackage.ts";
import {
  createAbortError,
  rejectGitHubRedirect,
  isGitHubProvenanceError,
  resolvePublicGitHubRef,
} from "./GitHubProvenance.ts";
import { readSourceModFile } from "./SourceModStore.ts";
import {
  extractPatchFiles,
  validateSourceModPackage,
  type SourceModPackage,
} from "./SourceModPackage.ts";

export interface GitHubModLocation {
  readonly owner: string;
  readonly repo: string;
  /** Candidate ref/path splits, most likely first. A branch name can contain slashes. */
  readonly candidates: readonly { readonly ref: string; readonly dir: string }[];
  /** The URL named the manifest file itself. */
  readonly file?: string;
}

export interface GitHubModPreview {
  readonly digest: string;
  readonly mod: SourceModPackage;
  readonly title: string;
  readonly summary: string;
  readonly files: readonly string[];
  readonly icon?: string;
  readonly author?: string;
  /** Network hosts the package says it uses. Checked against the code. */
  readonly hosts?: readonly string[];
  readonly source: { readonly repo: string; readonly url: string; readonly revision?: string };
}

/** A valid package for an app, or files, the in-editor route cannot take. */
// oxlint-disable-next-line effecttsgo/extends-native-error -- thrown across the Electron IPC boundary outside an Effect runtime.
export class UnsupportedModError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UnsupportedModError";
  }
}

const invalidUrl =
  "Enter a GitHub link like https://github.com/owner/repo, or a link to a mod folder or mod.json.";
const refs = /^[\w.+@-]+$/;
const manifests = ["mod.json", "mod.t3mod.json"] as const;
// A file link may name any exported mod file, such as the `mod-<name>-<id>.t3mod.json` the Store saves.
const manifestFile = (name: string | undefined) =>
  name === "mod.json" || /^[\w.-]+\.t3mod\.json$/.test(name ?? "") ? name : undefined;
const maxCandidates = 4;
const timeoutMs = 15_000;
const textLimit = 4 * 1024 * 1024;
const assetLimit = 8 * 1024 * 1024;
const totalLimit = 32 * 1024 * 1024;

function segmentsOf(path: string) {
  const parts = path.split("/").filter(Boolean);
  for (const part of parts)
    if (part === "." || part === ".." || part.toLowerCase() === ".git" || !/^[\w.+@-]+$/.test(part))
      throw new Error(invalidUrl);
  return parts;
}

function candidatesFor(rest: readonly string[], fileLeaf: boolean) {
  // `tree/<ref>/<path>` cannot say where a ref with slashes ends, so try the shortest ref first.
  const dirOf = (parts: readonly string[]) => parts.join("/");
  const options: { ref: string; dir: string }[] = [];
  for (let split = 1; split <= Math.min(rest.length, maxCandidates); split++) {
    const ref = rest.slice(0, split).join("/");
    if (!ref.split("/").every((part) => refs.test(part))) break;
    const dir = rest.slice(split, fileLeaf ? -1 : undefined);
    if (fileLeaf && split > rest.length - 1) break;
    options.push({ ref, dir: dirOf(dir) });
  }
  return options;
}

/** Accepts repo, tree and blob links, raw file links and `github:owner/repo[/path]`. */
export function parseModUrl(input: string): GitHubModLocation {
  const text = input.trim();
  if (!text || text.length > 400 || /[\s\0]/.test(text)) throw new Error(invalidUrl);
  let owner: string;
  let repo: string;
  let rest: string[];
  let kind: "repo" | "tree" | "blob" | "raw" | "short";
  if (/^github:/i.test(text)) {
    const [o, r, ...path] = segmentsOf(text.slice(7));
    if (!o || !r) throw new Error(invalidUrl);
    [owner, repo, rest, kind] = [o, r, path, "short"];
  } else {
    let url: URL;
    try {
      url = new URL(text);
    } catch {
      throw new Error(invalidUrl);
    }
    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      url.port ||
      url.search ||
      url.hash
    )
      throw new Error(invalidUrl);
    const host = url.hostname.toLowerCase();
    const parts = segmentsOf(decodeURIComponent(url.pathname));
    if (host === "github.com" || host === "www.github.com") {
      const [o, r, mode, ...tail] = parts;
      if (!o || !r) throw new Error(invalidUrl);
      if (mode === undefined) [owner, repo, rest, kind] = [o, r, [], "repo"];
      else if ((mode === "tree" || mode === "blob") && tail.length > 0)
        [owner, repo, rest, kind] = [o, r, tail, mode];
      else throw new Error(invalidUrl);
    } else if (host === "raw.githubusercontent.com") {
      const [o, r, ...tail] = parts;
      if (!o || !r || tail.length < 2) throw new Error(invalidUrl);
      [owner, repo, rest, kind] = [o, r, tail, "raw"];
    } else throw new Error(invalidUrl);
  }
  repo = repo.replace(/\.git$/i, "");
  if (!isValidCommunityRepo(owner + "/" + repo)) throw new Error(invalidUrl);

  const leaf = rest.at(-1);
  const named = manifestFile(leaf);
  if (kind === "short" || kind === "repo")
    return {
      owner,
      repo,
      candidates: [{ ref: "HEAD", dir: rest.join("/") }],
    };
  if (named && (kind === "blob" || kind === "raw"))
    return { owner, repo, candidates: candidatesFor(rest, true), file: named };
  if (kind === "tree") return { owner, repo, candidates: candidatesFor(rest, false) };
  throw new Error(invalidUrl);
}

export type Fetcher = typeof fetch;

async function readCapped(response: Response, limit: number) {
  const length = Number(response.headers.get("content-length") ?? 0);
  if (length > limit) throw new Error("This mod is too large to import.");
  const reader = response.body?.getReader();
  if (!reader) return Buffer.alloc(0);
  const chunks: Buffer[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > limit) {
      await reader.cancel();
      throw new Error("This mod is too large to import.");
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks);
}

export function rawUrl(owner: string, repo: string, ref: string, path: string) {
  const encoded = [owner, repo, ...ref.split("/"), ...path.split("/").filter(Boolean)]
    .map(encodeURIComponent)
    .join("/");
  return "https://raw.githubusercontent.com/" + encoded;
}

/** Reads one file. Missing is `undefined`; everything else that fails is an error. */
export async function fetchFile(
  fetcher: Fetcher,
  url: string,
  limit: number,
  signal?: AbortSignal,
) {
  if (signal?.aborted) throw createAbortError(signal.reason);
  const response = await fetcher(url, {
    redirect: "manual",
    signal: signal
      ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)])
      : AbortSignal.timeout(timeoutMs),
  }).catch(() => {
    if (signal?.aborted) throw createAbortError(signal.reason);
    throw new Error("Could not reach GitHub. Check your connection and try again.");
  });
  rejectGitHubRedirect(response.status);
  if (response.status === 404) return undefined;
  if (!response.ok) throw new Error("GitHub did not return this mod. Try again later.");
  return readCapped(response, limit);
}

const slug = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const assetName = /^assets\/[a-zA-Z0-9][a-zA-Z0-9_.-]*\.(?:png|webp|jpe?g|svg)$/;
const mimeFor = (path: string) =>
  path.endsWith(".svg")
    ? "image/svg+xml"
    : path.endsWith(".webp")
      ? "image/webp"
      : path.endsWith(".png")
        ? "image/png"
        : "image/jpeg";

export function parseJson(bytes: Buffer) {
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)) as unknown;
  } catch {
    throw new Error("This link does not contain a valid mod.");
  }
}

/**
 * The portable package `an-mod share` writes: mod.json (schema 2), README.md and changes.patch.
 * The same three files come from a repository folder or a ZIP.
 */
function portablePackage(manifest: Record<string, unknown>, patch: Buffer) {
  const invalid = () => new Error("This link does not contain a valid mod.");
  const { app, id, title, summary, author, base, version, kind, defaultOn } = manifest;
  const target = manifest.target as { repo?: unknown; subdir?: unknown } | undefined;
  const metadata = manifest.metadata as { intent?: unknown; networkHosts?: unknown } | undefined;
  const intent = metadata?.intent;
  const hosts = metadata?.networkHosts ?? [];
  if (
    kind !== "source" ||
    defaultOn !== false ||
    typeof app !== "string" ||
    typeof id !== "string" ||
    !slug.test(id) ||
    typeof title !== "string" ||
    typeof summary !== "string" ||
    typeof author !== "string" ||
    typeof base !== "string" ||
    typeof intent !== "string" ||
    typeof version !== "number" ||
    !Array.isArray(hosts) ||
    !hosts.every(
      (host) => typeof host === "string" && /^[a-z0-9.-]{1,253}(?::\d{1,5})?$/i.test(host),
    )
  )
    throw invalid();
  const source = app === "t3" ? t3Guest.source : editorSourceById(app)?.source;
  // The patch paths are relative to the app's repository root.
  if (
    !source ||
    typeof target?.repo !== "string" ||
    target.subdir !== "." ||
    source.toLowerCase() !== "https://github.com/" + target.repo.toLowerCase()
  )
    throw new UnsupportedModError("This mod targets an app that is not supported.");
  return {
    value: {
      version: 1,
      app,
      base,
      id,
      name: title,
      instructions: intent,
      author,
      patch: new TextDecoder("utf-8", { fatal: true }).decode(patch),
    },
    title,
    summary,
    author,
    hosts: hosts as string[],
  };
}

/** Accepts only the ZIP `an-mod share` writes. */
export function readModZip(bytes: Buffer): Map<string, Buffer> {
  if (bytes.length > maxZip) throw new Error("Choose a mod ZIP made by an-mod share.");
  try {
    return new Map(Object.entries(unzip(bytes)));
  } catch (error) {
    throw new Error("Choose a mod ZIP made by an-mod share.", { cause: error });
  }
}

async function folderPackage(
  fetcher: Fetcher,
  base: (path: string) => string,
  manifestBytes: Buffer,
  signal?: AbortSignal,
) {
  const manifest = parseJson(manifestBytes) as Record<string, unknown> | null;
  const app = manifest?.app;
  const id = manifest?.id;
  if (manifest?.schemaVersion === 2) {
    const readme = await fetchFile(fetcher, base("README.md"), limits["README.md"], signal);
    const patch = await fetchFile(fetcher, base("changes.patch"), limits["changes.patch"], signal);
    if (!readme) throw new Error("This mod is incomplete: README.md is missing.");
    if (!patch) throw new Error("This mod is incomplete: changes.patch is missing.");
    return portablePackage(manifest, patch);
  }
  if (typeof app !== "string" || typeof id !== "string" || !slug.test(app) || !slug.test(id))
    throw new Error("This link does not contain a valid mod.");
  const video = manifest?.video;
  const assets = [
    manifest?.icon,
    manifest?.promoTile,
    ...(Array.isArray(manifest?.screenshots) ? manifest.screenshots : []),
  ];
  if (
    (video !== undefined && !isModVideoPath(video)) ||
    assets.length > 18 ||
    assets.some((asset) => typeof asset !== "string" || !assetName.test(asset))
  )
    throw new Error("This link does not contain a valid mod.");
  await using tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "mod-url-"));
  const root = NodePath.join(tmp.path, app, id);
  await NodeFSP.mkdir(NodePath.join(root, "assets"), { recursive: true, mode: 0o700 });
  const write = (name: string, data: Buffer) =>
    NodeFSP.writeFile(NodePath.join(root, name), data, { flag: "wx", mode: 0o600 });
  await write("mod.json", manifestBytes);
  // The package reader caps a package at 32 MiB. Stop downloading before that, not after.
  let remaining = totalLimit - manifestBytes.length;
  for (const [name, limit] of [
    ["README.md", 128 * 1024],
    ["changes.patch", 2 * 1024 * 1024],
    ...(video ? [[video, maxVideoBytes] as const] : []),
    ...[...new Set(assets as string[])].map((asset) => [asset, assetLimit] as const),
  ] as const) {
    const bytes = await fetchFile(fetcher, base(name), Math.min(limit, remaining), signal);
    if (!bytes) throw new Error("This mod is incomplete: " + name + " is missing.");
    remaining -= bytes.length;
    await write(name, bytes);
  }
  let pkg: ReturnType<typeof readModPackage>;
  try {
    pkg = readModPackage(root);
  } catch {
    throw new Error("This link does not contain a valid mod.");
  }
  if (pkg.manifest.kind !== "source" || pkg.manifest.defaultOn)
    throw new Error("Only source mods can be imported from a link.");
  const converted = await readSourceModFile(NodePath.join(root, "mod.json"));
  const icon = await NodeFSP.readFile(NodePath.join(root, pkg.manifest.icon));
  return {
    value: converted,
    title: pkg.manifest.title,
    summary: pkg.manifest.summary,
    ...(pkg.manifest.author ? { author: pkg.manifest.author } : {}),
    icon: "data:" + mimeFor(pkg.manifest.icon) + ";base64," + icon.toString("base64"),
  };
}

type PackageParts = {
  value: unknown;
  title?: string;
  summary?: string;
  icon?: string;
  author?: string;
  hosts?: readonly string[];
};

function toPreview(parts: PackageParts, source: GitHubModPreview["source"]): GitHubModPreview {
  let mod: SourceModPackage;
  try {
    mod = validateSourceModPackage(parts.value);
  } catch {
    throw new UnsupportedModError(
      "This mod is not valid for Agent Native, or it targets an app that is not supported.",
    );
  }
  const files = extractPatchFiles(mod.app, mod.patch);
  if (!files)
    throw new UnsupportedModError("This mod changes files outside the app's source folders.");
  const author = parts.author ?? mod.author;
  return {
    // A branch can move without changing the package. Approval belongs to the commit shown.
    digest: NodeCrypto.hash(
      "sha256",
      JSON.stringify(source.revision ? [source.repo, source.revision, mod] : mod),
    ),
    mod,
    title: parts.title ?? mod.name,
    summary: parts.summary ?? mod.intent ?? mod.instructions.split("\n")[0]!.slice(0, 280),
    files,
    ...(parts.icon ? { icon: parts.icon } : {}),
    ...(author ? { author } : {}),
    ...(parts.hosts?.length ? { hosts: parts.hosts } : {}),
    source,
  };
}

/** A shared ZIP, checked like a linked folder. It has no repository. */
export function previewModZip(bytes: Buffer) {
  const files = readModZip(bytes);
  const manifest = parseJson(files.get("mod.json")!) as Record<string, unknown> | null;
  if (manifest?.schemaVersion !== 2) throw new Error("Choose a mod ZIP made by an-mod share.");
  return toPreview(portablePackage(manifest, files.get("changes.patch")!), {
    repo: "",
    url: "",
  });
}

/**
 * Downloads one mod from a public GitHub link and checks it exactly as a reviewed package is checked.
 * Nothing is written to the profile: the result is a preview, and installing re-reads and compares digests.
 */
export async function previewGitHubMod(
  input: string,
  fetcher: Fetcher = fetchStoreDownload,
  options?: { readonly signal?: AbortSignal },
): Promise<GitHubModPreview> {
  if (process.argv.includes("--agent-native-desktop-smoke"))
    throw new Error("Importing from GitHub is disabled during desktop smoke tests.");
  const location = parseModUrl(input);
  let provenanceError: Error | undefined;
  for (const { ref, dir } of location.candidates) {
    let commit: string | undefined;
    try {
      commit = await resolvePublicGitHubRef(fetcher, location.owner, location.repo, ref, {
        errorMessage: "GitHub did not return this mod. Try again later.",
        ...(options?.signal ? { signal: options.signal } : {}),
      });
    } catch (error) {
      if (isGitHubProvenanceError(error)) {
        provenanceError ??= error;
        continue;
      }
      throw error;
    }
    if (!commit) continue;
    const base = (name: string) =>
      rawUrl(location.owner, location.repo, commit, [dir, name].filter(Boolean).join("/"));
    let found: { name: string; bytes: Buffer } | undefined;
    for (const name of location.file ? [location.file] : manifests) {
      const bytes = await fetchFile(fetcher, base(name), textLimit, options?.signal);
      if (bytes) {
        found = { name, bytes };
        break;
      }
    }
    if (!found) continue;
    const parts: PackageParts =
      found.name === "mod.json"
        ? await folderPackage(fetcher, base, found.bytes, options?.signal)
        : { value: parseJson(found.bytes) };
    const path = [dir, location.file].filter(Boolean).join("/");
    return toPreview(parts, {
      repo: location.owner + "/" + location.repo,
      revision: commit,
      url:
        "https://github.com/" +
        [location.owner, location.repo, location.file ? "blob" : "tree", commit, path]
          .filter(Boolean)
          .join("/"),
    });
  }
  if (provenanceError) throw provenanceError;
  throw new Error(
    "No mod found at this link. Link to the folder that contains mod.json, or to the repository if it is at the top.",
  );
}
