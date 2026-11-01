import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

const ignored = new Set([".git", "node_modules", "dist", "build", ".next", ".turbo", "coverage"]);

type Extension = { path: string; id: string | null };

export function idFromKey(key: string): string {
  const digest = NodeCrypto.createHash("sha256")
    .update(Buffer.from(key, "base64"))
    .digest()
    .subarray(0, 16);
  return Array.from(digest, (byte) => String.fromCharCode(97 + (byte >> 4), 97 + (byte & 15))).join(
    "",
  );
}

export async function inventory(root: string): Promise<Extension[]> {
  const result: Extension[] = [];
  async function walk(dir: string): Promise<void> {
    for (const entry of await NodeFSP.readdir(dir, { withFileTypes: true })) {
      if (entry.isDirectory() && !ignored.has(entry.name))
        await walk(NodePath.resolve(dir, entry.name));
      if (!entry.isFile() || entry.name !== "manifest.json") continue;
      const path = NodePath.resolve(dir, entry.name);
      const manifest = JSON.parse(await NodeFSP.readFile(path, "utf8"));
      if (manifest.manifest_version !== 2 && manifest.manifest_version !== 3) continue;
      result.push({
        path: NodePath.relative(root, path).split("\\").join("/"),
        id: typeof manifest.key === "string" ? idFromKey(manifest.key) : null,
      });
    }
  }
  await walk(root);
  return result.sort((a, b) => a.path.localeCompare(b.path));
}

export function check(entries: Extension[], doc: string): string[] {
  const rows = new Map<string, string>();
  for (const match of doc.matchAll(/^\| `([^`]+)` \| `([^`]+)` \| .+ \|$/gm))
    rows.set(match[1]!, match[2]!);
  const failures: string[] = [];
  for (const entry of entries) {
    const id = rows.get(entry.path);
    if (!id) failures.push(`Missing disposition: ${entry.path}`);
    else if (entry.id && id !== entry.id)
      failures.push(`Wrong ID for ${entry.path}: expected ${entry.id}, got ${id}`);
  }
  if (!entries.length) failures.push("No extension manifests found");
  return failures;
}

if (
  process.argv[1] &&
  NodePath.resolve(process.argv[1]) === NodeURL.fileURLToPath(import.meta.url)
) {
  const root = process.argv[2];
  if (!root) {
    console.error("Usage: node check-extension-disposition.ts <labs-root> [disposition-file]");
    process.exitCode = 2;
  } else {
    try {
      const doc =
        process.argv[3] ??
        NodePath.resolve(
          NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)),
          "../DISPOSITION.md",
        );
      const entries = await inventory(NodePath.resolve(root));
      const text = await NodeFSP.readFile(doc, "utf8");
      const rows = new Map(
        Array.from(text.matchAll(/^\| `([^`]+)` \| `([^`]+)` \| .+ \|$/gm), (match) => [
          match[1],
          match[2],
        ]),
      );
      for (const entry of entries)
        console.log(
          `${entry.path}\t${entry.id ?? rows.get(entry.path) ?? "unknown (no manifest key)"}`,
        );
      const failures = check(entries, text);
      for (const failure of failures) console.error(failure);
      if (failures.length) process.exitCode = 1;
    } catch (error) {
      console.error(error);
      process.exitCode = 1;
    }
  }
}
