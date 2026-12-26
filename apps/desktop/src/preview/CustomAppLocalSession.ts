import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import {
  CustomAppLocalPreviewRegistry,
  type CustomAppPreviewMode,
} from "@t3tools/contracts/customApps";
import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import { localAppOrigin } from "./customAppOrigin.ts";

const decodeRegistry = Schema.decodeEffect(Schema.fromJsonString(CustomAppLocalPreviewRegistry));
export class CustomAppLocalSession extends Context.Service<
  CustomAppLocalSession,
  {
    /** The mode of the registered preview serving this URL, or null when none does. */
    readonly previewMode: (url: string) => Effect.Effect<CustomAppPreviewMode | null>;
  }
>()("@t3tools/desktop/preview/CustomAppLocalSession") {}

const make = Effect.gen(function* () {
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  return CustomAppLocalSession.of({
    previewMode: Effect.fn("CustomAppLocalSession.previewMode")(
      function* (url: string) {
        const origin = localAppOrigin(url);
        if (!origin) return null;
        const registry = yield* fs
          .readFileString(path.join(environment.baseDir, "custom-apps", "local-previews.json"))
          .pipe(Effect.flatMap(decodeRegistry));
        const { pathname } = new URL(url);
        for (const [appId, entry] of Object.entries(registry)) {
          const preview = typeof entry === "string" ? { url: entry, mode: "labs" as const } : entry;
          if (
            localAppOrigin(preview.url) === origin &&
            (pathname === `/${appId}` || pathname.startsWith(`/${appId}/`))
          )
            return preview.mode;
        }
        return null;
      },
      Effect.orElseSucceed(() => null),
    ),
  });
});
export const layer = Layer.effect(CustomAppLocalSession, make);
