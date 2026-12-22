// oxlint-disable effecttsgo/node-builtin-import -- Stage FilmCraft's browser entry point and audio worklet.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

export const filmCraftBuildArgs = [
  "build",
  "--locked",
  "--target",
  "wasm32-unknown-unknown",
  "-p",
  "filmcraft-web",
  "--lib",
];

// FilmCraft's loader initializes a cdylib explicitly and switches to WebGL if WebGPU fails.
export async function buildFilmCraft(
  webDir: string,
  targetDir: string,
  outDir: string,
  run: (program: "cargo" | "wasm-bindgen", args: string[]) => Promise<string>,
) {
  await run("cargo", filmCraftBuildArgs);
  await run("wasm-bindgen", [
    "--target",
    "web",
    "--no-typescript",
    "--out-dir",
    outDir,
    "--out-name",
    "filmcraft_web",
    NodePath.join(targetDir, "wasm32-unknown-unknown", "debug", "filmcraft_web.wasm"),
  ]);
  for (const name of ["index.html", "audio-worklet.js", "favicon.png"]) {
    await NodeFSP.copyFile(NodePath.join(webDir, name), NodePath.join(outDir, name));
  }
}
