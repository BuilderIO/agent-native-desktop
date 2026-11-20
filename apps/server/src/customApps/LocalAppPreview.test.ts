// @effect-diagnostics globalFetchInEffect:off -- Real HTTP probes verify listeners close after child termination.
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Stream from "effect/Stream";
import * as Queue from "effect/Queue";
import * as LocalAppPreview from "./LocalAppPreview.ts";

it.live(
  "owns one child per app, reports exits and closes listeners on stop and scope disposal",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: "local-preview-test-" });
      const script = `${dir}/fixture.mjs`;
      yield* fs.writeFileString(
        script,
        `
      import { createServer } from 'node:http';
      const server = createServer((req, res) => { res.end('client'); if (req.url === '/exit') server.close(() => process.exit(0)); });
      server.listen(0, '127.0.0.1', () => console.log('LOCAL_PREVIEW http://127.0.0.1:' + server.address().port + '/' + process.argv[3]));
      process.on('SIGTERM', () => server.close(() => process.exit(0)));
    `,
      );
      let disposedUrl = "";
      yield* Effect.gen(function* () {
        const previews = yield* LocalAppPreview.LocalAppPreview;
        const url = yield* previews.start("mail-2", dir, script);
        expect(yield* previews.start("mail-2", dir, script)).toBe(url);
        expect(previews.urls().size).toBe(1);
        const events = yield* previews.changes.pipe(Stream.toQueue({ capacity: "unbounded" }));
        yield* Effect.promise(() => fetch(new URL("/exit", url)));
        expect(yield* Queue.take(events)).toBe("mail-2");
        expect(previews.urls().size).toBe(0);
        const second = yield* previews.start("mail-2", dir, script);
        yield* previews.stop("mail-2");
        expect(
          yield* Effect.promise(() =>
            fetch(second).then(
              () => false,
              () => true,
            ),
          ),
        ).toBe(true);
        disposedUrl = yield* previews.start("mail-2", dir, script);
      }).pipe(Effect.provide(LocalAppPreview.layer));
      expect(
        yield* Effect.promise(() =>
          fetch(disposedUrl).then(
            () => false,
            () => true,
          ),
        ),
      ).toBe(true);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
