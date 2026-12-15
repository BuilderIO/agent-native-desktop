// @effect-diagnostics nodeBuiltinImport:off -- Exercise a real Git checkout, patch rules and a scripted build for Skyline's editable source.
import { editorSourceById, skylineEditorSpec } from "@agent-native/shell/editorSources";
import { artcraftCatalog } from "@agent-native/shell/artcraftCatalog";
import {
  readSkylineIdentity,
  skylineMaxEntries,
  skylinePublisher,
  skylineRelease,
  skylineReleaseUrl,
  skylineSource,
  validSkylineRelease,
} from "@agent-native/shell/skylineSource";
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import * as NodeZlib from "node:zlib";
import { expect, it, vi } from "vite-plus/test";
import { createEditorSourceEditions, validEditorPatch } from "./EditorSourceEditions.ts";
import { createLauncherPackages } from "./LauncherPackages.ts";
import { createSourceLauncher } from "./SourceLauncher.ts";

const execFile = NodeUtil.promisify(NodeChildProcess.execFile);
const mods = NodePath.join(import.meta.dirname, "../../../../agent-native/mods/telegram");
const fixtureIdentity = { id: "1", hash: "f".repeat(32) };

const edit = (file: string, from: string, to: string) =>
  [
    `diff --git a/${file} b/${file}`,
    `--- a/${file}`,
    `+++ b/${file}`,
    "@@ -1 +1 @@",
    `-${from}`,
    `+${to}`,
    "",
  ].join("\n");

async function git(cwd: string, args: string[]) {
  const { stdout } = await execFile("git", args, {
    cwd,
    env: {
      PATH: process.env.PATH,
      GIT_AUTHOR_NAME: "Test",
      GIT_AUTHOR_EMAIL: "test@localhost",
      GIT_COMMITTER_NAME: "Test",
      GIT_COMMITTER_EMAIL: "test@localhost",
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_NOSYSTEM: "1",
    },
  });
  return stdout.trim();
}

it("keeps Skyline's source identity single-sourced and its download gated on a release", () => {
  expect(skylineEditorSpec).toMatchObject({
    id: skylineSource.id,
    source: skylineSource.upstream,
    version: skylineSource.version,
    revision: skylineSource.revision,
  });
  expect(artcraftCatalog.some((app) => app.id === skylineSource.id)).toBe(false);
  if (!skylineRelease) {
    expect(editorSourceById(skylineSource.id)).toBeUndefined();
    return;
  }
  expect(validSkylineRelease(skylineRelease)).toBe(true);
  expect(editorSourceById(skylineSource.id)).toBe(skylineEditorSpec);
});

it("accepts the shipped base patches and refuses edits that touch sponsored messages", () => {
  for (const name of skylineSource.patches.map((patch) => patch.name)) {
    expect(
      validEditorPatch(
        skylineEditorSpec,
        NodeFS.readFileSync(NodePath.join(mods, name), "utf8"),
        "base",
      ),
    ).toBe(true);
  }
  const ordinary = edit("src/components/left/Header.tsx", "a", "b");
  expect(validEditorPatch(skylineEditorSpec, ordinary)).toBe(true);
  for (const file of [
    "src/components/middle/message/SponsoredMessage.tsx",
    "src/components/common/BotAdPane.tsx",
    "src/global/sponsored/index.ts",
    "package.json",
    "package-lock.json",
    "vite.config.ts",
    "index.html",
    "plugins/webManifest.ts",
    "src/assets/localization/fallback.strings",
    "public/favicon.svg",
  ]) {
    expect(
      validEditorPatch(
        skylineEditorSpec,
        ordinary.replaceAll("src/components/left/Header.tsx", file),
      ),
    ).toBe(false);
  }
  for (const [from, to] of [
    ["a", "if (isSponsored) return null;"],
    ["const sponsoredMessage = 1;", "const x = 1;"],
    ["a", "<BotAdPane />"],
  ] as const) {
    expect(validEditorPatch(skylineEditorSpec, edit("src/util/index.ts", from, to))).toBe(false);
  }
  expect(validEditorPatch(skylineEditorSpec, edit("index.html", "a", "b"), "base")).toBe(true);
  expect(
    validEditorPatch(
      skylineEditorSpec,
      edit("src/assets/localization/fallback.strings", "a", "b"),
      "base",
    ),
  ).toBe(true);
});

