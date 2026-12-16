// @effect-diagnostics nodeBuiltinImport:off -- Catalog files require exclusive creation and bounded, no-follow reads.
import { t3Guest } from "@agent-native/shell/t3Guest";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import {
  extractPatchFiles,
  formatModPackageMarkdown,
  sourceModIdentity,
  sourceModKey,
  validateSourceModPackage,
  type SourceModPackage,
} from "./SourceModPackage.ts";
import {
  applyComposedTree,
  buildModAdaptationBrief,
  composeSourceMods,
  resolveModAdaptationModel,
  rollbackWorkspaceTree,
  verifyAdaptedWorkspace,
} from "./SourceModResilience.ts";

export type SourceMod = SourceModPackage & { readonly app: "t3" };

const maxBytes = 4 * 1024 * 1024;
const suffix = ".t3mod.json";
const filters = [{ name: "T3 source mod", extensions: ["json"] }];

const dialogs = {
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

// Match SourceEditions' regular web files. Consume each hunk, including its line counts.
export function validPatch(patch: string) {
  return extractPatchFiles("t3", patch) !== undefined;
}

export function validate(value: unknown): SourceMod {
  return validateSourceModPackage(value, { expectedApp: "t3" }) as SourceMod;
}

export async function directory(path: string) {
  if (!NodePath.isAbsolute(path) || path.includes("\0")) throw new Error("Invalid mod folder");
  // macOS exposes its system temporary directories through these aliases.
  const folder =
    // oxlint-disable-next-line t3code/no-global-process-runtime -- Native filesystem aliases depend on the local OS.
    NodeOS.platform() === "darwin" ? path.replace(/^\/(tmp|var)(?=\/|$)/, "/private/$1") : path;
  let current = NodePath.parse(folder).root;
  for (const part of folder.slice(current.length).split(NodePath.sep)) {
    if (part === "..") throw new Error("Invalid mod folder");
    current = NodePath.join(current, part);
    if (!(await NodeFSP.lstat(current)).isDirectory())
      throw new Error("Expected a folder without links");
  }
  return current;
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

function filename(mod: SourceMod) {
  const name = mod.name.trim().toLowerCase();
  const slug = name.replace(/[^a-z0-9]+/g, "-").slice(0, 48);
  return `mod-${slug}-${NodeCrypto.createHash("sha256").update(name).digest("hex").slice(0, 12)}${suffix}`;
}

async function writeNew(path: string, mod: SourceMod) {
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

export function createSourceModStore(picker: Partial<typeof dialogs> = {}) {
  const { open, save } = { ...dialogs, ...picker };
  return {
    list: () => [{ ...lastProject }],
    async exportFile(input: SourceMod) {
      const mod = validate(input);
      const file = await save(filename(mod));
      if (!file) return false;
      await directory(NodePath.dirname(file));
      await writeNew(file, mod);
      return true;
    },
    async importFile() {
      const file = await open();
      if (!file) return;
      await directory(NodePath.dirname(file));
      return validate(await readJson(file));
    },
    resilience: {
      validatePackage: validateSourceModPackage,
      key: sourceModKey,
      identity: sourceModIdentity,
      formatMarkdown: formatModPackageMarkdown,
      composeMods: composeSourceMods,
      applyComposedTree,
      rollbackWorkspaceTree,
      resolveAdaptationModel: resolveModAdaptationModel,
      buildAdaptationBrief: buildModAdaptationBrief,
      verifyAdaptedWorkspace,
    },
  };
}

const lastProject: SourceMod = {
  version: 1,
  app: "t3",
  base: t3Guest.revision,
  name: "New Chat in Last Project",
  instructions:
    "Press ⌘N to start a chat in your current or last project. If no project is available, choose one.",
  patch: `diff --git a/apps/web/src/shortcuts/chatRouteCommands.ts b/apps/web/src/shortcuts/chatRouteCommands.ts
--- a/apps/web/src/shortcuts/chatRouteCommands.ts
+++ b/apps/web/src/shortcuts/chatRouteCommands.ts
@@ -152,6 +152,10 @@
         void scratch.startScratchThread(environmentId);
       },
       "chat.new": (event) => {
+        if (event.metaKey && !event.shiftKey && !event.altKey && !event.ctrlKey &&
+            (event.code === "KeyN" || event.key?.toLowerCase() === "n")) {
+          return startNewLocal(event);
+        }
         const groups = readProjectGroups();
         const settings = getClientSettings();
         const scopeKeys = resolveSidebarProjectScopeKeys({
`,
};
