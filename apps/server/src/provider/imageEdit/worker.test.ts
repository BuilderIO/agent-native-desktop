import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { PNG } from "pngjs";
import { makePixelWorker } from "./workerHost.ts";

it.effect("processes a masked selection in the private worker and preserves the black pixel", () =>
  Effect.gen(function* () {
    const open = yield* makePixelWorker;
    const worker = yield* open(AbortSignal.timeout(10000));
    const source = new PNG({ width: 2, height: 1 });
    source.data.set([19, 41, 21, 255, 55, 61, 53, 255]);
    const mask = new PNG({ width: 2, height: 1 });
    mask.data.set([0, 0, 0, 255, 255, 255, 255, 255]);
    const input = yield* worker.prepare(
      PNG.sync.write(source).toString("base64"),
      PNG.sync.write(mask).toString("base64"),
    );
    assert.deepEqual(PNG.sync.read(Buffer.from(input.image)).data, source.data);
    const image = yield* worker.blend(input.mask);
    const pixels = PNG.sync.read(Buffer.from(image, "base64")).data;
    assert.deepEqual([...pixels.subarray(0, 4)], [19, 41, 21, 255]);
  }).pipe(Effect.scoped),
);
