// oxlint-disable effecttsgo/global-fetch-in-effect -- Real HTTP probes verify listeners close after child termination.
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Stream from "effect/Stream";
import * as Queue from "effect/Queue";
import * as LocalAppPreview from "./LocalAppPreview.ts";

const refused = (url: string) =>
  Effect.promise(() =>
    fetch(url).then(
      () => false,
      () => true,
    ),
  );

it.live(
  "owns one child per app, replaces it on a mode change, reports exits and closes listeners",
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
        const url = yield* previews.start("mail-2", dir, script, "labs");
        expect(yield* previews.start("mail-2", dir, script, "labs")).toBe(url);
        expect(previews.running()).toEqual(new Map([["mail-2", { url, mode: "labs" }]]));
        const events = yield* previews.changes.pipe(Stream.toQueue({ capacity: "unbounded" }));
        yield* Effect.promise(() => fetch(new URL("/exit", url)));
        expect(yield* Queue.take(events)).toBe("mail-2");
        expect(previews.running().size).toBe(0);
        const labs = yield* previews.start("mail-2", dir, script, "labs");
        const local = yield* previews.start("mail-2", dir, script, "local-server");
        expect(yield* refused(labs)).toBe(true);
        expect(previews.running()).toEqual(
          new Map([["mail-2", { url: local, mode: "local-server" }]]),
        );
        yield* previews.stop("mail-2");
        expect(yield* refused(local)).toBe(true);
        disposedUrl = yield* previews.start("mail-2", dir, script, "labs");
      }).pipe(Effect.provide(LocalAppPreview.layer));
      expect(yield* refused(disposedUrl)).toBe(true);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
