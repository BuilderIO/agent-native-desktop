// @effect-diagnostics nodeBuiltinImport:off -- Mod files require exclusive creation and bounded reads.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import { directory, readJson } from "./SourceModStore.ts";
import { validateSourceModPackage, type SourceModPackage } from "./SourceModPackage.ts";

const suffix = ".t3mod.json";
const filters = [{ name: "Source mod", extensions: ["json"] }];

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

function filename(mod: SourceModPackage) {
  const name = mod.name.trim().toLowerCase();
  const slug = name.replace(/[^a-z0-9]+/g, "-").slice(0, 48);
  return `${mod.app}-${slug}-${NodeCrypto.createHash("sha256").update(name).digest("hex").slice(0, 12)}${suffix}`;
}

// Managed editors share the same portable package as T3. Only the file dialogs and the editor
// id differ, so intent, examples and checks travel in the same fields.
export function createEditorModFile(picker: Partial<typeof dialogs> = {}) {
  const { open, save } = { ...dialogs, ...picker };
  return {
    async exportFile(id: string, input: unknown) {
      const mod = validateSourceModPackage(input, { expectedApp: id as SourceModPackage["app"] });
      const file = await save(filename(mod));
      if (!file) return false;
      await directory(NodePath.dirname(file));
      try {
        await NodeFSP.writeFile(file, JSON.stringify(mod), { flag: "wx", mode: 0o600 });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "EEXIST")
          throw new Error("A file with that name already exists. Choose a different name.", {
            cause: error,
          });
        throw error;
      }
      return true;
    },
    async importFile(id: string) {
      const file = await open();
      if (!file) return;
      await directory(NodePath.dirname(file));
      return validateSourceModPackage(await readJson(file), {
        expectedApp: id as SourceModPackage["app"],
      });
    },
  };
}
