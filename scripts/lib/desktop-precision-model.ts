// oxlint-disable effecttsgo/node-builtin-import -- Effect has no digest or package resolution.
import * as NodeCrypto from "node:crypto";
import * as NodeModule from "node:module";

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
 * Puts the follow-up classifier and its WASM runtime beside the server bundle. A checkout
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
  const wasm = "ort-wasm-simd-threaded.wasm";
  yield* fs.copyFile(
    NodeModule.createRequire(path.join(input.repoRoot, "apps/server/package.json")).resolve(
      `onnxruntime-web/${wasm}`,
    ),
    path.join(destination, wasm),
  );
});
