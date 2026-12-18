import * as NodeFSP from "node:fs/promises";
import * as NodeURL from "node:url";
import { build } from "vite-plus";
import { ghosttyHudUiBuildConfig } from "./ghostty-hud-ui-build-config.ts";

await build(ghosttyHudUiBuildConfig);
await NodeFSP.copyFile(
  NodeURL.fileURLToPath(new URL("../src/electron/ghosttyHud/ui/index.html", import.meta.url)),
  NodeURL.fileURLToPath(new URL("../dist-electron/ghostty-hud-ui/index.html", import.meta.url)),
);
