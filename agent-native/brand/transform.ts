import { verifyDesktopCompanion } from "../../scripts/lib/desktop-companion.ts";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import { adHocProductName, brand, isBrandTextFile, replacements } from "./brand.ts";

const assetDir = NodePath.join(NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)), "assets");
const isNotice = (p: string) =>
  /(?:^|\/)(?:licen[cs]e[^/]*|notice[^/]*|third[-_ ]party[^/]*)(?:\/|$)/i.test(p);
const textFile = /\.(?:c?js|mjs|json|html|css|xml|plist|yml|yaml|desktop|txt)$/i;

// Only the approved team GitHub feed survives branding. Any other publish shape -- an
// arbitrary URL, a different repo, credentials, or unknown keys -- is stripped to null.
const APPROVED_FEED_OWNER = "BuilderIO";
const APPROVED_FEED_REPO = "agent-native-desktop-releases";
const APPROVED_FEED_KEYS = new Set(["provider", "owner", "repo", "releaseType", "channel"]);

function resolveApprovedFeed(publish: unknown): Record<string, unknown> | null {
  if (publish === null || typeof publish !== "object" || Array.isArray(publish)) return null;
  const feed = publish as Record<string, unknown>;
  if (Object.keys(feed).some((key) => !APPROVED_FEED_KEYS.has(key))) return null;
  if (feed.provider !== "github") return null;
  if (feed.owner !== APPROVED_FEED_OWNER || feed.repo !== APPROVED_FEED_REPO) return null;
  if (feed.releaseType !== "release" && feed.releaseType !== "prerelease") return null;
  if (feed.channel !== undefined && feed.channel !== "latest" && feed.channel !== "nightly")
    return null;
  const resolved: Record<string, unknown> = {
    provider: "github",
    owner: APPROVED_FEED_OWNER,
    repo: APPROVED_FEED_REPO,
    releaseType: feed.releaseType,
  };
  if (feed.channel !== undefined) resolved.channel = feed.channel;
  return resolved;
}

