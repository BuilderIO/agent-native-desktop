const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { createHash } = require("node:crypto");
const { mkdtempSync, readFileSync, rmSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const test = require("node:test");
const { gunzipSync } = require("node:zlib");

test("refreshes the stapled DMG entry and external map while retaining the ZIP updater", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "team-dmg-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const dmg = join(dir, "App.dmg");
  const manifest = join(dir, "latest-mac.yml");
  const before = `version: 0.2.875
files:
  - url: App.zip
    sha512: zipHash
    size: 20
  - url: App.dmg
    sha512: stale
    size: 5
path: App.zip
sha512: zipHash
releaseDate: '2026-12-13T21:47:24.878Z'
`;
  const bytes = Buffer.from("image plus stapled ticket");
  writeFileSync(dmg, bytes);
  writeFileSync(dmg + ".blockmap", "stale");
  writeFileSync(manifest, before);
  execFileSync(process.execPath, [join(__dirname, "finalize-team-dmg.mjs"), dmg]);
  const hash = createHash("sha512").update(bytes).digest("base64");
  assert.equal(
    readFileSync(manifest, "utf8"),
    before.replace("stale", hash).replace("size: 5", "size: " + bytes.length),
  );
  assert.deepEqual(readFileSync(dmg), bytes);
  const map = JSON.parse(gunzipSync(readFileSync(dmg + ".blockmap")).toString());
  assert.deepEqual(map.files[0].sizes, [bytes.length]);
});
