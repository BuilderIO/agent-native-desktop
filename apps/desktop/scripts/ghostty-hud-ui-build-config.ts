import tailwindcss from "@tailwindcss/vite";
import { type InlineConfig } from "vite-plus";
import * as NodeURL from "node:url";

export const ghosttyHudUiBuildConfig: InlineConfig = {
  configFile: false,
  base: "./",
  oxc: { jsx: { development: false } },
  define: { "process.env.NODE_ENV": JSON.stringify("production") },
  plugins: [tailwindcss()],
  root: NodeURL.fileURLToPath(new URL("../src/electron/ghosttyHud/ui", import.meta.url)),
  build: {
    outDir: NodeURL.fileURLToPath(new URL("../dist-electron/ghostty-hud-ui", import.meta.url)),
    emptyOutDir: true,
    lib: {
      entry: "index.tsx",
      name: "GhosttyHudUi",
      formats: ["iife"],
      fileName: () => "hud.js",
    },
    cssCodeSplit: false,
    rollupOptions: {
      output: {
        assetFileNames: (asset) =>
          asset.names.some((name) => name.endsWith(".css"))
            ? "hud.css"
            : "assets/[name]-[hash][extname]",
      },
    },
  },
};
