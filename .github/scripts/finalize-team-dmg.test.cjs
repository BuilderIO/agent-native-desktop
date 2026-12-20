const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { createHash } = require("node:crypto");
const {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { pathToFileURL } = require("node:url");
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

const desktop = require("node:module").createRequire(
  join(__dirname, "../../apps/desktop/package.json"),
);
const { MacUpdater } = desktop("electron-updater/out/MacUpdater");
const { parseUpdateInfo, resolveFiles, findFile } = desktop(
  "electron-updater/out/providers/Provider",
);

test("team feed selects the verified app for each Mac and preserves the arm64 fallback", (t) => {
  const root = mkdtempSync(join(tmpdir(), "team-feed-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const version = "0.2.1073";
  function stage(arch) {
    const dir = join(root, "verified-" + arch);
    mkdirSync(dir);
    const name = "Agent-Native-" + version + "-" + arch;
    const files = ["zip", "dmg"].map((ext) => {
      const url = name + "." + ext;
      const sha512 = createHash("sha512").update(url).digest("base64");
      writeFileSync(join(dir, url), url);
      writeFileSync(join(dir, url + ".blockmap"), "map");
      return "  - url: " + url + "\n    sha512: " + sha512 + "\n    size: " + url.length;
    });
    writeFileSync(
      join(dir, "latest-mac.yml"),
      ["version: " + version, "files:", ...files, "releaseDate: '2026-12-15T00:00:00Z'"].join("\n"),
    );
  }
  function assemble(out, input = root) {
    execFileSync(
      process.execPath,
      [join(__dirname, "assemble-team-dmg.mjs"), input, out, version],
      {
        stdio: "pipe",
      },
    );
    const base = new URL("https://example.invalid/v" + version + "/");
    const info = parseUpdateInfo(
      readFileSync(join(out, "latest-mac.yml"), "utf8"),
      "latest-mac.yml",
      base,
    );
    assert.equal(info.version, version);
    assert.equal(info.path, "Agent-Native-" + version + "-arm64.zip");
    assert.equal(info.sha512, info.files.find((f) => f.url === info.path).sha512);
    return resolveFiles(info, base);
  }
  assert.throws(() => assemble(join(root, "empty")), /ENOENT/);
  stage("arm64");
  const arm = assemble(join(root, "single"));
  assert.equal(arm.length, 2);
  assert.deepEqual(MacUpdater.filterFilesForArch(arm, false), []);
  // A single pattern match is extracted directly into the download destination.
  const flat = join(root, "flat");
  assert.deepEqual(assemble(flat, join(root, "verified-arm64")), arm);
  assert.equal(
    readFileSync(join(flat, "Agent-Native-arm64.dmg"), "utf8"),
    "Agent-Native-" + version + "-arm64.dmg",
  );
  stage("x64");
  assert.throws(
    () => assemble(join(root, "intel-only"), join(root, "verified-x64")),
    /Missing Agent-Native-.*-arm64\.zip/,
  );
  const out = join(root, "both");
  const files = assemble(out);
  assert.equal(files.length, 4);
  for (const arch of ["x64", "arm64"]) {
    const selected = MacUpdater.filterFilesForArch(files, arch === "arm64");
    const name = "Agent-Native-" + version + "-" + arch;
    assert.equal(findFile(selected, "zip", ["pkg", "dmg"]).info.url, name + ".zip");
    assert.equal(readFileSync(join(out, "Agent-Native-" + arch + ".dmg"), "utf8"), name + ".dmg");
  }
  writeFileSync(join(root, "verified-x64", "Agent-Native-" + version + "-x64.zip"), "wrong");
  assert.throws(() => assemble(join(root, "bad")), /mismatch/);
  const x64Manifest = join(root, "verified-x64", "latest-mac.yml");
  writeFileSync(x64Manifest, readFileSync(x64Manifest, "utf8").replace(version, "0.2.1072"));
  assert.throws(() => assemble(join(root, "stale")), /0\.2\.1072/);
});

test("each Desktop version pins the standalone editor archives without following latest", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "desktop-downloads-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, "agent-native/shell"), { recursive: true });
  const pins = join(dir, "agent-native/shell/editorDownloads.ts");
  const pin = (version) => {
    execFileSync(process.execPath, [join(__dirname, "pin-editor-downloads.mjs"), dir, version], {
      cwd: dir,
    });
    return JSON.parse(readFileSync(pins, "utf8").split(" = ")[1].split(";")[0]);
  };
  const apps = ["figcraft", "photocraft", "filmcraft"];
  for (const app of apps) writeFileSync(join(dir, app + ".zip"), app);
  const first = pin("0.2.100");
  writeFileSync(join(dir, "photocraft.zip"), "new edition");
  const second = pin("0.2.101");
  for (const app of apps) {
    assert.equal(first[app].sha256, createHash("sha256").update(app).digest("hex"));
    assert.equal(
      first[app].url,
      "https://github.com/BuilderIO/agent-native-desktop-releases/releases/download/v0.2.100/" +
        app +
        ".zip",
    );
    assert.equal(second[app].url, first[app].url.replace("v0.2.100", "v0.2.101"));
  }
  const catalog = join(dir, "agent-native/shell/artcraftCatalog.ts");
  copyFileSync(join(__dirname, "../../agent-native/shell/artcraftCatalog.ts"), catalog);
  // A signed build has already replaced the checkout's editorDownloads.ts with team pins.
  const publisher = join(dir, "artcraftCatalog.ts");
  copyFileSync(catalog, publisher);
  writeFileSync(join(dir, "editorDownloads.ts"), "export const editorDownloads = {};\n");
  const upstream = (await import(pathToFileURL(publisher).href)).artcraftCatalog;
  const { artcraftCatalog } = await import(pathToFileURL(catalog).href);
  for (const id of apps) {
    const { url, sha256, version } = artcraftCatalog.find((app) => app.id === id).web;
    assert.deepEqual({ url, sha256 }, second[id]);
    const original = upstream.find((app) => app.id === id).web;
    assert.equal(version, original.version);
    assert.ok(original.url.includes(`/storytold/${id}/releases/download/v${version}/`));
    assert.notEqual(sha256, original.sha256);
  }
  assert.equal(first.figcraft.sha256, second.figcraft.sha256);
  assert.notEqual(first.photocraft.sha256, second.photocraft.sha256);
});
