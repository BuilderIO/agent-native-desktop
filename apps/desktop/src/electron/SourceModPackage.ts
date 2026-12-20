import {
  editorSourceById,
  editorSourceSpecs,
  type EditorSourceSpec,
} from "@agent-native/shell/editorSources";
import { sourcePathAllowed } from "./SourcePathPolicy.ts";
export type SourceModAppId = "t3" | EditorSourceSpec["id"];

const supportedAppIds = new Set<string>(["t3", ...editorSourceSpecs.map((spec) => spec.id)]);

function isSupportedAppId(value: unknown): value is SourceModAppId {
  return typeof value === "string" && supportedAppIds.has(value);
}

export function isAllowedSourceModPath(app: SourceModAppId, filePath: string): boolean {
  const policy = app === "t3" ? app : editorSourceById(app);
  return !!policy && sourcePathAllowed(policy, filePath);
}

export type SourceModPackage = mod.SourceModPackage<SourceModAppId>;
export type SourceModIdentity = mod.SourceModIdentity<SourceModAppId>;
export type UntrustedModContext = mod.UntrustedModContext<SourceModAppId>;
import * as mod from "../../../../agent-native/upstream/packages/mods/desktop/SourceModPackage.ts";
export {
  type SourceModCompatibility,
  type SourceModValidation,
  type SourceModRollback,
  sourceModKey,
  sourceModIdentity,
  sanitizeUntrustedDataBlock,
} from "../../../../agent-native/upstream/packages/mods/desktop/SourceModPackage.ts";
export const {
  extractPatchFiles,
  validateSourceModPackage,
  toUntrustedModContext,
  formatModPackageMarkdown,
} = mod.createSourceModReader({ isSupportedAppId, isAllowedSourceModPath });