it("reads the Telegram API identity only when it is complete and well formed", () => {
  const good = { TELEGRAM_API_ID: "12345", TELEGRAM_API_HASH: "0123456789abcdef0123456789abcdef" };
  expect(readSkylineIdentity(good)).toEqual({ id: "12345", hash: good.TELEGRAM_API_HASH });
  for (const bad of [
    {},
    { TELEGRAM_API_ID: "12345" },
    { TELEGRAM_API_HASH: good.TELEGRAM_API_HASH },
    { ...good, TELEGRAM_API_ID: "0" },
    { ...good, TELEGRAM_API_ID: "12a" },
    { ...good, TELEGRAM_API_HASH: "short" },
  ]) {
    expect(readSkylineIdentity(bad)).toBeUndefined();
  }
});

async function fixture(tmp: string) {
  const source = NodePath.join(tmp, "remote");
  await NodeFSP.mkdir(source, { recursive: true });
  const files: Record<string, string> = {
    ".gitignore": "node_modules/\n",
    "package.json": "{}\n",
    "package-lock.json": "{}\n",
    "index.html": "<title>Telegram Web</title>\n",
    "plugins/webManifest.ts": "export {};\n",
    "src/assets/localization/fallback.strings": "app = Telegram\n",
    "src/app.ts": "stock\n",
    "public/get/page.html": "x\n",
    "public/share/page.html": "x\n",
    "public/unsupported.png": "x\n",
    "public/icon-dev.png": "x\n",
    "public/keep.txt": "x\n",
  };
  await git(source, ["init", "--quiet"]);
  for (const [file, text] of Object.entries(files)) {
    await NodeFSP.mkdir(NodePath.dirname(NodePath.join(source, file)), { recursive: true });
    await NodeFSP.writeFile(NodePath.join(source, file), text);
  }
  await git(source, ["add", "."]);
  await git(source, ["commit", "--quiet", "-m", "initial"]);
  const revision = await git(source, ["rev-parse", "HEAD"]);

  const patches = NodePath.join(tmp, "telegram");
  await NodeFSP.mkdir(NodePath.join(patches, "brand/public"), { recursive: true });
  await NodeFSP.mkdir(NodePath.join(patches, "brand/src/assets"), { recursive: true });
  await NodeFSP.writeFile(NodePath.join(patches, "brand/public/favicon.svg"), "<svg/>");
  await NodeFSP.writeFile(NodePath.join(patches, "brand/src/assets/logo.svg"), "<svg/>");
  await NodeFSP.writeFile(NodePath.join(patches, "LICENSE"), "GPL");
  await NodeFSP.writeFile(NodePath.join(patches, "SOURCE.md"), "source");
  await NodeFSP.writeFile(
    NodePath.join(patches, "001-brand.patch"),
    edit("index.html", "<title>Telegram Web</title>", "<title>Skyline</title>"),
  );

  const bin = NodePath.join(tmp, "bin");
  const npmDir = NodePath.join(tmp, "lib/node_modules/npm/bin");
  await NodeFSP.mkdir(bin);
  await NodeFSP.mkdir(npmDir, { recursive: true });
  await NodeFSP.writeFile(NodePath.join(npmDir, "npm-cli.js"), "");
  await NodeFSP.writeFile(
    NodePath.join(bin, "git"),
    `#!/bin/sh\nexec "${(await execFile("which", ["git"])).stdout.trim()}" "$@"\n`,
    { mode: 0o755 },
  );
  const log = NodePath.join(tmp, "calls.log");
  await NodeFSP.writeFile(
    NodePath.join(bin, "node"),
    `#!/bin/sh
set -eu
echo "$*" >> "${log}"
case "$1" in
-v) echo v24.15.0 ;;
*/npm-cli.js)
  test "$2" = ci && test "$3" = --ignore-scripts || exit 1
  test ! -e .git
  test -e public/favicon.svg && test -e public/keep.txt
  test ! -e public/get && test ! -e public/share && test ! -e public/unsupported.png && test ! -e public/icon-dev.png
  test "$(cat index.html)" = "<title>Skyline</title>"
  test -z "\${TELEGRAM_API_ID:-}"
  mkdir -p node_modules/vite/bin ;;
node_modules/vite/bin/vite.js)
  shift
  out=
  while [ $# -gt 0 ]; do
    if [ "$1" = --outDir ]; then out=$2; shift; fi
    shift
  done
  test "$TELEGRAM_API_ID" = 1 && test "$APP_NAME" = Skyline && test "$APP_ENV" = production
  mkdir -p "$out/assets"
  cp -R src/. "$out/assets/"
  echo '<title>Skyline</title>' > "$out/index.html" ;;
*) exit 1 ;;
esac
`,
    { mode: 0o755 },
  );
  return { source, revision, patches, bin, log };
}

