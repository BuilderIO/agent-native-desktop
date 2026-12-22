// oxlint-disable effecttsgo/node-builtin-import -- Reads an untrusted checkout with no-follow, size-limited file access.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

// Optional and advisory: every field may be left out and unknown fields are ignored. Paths are relative to the repository root.
export const manifestFile = "agent-native.json";

const limits = {
  manifest: 16 * 1024,
  image: 512 * 1024,
  recipe: 16 * 1024,
  readme: 64 * 1024,
  patch: 2 * 1024 * 1024,
  name: 80,
  description: 500,
  path: 200,
  depth: 8,
} as const;
const pngSignature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export function exportManifest(listing: { name: string; description: string }) {
  return Buffer.from(
    `${JSON.stringify(
      {
        version: 1,
        ...listing,
        icon: "icon.png",
        tiles: ["tile-1.png", "tile-2.png"],
        recipe: "app.yaml",
      },
      null,
      2,
    )}\n`,
  );
}

// Names reach the agent prompt, so each segment is plain ASCII with no leading dot (no `.`, `..` or `.git`).
const segment = /^[A-Za-z0-9_][A-Za-z0-9._-]*$/;

function relativeParts(value: unknown) {
  if (typeof value !== "string" || !value || value.length > limits.path) return undefined;
  const parts = value.split("/");
  return parts.length <= limits.depth && parts.every((part) => segment.test(part))
    ? parts
    : undefined;
}

async function readInside(root: string, parts: readonly string[], limit: number) {
  let path = root;
  for (const part of parts.slice(0, -1)) {
    path = NodePath.join(path, part);
    if (!(await NodeFSP.lstat(path)).isDirectory()) throw new Error("Not a folder.");
  }
  path = NodePath.join(path, parts.at(-1)!);
  const info = await NodeFSP.lstat(path);
  if (!info.isFile() || info.nlink !== 1 || info.size > limit) throw new Error("Not usable.");
  const { O_RDONLY, O_NOFOLLOW, O_NONBLOCK } = NodeFSP.constants;
  const handle = await NodeFSP.open(path, O_RDONLY | (O_NOFOLLOW ?? 0) | (O_NONBLOCK ?? 0));
  try {
    const opened = await handle.stat();
    if (opened.ino !== info.ino || opened.dev !== info.dev || opened.size !== info.size)
      throw new Error("Changed while opening.");
    const bytes = await handle.readFile();
    if (bytes.length !== info.size) throw new Error("Changed while reading.");
    return bytes;
  } finally {
    await handle.close();
  }
}

function isText(bytes: Buffer) {
  try {
    return !new TextDecoder("utf-8", { fatal: true }).decode(bytes).includes("\0");
  } catch {
    return false;
  }
}

const pngEnd = Buffer.from("0000000049454e44ae426082", "hex");
// The trailer rejects an image that is still being written, or whose write was cut off.
export const isPng = (bytes: Buffer) =>
  bytes.subarray(0, pngSignature.length).equals(pngSignature) &&
  bytes.subarray(-pngEnd.length).equals(pngEnd);

function label(value: unknown, max: number) {
  return typeof value === "string" && value.trim() && value.length <= max && !/\p{Cc}/u.test(value)
    ? value.trim()
    : undefined;
}

export interface RepoManifest {
  // Keyed by the workspace listing file each one becomes: icon.png, tile-1.png, tile-2.png, app.yaml, listing.json.
  files: Map<string, Buffer>;
  // Checked paths of files that stay in the checkout as untrusted data and are never applied or run.
  readme?: string;
  patch?: string;
  // Manifest fields that were ignored because they were unsafe, oversize or malformed.
  skipped: string[];
}

/** Returns undefined when the repository has no manifest. A bad entry is skipped; it never fails the import. */
export async function readManifest(root: string): Promise<RepoManifest | undefined> {
  if (!(await NodeFSP.lstat(NodePath.join(root, manifestFile)).catch(() => undefined)))
    return undefined;
  const result: RepoManifest = { files: new Map(), skipped: [] };
  let raw: Record<string, unknown>;
  try {
    const bytes = await readInside(root, [manifestFile], limits.manifest);
    const parsed: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("Invalid.");
    raw = parsed as Record<string, unknown>;
  } catch {
    result.skipped.push(manifestFile);
    return result;
  }
  if (raw.version !== undefined && raw.version !== 1) {
    result.skipped.push("version");
    return result;
  }

  async function take(value: unknown, limit: number, accept: (bytes: Buffer) => boolean) {
    const parts = relativeParts(value);
    if (!parts) return undefined;
    const bytes = await readInside(root, parts, limit).catch(() => undefined);
    return bytes?.length && accept(bytes) ? bytes : undefined;
  }
  const field = async (name: string, value: unknown, limit: number, accept: typeof isText) => {
    if (value === undefined) return undefined;
    const bytes = await take(value, limit, accept);
    if (!bytes) result.skipped.push(name);
    return bytes;
  };

  const icon = await field("icon", raw.icon, limits.image, isPng);
  if (icon) result.files.set("icon.png", icon);
  if (raw.tiles !== undefined) {
    const tiles = Array.isArray(raw.tiles) && raw.tiles.length === 2 ? raw.tiles : [];
    const loaded = await Promise.all(tiles.map((tile) => take(tile, limits.image, isPng)));
    if (loaded[0] && loaded[1]) {
      result.files.set("tile-1.png", loaded[0]);
      result.files.set("tile-2.png", loaded[1]);
    } else result.skipped.push("tiles");
  }
  const recipe = await field("recipe", raw.recipe, limits.recipe, isText);
  if (recipe) result.files.set("app.yaml", recipe);
  for (const [name, limit] of [
    ["readme", limits.readme],
    ["patch", limits.patch],
  ] as const) {
    if (await field(name, raw[name], limit, isText)) result[name] = raw[name] as string;
  }
  if (raw.name !== undefined || raw.description !== undefined) {
    const name = label(raw.name, limits.name);
    const description = label(raw.description, limits.description);
    if (name && description)
      result.files.set("listing.json", Buffer.from(JSON.stringify({ name, description })));
    else result.skipped.push("name and description");
  }
  return result;
}
