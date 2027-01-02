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
const { platform, tmpdir } = require("node:os");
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
  const apps = [
    "figcraft",
    "photocraft",
    "filmcraft",
    "effectcraft",
    "gridcraft",
    "deckcraft",
    "wordcraft",
    "notecraft",
    "mailcraft",
    "lightcraft",
    "designcraft",
    "cadcraft",
    "pdfcraft",
    "texturecraft",
  ];
  assert.deepEqual(
    (await import("../../agent-native/shell/artcraftCatalog.ts")).artcraftCatalog
      .filter((app) => app.web?.teamOnly)
      .map((app) => app.id),
    ["gridcraft"],
  );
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
    const originalApp = upstream.find((app) => app.id === id);
    const original = originalApp.web;
    assert.equal(version, original.version);
    assert.ok(original.url.startsWith(`${originalApp.source}/releases/download/v${version}/`));
    assert.notEqual(sha256, original.sha256);
  }
  assert.equal(first.figcraft.sha256, second.figcraft.sha256);
  assert.notEqual(first.photocraft.sha256, second.photocraft.sha256);
});

test("EffectCraft archive step checks notices, licences, and font notices before zipping", (t) => {
  const workflow = readFileSync(join(__dirname, "../workflows/desktop-team-editors.yml"), "utf8");
  const match = workflow.match(
    /- name: Archive the patched editor for on-demand installation[\s\S]*?run: \|\n([\s\S]*?)\n      - uses:/,
  );
  assert.ok(match, "Archive step not found in desktop-team-editors.yml");
  const script = match[1]
    .replace(/^ {10}/gm, "")
    .replaceAll("${{ matrix.app }}", "effectcraft")
    .split("\n# Stable metadata")[0];
  const dir = mkdtempSync(join(tmpdir(), "effectcraft-archive-step-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const dist = join(dir, "dist");
  mkdirSync(join(dist, "font-notices/fonts/inter"), { recursive: true });
  writeFileSync(join(dist, "index.html"), '<script src="effectcraft_web.js"></script>\n');
  for (const file of [
    "effectcraft_web.js",
    "effectcraft_web_bg.wasm",
    "worker.js",
    "sw.js",
    "audio-worklet.js",
    "NOTICE",
    "LICENSE-MIT",
    "LICENSE-APACHE",
    "ATTRIBUTION.md",
    "font-notices/ATTRIBUTION.md",
    "font-notices/LICENSE-MIT",
    "font-notices/fonts/inter/OFL.txt",
  ]) {
    writeFileSync(join(dist, file), "content\n");
  }
  const runStep = () =>
    execFileSync("bash", ["-c", script], {
      cwd: dist,
      stdio: "pipe",
    });
  runStep();
  rmSync(join(dist, "font-notices"), { recursive: true, force: true });
  assert.throws(runStep);
});

test("NoteCraft archive step checks notices, licences, and font notices before zipping", (t) => {
  const workflow = readFileSync(join(__dirname, "../workflows/desktop-team-editors.yml"), "utf8");
  const match = workflow.match(
    /- name: Archive the patched editor for on-demand installation[\s\S]*?run: \|\n([\s\S]*?)\n      - uses:/,
  );
  assert.ok(match, "Archive step not found in desktop-team-editors.yml");
  const script = match[1]
    .replace(/^ {10}/gm, "")
    .replaceAll("${{ matrix.app }}", "notecraft")
    .split("\n# Stable metadata")[0];
  const dir = mkdtempSync(join(tmpdir(), "notecraft-archive-step-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const dist = join(dir, "dist");
  mkdirSync(join(dist, "licenses"), { recursive: true });
  mkdirSync(join(dist, "font-notices"), { recursive: true });
  writeFileSync(join(dist, "index.html"), '<canvas id="notecraft_canvas"></canvas>\n');
  writeFileSync(join(dist, "VERSION"), "0.0.42\n");
  for (const file of [
    "notecraft-web.js",
    "notecraft-web_bg.wasm",
    "NOTICE",
    "LICENSE-MIT",
    "LICENSE-APACHE",
    "ATTRIBUTION.md",
    "OFL-NotoSansCJKsc.txt",
    "licenses/PDF-RENDERING-NOTICES.txt",
    "font-notices/OFL-NotoSans.txt",
  ]) {
    writeFileSync(join(dist, file), "content\n");
  }
  const runStep = () =>
    execFileSync("bash", ["-c", script], {
      cwd: dist,
      stdio: "pipe",
    });
  runStep();
  rmSync(join(dist, "font-notices"), { recursive: true, force: true });
  assert.throws(runStep);
  mkdirSync(join(dist, "font-notices"), { recursive: true });
  writeFileSync(join(dist, "font-notices/OFL-NotoSans.txt"), "content\n");
  rmSync(join(dist, "licenses"), { recursive: true, force: true });
  assert.throws(runStep);
});

test("MailCraft archive step checks notices, licences, and font notices before zipping", (t) => {
  const workflow = readFileSync(join(__dirname, "../workflows/desktop-team-editors.yml"), "utf8");
  const match = workflow.match(
    /- name: Archive the patched editor for on-demand installation[\s\S]*?run: \|\n([\s\S]*?)\n      - uses:/,
  );
  assert.ok(match, "Archive step not found in desktop-team-editors.yml");
  const script = match[1]
    .replace(/^ {10}/gm, "")
    .replaceAll("${{ matrix.app }}", "mailcraft")
    .split("\n# Stable metadata")[0];
  const dir = mkdtempSync(join(tmpdir(), "mailcraft-archive-step-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const dist = join(dir, "dist");
  mkdirSync(join(dist, "font-notices/fonts/inter"), { recursive: true });
  writeFileSync(join(dist, "index.html"), '<canvas id="mailcraft_canvas"></canvas>\n');
  writeFileSync(join(dist, "VERSION"), "0.19.0\n");
  for (const file of [
    "mailcraft-web.js",
    "mailcraft-web_bg.wasm",
    "NOTICE",
    "LICENSE-MIT",
    "LICENSE-APACHE",
    "ATTRIBUTION.md",
    "font-notices/ATTRIBUTION.md",
    "font-notices/LICENSE-MIT",
    "font-notices/fonts/inter/OFL.txt",
  ]) {
    writeFileSync(join(dist, file), "content\n");
  }
  const runStep = () =>
    execFileSync("bash", ["-c", script], {
      cwd: dist,
      stdio: "pipe",
    });
  runStep();
  rmSync(join(dist, "font-notices"), { recursive: true, force: true });
  assert.throws(runStep);
});

test("Windows team feed verifies x64 installer checksum, blockmap, and latest.yml", (t) => {
  const root = mkdtempSync(join(tmpdir(), "team-win-feed-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const version = "0.2.2010";
  const name = `Agent-Native-${version}-x64.exe`;
  const input = join(root, "input");
  mkdirSync(input);

  const exeBytes = Buffer.from("synthetic-windows-nsis-installer-bytes");
  const sha512 = createHash("sha512").update(exeBytes).digest("base64");
  writeFileSync(join(input, name), exeBytes);
  writeFileSync(join(input, `${name}.blockmap`), "blockmap-bytes");
  writeFileSync(
    join(input, "latest.yml"),
    [
      `version: ${version}`,
      "files:",
      `  - url: ${name}`,
      `    sha512: ${sha512}`,
      `    size: ${exeBytes.length}`,
      `path: ${name}`,
      `sha512: ${sha512}`,
      "releaseDate: '2026-12-22T23:00:00.000Z'",
      "",
    ].join("\n"),
  );

  const assemble = (out) =>
    execFileSync(
      process.execPath,
      [
        "--experimental-strip-types",
        join(__dirname, "assemble-team-windows.mjs"),
        input,
        out,
        version,
      ],
      { stdio: "pipe" },
    );

  const out = join(root, "out");
  assemble(out);
  const base = new URL(`https://example.invalid/v${version}/`);
  const info = parseUpdateInfo(readFileSync(join(out, "latest.yml"), "utf8"), "latest.yml", base);
  assert.equal(info.version, version);
  assert.equal(info.path, name);
  assert.equal(info.sha512, sha512);
  const resolved = resolveFiles(info, base);
  assert.equal(resolved.length, 1);
  assert.equal(findFile(resolved, "exe").info.url, name);
  assert.deepEqual(readFileSync(join(out, name)), exeBytes);
  assert.equal(readFileSync(join(out, `${name}.blockmap`), "utf8"), "blockmap-bytes");

  // Tampered installer bytes must be rejected before publish.
  writeFileSync(join(input, name), Buffer.from("tampered-windows-nsis-installer-bytes!"));
  assert.throws(() => assemble(join(root, "tampered")), /Size or digest mismatch/);
  writeFileSync(join(input, name), exeBytes);

  // Missing or empty blockmap must be rejected.
  writeFileSync(join(input, `${name}.blockmap`), "");
  assert.throws(() => assemble(join(root, "empty-blockmap")), /Missing or empty blockmap/);
  writeFileSync(join(input, `${name}.blockmap`), "blockmap-bytes");

  // Stale manifest version must be rejected.
  const latestPath = join(input, "latest.yml");
  writeFileSync(latestPath, readFileSync(latestPath, "utf8").replace(version, "0.2.2009"));
  assert.throws(() => assemble(join(root, "stale")), /0\.2\.2009/);
});

test(
  "Windows release attach publishes latest.yml only after installer and blockmap digests verify",
  { skip: platform() === "win32" },
  (t) => {
    const root = mkdtempSync(join(tmpdir(), "team-win-attach-"));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const runNumber = "2011";
    const version = `0.2.${runNumber}`;
    const tag = `v${version}`;
    const exeName = `Agent-Native-${version}-x64.exe`;
    const blockmapName = `${exeName}.blockmap`;

    const releaseDir = join(root, "release");
    mkdirSync(releaseDir);
    const exeBytes = Buffer.from("verified-exe-payload");
    const blockmapBytes = Buffer.from("verified-blockmap-payload");
    const manifestBytes = Buffer.from(`version: ${version}\npath: ${exeName}\n`);
    writeFileSync(join(releaseDir, exeName), exeBytes);
    writeFileSync(join(releaseDir, blockmapName), blockmapBytes);
    writeFileSync(join(releaseDir, "latest.yml"), manifestBytes);

    const binDir = join(root, "bin");
    mkdirSync(binDir);
    const statePath = join(root, "gh-state.json");
    const ghPath = join(binDir, "gh");
    writeFileSync(
      ghPath,
      `#!${process.execPath}
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const statePath = process.env.FAKE_GH_STATE;
const state = JSON.parse(fs.readFileSync(statePath, "utf8"));
const args = process.argv.slice(2);
if (args[0] === "api") {
  process.stdout.write(JSON.stringify({ draft: state.draft, assets: state.assets }));
  process.exit(0);
}
if (args[0] === "release" && args[1] === "upload") {
  const filePath = args[3];
  const name = path.basename(filePath);
  state.uploads.push(name);
  if (state.failUpload === name) {
    fs.writeFileSync(statePath, JSON.stringify(state));
    process.exit(1);
  }
  const bytes = fs.readFileSync(filePath);
  const digest = state.corruptDigest === name
    ? "sha256:" + "0".repeat(64)
    : "sha256:" + crypto.createHash("sha256").update(bytes).digest("hex");
  state.assets = state.assets.filter((a) => a.name !== name);
  state.assets.push({ name, state: "uploaded", digest });
  fs.writeFileSync(statePath, JSON.stringify(state));
  process.exit(0);
}
process.exit(2);
`,
      { mode: 0o755 },
    );

    const runAttach = (initialState) => {
      writeFileSync(
        statePath,
        JSON.stringify({ draft: false, assets: [], uploads: [], ...initialState }),
      );
      let ok = true;
      try {
        execFileSync(
          "bash",
          [
            join(__dirname, "attach-windows-team-release.sh"),
            "BuilderIO/agent-native-desktop-releases",
            tag,
          ],
          {
            cwd: root,
            stdio: "pipe",
            env: {
              ...process.env,
              PATH: `${binDir}:${process.env.PATH}`,
              GITHUB_RUN_NUMBER: runNumber,
              FAKE_GH_STATE: statePath,
            },
          },
        );
      } catch {
        ok = false;
      }
      return { ok, state: JSON.parse(readFileSync(statePath, "utf8")) };
    };

    // Happy path: installer + blockmap upload first, then latest.yml.
    const happy = runAttach({});
    assert.equal(happy.ok, true);
    assert.deepEqual(happy.state.uploads, [exeName, blockmapName, "latest.yml"]);

    // Idempotent retry: all matching assets already uploaded -> zero re-uploads.
    const retry = runAttach({ assets: happy.state.assets });
    assert.equal(retry.ok, true);
    assert.deepEqual(retry.state.uploads, []);

    // Draft release: refuses without uploading anything.
    const draft = runAttach({ draft: true });
    assert.equal(draft.ok, false);
    assert.deepEqual(draft.state.uploads, []);

    // Corrupted installer digest on GitHub: latest.yml must NEVER be uploaded.
    const badExeDigest = runAttach({ corruptDigest: exeName });
    assert.equal(badExeDigest.ok, false);
    assert.deepEqual(badExeDigest.state.uploads, [exeName, blockmapName]);
    assert.equal(badExeDigest.state.uploads.includes("latest.yml"), false);

    // Failed blockmap upload: latest.yml must NEVER be uploaded.
    const badBlockmap = runAttach({ failUpload: blockmapName });
    assert.equal(badBlockmap.ok, false);
    assert.deepEqual(badBlockmap.state.uploads, [exeName, blockmapName]);
    assert.equal(badBlockmap.state.uploads.includes("latest.yml"), false);
  },
);

test(
  "team-latest publish retries a transient upload failure and never promotes the manifest early",
  { skip: platform() === "win32" },
  (t) => {
    const workflow = readFileSync(join(__dirname, "../workflows/desktop-team-dmg.yml"), "utf8");
    const match = workflow.match(
      /- name: Publish to the team-latest download[\s\S]*?run: \|\n([\s\S]*?)\n  attach-intel:/,
    );
    assert.ok(match, "team-latest publish step not found in desktop-team-dmg.yml");
    const script = match[1].replace(/^ {10}/gm, "");

    const root = mkdtempSync(join(tmpdir(), "team-latest-publish-"));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const releaseDir = join(root, "release");
    mkdirSync(releaseDir);
    for (const name of [
      "Agent-Native-0.2.2761-arm64.zip",
      "Agent-Native-0.2.2761-arm64.dmg",
      "Agent-Native-0.2.2761-arm64.zip.blockmap",
      "Agent-Native-0.2.2761-arm64.dmg.blockmap",
      "latest-mac.yml",
    ]) {
      writeFileSync(join(releaseDir, name), name);
    }

    const binDir = join(root, "bin");
    mkdirSync(binDir);
    // No real backoff sleeps in tests; retry pacing is covered by the stub log.
    writeFileSync(join(binDir, "sleep"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    const logPath = join(root, "gh.log");
    writeFileSync(
      join(binDir, "gh"),
      `#!${process.execPath}
const fs = require("node:fs");
const args = process.argv.slice(2);
fs.appendFileSync(process.env.FAKE_GH_LOG, args.join(" ") + "\\n");
const mode = process.env.FAKE_GH_MODE;
const isBinariesUpload =
  args[0] === "release" && args[1] === "upload" &&
  args.some((a) => a.endsWith(".zip") || a.endsWith(".dmg"));
if (args[0] === "api" && args.includes("-X")) process.exit(0);
if (args[0] === "api") { process.stdout.write("111\\n222\\n"); process.exit(0); }
if (args[0] === "release" && args[1] === "view") process.exit(0);
if (args[0] === "release" && args[1] === "edit") process.exit(0);
if (args[0] === "release" && args[1] === "upload") {
  if (isBinariesUpload && mode === "persistent500") {
    process.stderr.write("HTTP 500\\n");
    process.exit(1);
  }
  if (isBinariesUpload && mode === "transient500") {
    const log = fs.readFileSync(process.env.FAKE_GH_LOG, "utf8");
    const binariesAttempts = log
      .split("\\n")
      .filter((l) => l.startsWith("release upload") && !l.includes("latest-mac.yml")).length;
    if (binariesAttempts === 1) {
      process.stderr.write("HTTP 500 (https://api.github.com/repos/x/y/releases/assets/1)\\n");
      process.exit(1);
    }
  }
  process.exit(0);
}
process.exit(2);
`,
      { mode: 0o755 },
    );

    const runStep = (mode) => {
      writeFileSync(logPath, "");
      const outputPath = join(root, "github-output");
      writeFileSync(outputPath, "");
      let ok = true;
      try {
        execFileSync("bash", ["-c", script], {
          cwd: root,
          stdio: "pipe",
          env: {
            ...process.env,
            PATH: `${binDir}:${process.env.PATH}`,
            FAKE_GH_LOG: logPath,
            FAKE_GH_MODE: mode,
            GH_REPO: "BuilderIO/agent-native-desktop",
            GITHUB_RUN_NUMBER: "2761",
            GITHUB_RUN_ID: "53294705698",
            GITHUB_SHA: "9c20ed7a528033efe2b9bfad4e984b37b8013de5",
            GITHUB_OUTPUT: outputPath,
          },
        });
      } catch {
        ok = false;
      }
      const log = readFileSync(logPath, "utf8").split("\n").filter(Boolean);
      return {
        ok,
        binaries: log.filter(
          (l) => l.startsWith("release upload") && !l.includes("latest-mac.yml"),
        ).length,
        manifests: log.filter((l) => l.includes("release/latest-mac.yml")).length,
        deletes: log.filter((l) => l.includes("-X DELETE")).length,
        log,
      };
    };

    const clean = runStep("clean");
    assert.equal(clean.ok, true);
    assert.equal(clean.binaries, 1);
    assert.equal(clean.manifests, 1);
    assert.equal(clean.deletes, 2);

    // The run 53294705698 failure: one HTTP 500 on the binaries upload.
    // The retry must recover and still promote the manifest last.
    const transient = runStep("transient500");
    assert.equal(transient.ok, true);
    assert.equal(transient.binaries, 2);
    assert.equal(transient.manifests, 1);
    assert.equal(transient.deletes, 2);
    const manifestIndex = transient.log.findIndex((l) => l.includes("release/latest-mac.yml"));
    const secondBinariesIndex = transient.log
      .map((l, i) => ({ l, i }))
      .filter(({ l }) => l.startsWith("release upload") && !l.includes("latest-mac.yml"))[1].i;
    assert.ok(manifestIndex > secondBinariesIndex);

    // Persistent failure: step fails after retries, manifest is never
    // promoted and stale assets are never deleted.
    const persistent = runStep("persistent500");
    assert.equal(persistent.ok, false);
    assert.equal(persistent.binaries, 3);
    assert.equal(persistent.manifests, 0);
    assert.equal(persistent.deletes, 0);
  },
);
