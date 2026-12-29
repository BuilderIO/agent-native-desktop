import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { CodexSettings } from "@t3tools/contracts/settings";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Register the child readiness watcher synchronously before forking the fixture.
import * as NodeFS from "node:fs";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { editWithCodex } from "./codex.ts";

const decodeSettings = Schema.decodeEffect(CodexSettings);

// No login, network or real Codex executable. A temporary CLI records its
// input directory and returns a normal turn, an error or a pending image.
it.live("removes only this turn's files on success, failure and cancellation", () =>
  Effect.gen(function* () {
    if (yield* HostProcess.isWindows) return;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const home = yield* fs.makeTempDirectoryScoped();
    const binaryPath = path.join(home, "fixture");
    const config = yield* decodeSettings({
      binaryPath,
      homePath: home,
      setupMode: "existing",
    });
    const images = path.join(home, "generated_images");
    yield* fs.makeDirectory(path.join(images, "another-turn"), { recursive: true });
    for (const action of ["success", "limit", "cancelled", "timeout", "symlink", "hardlink"]) {
      const receipt = path.join(home, action);
      yield* fs.writeFileString(
        binaryPath,
        `#!/bin/sh
set -eu
if [ "$1" = login ]; then echo 'Logged in using ChatGPT'; exit; fi
test "$1" = exec && test -f crop.png && test -f mask-input.png || exit 1
echo '{"type":"thread.started","thread_id":"00000000-0429-4000-8000-000000000401"}'
dest="$CODEX_HOME/generated_images/00000000-0429-4000-8000-000000000401"
mkdir "$dest"
case ${action} in
  symlink) ln -s "$PWD/crop.png" "$dest/result.png" ;;
  hardlink) ln crop.png "$dest/result.png" ;;
  *) cp crop.png "$dest/result.png" ;;
esac
pwd > "$CODEX_HOME/receipt"
mv "$CODEX_HOME/receipt" "$CODEX_HOME/${action}"
case ${action} in
  limit) echo '{"type":"turn.failed","error":{"message":"429 Too Many Requests"}}'; exit 1 ;;
  cancelled|timeout) exec sleep 15 ;;
esac
echo '{"type":"error","message":"reconnecting"}'
echo '{"type":"turn.completed"}'
`,
      );
      yield* fs.chmod(binaryPath, 0o700);
      // oxlint-disable-next-line effecttsgo/abort-controller-in-effect -- Exercise a separate HTTP cancellation arriving while the child is running.
      const controller = new AbortController();
      if (action === "cancelled") {
        const watcher = NodeFS.watch(home, (_, name) => {
          if (name === action) controller.abort();
        });
        yield* Effect.addFinalizer(() => Effect.sync(() => watcher.close()));
      }
      const image = new Uint8Array([1, 2, 3]);
      const turn = yield* editWithCodex(
        config,
        { HOME: home, PATH: "/usr/bin:/bin" },
        {
          image,
          mask: image,
          prompt: "",
          signal: controller.signal,
        },
        action === "timeout" ? 250 : 240000,
      ).pipe(Effect.match({ onSuccess: (bytes) => [...bytes], onFailure: (error) => error }));
      const expected = action === "symlink" || action === "hardlink" ? "failed" : action;
      assert.deepEqual(turn, action === "success" ? [...image] : expected);
      const cwd = (yield* fs.readFileString(receipt)).trim();
      assert.isFalse(yield* fs.exists(cwd));
      assert.deepEqual(yield* fs.readDirectory(images), ["another-turn"]);
    }
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