it("builds, serves, keeps and rolls back an edited Skyline from a scratch tree without leaking the identity", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "skyline test "),
  );
  const { source, revision, patches, bin, log } = await fixture(tmp.path);
  const spec = { ...skylineEditorSpec, source, revision };
  let identity: typeof fixtureIdentity | undefined = fixtureIdentity;
  const make = () =>
    createEditorSourceEditions(NodePath.join(tmp.path, "store"), {
      resolveSpec: (id) => (id === "skyline" ? spec : undefined),
      basePatchesDir: () => patches,
      identity: () => identity,
      env: { PATH: bin + NodePath.delimiter + "/usr/bin:/bin" },
    });
  let editions = make();
  const packages = createLauncherPackages(
    NodePath.join(tmp.path, "pkg"),
    "t3code://app",
    [],
    Date.now,
    {
      resolveEdition: async (id) => (id === "skyline" ? editions.activeDist(id) : undefined),
    },
  );
  const serve = (path: string) =>
    packages.serve(new Request("t3code://skyline.artcraft.invalid" + path));
  try {
    expect(editions.blocked("skyline")).toBeUndefined();
    await editions.ensureTools("skyline", async () => true);
    const workspace = await editions.prepare("skyline");
    expect(await NodeFSP.readFile(NodePath.join(workspace, "index.html"), "utf8")).toContain(
      "Skyline",
    );

    await NodeFSP.writeFile(NodePath.join(workspace, "src/app.ts"), "edited\n");
    const review = await editions.diff("skyline");
    expect(review).toContain("+edited");

    identity = undefined;
    expect(editions.blocked("skyline")).toBe("identity");
    await expect(editions.preview("skyline", review)).rejects.toThrow("Telegram API identity");
    expect((await serve("/")).status).toBe(404);

    identity = fixtureIdentity;
    await editions.preview("skyline", review);
    const page = await serve("/");
    expect(await page.text()).toContain("Skyline");
    const connect = /connect-src ([^;]*)/.exec(
      page.headers.get("Content-Security-Policy") ?? "",
    )?.[1];
    expect(connect).toBe("'self' blob: wss://*.web.telegram.org https://*.web.telegram.org");
    expect(await (await serve("/assets/app.ts")).text()).toBe("edited\n");
    expect(await (await serve("/LICENSE")).text()).toBe("GPL");
    expect(await (await serve("/source-patches/001-brand.patch")).text()).toContain("Skyline");
    const calls = await NodeFSP.readFile(log, "utf8");
    expect(calls).not.toContain(fixtureIdentity.hash);
    expect(
      await NodeFSP.readFile(NodePath.join(tmp.path, "store/skyline/editions.json"), "utf8"),
    ).not.toContain(fixtureIdentity.hash);

    await editions.save("skyline");
    editions = make();
    expect((await editions.status("skyline")).saved).toBe(true);
    expect(await (await serve("/assets/app.ts")).text()).toBe("edited\n");

    await editions.rollback("skyline");
    expect(await editions.activeDist("skyline")).toBeUndefined();
    expect((await serve("/")).status).toBe(404);
    expect(await NodeFSP.readFile(NodePath.join(workspace, "src/app.ts"), "utf8")).toBe("stock\n");
  } finally {
    packages.close();
  }
});

