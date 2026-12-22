// oxlint-disable effecttsgo/node-builtin-import -- Effect has no digest.
import * as NodeCrypto from "node:crypto";

import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

const PinnedFile = Schema.Struct({
  file: Schema.String,
  size: Schema.Number,
  sha256: Schema.String,
});
const decodeManifest = Schema.decodeEffect(
  Schema.fromJsonString(Schema.Struct({ model: PinnedFile, tokenizer: PinnedFile })),
);

export class PrecisionModelMismatchError extends Schema.TaggedError<PrecisionModelMismatchError>()(
  "PrecisionModelMismatchError",
  { file: Schema.String },
) {
  override get message(): string {
    return `apps/server/precision-model/${this.file} does not match manifest.json.`;
  }
}

/**
 * Puts the follow-up classifier beside the server bundle. A checkout
 * without a model ships neither, and the app keeps its linear classifier.
 */
export const stagePrecisionModel = Effect.fn("stagePrecisionModel")(function* (input: {
  readonly repoRoot: string;
  readonly serverDistDir: string;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const source = path.join(input.repoRoot, "apps/server/precision-model");
  const manifestPath = path.join(source, "manifest.json");
  if (!(yield* fs.exists(manifestPath))) {
    yield* Effect.logWarning("[desktop-artifact] No local classifier model to bundle.");
    return;
  }
  const manifest = yield* decodeManifest(yield* fs.readFileString(manifestPath));
  const destination = path.join(input.serverDistDir, "precision-model");
  yield* fs.makeDirectory(destination, { recursive: true });
  for (const pinned of [manifest.model, manifest.tokenizer]) {
    const bytes = yield* fs.readFile(path.join(source, pinned.file));
    const sha256 = NodeCrypto.createHash("sha256").update(bytes).digest("hex");
    if (bytes.byteLength !== pinned.size || sha256 !== pinned.sha256) {
      return yield* new PrecisionModelMismatchError({ file: pinned.file });
    }
    yield* fs.writeFile(path.join(destination, pinned.file), bytes);
  }
  yield* fs.copyFile(manifestPath, path.join(destination, "manifest.json"));
});

/**
 * onnxruntime-node ships every platform in one package. Returns the `bin/napi-v6` paths this
 * build cannot use; dxcompiler and dxil serve only WebGPU, which the classifier never asks for.
 */
export function unusedOnnxRuntimeGlobs(platform: "mac" | "linux" | "win", arch: string) {
  const own = { mac: "darwin", linux: "linux", win: "win32" }[platform];
  const unused = ["darwin", "linux", "win32"].filter((name) => name !== own);
  if (arch !== "universal") unused.push(`${own}/${arch === "arm64" ? "x64" : "arm64"}`);
  const root = "**/node_modules/onnxruntime-node/bin/napi-v6";
  return [
    ...unused.map((name) => `${root}/${name}/**`),
    ...(platform === "win" ? [`${root}/win32/*/{dxcompiler,dxil}.dll`] : []),
  ];
}
