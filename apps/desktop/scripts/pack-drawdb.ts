/// <reference types="node" />
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

// Keep the packages' relative paths for AMD workers, CSS and fonts. drawDB
// edits SQL, JSON, Markdown and its own DBML language, not TypeScript.
export function packDrawDB(destination: string) {
  function copy(name: string, manifest: string, files: string[]) {
    const root = NodePath.dirname(NodeURL.fileURLToPath(manifest));
    for (const file of files) {
      NodeFS.cpSync(NodePath.join(root, file), NodePath.join(destination, name, file), {
        recursive: true,
      });
    }
  }
  copy("monaco-editor", import.meta.resolve("monaco-editor/package.json"), [
    "LICENSE",
    "ThirdPartyNotices.txt",
    "min/vs/loader.js",
    "min/vs/base",
    "min/vs/editor",
    "min/vs/basic-languages/sql",
    "min/vs/basic-languages/markdown",
    "min/vs/language/json",
  ]);
  copy("bootstrap-icons", import.meta.resolve("bootstrap-icons/package.json"), [
    "LICENSE",
    "font/bootstrap-icons.css",
    "font/fonts",
  ]);
  copy(
    "@fortawesome/fontawesome-free",
    import.meta.resolve("@fortawesome/fontawesome-free/package.json"),
    ["LICENSE.txt", "css/all.min.css", "webfonts"],
  );
}