it("refuses a build that carries a Telegram logo or touches a sponsored surface", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "skyline mark "),
  );
  const { source, revision, patches, bin } = await fixture(tmp.path);
  const spec = { ...skylineEditorSpec, source, revision };
  const editions = createEditorSourceEditions(NodePath.join(tmp.path, "store"), {
    resolveSpec: () => spec,
    basePatchesDir: () => patches,
    identity: () => fixtureIdentity,
    env: { PATH: bin + NodePath.delimiter + "/usr/bin:/bin" },
  });
  await editions.ensureTools("skyline", async () => true);
  const workspace = await editions.prepare("skyline");

  await NodeFSP.mkdir(NodePath.join(workspace, "src/components"), { recursive: true });
  await NodeFSP.writeFile(NodePath.join(workspace, "src/components/SponsoredMessage.tsx"), "x\n");
  await expect(editions.diff("skyline")).rejects.toThrow();
  await NodeFSP.rm(NodePath.join(workspace, "src/components"), { recursive: true });

  await NodeFSP.writeFile(NodePath.join(workspace, "src/mark.svg"), "<path d='M23.775 58.77'/>\n");
  const review = await editions.diff("skyline");
  await expect(editions.preview("skyline", review)).rejects.toThrow("Telegram logo");
  expect((await editions.status("skyline")).preview).toBe(false);
});

it("tells the app Skyline is blocked on its identity before asking to set up any tools", async () => {
  await using root = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "skyline blocked "),
  );
  const launcher = createSourceLauncher(
    root.path,
    "t3code://app",
    () => undefined,
    true,
    undefined,
    undefined,
    undefined,
    undefined,
    {
      resolveSpec: (id) => (id === "skyline" ? skylineEditorSpec : undefined),
      identity: () => undefined,
    },
  );
  try {
    expect(await launcher.handle({ action: "editorPrepare", id: "skyline" })).toMatchObject({
      setupIssue: "failed",
      blocked: "identity",
    });
    expect(await launcher.handle({ action: "editorStatus", id: "skyline" })).toMatchObject({
      prepared: false,
      saved: false,
    });
  } finally {
    await launcher.dispose();
  }
});

it("pins Skyline's download to its own publisher and the version of the source it was built from", () => {
  const sha256 = "a".repeat(64);
  const good = {
    version: skylineSource.version,
    sha256,
    url: skylineReleaseUrl(skylineSource.version),
  };
  expect(good.url).toBe(
    `${skylinePublisher}/releases/download/skyline-v${skylineSource.version}/skyline-web-${skylineSource.version}.zip`,
  );
  expect(validSkylineRelease(good)).toBe(true);
  expect(validSkylineRelease(undefined)).toBe(false);
  for (const bad of [
    { ...good, version: "13.0.7", url: skylineReleaseUrl("13.0.7") },
    { ...good, sha256: "A".repeat(64) },
    { ...good, sha256: "abc" },
    { ...good, url: good.url.replace("BuilderIO/agent-native-desktop", "storytold/skyline") },
    { ...good, url: skylineSource.upstream + "/releases/download/v13.0.6/skyline-web-13.0.6.zip" },
    { ...good, url: good.url.replace(".zip", ".tar.gz") },
    { ...good, url: good.url + "?x=1" },
  ]) {
    expect(validSkylineRelease(bad)).toBe(false);
  }
});

function zip(files: Record<string, string>) {
  const records: Buffer[] = [];
  const directory: Buffer[] = [];
  let offset = 0;
  for (const [path, text] of Object.entries(files)) {
    const name = Buffer.from(path);
    const data = Buffer.from(text);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50);
    local.writeUInt16LE(20, 4);
    local.writeUInt32LE(NodeZlib.crc32(data), 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50);
    central.writeUInt16LE(20, 4);
    local.copy(central, 6, 4);
    central.writeUInt32LE(offset, 42);
    records.push(local, name, data);
    directory.push(central, name);
    offset += local.length + name.length + data.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(directory.length / 2, 8);
  end.writeUInt16LE(directory.length / 2, 10);
  end.writeUInt32LE(Buffer.concat(directory).length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...records, ...directory, end]);
}

const pin = (data: Buffer, version: string) => ({
  version,
  url: skylineReleaseUrl(version),
  sha256: NodeCrypto.createHash("sha256").update(data).digest("hex"),
});

