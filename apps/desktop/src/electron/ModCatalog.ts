// @effect-diagnostics nodeBuiltinImport:off -- The team catalog delegates sign-in and requests to the installed GitHub CLI.
import { T3_GUEST_PREVIEW_CAPABILITY } from "./T3GuestPreviewContract.ts";
import { reviewedT3Mods } from "./ReviewedT3Mods.ts";
import { localModCatalog } from "./LocalModCatalog.ts";
import { t3Guest } from "@agent-native/shell/t3Guest";
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import {
  directory as checkedDirectory,
  readJson,
  type SourceMod,
  validate,
} from "./SourceModStore.ts";

// Public by default: contributors never need access to the private review queue.
const publicRepo = "BuilderIO/agent-native";
// Scoped to one directory of the existing public repo, so merges go through its normal review.
const publicDirectory = "community-mods/t3";
const privateRepo = "BuilderIO/mod-anything";
const privateOptIn = "AGENT_NATIVE_PRIVATE_MOD_CATALOG";
const directory = "reviewed/t3";
const maxFile = 4 * 1024 * 1024;
const maxTotal = 16 * 1024 * 1024;
const maxItems = 32;
type Direction = "next" | "previous";
type Page = Array<[id: string, size: number]>;
const cacheName = "reviewed-t3-v1.json";
// Public listings never share the private catalog cache, so an older private cache is never listed to public users.
const publicCacheName = "community-t3-v1.json";
const sha = /^[a-f0-9]{40}$/;
const access = "Sign in with gh auth login and check your access to the private team catalog.";
const unpublished = "The public mod catalog is not published yet.";

async function executable() {
  if (process.argv.includes("--agent-native-desktop-smoke"))
    throw new Error("Team sharing is disabled during desktop smoke tests.");
  const dirs = [
    "/opt/homebrew/bin",
    "/usr/local/bin",
    "/usr/bin",
    ...(process.env.PATH ?? "").split(NodePath.delimiter),
  ];
  for (const dir of new Set(dirs)) {
    if (!NodePath.isAbsolute(dir)) continue;
    const file = NodePath.join(dir, "gh");
    try {
      await NodeFSP.access(file, NodeFSP.constants.X_OK);
      return file;
    } catch {
      continue;
    }
  }
  throw new Error("Install GitHub CLI (gh) and run gh auth login to use the private team catalog.");
}

async function run(args: string[], input?: string) {
  const file = await executable();
  return new Promise<string>((resolve, reject) => {
    const child = NodeChildProcess.execFile(
      file,
      args,
      {
        encoding: "utf8",
        timeout: 15_000,
        maxBuffer: 6 * 1024 * 1024,
        // Only the opt-in private catalog runs the installed CLI, and only for explicit Refresh and Submit.
        // It deliberately uses the signed-in OS account because it is a reviewer-only path.
        env: {
          PATH: "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin",
          HOME: NodeOS.userInfo().homedir,
          GH_PROMPT_DISABLED: "1",
          GH_NO_UPDATE_NOTIFIER: "1",
        },
      },
      (error, stdout) => {
        if (!error) resolve(stdout);
        else reject(new Error(error.killed ? "Team catalog request timed out." : access));
      },
    );
    child.stdin?.on("error", () => reject(new Error("Could not send the request to GitHub CLI.")));
    child.stdin?.end(input);
  });
}

export function key(mod: SourceMod) {
  return NodeCrypto.createHash("sha256").update(mod.base).update(mod.patch).digest("hex");
}

function objectId(value: unknown): string {
  if (typeof value !== "string" || !sha.test(value))
    throw new Error("Could not verify the team catalog revision.");
  return value;
}

function blobId(content: string | Buffer) {
  return NodeCrypto.createHash("sha1")
    .update(`blob ${Buffer.byteLength(content)}\0`)
    .update(content)
    .digest("hex");
}

