// oxlint-disable effecttsgo/node-builtin-import -- Run the actual search shipped in the Squoosh patch.
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodeVM from "node:vm";
import { expect, it } from "vite-plus/test";

const patch = NodeFS.readFileSync(
  new URL(
    "../../../../agent-native/upstream/mods/squoosh/squoosh-limit-size/changes.patch",
    import.meta.url,
  ),
  "utf8",
);
const source = patch
  .split("+++ b/src/client/lazy-app/Compress/Options/fitQuality.ts\n")[1]!
  .split("diff --git")[0]!
  .split("\n")
  .filter((line) => line.startsWith("+"))
  .map((line) => line.slice(1))
  .join("\n");
const fitQuality = NodeVM.runInNewContext(
  NodeModule.stripTypeScriptTypes(source.replace("export ", "")) + "\nfitQuality",
) as (
  type: string,
  bytes: number,
  measure: (quality: number) => Promise<number>,
) => Promise<number | undefined>;

it.each([
  ["mozJPEG", 100, 7, 1],
  ["webP", 100, 10, 10],
  ["avif", 99, 7, 1],
] as const)(
  "finds the best fitting %s step within the encode budget",
  async (type, max, budget, scale) => {
    for (const cap of [999, 1000, 1042, 1537, 2000]) {
      let calls = 0;
      const quality = await fitQuality(type, cap, async (value) => {
        calls++;
        return 1000 + Math.round(value * 10);
      });
      expect(calls).toBeLessThanOrEqual(budget);
      expect(quality).toBe(
        cap < 1000 ? undefined : Math.min(max, Math.floor(((cap - 1000) * scale) / 10) / scale),
      );
    }
  },
);
