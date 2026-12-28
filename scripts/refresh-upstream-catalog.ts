#!/usr/bin/env node
// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-fetch, effecttsgo/global-console -- Standalone CLI audit/refresh script for public upstream GitHub releases.
/**
 * Repeatable upstream catalog verification and refresh tool for curated desktop apps
 * (FigCraft, PhotoCraft, T3, and the wider ArtCraft catalog).
 *
 * Usage:
 *   node scripts/refresh-upstream-catalog.ts [--check | --write] [--app figcraft,photocraft,t3 | --all] [--verify-archives] [--json]
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeStreamPromises from "node:stream/promises";
import * as NodeURL from "node:url";
import * as NodeUtil from "node:util";

const execFile = NodeUtil.promisify(NodeChildProcess.execFile);

const APPROVED_LICENSES = new Set(["MIT", "Apache-2.0", "BSD-2-Clause", "BSD-3-Clause", "ISC"]);
const EXPECTED_CANVAS_IDS: Readonly<Record<string, string>> = {
  mailcraft: "mailcraft_canvas",
  figcraft: "figcraft_canvas",
  photocraft: "photocraft_canvas",
};
const CURATED_DEFAULT_APPS = ["figcraft", "photocraft", "t3"] as const;
const SHA256_RE = /^[a-f0-9]{64}$/;
const STABLE_SEMVER_RE = /^\d+\.\d+\.\d+$/;
const MAX_ARCHIVE_BYTES = 256 * 1024 * 1024;

export interface ArtcraftPin {
  readonly id: string;
  readonly name: string;
  readonly repo: string;
  readonly version: string;
  readonly url: string;
  readonly sha256: string;
}

export interface T3GuestPin {
  readonly id: "t3";
  readonly repo: string;
  readonly revision: string;
  readonly version: string;
  readonly archive: string;
  readonly archiveHash: string;
  readonly executableHash: string;
  readonly clientHash: string;
}

export interface GitHubReleaseAsset {
  readonly name: string;
  readonly size: number;
  readonly browser_download_url: string;
  readonly digest?: string | null;
}

export interface GitHubRelease {
  readonly tag_name: string;
  readonly draft: boolean;
  readonly prerelease: boolean;
  readonly published_at?: string | null;
  readonly assets: readonly GitHubReleaseAsset[];
}

export interface AuditEntry {
  readonly id: string;
  readonly repo: string;
  readonly license: string;
  readonly licenseOk: boolean;
  readonly pinnedVersion: string;
  readonly latestStableVersion: string;
  readonly pinnedSha256: string;
  readonly latestSha256: string;
  readonly publishedAt: string;
  readonly upToDate: boolean;
  readonly digestMatches: boolean;
  readonly archiveVerified?: boolean;
  readonly compatibilityIssues: readonly string[];
  readonly updated?: boolean;
}

export function parseArtcraftCatalog(source: string): ArtcraftPin[] {
  const pins: ArtcraftPin[] = [];
  for (const block of source.split(/\n  \{/).slice(1)) {
    const id = /\bid:\s*"([^"]+)"/.exec(block)?.[1];
    const name = /\bname:\s*"([^"]+)"/.exec(block)?.[1];
    const repo = /\bsource:\s*"https:\/\/github\.com\/([\w.-]+\/[\w.-]+)"/.exec(block)?.[1];
    const webBlock = /\bweb:\s*\{([\s\S]*?)\}/.exec(block)?.[1];
    if (!id || !name || !repo || !webBlock) continue;
    const version = /\bversion:\s*"([^"]+)"/.exec(webBlock)?.[1];
    const url = /\burl:\s*"([^"]+)"/.exec(webBlock)?.[1];
    const sha256 = /\bsha256:\s*"([a-f0-9]{64})"/.exec(webBlock)?.[1];
    if (version && url && sha256) {
      pins.push({ id, name, repo, version, url, sha256 });
    }
  }
  return pins;
}

export function parseT3Guest(source: string): T3GuestPin {
  const pkgMatch = /pkg:github\/([\w.-]+\/[\w.-]+)@([0-9a-f]{40})/.exec(source);
  const version = /const version = "([^"]+)"/.exec(source)?.[1];
  const archiveHash = /archiveHash:\s*"([a-f0-9]{64})"/.exec(source)?.[1];
  const executableHash = /executableHash:\s*"([a-f0-9]{64})"/.exec(source)?.[1];
  const clientHash = /clientHash:\s*"([a-f0-9]{64})"/.exec(source)?.[1];
  if (
    !pkgMatch?.[1] ||
    !pkgMatch[2] ||
    !version ||
    !archiveHash ||
    !executableHash ||
    !clientHash
  ) {
    throw new Error("Could not parse t3Guest.ts pin definition.");
  }
  const [, repo, revision] = pkgMatch;
  return {
    id: "t3",
    repo,
    revision,
    version,
    archive: `https://github.com/${repo}/releases/download/v${version}/t3-${version}-darwin-arm64.tar.gz`,
    archiveHash,
    executableHash,
    clientHash,
  };
}

export function selectLatestStableRelease(
  releases: readonly GitHubRelease[],
  assetPattern: RegExp,
): { version: string; release: GitHubRelease; asset: GitHubReleaseAsset } | undefined {
  for (const rel of releases) {
    if (rel.draft || rel.prerelease) continue;
    if (!rel.tag_name.startsWith("v")) continue;
    const version = rel.tag_name.slice(1);
    if (!STABLE_SEMVER_RE.test(version)) continue;
    const asset = rel.assets.find((candidate) => assetPattern.test(candidate.name));
    if (asset) return { version, release: rel, asset };
  }
  return undefined;
}

export function parseSha256Sums(text: string): ReadonlyMap<string, string> {
  const sums = new Map<string, string>();
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const match = /^([a-f0-9]{64})\s+\*?(.+)$/i.exec(line);
    if (match?.[1] && match[2]) {
      sums.set(match[2].trim(), match[1].toLowerCase());
    }
  }
  return sums;
}

export function verifyLicenseSpdx(spdxId: string | null | undefined): boolean {
  return typeof spdxId === "string" && APPROVED_LICENSES.has(spdxId);
}

export function updateArtcraftEntry(
  source: string,
  id: string,
  next: { version: string; url: string; sha256: string },
): string {
  const idToken = `id: "${id}",`;
  const start = source.indexOf(idToken);
  if (start < 0) throw new Error(`Catalog entry "${id}" not found.`);
  const end = source.indexOf("\n  },", start);
  if (end < 0) throw new Error(`Catalog entry "${id}" closing delimiter not found.`);
  const segment = source.slice(start, end);
  const replaced = segment
    .replace(/version:\s*"[^"]+"/, `version: "${next.version}"`)
    .replace(/url:\s*"https:\/\/github\.com\/[^"]+"/, `url: "${next.url}"`)
    .replace(/sha256:\s*"[a-f0-9]{64}"/, `sha256: "${next.sha256}"`);
  return source.slice(0, start) + replaced + source.slice(end);
}

export function updateT3GuestSource(
  source: string,
  next: {
    version: string;
    archiveHash: string;
    executableHash: string;
    clientHash: string;
  },
): string {
  return source
    .replace(/const version = "[^"]+";/, `const version = "${next.version}";`)
    .replace(/archiveHash:\s*"[a-f0-9]{64}"/, `archiveHash: "${next.archiveHash}"`)
    .replace(/executableHash:\s*"[a-f0-9]{64}"/, `executableHash: "${next.executableHash}"`)
    .replace(/clientHash:\s*"[a-f0-9]{64}"/, `clientHash: "${next.clientHash}"`);
}

// The version of the spec object whose own `id` field is `id`. A type declaration such as
// `readonly id: "a" | "b"` and every other spec are never matched, whatever versions sit between them.
function editorSourceVersion(source: string, id: string): string | undefined {
  const field = new RegExp(`^[ \\t]*id:[ \\t]*"${id}",[ \\t]*$`, "m").exec(source);
  if (!field) return undefined;
  const rest = source.slice(field.index + field[0].length);
  const end = rest.search(/^[ \t]*\},?[ \t]*$/m);
  const block = end < 0 ? rest : rest.slice(0, end);
  return /^[ \t]*version:[ \t]*"([^"]+)"/m.exec(block)?.[1];
}

export function checkPinConsistency(
  repoRoot: string,
  artcraftPins: readonly ArtcraftPin[],
  t3Pin: T3GuestPin,
): ReadonlyMap<string, string[]> {
  const issues = new Map<string, string[]>();
  const add = (id: string, message: string) => {
    const list = issues.get(id) ?? [];
    list.push(message);
    issues.set(id, list);
  };

  const readIfExists = (relPath: string) => {
    const full = NodePath.join(repoRoot, relPath);
    return NodeFS.existsSync(full) ? NodeFS.readFileSync(full, "utf8") : undefined;
  };

  const figcraft = artcraftPins.find((p) => p.id === "figcraft");
  if (figcraft) {
    const tabsSrc = readIfExists("apps/desktop/src/electron/FigcraftTabs.ts");
    if (tabsSrc && (!tabsSrc.includes(figcraft.version) || !tabsSrc.includes(figcraft.sha256))) {
      add(
        "figcraft",
        `FigcraftTabs.ts version/sha256 pin is out of sync with artcraftCatalog (${figcraft.version}).`,
      );
    }
  }

  const photocraft = artcraftPins.find((p) => p.id === "photocraft");
  if (photocraft) {
    const importSrc = readIfExists("apps/desktop/src/electron/PhotoImport.ts");
    if (
      importSrc &&
      (!importSrc.includes(photocraft.version) || !importSrc.includes(photocraft.sha256))
    ) {
      add(
        "photocraft",
        `PhotoImport.ts version/sha256 pin is out of sync with artcraftCatalog (${photocraft.version}).`,
      );
    }
    const librarySrc = readIfExists("apps/web/src/components/launcher/library.ts");
    if (librarySrc) {
      const hardVer = /app\.web\?\.version !== "([^"]+)"/.exec(librarySrc)?.[1];
      if (hardVer && hardVer !== photocraft.version) {
        add(
          "photocraft",
          `library.ts openPhotoCopy hardcodes PhotoCraft ${hardVer} instead of ${photocraft.version}.`,
        );
      }
    }
  }

  const editorSourcesSrc = readIfExists("agent-native/shell/editorSources.ts");
  if (editorSourcesSrc) {
    for (const editorId of [
      "figcraft",
      "photocraft",
      "filmcraft",
      "effectcraft",
      "gridcraft",
      "deckcraft",
      "wordcraft",
      "notecraft",
      "mailcraft",
      "lightcraft",
      "designcraft",
      "cadcraft",
      "pdfcraft",
    ] as const) {
      const pin = artcraftPins.find((p) => p.id === editorId);
      if (!pin) continue;
      const sourceVer = editorSourceVersion(editorSourcesSrc, editorId);
      if (sourceVer && sourceVer !== pin.version) {
        add(
          editorId,
          `editorSources.ts pins ${sourceVer} while artcraftCatalog pins ${pin.version}.`,
        );
      }
    }
  }

  const guardSrc = readIfExists("scripts/brand-url-guard.mjs");
  if (guardSrc && !guardSrc.includes(`@${t3Pin.revision}`)) {
    add(
      "t3",
      `scripts/brand-url-guard.mjs GUEST_PIN does not match t3Guest.revision ${t3Pin.revision}.`,
    );
  }

  return issues;
}

async function sha256File(filePath: string): Promise<string> {
  const hash = NodeCrypto.createHash("sha256");
  await NodeStreamPromises.pipeline(NodeFS.createReadStream(filePath), hash);
  return hash.digest("hex");
}

async function downloadFile(url: string, targetPath: string): Promise<string> {
  const response = await fetch(url, {
    credentials: "omit",
    signal: AbortSignal.timeout(180_000),
  });
  if (!response.ok || !response.body) {
    throw new Error(`Download failed (${response.status}) for ${url}`);
  }
  let bytes = 0;
  await NodeStreamPromises.pipeline(
    response.body,
    async function* (stream) {
      for await (const chunk of stream) {
        bytes += chunk.byteLength;
        if (bytes > MAX_ARCHIVE_BYTES)
          throw new Error(`Archive exceeds ${MAX_ARCHIVE_BYTES} bytes.`);
        yield chunk;
      }
    },
    NodeFS.createWriteStream(targetPath, { flags: "wx", mode: 0o600 }),
  );
  return sha256File(targetPath);
}

async function verifyWebArchive(
  id: string,
  archivePath: string,
  expectedSha256: string,
): Promise<{ actualSha256: string; issues: string[] }> {
  const issues: string[] = [];
  const actualSha256 = await sha256File(archivePath);
  if (expectedSha256 && actualSha256 !== expectedSha256) {
    issues.push(`archive SHA-256 mismatch: expected ${expectedSha256}, got ${actualSha256}.`);
  }
  const tar = archivePath.endsWith(".tar.gz");
  const program = tar ? "/usr/bin/tar" : "/usr/bin/unzip";
  const { stdout } = await execFile(program, [tar ? "-tzf" : "-Z1", archivePath], {
    maxBuffer: 8 * 1024 * 1024,
  });
  const entries = stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (entries.length === 0 || entries.length > 10_000) {
    issues.push(`Unexpected archive entry count (${entries.length}).`);
  }
  for (const name of entries) {
    if (name.startsWith("/") || name.split("/").includes("..")) {
      issues.push(`Unsafe relative path in archive: ${name}`);
      break;
    }
  }
  const roots = entries.includes("index.html")
    ? ["index.html"]
    : entries.filter((name) => /^[^/]+\/index\.html$/.test(name));
  if (roots.length !== 1) {
    issues.push(`Expected 1 root index.html entry, found ${roots.length}.`);
  } else {
    const { stdout: html } = await execFile(
      program,
      tar ? ["-xOzf", archivePath, "--", roots[0]!] : ["-p", archivePath, roots[0]!],
      {
        maxBuffer: 4 * 1024 * 1024,
      },
    );
    const expectedCanvas = EXPECTED_CANVAS_IDS[id];
    if (expectedCanvas) {
      if (!html.includes(expectedCanvas)) {
        issues.push(`Entry ${roots[0]} does not contain expected #${expectedCanvas}.`);
      }
    } else if (!/<canvas\b[^>]*\bid=["'][^"']+["']/i.test(html)) {
      issues.push(`Entry ${roots[0]} is missing a <canvas id="..."> anchor.`);
    }
  }
  const hasLicense = entries.some((name) => /(?:^|\/)LICENSE(?:-MIT|-APACHE)?$/i.test(name));
  if (!hasLicense) {
    issues.push("Archive does not bundle a LICENSE file.");
  }
  return { actualSha256, issues };
}

async function verifyT3Tarball(
  tarPath: string,
  expectedArchiveHash: string,
): Promise<{
  archiveHash: string;
  executableHash: string;
  clientHash: string;
  issues: string[];
}> {
  const issues: string[] = [];
  const archiveHash = await sha256File(tarPath);
  if (expectedArchiveHash && archiveHash !== expectedArchiveHash) {
    issues.push(`Archive SHA-256 mismatch: expected ${expectedArchiveHash}, got ${archiveHash}.`);
  }
  const extractDir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "t3-tar-verify-"));
  try {
    await execFile("/usr/bin/tar", ["-xf", tarPath, "--strip-components=1", "-C", extractDir], {
      timeout: 90_000,
      env: { PATH: "/usr/bin:/bin" },
    });
    const execPath = NodePath.join(extractDir, "t3");
    const clientPath = NodePath.join(extractDir, "client", "index.html");
    for (const required of [execPath, clientPath, NodePath.join(extractDir, "node_modules")]) {
      if (!NodeFS.existsSync(required)) {
        issues.push(`Missing required T3 runtime path: ${NodePath.relative(extractDir, required)}`);
      }
    }
    const executableHash = NodeFS.existsSync(execPath) ? await sha256File(execPath) : "";
    const clientHash = NodeFS.existsSync(clientPath) ? await sha256File(clientPath) : "";
    return { archiveHash, executableHash, clientHash, issues };
  } finally {
    await NodeFSP.rm(extractDir, { recursive: true, force: true });
  }
}

function resolveGitHubToken(): string | undefined {
  if (process.env.GITHUB_TOKEN) return process.env.GITHUB_TOKEN;
  if (process.env.GH_TOKEN) return process.env.GH_TOKEN;
  try {
    const out = NodeChildProcess.execFileSync("gh", ["auth", "token"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 5_000,
    }).trim();
    return out || undefined;
  } catch {
    return undefined;
  }
}

async function fetchJson<T>(url: string, headers: Record<string, string>): Promise<T> {
  const response = await fetch(url, { headers, signal: AbortSignal.timeout(20_000) });
  if (!response.ok) {
    throw new Error(`GitHub API request failed (${response.status}) for ${url}`);
  }
  return (await response.json()) as T;
}

export async function runRefresh(options: {
  readonly repoRoot: string;
  readonly apps: readonly string[] | "all";
  readonly write: boolean;
  readonly verifyArchives: boolean;
}): Promise<{ entries: AuditEntry[]; ok: boolean }> {
  const catalogPath = NodePath.join(options.repoRoot, "agent-native/shell/artcraftCatalog.ts");
  const t3Path = NodePath.join(options.repoRoot, "agent-native/shell/t3Guest.ts");
  let catalogSrc = await NodeFSP.readFile(catalogPath, "utf8");
  let t3Src = await NodeFSP.readFile(t3Path, "utf8");

  const artcraftPins = parseArtcraftCatalog(catalogSrc);
  const t3Pin = parseT3Guest(t3Src);
  const consistency = checkPinConsistency(options.repoRoot, artcraftPins, t3Pin);

  const selectedIds =
    options.apps === "all" ? [...artcraftPins.map((p) => p.id), "t3"] : [...options.apps];

  const token = resolveGitHubToken();
  const headers: Record<string, string> = {
    Accept: "application/vnd.github+json",
    "User-Agent": "agent-native-upstream-refresh",
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };

  const entries: AuditEntry[] = [];
  const tempRoot =
    options.verifyArchives || options.write
      ? await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "upstream-refresh-"))
      : undefined;

  try {
    for (const id of selectedIds) {
      if (id === "t3") {
        const [repoMeta, releases] = await Promise.all([
          fetchJson<{ license?: { spdx_id?: string | null } | null }>(
            `https://api.github.com/repos/${t3Pin.repo}`,
            headers,
          ),
          fetchJson<GitHubRelease[]>(
            `https://api.github.com/repos/${t3Pin.repo}/releases?per_page=15`,
            headers,
          ),
        ]);
        const license = repoMeta.license?.spdx_id ?? "NONE";
        const licenseOk = verifyLicenseSpdx(license);
        const latest = selectLatestStableRelease(releases, /^t3-.*-darwin-arm64\.tar\.gz$/);
        const issues = [...(consistency.get("t3") ?? [])];
        if (!latest) {
          issues.push("No stable darwin-arm64 release found upstream.");
          entries.push({
            id: "t3",
            repo: t3Pin.repo,
            license,
            licenseOk,
            pinnedVersion: t3Pin.version,
            latestStableVersion: "NONE",
            pinnedSha256: t3Pin.archiveHash,
            latestSha256: "",
            publishedAt: "",
            upToDate: false,
            digestMatches: false,
            compatibilityIssues: issues,
          });
          continue;
        }
        let latestSha = latest.asset.digest?.replace(/^sha256:/, "") ?? "";
        const sumsAsset = latest.release.assets.find((a) => a.name === "SHA256SUMS");
        if (sumsAsset) {
          const sumsRes = await fetch(sumsAsset.browser_download_url, {
            signal: AbortSignal.timeout(20_000),
          });
          if (sumsRes.ok) {
            const sums = parseSha256Sums(await sumsRes.text());
            const fromSums = sums.get(latest.asset.name);
            if (fromSums) {
              if (latestSha && latestSha !== fromSums) {
                issues.push(
                  `GitHub digest (${latestSha}) disagrees with SHA256SUMS (${fromSums}).`,
                );
              }
              latestSha = fromSums;
            }
          }
        }
        if (!SHA256_RE.test(latestSha)) {
          issues.push("Could not verify upstream SHA-256 digest.");
        }
        let archiveVerified: boolean | undefined;
        let updated = false;
        let resolvedExecHash: string = t3Pin.executableHash;
        let resolvedClientHash: string = t3Pin.clientHash;
        if (
          tempRoot &&
          (options.verifyArchives ||
            (options.write &&
              (t3Pin.version !== latest.version || t3Pin.archiveHash !== latestSha)))
        ) {
          const tarPath = NodePath.join(tempRoot, latest.asset.name);
          await downloadFile(latest.asset.browser_download_url, tarPath);
          const verified = await verifyT3Tarball(tarPath, latestSha);
          issues.push(...verified.issues);
          if (t3Pin.version === latest.version) {
            if (verified.executableHash !== t3Pin.executableHash) {
              issues.push(
                `Pinned executableHash mismatch: expected ${t3Pin.executableHash}, got ${verified.executableHash}.`,
              );
            }
            if (verified.clientHash !== t3Pin.clientHash) {
              issues.push(
                `Pinned clientHash mismatch: expected ${t3Pin.clientHash}, got ${verified.clientHash}.`,
              );
            }
          }
          resolvedExecHash = verified.executableHash;
          resolvedClientHash = verified.clientHash;
          archiveVerified = verified.issues.length === 0;
          await NodeFSP.rm(tarPath, { force: true });
        }
        if (
          options.write &&
          licenseOk &&
          issues.length === 0 &&
          (t3Pin.version !== latest.version ||
            t3Pin.archiveHash !== latestSha ||
            t3Pin.executableHash !== resolvedExecHash ||
            t3Pin.clientHash !== resolvedClientHash)
        ) {
          t3Src = updateT3GuestSource(t3Src, {
            version: latest.version,
            archiveHash: latestSha,
            executableHash: resolvedExecHash,
            clientHash: resolvedClientHash,
          });
          await NodeFSP.writeFile(t3Path, t3Src, "utf8");
          updated = true;
        }
        const upToDate = updated || t3Pin.version === latest.version;
        const digestMatches = updated || t3Pin.archiveHash === latestSha;
        entries.push({
          id: "t3",
          repo: t3Pin.repo,
          license,
          licenseOk,
          pinnedVersion: updated ? latest.version : t3Pin.version,
          latestStableVersion: latest.version,
          pinnedSha256: updated ? latestSha : t3Pin.archiveHash,
          latestSha256: latestSha,
          publishedAt: latest.release.published_at?.slice(0, 10) ?? "",
          upToDate,
          digestMatches,
          ...(archiveVerified !== undefined ? { archiveVerified } : {}),
          compatibilityIssues: issues,
          ...(updated ? { updated } : {}),
        });
        continue;
      }

      const pin = artcraftPins.find((p) => p.id === id);
      if (!pin) throw new Error(`Unknown app id "${id}".`);

      const [repoMeta, releases] = await Promise.all([
        fetchJson<{ license?: { spdx_id?: string | null } | null }>(
          `https://api.github.com/repos/${pin.repo}`,
          headers,
        ),
        fetchJson<GitHubRelease[]>(
          `https://api.github.com/repos/${pin.repo}/releases?per_page=15`,
          headers,
        ),
      ]);
      const license = repoMeta.license?.spdx_id ?? "NONE";
      const licenseOk = verifyLicenseSpdx(license);
      const latest = selectLatestStableRelease(releases, /-web-.*\.(?:zip|tar\.gz)$/);
      const issues = [...(consistency.get(id) ?? [])];
      if (!latest) {
        issues.push("No stable web release found upstream.");
        entries.push({
          id,
          repo: pin.repo,
          license,
          licenseOk,
          pinnedVersion: pin.version,
          latestStableVersion: "NONE",
          pinnedSha256: pin.sha256,
          latestSha256: "",
          publishedAt: "",
          upToDate: false,
          digestMatches: false,
          compatibilityIssues: issues,
        });
        continue;
      }
      const latestSha = latest.asset.digest?.replace(/^sha256:/, "") ?? "";
      let archiveVerified: boolean | undefined;
      let resolvedSha = latestSha;
      if (
        tempRoot &&
        (options.verifyArchives ||
          (options.write && (pin.version !== latest.version || pin.sha256 !== latestSha)))
      ) {
        const archivePath = NodePath.join(tempRoot, latest.asset.name);
        await downloadFile(latest.asset.browser_download_url, archivePath);
        const verified = await verifyWebArchive(id, archivePath, latestSha);
        issues.push(...verified.issues);
        resolvedSha = verified.actualSha256;
        archiveVerified = verified.issues.length === 0;
        await NodeFSP.rm(archivePath, { force: true });
      }
      if (!SHA256_RE.test(resolvedSha)) {
        issues.push("Could not verify upstream archive SHA-256 digest.");
      }
      let updated = false;
      if (
        options.write &&
        licenseOk &&
        issues.length === 0 &&
        (pin.version !== latest.version ||
          pin.sha256 !== resolvedSha ||
          pin.url !== latest.asset.browser_download_url)
      ) {
        catalogSrc = updateArtcraftEntry(catalogSrc, id, {
          version: latest.version,
          url: latest.asset.browser_download_url,
          sha256: resolvedSha,
        });
        await NodeFSP.writeFile(catalogPath, catalogSrc, "utf8");
        updated = true;
      }
      const upToDate = updated || pin.version === latest.version;
      const digestMatches = updated || pin.sha256 === resolvedSha;
      entries.push({
        id,
        repo: pin.repo,
        license,
        licenseOk,
        pinnedVersion: updated ? latest.version : pin.version,
        latestStableVersion: latest.version,
        pinnedSha256: updated ? resolvedSha : pin.sha256,
        latestSha256: resolvedSha,
        publishedAt: latest.release.published_at?.slice(0, 10) ?? "",
        upToDate,
        digestMatches,
        ...(archiveVerified !== undefined ? { archiveVerified } : {}),
        compatibilityIssues: issues,
        ...(updated ? { updated } : {}),
      });
    }
  } finally {
    if (tempRoot) await NodeFSP.rm(tempRoot, { recursive: true, force: true });
  }

  const ok = entries.every(
    (entry) =>
      entry.licenseOk &&
      entry.upToDate &&
      entry.digestMatches &&
      entry.compatibilityIssues.length === 0 &&
      entry.archiveVerified !== false,
  );
  return { entries, ok };
}

async function main() {
  const args = process.argv.slice(2);
  const write = args.includes("--write");
  const json = args.includes("--json");
  const verifyArchives = args.includes("--verify-archives");
  const all = args.includes("--all");
  const appIndex = args.indexOf("--app");
  const apps = all
    ? ("all" as const)
    : appIndex >= 0 && args[appIndex + 1]
      ? args[appIndex + 1]!.split(",")
          .map((v) => v.trim())
          .filter(Boolean)
      : [...CURATED_DEFAULT_APPS];

  const repoRoot = NodePath.resolve(NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)), "..");
  const result = await runRefresh({ repoRoot, apps, write, verifyArchives });

  if (json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    for (const entry of result.entries) {
      const status =
        entry.licenseOk &&
        entry.upToDate &&
        entry.digestMatches &&
        entry.compatibilityIssues.length === 0 &&
        entry.archiveVerified !== false
          ? entry.updated
            ? "UPDATED"
            : "OK"
          : "DRIFT";
      console.log(
        `${entry.id.padEnd(16)} ${status.padEnd(8)} ${entry.license.padEnd(11)} ${entry.pinnedVersion} -> ${entry.latestStableVersion} (${entry.publishedAt}) sha=${entry.digestMatches ? "match" : "MISMATCH"}${entry.archiveVerified !== undefined ? ` archive=${entry.archiveVerified ? "ok" : "FAIL"}` : ""}`,
      );
      for (const issue of entry.compatibilityIssues) {
        console.error(`  ! ${entry.id}: ${issue}`);
      }
    }
  }
  process.exit(result.ok ? 0 : 1);
}

if (process.argv[1] && NodeURL.pathToFileURL(process.argv[1]).href === import.meta.url) {
  await main();
}
