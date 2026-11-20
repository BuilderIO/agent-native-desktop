import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import { localAppOrigin } from "./customAppOrigin.ts";

const Registry = Schema.fromJsonString(Schema.Record(Schema.String, Schema.String));
const decodeRegistry = Schema.decodeEffect(Registry);
export class CustomAppLocalSession extends Context.Service<
  CustomAppLocalSession,
  {
    readonly allows: (url: string) => Effect.Effect<boolean>;
  }
>()("@t3tools/desktop/preview/CustomAppLocalSession") {}

const make = Effect.gen(function* () {
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  return CustomAppLocalSession.of({
    allows: Effect.fn("CustomAppLocalSession.allows")(
      function* (url: string) {
        const origin = localAppOrigin(url);
        if (!origin) return false;
        const registry = yield* fs
          .readFileString(path.join(environment.baseDir, "custom-apps", "local-previews.json"))
          .pipe(Effect.flatMap(decodeRegistry));
        const candidate = new URL(url);
        return Object.entries(registry).some(
          ([appId, registered]) =>
            localAppOrigin(registered) === origin &&
            (candidate.pathname === `/${appId}` || candidate.pathname.startsWith(`/${appId}/`)),
        );
      },
      Effect.orElseSucceed(() => false),
    ),
  });
});
export const layer = Layer.effect(CustomAppLocalSession, make);
