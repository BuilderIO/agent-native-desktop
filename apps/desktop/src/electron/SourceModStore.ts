// @effect-diagnostics nodeBuiltinImport:off -- Catalog files require exclusive creation and bounded, no-follow reads.
import { readModPackage } from "../../../../agent-native/upstream/packages/mods/desktop/modPackage.ts";
import { directory } from "./ModDirectory.ts";
import { lastProject } from "./PackagedT3.ts";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import {
  extractPatchFiles,
  validateSourceModPackage,
  type SourceModPackage,
} from "./SourceModPackage.ts";

export { directory };

export type SourceMod = SourceModPackage & { readonly app: "t3" };

const maxBytes = 4 * 1024 * 1024;
const suffix = ".t3mod.json";
const t3Filters = [{ name: "T3 source mod", extensions: ["json"] }];
const editorFilters = [{ name: "Source mod", extensions: ["json"] }];

function makeDialogs(filters: { name: string; extensions: string[] }[]) {
  return {
    async save(defaultPath: string) {
      const { dialog } = await import("electron");
      const result = await dialog.showSaveDialog({
        title: "Export source mod",
        defaultPath,
        filters,
      });
      return result.canceled ? undefined : result.filePath;
    },
    async open() {
      const { dialog } = await import("electron");
      const result = await dialog.showOpenDialog({
        title: "Import source mod",
        properties: ["openFile", "noResolveAliases"],
        filters,
      });
      return result.canceled ? undefined : result.filePaths[0];
    },
  };
}

const t3Dialogs = makeDialogs(t3Filters);
const editorDialogs = makeDialogs(editorFilters);

// Match SourceEditions' regular web files. Consume each hunk, including its line counts.
export function validPatch(patch: string) {
  return extractPatchFiles("t3", patch) !== undefined;
}

export function validate(value: unknown): SourceMod {
  return validateSourceModPackage(value, { expectedApp: "t3" }) as SourceMod;
}

export async function readJson(file: string, limit = maxBytes): Promise<unknown> {
  const info = await NodeFSP.lstat(file);
  if (!info.isFile() || info.nlink !== 1 || info.size > limit) throw new Error("Invalid mod file");
  const { O_RDONLY, O_NOFOLLOW, O_NONBLOCK } = NodeFSP.constants;
  await using handle = await NodeFSP.open(file, O_RDONLY | (O_NOFOLLOW ?? 0) | (O_NONBLOCK ?? 0));
  const opened = await handle.stat();
  if (
    !opened.isFile() ||
    opened.ino !== info.ino ||
    opened.dev !== info.dev ||
    opened.size !== info.size
  )
    throw new Error("Mod file changed");
  const data = Buffer.alloc(info.size + 1);
  const { bytesRead } = await handle.read(data);
  if (bytesRead !== info.size) throw new Error("Mod file changed");
  try {
    return JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(data.subarray(0, bytesRead)),
    );
  } catch (cause) {
    throw new Error("Expected a UTF-8 JSON mod file.", { cause });
  }
}

// Folder submissions remain untrusted and go through the same app-specific
// validation and review as the older single-file exports.
export async function readSourceModFile(file: string) {
  const root = await directory(NodePath.dirname(file));
  const value = await readJson(file);
  if (
    NodePath.basename(file) !== "mod.json" ||
    !value ||
    typeof value !== "object" ||
    !("schemaVersion" in value)
  )
    return value;
  const { manifest, patch, readme } = readModPackage(root);
  if (manifest.kind !== "source" || manifest.defaultOn) throw new Error("Expected a source mod");
  return {
    version: 1,
    app: manifest.app,
    base: manifest.base,
    name: manifest.title,
    instructions: manifest.metadata?.intent ?? manifest.description,
    context: readme,
    author: manifest.author,
    patch,
  };
}

function filename(prefix: string, nameInput: string) {
  const name = nameInput.trim().toLowerCase();
  const slug = name.replace(/[^a-z0-9]+/g, "-").slice(0, 48);
  return `${prefix}-${slug}-${NodeCrypto.createHash("sha256").update(name).digest("hex").slice(0, 12)}${suffix}`;
}

async function writeNew(path: string, mod: SourceModPackage) {
  await directory(NodePath.dirname(path));
  try {
    await NodeFSP.writeFile(path, JSON.stringify(mod), {
      flag: "wx",
      mode: 0o600,
    });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST")
      throw new Error("A file with that name already exists. Choose a different name.", {
        cause: error,
      });
    throw error;
  }
}

export function createSourceModStore(picker: Partial<typeof t3Dialogs> = {}) {
  const { open, save } = { ...t3Dialogs, ...picker };
  return {
    list: (): SourceMod[] => [{ ...lastProject }],
    async exportFile(input: SourceMod) {
      const mod = validate(input);
      const file = await save(filename("mod", mod.name));
      if (!file) return false;
      await writeNew(file, mod);
      return true;
    },
    async importFile() {
      const file = await open();
      if (!file) return;
      return validate(await readSourceModFile(file));
    },
  };
}

// Managed editors share the same portable package as T3; only the file dialogs and app id differ.
export function createEditorModFile(picker: Partial<typeof editorDialogs> = {}) {
  const { open, save } = { ...editorDialogs, ...picker };
  return {
    async exportFile(id: string, input: unknown) {
      const mod = validateSourceModPackage(input, { expectedApp: id as SourceModPackage["app"] });
      const file = await save(filename(mod.app, mod.name));
      if (!file) return false;
      await writeNew(file, mod);
      return true;
    },
    async importFile(id: string) {
      const file = await open();
      if (!file) return;
      return validateSourceModPackage(await readSourceModFile(file), {
        expectedApp: id as SourceModPackage["app"],
      });
    },
  };
}
