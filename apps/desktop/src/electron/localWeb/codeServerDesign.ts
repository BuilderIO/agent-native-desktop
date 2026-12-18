import type { LocalWebMod } from "../LocalWebManifest.ts";
import { modernWorkbenchMod } from "./codeServerDesignModern.ts";
import { verticalTabsMod } from "./codeServerDesignVerticalTabs.ts";

export const codeServerDesignMods: readonly LocalWebMod[] = [modernWorkbenchMod, verticalTabsMod];