export function createModCatalog(
  gh?: typeof run,
  cacheRoot?: string,
  gitDir?: string,
  fetcher: typeof fetch = fetch,
  hostCapabilities: readonly string[] = [],
) {
  const local = gitDir === undefined ? undefined : localModCatalog(gitDir);
  // The installed GitHub CLI is used only when a reviewer opts in. Everyone else reads the public repo anonymously.
  const privateMode = gh !== undefined || process.env[privateOptIn] === "1";
  const repo = privateMode ? privateRepo : publicRepo;
  const proposalOnly = !local && !privateMode;
  // Older clients share the guest revision. A nested directory keeps host-only mods
  // invisible to their path matcher, and a separate cache keeps downgrades safe.
  const picker = proposalOnly && hostCapabilities.includes(T3_GUEST_PREVIEW_CAPABILITY);
  const root = proposalOnly ? publicDirectory : directory;
  const runGh = gh ?? run;
  const paths = new Map<string, string>();
  const cacheFile =
    gitDir === undefined
      ? proposalOnly
        ? picker
          ? "community-t3-picker-v1.json"
          : publicCacheName
        : cacheName
      : "reviewed-t3-" + NodeCrypto.createHash("sha256").update(gitDir).digest("hex") + ".json";
  async function fetchPublic(url: string, size = 2 * maxFile) {
    if (process.argv.includes("--agent-native-desktop-smoke"))
      throw new Error("The public mod catalog is disabled during desktop smoke tests.");
    const response = await fetcher(url, {
      headers: { accept: "application/vnd.github+json" },
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
    }).catch(() => {
      throw new Error("Could not reach the public mod catalog.");
    });
    if (response.status === 404) throw new Error(unpublished);
    if (!response.ok || Number(response.headers.get("content-length") ?? 0) > size)
      throw new Error("Could not read the public mod catalog.");
    return Buffer.from(await response.arrayBuffer());
  }

  async function api(path: string, method = "GET", body?: object) {
    if (proposalOnly) {
      if (method !== "GET") throw new Error("The public mod catalog is read-only.");
      const bytes = await fetchPublic(`https://api.github.com/repos/${repo}${path}`, 8 * maxFile);
      return JSON.parse(bytes.toString("utf8"));
    }
    const args = ["api", "--hostname", "github.com", "--method", method, `repos/${repo}${path}`];
    if (body) args.push("--input", "-");
    const response = await runGh(args, body ? JSON.stringify(body) : undefined);
    return JSON.parse(response);
  }

  async function requireCatalog() {
    // The public catalog is verified by its reviewed manifest, never by a rate-limited API call.
    if (proposalOnly) return;
    const info = await api("");
    if (info?.private !== !proposalOnly || info.full_name !== repo)
      throw new Error(
        `The ${proposalOnly ? "public" : "private"} team catalog could not be verified.`,
      );
  }

  async function head(branch: string) {
    const result = await api(`/git/ref/heads/${branch}`);
    if (result?.ref !== `refs/heads/${branch}` || result.object?.type !== "commit")
      throw new Error("Could not verify the team catalog branch.");
    return objectId(result.object.sha);
  }

  async function tree(revision: string) {
    // Anonymous visitors share IP limits on api.github.com, so the public listing is a reviewed
    // manifest served from raw.githubusercontent.com. Each file is still checked against its blob id.
    if (proposalOnly) {
      const bytes = await fetchPublic(
        `https://raw.githubusercontent.com/${repo}/main/${publicDirectory}/manifest.json`,
        8 * maxFile,
      );
      let result: any;
      try {
        result = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
      } catch {
        throw new Error("Could not read the public mod catalog.");
      }
      if (result?.version !== 1 || !Array.isArray(result.files))
        throw new Error("Could not read the public mod catalog.");
      return {
        tree: result.files.map((file: any) => ({
          type: "blob",
          mode: "100644",
          path: file?.path,
          size: file?.size,
          sha: file?.sha,
        })),
      };
    }
    const result = await api(`/git/trees/${revision}?recursive=1`);
    if (!Array.isArray(result?.tree) || result.truncated !== false)
      throw new Error("Could not read the complete team catalog.");
    return result;
  }

  async function submit(input: SourceMod) {
    const mod = validate(input);
    const id = key(mod);
    const branch = `mods/t3-${id}`;
    const legacyPath = `${directory}/${id}.t3mod.json`;
    const path = `${directory}/${mod.base}/${id}.t3mod.json`;
    const content = JSON.stringify(mod);
    if (local) return local.submit(branch, path, content);
    // The contributor sends the exported file from their own GitHub account as a pull request.
    // Nothing is published from here: the mod is listed only if a reviewer merges that pull request.
    if (proposalOnly) return `https://github.com/${repo}/upload/main/${root}/${mod.base}`;
    await requireCatalog();
    const unconfirmed = new Error(
      `Could not confirm a pull request. Check branch ${branch} and existing submissions in ${repo}.`,
    );

    async function verifyChange(commit: string, merged = false) {
      const change = await api(merged ? `/commits/${commit}` : `/compare/main...${commit}`);
      const file = change?.files?.[0];
      if (
        (merged ? change?.sha !== commit : change?.ahead_by !== 1) ||
        !Array.isArray(change?.files) ||
        change.files.length !== 1 ||
        file?.status !== "added" ||
        (file.filename !== path && file.filename !== legacyPath) ||
        file.sha !== blobId(content)
      )
        throw unconfirmed;
    }

    function receipt(
      pr: {
        number: number;
        html_url: string;
        state: string;
        merged_at: string | null;
        head: { ref: string; sha: string; repo: { full_name: string; private: boolean } };
        base: { ref: string; repo: { full_name: string; private: boolean } };
      },
      commit?: string,
    ) {
      if (
        !Number.isSafeInteger(pr?.number) ||
        pr.number < 1 ||
        pr.html_url !== `https://github.com/${repo}/pull/${pr.number}` ||
        (pr.state !== "open" && !(pr.state === "closed" && pr.merged_at)) ||
        pr.base?.ref !== "main" ||
        pr.head?.ref !== branch ||
        pr.head.repo?.full_name !== repo ||
        pr.head.repo.private !== true ||
        pr.base.repo?.full_name !== repo ||
        pr.base.repo.private !== true ||
        (commit !== undefined && pr.head.sha !== commit)
      )
        throw unconfirmed;
      return pr.html_url;
    }

    async function existing(commit?: string) {
      const filter = encodeURIComponent(`BuilderIO:${branch}`);
      const pulls = await api(`/pulls?head=${filter}&base=main&state=all&per_page=1`);
      if (!Array.isArray(pulls)) throw unconfirmed;
      if (!pulls.length) return;
      const pr = pulls[0];
      const url = receipt(pr, commit);
      if (!commit) await verifyChange(objectId(pr.head.sha), pr.state === "closed");
      return url;
    }

    const prior = await existing();
    if (prior) return prior;
    const main = await head("main");
    const base = await tree(main);
    for (const file of base.tree) {
      if (file.path === path || file.path === legacyPath)
        throw new Error("This mod is already in the team catalog.");
      if (path.startsWith(`${file.path}/`) && file.type !== "tree")
        throw new Error("The team catalog folder is unavailable.");
    }

    // Publish the complete commit in one create-only operation. No retry ever moves a ref.
    const next = await api("/git/trees", "POST", {
      base_tree: objectId(base.sha),
      tree: [{ path, mode: "100644", type: "blob", content }],
    });
    const created = await api("/git/commits", "POST", {
      message: "Submit T3 mod for team review",
      tree: objectId(next?.sha),
      parents: [main],
    });
    let commit = objectId(created?.sha);
    const ref = `refs/heads/${branch}`;
    try {
      const result = await api("/git/refs", "POST", { ref, sha: commit });
      if (result?.ref !== ref || result.object?.type !== "commit" || result.object.sha !== commit)
        throw unconfirmed;
    } catch {
      // A concurrent submit or a lost response can both leave a complete branch behind.
      commit = await head(branch);
      await verifyChange(commit);
    }

    try {
      const pr = await api("/pulls", "POST", {
        head: branch,
        base: "main",
        title: `Review T3 mod - ${mod.name}`,
        body: [
          "- [ ] Check the instructions and patch for private data and secrets.",
          "- [ ] Review every code change and its scope.",
          "- [ ] Preview and test the mod against its base revision before merging.",
        ].join("\n"),
      });
      return receipt(pr, commit);
    } catch {
      const recovered = await existing(commit).catch(() => undefined);
      if (recovered) return recovered;
      throw unconfirmed;
    }
  }

  async function cached(): Promise<SourceMod[]> {
    if (!cacheRoot) return [];
    try {
      const folder = await checkedDirectory(cacheRoot);
      const read = (name: string) => readJson(NodePath.join(folder, name), maxTotal + maxItems + 1);
      // Keep the ordinary listings available offline until the first supported refresh.
      const items = await read(cacheFile).catch((error: NodeJS.ErrnoException) => {
        if (picker && error.code === "ENOENT") return read(publicCacheName);
        throw error;
      });
      if (!Array.isArray(items) || items.length > maxItems) return [];
      const mods = items.map(validate);
      if (new Set(mods.map(key)).size !== mods.length) return [];
      return mods.filter((item) => item.base === t3Guest.revision);
    } catch (error) {
      // First public launch is a local read. Even an empty refreshed page supersedes
      // the bundled snapshot. Never seed a private catalog or write a download receipt.
      if (!proposalOnly || (error as NodeJS.ErrnoException).code !== "ENOENT") return [];
      const initial: SourceMod[] = [];
      for (const [id, { payload, capability }] of reviewedT3Mods) {
        if (capability && !hostCapabilities.includes(capability)) continue;
        const mod = validate(payload);
        if (mod.base === t3Guest.revision && key(mod) === id) initial.push(mod);
      }
      return initial;
    }
  }

  async function persist(mods: SourceMod[]) {
    if (!cacheRoot) return;
    // Refresh can be the first launcher action. The package folder is created lazily.
    const parent = NodePath.dirname(cacheRoot);
    await checkedDirectory(NodePath.dirname(parent));
    await NodeFSP.mkdir(parent, { recursive: true, mode: 0o700 });
    await checkedDirectory(parent);
    await NodeFSP.mkdir(cacheRoot, { recursive: true, mode: 0o700 });
    const folder = await checkedDirectory(cacheRoot);
    const target = NodePath.join(folder, cacheFile);
    const temp = `${target}.${NodeCrypto.randomUUID()}.tmp`;
    const data = JSON.stringify(mods);
    if (Buffer.byteLength(data) > maxTotal + maxItems + 1)
      throw new Error("Team catalog exceeds the cache limit.");
    await using file = await NodeFSP.open(temp, "wx", 0o600);
    try {
      await file.writeFile(data);
      await file.sync();
      await NodeFSP.rename(temp, target);
    } catch (error) {
      await NodeFSP.unlink(temp).catch(() => undefined);
      throw error;
    }
  }

  async function pages() {
    const files = local ? await local.files() : (await tree("main")).tree;
    const current = new Map<string, number>();
    const legacy = new Map<string, number>();
    for (const file of files) {
      if (
        file?.type !== "blob" ||
        file.mode !== "100644" ||
        typeof file.path !== "string" ||
        !Number.isSafeInteger(file.size) ||
        file.size < 1 ||
        file.size > maxFile
      )
        continue;
      const full = proposalOnly ? `${root}/${file.path}` : file.path;
      const match =
        /^(?:reviewed\/t3|community-mods\/t3)\/(?:([0-9a-f]{40})\/)?[\w.-]+\.json$/.exec(full) ??
        (picker
          ? /^community-mods\/t3\/([0-9a-f]{40})\/guest-preview-picker-v1\/[0-9a-f]{64}\.t3mod\.json$/.exec(
              full,
            )
          : null);
      if (!match || !full.startsWith(`${root}/`) || (match[1] && match[1] !== t3Guest.revision))
        continue;
      (match[1] ? current : legacy).set(objectId(file.sha), file.size);
      paths.set(file.sha, full);
    }

    // Prefer versioned entries. A large archive of unversioned mods must not hide new ones.
    const resultPages: Page[] = [[]];
    let remaining = maxTotal;
    for (const [id, size] of new Map([...current, ...legacy])) {
      if (size > remaining || resultPages.at(-1)!.length === maxItems) {
        resultPages.push([]);
        remaining = maxTotal;
      }
      resultPages.at(-1)!.push([id, size]);
      remaining -= size;
    }
    return resultPages;
  }

  async function githubBlob(id: string, size: number) {
    const blob = await api(`/git/blobs/${id}`);
    if (
      blob?.sha !== id ||
      blob.size !== size ||
      blob.encoding !== "base64" ||
      typeof blob.content !== "string"
    )
      throw new Error("Incomplete team catalog download.");
    const encoded = blob.content.replace(/[\r\n]/g, "");
    if (encoded.length !== 4 * Math.ceil(size / 3))
      throw new Error("Incomplete team catalog download.");
    return Buffer.from(encoded, "base64");
  }

  async function download(entries: Page) {
    const mods = new Map<string, SourceMod>();
    for (let i = 0; i < entries.length; i += 4) {
      const batch = await Promise.allSettled(
        entries.slice(i, i + 4).map(async ([id, size]) => {
          const bytes = local
            ? await local.blob(id)
            : proposalOnly
              ? await fetchPublic(
                  `https://raw.githubusercontent.com/${repo}/main/${paths.get(id)}`,
                  size,
                )
              : await githubBlob(id, size);
          if (bytes.length !== size || blobId(bytes) !== id)
            throw new Error("Invalid team catalog download.");
          try {
            return validate(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)));
          } catch {
            // One malformed reviewed file must not hide unrelated mods.
            return undefined;
          }
        }),
      );
      for (const item of batch) {
        if (item.status === "rejected") throw item.reason;
        const mod = item.value;
        if (mod?.base === t3Guest.revision && !mods.has(key(mod))) mods.set(key(mod), mod);
      }
    }
    return [...mods.values()];
  }

  let snapshot: Page[] = [];
  let index = 0;
  function navigation() {
    return {
      ...(index > 0 && { previousPage: true }),
      ...(index + 1 < snapshot.length && { nextPage: true }),
    };
  }

  async function refresh(direction?: Direction) {
    if (local) await local.verify();
    else await requireCatalog();
    // A page change must follow the same verified tree, even if main moved in the meantime.
    const next = direction ? snapshot : await pages();
    const position = direction ? index + (direction === "next" ? 1 : -1) : 0;
    const entries = next[position];
    if (!entries) throw new Error("Refresh the team catalog first.");
    const reviewed = await download(entries);
    await persist(reviewed);
    await record("download", reviewed);
    snapshot = next;
    index = position;
    return reviewed;
  }

  let pending: Promise<SourceMod[]> | undefined;
  function list(direction?: Direction) {
    pending ??= refresh(direction).finally(() => {
      pending = undefined;
    });
    return pending;
  }

  // A dedicated local catalog may opt in to counts. Never send activity to GitHub.
  async function record(event: "download" | "install", items: SourceMod[]) {
    if (!local || !cacheRoot || !items.length) return;
    try {
      await local.verify();
      if (
        (
          await local.git([
            "config",
            "--bool",
            "--default",
            "false",
            "--local",
            "agentnative.modCounts",
          ])
        )
          .toString()
          .trim() !== "true"
      )
        return;
      const file = NodePath.join(await checkedDirectory(cacheRoot), cacheFile + ".profile");
      await NodeFSP.writeFile(file, JSON.stringify(NodeCrypto.randomUUID()), {
        flag: "wx",
        mode: 0o600,
      }).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "EEXIST") throw error;
      });
      const profile = await readJson(file, 64);
      if (typeof profile !== "string" || !/^[a-f0-9-]{36}$/.test(profile)) return;
      // Repeated refreshes, cold opens and reinstalls cannot increment the same counter.
      const updates = items.map((item) => {
        const id = key(item);
        const receipt = NodeCrypto.createHash("sha256").update(profile).update(id).digest("hex");
        return `update refs/mod-counts/${id}/${event}/${receipt} refs/heads/main\n`;
      });
      await local.git(["update-ref", "--stdin"], updates.join(""));
    } catch {
      // A missing or read-only catalog must never invalidate a successful save or refresh.
    }
  }

  return {
    submit,
    proposalOnly,
    list,
    cached,
    navigation,
    installed: (mod: SourceMod) => record("install", [mod]),
  };
}
