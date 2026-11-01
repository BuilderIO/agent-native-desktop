import { test } from "node:test";
import { strict as assert } from "node:assert";
import { cp, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { checkBaseline } from "./check-chrome-baseline.ts";

test("baseline requires the pinned license and attribution", async () => {
  const dir = await mkdtemp(join(tmpdir(), "chrome-baseline-"));
  try {
    for (const name of ["baseline.json", "NOTICE", "LICENSE-Nanobrowser"])
      await cp(resolve("agent-native/chrome", name), join(dir, name));
    const baseline = JSON.parse(await (await import("node:fs/promises")).readFile(join(dir, "baseline.json"), "utf8"));
    assert.equal(baseline.chromeDevtoolsMcpVersion, "1.12.0");
    await checkBaseline(dir);
    await writeFile(join(dir, "LICENSE-Nanobrowser"), "altered");
    await assert.rejects(checkBaseline(dir), /hash mismatch/);
    await rm(join(dir, "NOTICE"));
    await rm(join(dir, "LICENSE-Nanobrowser"));
    await assert.rejects(checkBaseline(dir), /ENOENT/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
