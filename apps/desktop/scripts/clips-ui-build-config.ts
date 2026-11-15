import tailwindcss from "@tailwindcss/vite";
import { type InlineConfig } from "vite-plus";
import * as NodeURL from "node:url";

export const clipsUiBuildConfig: InlineConfig = {
  configFile: false,
  base: "./",
  // Parent desktop builds can run in development mode; JSX must match the bundled runtime.
  oxc: { jsx: { development: false } },
  define: { "process.env.NODE_ENV": JSON.stringify("production") },
  plugins: [tailwindcss()],
  root: NodeURL.fileURLToPath(new URL("../src/native/clips/ui", import.meta.url)),
  build: {
    outDir: NodeURL.fileURLToPath(new URL("../dist-electron/clips-ui", import.meta.url)),
    emptyOutDir: true,
    lib: {
      entry: "index.tsx",
      name: "RecorderUi",
      formats: ["iife"],
      fileName: () => "recorder.js",
    },
    cssCodeSplit: false,
    rollupOptions: {
      output: {
        assetFileNames: (asset) =>
          asset.names.some((name) => name.endsWith(".css"))
            ? "recorder.css"
            : "assets/[name]-[hash][extname]",
      },
    },
  },
};
