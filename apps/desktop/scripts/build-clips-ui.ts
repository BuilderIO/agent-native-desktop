import tailwindcss from "@tailwindcss/vite";
import { build } from "vite-plus";
import * as NodeURL from "node:url";

await build({
  configFile: false,
  base: "./",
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
});
