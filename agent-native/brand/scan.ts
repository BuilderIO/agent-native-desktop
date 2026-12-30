import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeModule from "node:module";
import * as NodeURL from "node:url";
import { brand, isBrandTextFile } from "./brand.ts";

const require = NodeModule.createRequire(
  new URL("../../scripts/build-desktop-artifact.ts", import.meta.url),
);
const asar = require("@electron/asar") as typeof import("@electron/asar");
const rules: [string, RegExp][] = [
  [
    "product copy (title/menu/About)",
    /Agent-Native T3 Proof|T3 Code(?: (?:Nightly|Beta|Desktop|Web))?/g,
  ],
  ["old or proof bundle identity", /com\.agentnative\.(?:desktop|t3proof)|com\.t3tools\.t3code/g],
  [
    "upstream or old update URL",
    /https?:\\?\/\\?\/(?:www\.)?(?:t3\.codes|agent-native\.com)\\?\/[^\s"'<>]*?(?:update|releases)[^\s"'<>]*/gi,
  ],
  ["upstream cloud endpoint (requires feature inventory)", /(?:app|clerk|preview)\.t3\.codes/g],
];
const notice = (p: string) =>
  /(?:^|\/)(?:licen[cs]e[^/]*|notice[^/]*|third[-_ ]party[^/]*)(?:\/|$)/i.test(p);
const textFile = /\.(?:c?js|mjs|json|html|css|xml|plist|yml|yaml|desktop|txt)$/i;
export type Finding = { path: string; rule: string; count: number };
export async function scan(root: string): Promise<Finding[]> {
  const findings: Finding[] = [];
  const inspect = (name: string, data: Buffer) => {
    if (
      notice(name) ||
      !textFile.test(name) ||
      name.endsWith(".map") ||
      !isBrandTextFile(name, data)
    )
      return;
    const text = data.toString("utf8").split(brand.credit).join("");
    for (const [rule, regex] of rules) {
      const count = [...text.matchAll(regex)].length;
      if (count) findings.push({ path: name, rule, count });
    }
  };
  async function walk(full: string, rel: string) {
    const info = await NodeFSP.stat(full);
    if (info.isDirectory()) {
      for (const e of await NodeFSP.readdir(full, { withFileTypes: true })) {
        if (e.isSymbolicLink() || e.name === "node_modules" || e.name === "_CodeSignature")
          continue;
        await walk(NodePath.join(full, e.name), NodePath.join(rel, e.name));
      }
    } else if (full.endsWith(".asar")) {
      for (const entry of asar.listPackage(full)) {
        const name = entry.replace(/^[/\\]/, "");
        if (!textFile.test(name) || notice(name) || name.endsWith(".map")) continue;
        const item = asar.statFile(full, name);
        if (item.files || item.link || item.unpacked) continue;
        inspect(`${rel}/${name}`, asar.extractFile(full, name));
      }
    } else {
      if (NodePath.basename(full) === "app-update.yml")
        findings.push({
          path: rel,
          rule: "update configuration present; S2 has no feed",
          count: 1,
        });
      if (
        NodePath.basename(full) === "icon.icns" &&
        (await hashFile(full)) ===
          "667bbf13195e955f9e136fb3d20f5603931f577d5923a18b3263fdbe87a7c8d9"
      )
        findings.push({ path: rel, rule: "proof app icon remains", count: 1 });
      inspect(rel, await NodeFSP.readFile(full));
    }
  }
  await walk(root, NodePath.basename(root));
  const plist = NodePath.join(root, "Contents/Info.plist");
  try {
    const data = await NodeFSP.readFile(plist, "utf8");
    const manifestPath = new URL("./assets.manifest.json", import.meta.url);
    const manifest = JSON.parse(await NodeFSP.readFile(manifestPath, "utf8"));
    const expected = manifest.assets?.["icon.icns"];
    if (typeof expected !== "string" || !/^[a-f0-9]{64}$/.test(expected))
      throw new Error("Invalid pinned icon digest");
    if ((await hashFile(NodePath.join(root, "Contents/Resources/icon.icns"))) !== expected)
      findings.push({
        path: "Contents/Resources/icon.icns",
        rule: "packaged icon differs from pinned Agent-Native artwork",
        count: 1,
      });
    if (!data.includes(brand.appId))
      findings.push({
        path: "Contents/Info.plist",
        rule: `missing bundle identity ${brand.appId}`,
        count: 1,
      });
    if (!data.includes(brand.scheme))
      findings.push({
        path: "Contents/Info.plist",
        rule: `missing scheme ${brand.scheme}`,
        count: 1,
      });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
  }
  return findings;
}
export async function hashFile(file: string) {
  return NodeCrypto.createHash("sha256")
    .update(await NodeFSP.readFile(file))
    .digest("hex");
}
if (
  process.argv[1] &&
  NodePath.resolve(process.argv[1]) === NodeURL.fileURLToPath(import.meta.url)
) {
  const root = process.argv[2];
  if (!root) throw new Error("Usage: node scan.ts /absolute/payload/path");
  const findings = await scan(root);
  console.log(JSON.stringify({ root, findings }, null, 2));
  if (findings.length) process.exitCode = 1;
}
