import { test } from "node:test";
import assert from "node:assert/strict";
import { parseNativeManifest, desktopManifest, authorize } from "./manifest.ts";

test("validates versioned capabilities and rejects untrusted execution", async () => {
  const manifest = parseNativeManifest({
    uses: ["capture.audio@1"],
    chrome: [{ id: "browser", version: "1" }],
    mobile: [{ id: "phone", version: "1" }],
  });
  assert.throws(() => parseNativeManifest({ uses: ["capture.audio@2"] }));
  assert.throws(() => parseNativeManifest({ uses: [], extra: true }));
  assert.throws(() => desktopManifest(manifest, false));
  assert.equal("chrome" in desktopManifest(manifest, true), false);
  assert.equal("mobile" in desktopManifest(manifest, true), false);
  await authorize(manifest, true, "capture.audio@1", async () => true);
  await assert.rejects(authorize(manifest, true, "capture.audio@1", async () => false));
  await assert.rejects(authorize(manifest, true, "capture.screen@1", async () => true));
  await assert.rejects(authorize(manifest, false, "capture.audio@1", async () => true));
});