export async function transformStage(root: string) {
  if ((await NodeFSP.lstat(root)).isSymbolicLink()) throw new Error("Stage must not be a symlink");
  const dir = await NodeFSP.realpath(root);
  if (
    !NodePath.isAbsolute(root) ||
    dir === NodePath.parse(dir).root ||
    dir.startsWith(`${process.cwd()}${NodePath.sep}`) ||
    dir === process.cwd()
  )
    throw new Error("Use an absolute staging directory outside the checkout");
  if ((await NodeFSP.lstat(dir)).isSymbolicLink()) throw new Error("Stage must not be a symlink");
  if (dir.endsWith(".app")) throw new Error("Never transform an assembled app");
  const stagePackage = JSON.parse(
    await NodeFSP.readFile(NodePath.join(dir, "package.json"), "utf8"),
  );
  if (!stagePackage.build || typeof stagePackage.build !== "object")
    throw new Error("Expected an electron-builder staging package");
  // In the launcher the catalog, window title and shortcut refer to a separate
  // app. Keep branding the host server and the normal desktop distribution.
  const launcher = stagePackage.build.appId === "com.agentnative.launcher.preview";
  const adHoc =
    !launcher &&
    stagePackage.build.appId !== "com.agentnative.nativeproof" &&
    stagePackage.build.mac?.identity === "-";
  const productName = adHoc ? adHocProductName : brand.name;
  const companions = new Set<string>();
  if (stagePackage.build.mac?.extendInfo?.AgentNativeLocalCompanionProtocol === 1) {
    for (const relative of [
      "apps/desktop/resources/companion/Clips.app",
      "apps/desktop/prod-resources/companion/Clips.app",
    ]) {
      const candidate = NodePath.join(dir, relative);
      try {
        await NodeFSP.access(candidate);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
        throw error;
      }
      verifyDesktopCompanion(candidate);
      companions.add(candidate);
    }
  }
  async function preflight(current: string): Promise<void> {
    if (companions.has(current)) return;
    for (const entry of await NodeFSP.readdir(current, { withFileTypes: true })) {
      if (entry.name.endsWith(".asar") || entry.name === "_CodeSignature")
        throw new Error(`Not an unsigned pre-ASAR stage: ${NodePath.join(current, entry.name)}`);
      if (entry.isDirectory() && entry.name !== "node_modules")
        await preflight(NodePath.join(current, entry.name));
    }
  }
  await preflight(dir);
  const changes: { path: string; rule: string; count: number }[] = [];
  async function walk(current: string) {
    if (companions.has(current)) return;
    for (const entry of await NodeFSP.readdir(current, { withFileTypes: true })) {
      const full = NodePath.join(current, entry.name);
      const rel = NodePath.relative(dir, full).split(NodePath.sep).join("/");
      if (
        entry.isSymbolicLink() ||
        isNotice(rel) ||
        /(?:^|\/)(?:node_modules|_CodeSignature)(?:\/|$)/.test(rel)
      )
        continue;
      if (entry.isDirectory()) {
        await walk(full);
        continue;
      }
      if (!entry.isFile() || !textFile.test(rel) || rel.endsWith(".map")) continue;
      const data = await NodeFSP.readFile(full);
      if (!isBrandTextFile(rel, data)) continue;
      let text = data.toString("utf8");
      const before = text;
      // Preserve exact credit even when embedded in a bundle.
      const credit = "Copyright (c) 2026 T3 Tools Inc.";
      const protectedCredit = brand.credit;
      const segments = text.split(protectedCredit);
      for (const [from, to] of replacements) {
        if (
          launcher &&
          from === "T3 Code" &&
          (rel.startsWith("apps/server/dist/client/") ||
            rel === "apps/desktop/dist-electron/main.cjs")
        )
          continue;
        let count = 0;
        for (let i = 0; i < segments.length; i++) {
          const segment = segments[i];
          if (segment === undefined) throw new Error("Missing branding segment");
          count += segment.split(from).length - 1;
          segments[i] = segment.split(from).join(to);
        }
        if (count) changes.push({ path: rel, rule: from, count });
      }
      text = segments.join(protectedCredit);
      if (before.includes(credit) && !text.includes(credit))
        throw new Error(`Credit changed: ${rel}`);
      if (rel === "apps/desktop/dist-electron/main.cjs") {
        const runtimeScheme = 'process.env.AGENT_NATIVE_PROOF_MODE === "1" ? "agent-native-proof"';
        const count = text.split(runtimeScheme).length - 1;
        if (count !== 2) throw new Error(`Expected two runtime protocol seams, found ${count}`);
        text = text
          .split(runtimeScheme)
          .join(`process.env.AGENT_NATIVE_PROOF_MODE === "1" ? "${brand.scheme}"`);
        changes.push({ path: rel, rule: "runtime protocol identity", count });
      }
      if (rel === "package.json") {
        const pkg = JSON.parse(text);
        pkg.productName = productName;
        if (pkg.build) {
          pkg.build.appId = brand.appId;
          pkg.build.productName = productName;
          // Keep the executable (and so MacOS/Agent-Native paths) while the bundle, helpers and
          // CFBundleName carry the ad-hoc product name.
          if (adHoc) pkg.build.mac = { ...pkg.build.mac, executableName: brand.name };
          pkg.build.artifactName = "Agent-Native-${version}-${arch}.${ext}";
          pkg.build.extraMetadata = { ...pkg.build.extraMetadata, productName };
          pkg.build.publish = resolveApprovedFeed(pkg.build.publish);
          pkg.build.protocols = [{ name: brand.name, schemes: [brand.scheme] }];
          for (const platform of ["mac", "linux", "win"]) {
            if (pkg.build[platform]?.protocols) {
              pkg.build[platform].protocols = pkg.build[platform].protocols.map(
                (protocol: { name: string; schemes: string[] }) =>
                  protocol.schemes.some((scheme) =>
                    [
                      "t3code",
                      "t3code-dev",
                      "agent-native-proof",
                      "agentnative",
                      brand.scheme,
                    ].includes(scheme),
                  )
                    ? { ...protocol, name: brand.name, schemes: [brand.scheme] }
                    : protocol,
              );
            }
          }
        }
        text = `${JSON.stringify(pkg, null, 2)}\n`;
        changes.push({
          path: rel,
          rule:
            pkg.build.publish === null
              ? "packaging identity and no feed"
              : "packaging identity and approved feed",
          count: 1,
        });
      }
      if (text !== before) await NodeFSP.writeFile(full, text);
    }
  }
  await walk(dir);
  for (const companion of companions) verifyDesktopCompanion(companion);
  // This asset is a PNG; do not put its bytes into ICO/ICNS slots.
  const icon = NodePath.join(dir, "apps/server/dist/client/favicon.png");
  try {
    if ((await NodeFSP.lstat(icon)).isFile()) {
      await NodeFSP.cp(NodePath.join(assetDir, "favicon.png"), icon);
      changes.push({ path: NodePath.relative(dir, icon), rule: "favicon asset", count: 1 });
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  return changes;
}

if (
  process.argv[1] &&
  NodePath.resolve(process.argv[1]) === NodeURL.fileURLToPath(import.meta.url)
) {
  const root = process.argv[2];
  if (!root) throw new Error("Usage: node transform.ts /absolute/staging/path");
  console.log(JSON.stringify(await transformStage(root), null, 2));
}