it("lets only Skyline's package hold the emoji images a real build carries", async () => {
  await using cache = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "skyline cap "),
  );
  const files = Object.fromEntries(
    Array.from({ length: 10_001 }, (_, index) => [`e/${index}.png`, "x"]),
  );
  files["index.html"] = "<title>Skyline</title>";
  expect(Object.keys(files).length).toBeLessThanOrEqual(skylineMaxEntries);
  const archive = zip(files);
  const packages = createLauncherPackages(
    cache.path,
    "t3code://app",
    ["skyline", "figcraft"].map((id) => ({ id, web: pin(archive, "1.0.0") })),
  );
  vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(archive));
  try {
    await expect(packages.ensure("figcraft", "manual")).rejects.toThrow("Too many package entries");
    const { url } = await packages.ensure("skyline", "manual");
    expect((await packages.serve(new Request(url + "e/9999.png"))).status).toBe(200);
  } finally {
    packages.close();
    vi.restoreAllMocks();
  }
});

it("serves the downloaded Skyline again after rolling back an edit or moving to another release", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "skyline pkg "));
  const { source, revision, patches, bin } = await fixture(tmp.path);
  const spec = { ...skylineEditorSpec, source, revision };
  const launcher = createSourceLauncher(
    NodePath.join(tmp.path, "launcher"),
    "t3code://app",
    () => undefined,
    true,
    undefined,
    undefined,
    undefined,
    undefined,
    {
      resolveSpec: (id) => (id === "skyline" ? spec : undefined),
      basePatchesDir: () => patches,
      identity: () => fixtureIdentity,
      env: { PATH: bin + NodePath.delimiter + "/usr/bin:/bin" },
    },
  );
  const stock = zip({
    "index.html": "<title>Skyline</title>stock download",
    "assets/app.ts": "stock\n",
  });
  const next = zip({
    "index.html": "<title>Skyline</title>next download",
    "assets/app.ts": "next\n",
  });
  vi.spyOn(globalThis, "fetch").mockImplementation(
    async (input) => new Response(String(input).includes("13.0.7") ? next : stock),
  );
  const open = (archive: Buffer, version: string) =>
    createLauncherPackages(
      NodePath.join(tmp.path, "pkg-" + version),
      "t3code://app",
      [{ id: "skyline", web: pin(archive, version) }],
      Date.now,
      { resolveEdition: (id, packageVersion) => launcher.editorEdition(id, packageVersion) },
    );
  const packages = open(stock, skylineSource.version);
  const text = async (host: ReturnType<typeof open>, url: string, path = "") =>
    (await host.serve(new Request(url + path))).text();
  try {
    const { url } = await packages.ensure("skyline", "manual");
    expect(await text(packages, url)).toContain("stock download");

    const { workspace } = (await launcher.handle({ action: "editorPrepare", id: "skyline" })) as {
      workspace: string;
    };
    await NodeFSP.writeFile(NodePath.join(workspace, "src/app.ts"), "edited\n");
    const { patch } = (await launcher.handle({ action: "editorReview", id: "skyline" })) as {
      patch: string;
    };
    await launcher.handle({ action: "editorPreview", id: "skyline", reviewedPatch: patch });
    await launcher.handle({ action: "editorSave", id: "skyline" });
    expect(await text(packages, url, "assets/app.ts")).toBe("edited\n");
    expect(await text(packages, url)).not.toContain("stock download");

    await launcher.handle({ action: "editorRollback", id: "skyline" });
    expect(await text(packages, url)).toContain("stock download");
    expect(await text(packages, url, "assets/app.ts")).toBe("stock\n");

    await NodeFSP.writeFile(NodePath.join(workspace, "src/app.ts"), "edited\n");
    const again = (await launcher.handle({ action: "editorReview", id: "skyline" })) as {
      patch: string;
    };
    await launcher.handle({ action: "editorPreview", id: "skyline", reviewedPatch: again.patch });
    await launcher.handle({ action: "editorSave", id: "skyline" });
    const upgraded = open(next, "13.0.7");
    try {
      const release = await upgraded.ensure("skyline", "manual");
      expect(await text(upgraded, release.url)).toContain("next download");
      expect(await text(upgraded, release.url, "assets/app.ts")).toBe("next\n");
    } finally {
      upgraded.close();
    }
  } finally {
    packages.close();
    vi.restoreAllMocks();
    await launcher.dispose();
  }
});
