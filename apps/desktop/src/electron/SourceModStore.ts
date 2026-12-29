import {
  readSourceModFile,
  filename,
  writeNew,
} from "../../../../agent-native/upstream/packages/mods/desktop/SourceModStore.ts";
export {
  readSourceModFile,
  readJson,
} from "../../../../agent-native/upstream/packages/mods/desktop/SourceModStore.ts";
import { directory } from "./ModDirectory.ts";
import { lastProject, threadCompaction, threadNotifications } from "./PackagedT3.ts";
import {
  extractPatchFiles,
  validateSourceModPackage,
  type SourceModPackage,
} from "./SourceModPackage.ts";

export { directory };

export type SourceMod = SourceModPackage & { readonly app: "t3" };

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

export function createSourceModStore(picker: Partial<typeof t3Dialogs> = {}) {
  const { open, save } = { ...t3Dialogs, ...picker };
  return {
    list: (): SourceMod[] => [
      { ...lastProject },
      { ...threadCompaction },
      { ...threadNotifications },
    ],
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
