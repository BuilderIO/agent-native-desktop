import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Crypto from "effect/Crypto";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import * as ServerConfig from "../config.ts";

export class PreviewScreenshotSaveError extends Schema.TaggedError<PreviewScreenshotSaveError>()(
  "PreviewScreenshotSaveError",
  { screenshotPath: Schema.String, cause: Schema.Defect() },
) {
  override get message(): string {
    return `Could not save preview screenshot to ${this.screenshotPath}.`;
  }
}

const isSaveError = Schema.is(PreviewScreenshotSaveError);

export class PreviewScreenshotStore extends Context.Service<
  PreviewScreenshotStore,
  {
    readonly save: (
      threadId: string,
      pageUrl: string,
      data: Uint8Array,
    ) => Effect.Effect<string, PreviewScreenshotSaveError>;
  }
>()("t3/preview/PreviewScreenshotStore") {}

const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const crypto = yield* Crypto.Crypto;
  const save = Effect.fn("PreviewScreenshotStore.save")(function* (
    threadId: string,
    pageUrl: string,
    data: Uint8Array,
  ) {
    const thread = Hex.encode(
      yield* crypto.digest("SHA-256", new TextEncoder().encode(threadId)).pipe(Effect.orDie),
    );
    const directory = path.join(config.browserArtifactsDir, thread);
    const millis = yield* Clock.currentTimeMillis;
    const unique = yield* crypto.randomUUIDv4().pipe(Effect.orDie);
    const site = yield* Effect.try(
      () =>
        new URL(pageUrl).hostname
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, "-")
          .replace(/^-+|-+$/g, "")
          .slice(0, 40) || "site",
    ).pipe(Effect.orElseSucceed(() => "site"));
    const screenshotPath = path.join(
      directory,
      `browser-screenshot-${site}-${millis.toString(36)}-${unique}.png`,
    );
    yield* Effect.gen(function* () {
      yield* fs.makeDirectory(directory, { recursive: true });
      const root = yield* fs.realPath(config.browserArtifactsDir);
      const resolved = yield* fs.realPath(directory);
      if (path.relative(root, resolved) !== thread) {
        return yield* new PreviewScreenshotSaveError({
          screenshotPath,
          cause: new Error("Artifact directory escaped its thread"),
        });
      }
      yield* fs.writeFile(screenshotPath, data, { flag: "wx", mode: 0o600 });
    }).pipe(
      Effect.mapError((cause) =>
        isSaveError(cause) ? cause : new PreviewScreenshotSaveError({ screenshotPath, cause }),
      ),
    );
    return screenshotPath;
  });
  return PreviewScreenshotStore.of({ save });
});

export const layer = Layer.effect(PreviewScreenshotStore, make);
