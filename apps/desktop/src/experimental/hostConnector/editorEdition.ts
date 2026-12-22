// oxlint-disable effecttsgo/node-builtin-import -- Experimental host connector reads saved editor editions from the launcher profile.
import { editorSourceById } from "@agent-native/shell/editorSources";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import { createEditorSourceEditions } from "../../electron/EditorSourceEditions.ts";

const maxPatchBytes = 2 * 1024 * 1024;
const maxListedFiles = 200;
const resourcePrefix = "agent-native://editor/";

export interface EditedFile {
  readonly path: string;
  readonly added: number;
  readonly removed: number;
}

export interface EditorEditionSummary {
  readonly appId: string;
  readonly resourceUri: string;
  // saved: a verified Kept edition. stock: no Kept edition (drafts and previews are never read).
  // unverified: a Kept edition exists but failed verification, so nothing is reported from it.
  readonly kind: "saved" | "stock" | "unverified";
  readonly editionId: string;
  readonly version?: string;
  readonly changedFiles: readonly EditedFile[];
  readonly changedFileCount: number;
  readonly changedFilesTruncated: boolean;
}

export function isEditionEditor(appId: string) {
  return editorSourceById(appId) !== undefined;
}

function editionResourceUri(appId: string, editionId: string) {
  return `${resourcePrefix}${appId}/edition/${editionId}`;
}

export function parseEditionResourceUri(uri: string) {
  const match = /^agent-native:\/\/editor\/([a-z0-9-]+)\/edition\/([A-Za-z0-9-]+)$/.exec(uri);
  return match ? { appId: match[1]!, editionId: match[2]! } : undefined;
}

export function summarizePatch(patch: string) {
  const files: EditedFile[] = [];
  let current: { path: string; added: number; removed: number } | undefined;
  let inHunk = false;
  for (const line of patch.split("\n")) {
    const header = /^diff --git a\/(.+) b\/\1$/.exec(line);
    if (header) {
      current = { path: header[1]!, added: 0, removed: 0 };
      files.push(current);
      inHunk = false;
    } else if (line.startsWith("@@ ")) inHunk = true;
    else if (current && inHunk && line.startsWith("+")) current.added++;
    else if (current && inHunk && line.startsWith("-")) current.removed++;
  }
  return files;
}

async function readPatch(editionDir: string) {
  const file = NodePath.join(editionDir, "changes.patch");
  const info = await NodeFSP.lstat(file).catch(() => undefined);
  if (!info?.isFile() || info.nlink !== 1 || info.size > maxPatchBytes) return "";
  return NodeFSP.readFile(file, "utf8");
}

async function savedEditionId(stateFile: string) {
  const raw = await NodeFSP.readFile(stateFile, "utf8").catch(() => undefined);
  if (raw === undefined) return { state: "none" as const };
  try {
    const saved = (JSON.parse(raw) as { saved?: { id?: unknown } }).saved;
    if (saved === undefined) return { state: "none" as const };
    return typeof saved.id === "string"
      ? { state: "saved" as const, id: saved.id }
      : { state: "invalid" as const };
  } catch {
    return { state: "invalid" as const };
  }
}

// Read only: reuses the managed edition checks (state schema, fingerprint) and never creates,
// builds, previews, keeps or rolls back anything. The connector process cannot see a preview
// that another process holds in memory, so only the Kept edition is ever reported.
export async function readEditorEdition(
  launcherRoot: string,
  appId: string,
): Promise<EditorEditionSummary> {
  const root = NodePath.join(launcherRoot, "editor-source");
  const base = { appId, changedFiles: [], changedFileCount: 0, changedFilesTruncated: false };
  const saved = await savedEditionId(NodePath.join(root, appId, "editions.json"));
  if (saved.state === "none") {
    return {
      ...base,
      resourceUri: editionResourceUri(appId, "stock"),
      kind: "stock",
      editionId: "stock",
    };
  }
  const active =
    saved.state === "saved" ? await createEditorSourceEditions(root).activeDist(appId) : undefined;
  if (saved.state !== "saved" || !active || active.preview || active.id !== saved.id) {
    return {
      ...base,
      resourceUri: editionResourceUri(appId, "unverified"),
      kind: "unverified",
      editionId: "unverified",
    };
  }
  const changed = summarizePatch(await readPatch(NodePath.dirname(active.dir)));
  return {
    appId,
    resourceUri: editionResourceUri(appId, active.id),
    kind: "saved",
    editionId: active.id,
    ...(active.version ? { version: active.version } : {}),
    changedFiles: changed.slice(0, maxListedFiles),
    changedFileCount: changed.length,
    changedFilesTruncated: changed.length > maxListedFiles,
  };
}
