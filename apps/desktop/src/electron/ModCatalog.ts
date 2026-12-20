import { t3Guest } from "@agent-native/shell/t3Guest";
import { validate } from "./SourceModStore.ts";
import { createCatalogReader } from "../../../../agent-native/upstream/packages/mods/desktop/ModCatalog.ts";
export { key } from "../../../../agent-native/upstream/packages/mods/desktop/ModCatalog.ts";
export const createModCatalog = createCatalogReader({
  revision: t3Guest.revision,
  validate,
  offline: () => process.argv.includes("--agent-native-desktop-smoke"),
});
