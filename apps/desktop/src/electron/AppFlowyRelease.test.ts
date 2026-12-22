// oxlint-disable effecttsgo/node-builtin-import -- Exercise the release download, unpack and activation in a temporary profile.
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeStreamPromises from "node:stream/promises";
import * as NodeZlib from "node:zlib";
import * as NodeFS from "node:fs";
import * as Yauzl from "yauzl";
import { expect, it, vi } from "vite-plus/test";
import { APPFLOWY_EDITION_BUNDLE_ID } from "./AppFlowyApp.ts";
import {
  APPFLOWY_SOURCE,
  createAppFlowySource,
  type AppFlowyRelease,
  type AppFlowySourceExec,
} from "./AppFlowySource.ts";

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

const arch = HostProcess.Architecture.defaultValue() === "arm64" ? "arm64" : "x86_64";
const team = "TEAM123456";
type Build = { bundle?: string; version?: string; archs?: string; team?: string; extra?: string };

function edition(build: Build = {}) {
  const plist = `<plist><dict><key>CFBundleIdentifier</key><string>${build.bundle ?? APPFLOWY_EDITION_BUNDLE_ID}</string><key>CFBundleShortVersionString</key><string>${build.version ?? APPFLOWY_SOURCE.version}</string></dict></plist>`;
  return zip({
    "AppFlowy.app/Contents/Info.plist": plist,
    "AppFlowy.app/Contents/MacOS/AppFlowy": `archs=${build.archs ?? arch} team=${build.team ?? team}`,
    ...(build.extra ? { [build.extra]: "x" } : {}),
  });
}

const pin = (archive: Buffer, size = archive.length): AppFlowyRelease => ({
  url: "https://example.invalid/AppFlowy.zip",
  size,
  sha256: NodeCrypto.hash("sha256", archive),
  teamId: team,
  arch,
});

async function fixture(
  release: AppFlowyRelease,
  served: Buffer[],
  options: { notarized?: boolean } = {},
) {
  const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "appflowy-release-"));
  const commands: string[] = [];
  const binary = (app: string) =>
    NodeFSP.readFile(NodePath.join(app, "Contents", "MacOS", "AppFlowy"), "utf8");
  // macOS tools are simulated over the unpacked files so the suite runs anywhere.
  const exec: AppFlowySourceExec = {
    run: async (file, args) => {
      commands.push(NodePath.basename(file));
      const ok = (stdout = "", stderr = "") => ({ stdout, stderr });
      if (file === "/usr/bin/ditto") {
        const [, , archive, target] = args as [string, string, string, string];
        const zipFile = await Yauzl.openPromise(archive, { autoClose: false });
        try {
          for await (const entry of zipFile.eachEntry()) {
            const path = NodePath.join(target, entry.fileName);
            await NodeFSP.mkdir(NodePath.dirname(path), { recursive: true });
            await NodeStreamPromises.pipeline(
              await zipFile.openReadStreamPromise(entry),
              NodeFS.createWriteStream(path),
            );
          }
        } finally {
          zipFile.close();
        }
        return ok();
      }
      if (file === "/usr/libexec/PlistBuddy") {
        const key = /^Print :(\S+)$/.exec(args[1]!)![1];
        const text = await NodeFSP.readFile(args[2]!, "utf8");
        return ok(new RegExp(`<key>${key}</key><string>([^<]*)</string>`).exec(text)?.[1] ?? "");
      }
      if (file === "/usr/bin/lipo")
        return ok(
          /archs=(\S+)/
            .exec(await binary(NodePath.join(args[1]!, "../../..")))![1]!
            .replace(",", " "),
        );
      if (file === "/usr/bin/codesign") {
        const app = args.at(-1)!;
        if (args.includes("--verify")) return ok();
        return ok(
          "",
          `Executable=${app}\nTeamIdentifier=${/team=(\S+)/.exec(await binary(app))![1]}\n`,
        );
      }
      if (file === "/usr/sbin/spctl") {
        if (options.notarized === false) throw new Error("rejected: unnotarized Developer ID");
        return ok();
      }
      throw new Error(`Unexpected command ${file}`);
    },
  };
  const findGit = vi.fn(async () => undefined);
  const fetchRelease = vi.fn(async (_url: string, _init: RequestInit) => {
    const body = served.shift();
    if (!body) return new Response(null, { status: 503 });
    return new Response(new Uint8Array(body), {
      headers: { "content-length": String(body.length) },
    });
  });
  const source = createAppFlowySource({
    root,
    env: { PATH: "" },
    findGit,
    installGit: vi.fn(async () => {}),
    gitDownload: { title: "Git", bytes: 1 },
    patchesDir: () => undefined,
    toolDirs: [],
    xcodeDeveloperDirs: [],
    exec,
    release,
    fetchRelease,
  });
  return { root, source, commands, findGit, fetchRelease };
}

it("installs the published edition on Get with no Xcode, tools or checkout", async () => {
  const archive = edition();
  const f = await fixture(pin(archive), [archive]);
  const stages: string[] = [];
  let published = 0;
  expect(
    await f.source.install(
      new AbortController().signal,
      () => published++,
      (stage) => stages.push(stage),
    ),
  ).toBe(APPFLOWY_SOURCE.version);
  expect(published).toBe(1);
  expect(stages).toEqual(["downloading", "installing"]);
  expect(f.commands).not.toContain("xcodebuild");
  expect(f.commands).not.toContain("cargo");
  expect(f.findGit).not.toHaveBeenCalled();
  expect(f.fetchRelease.mock.calls[0]![1]).toMatchObject({ credentials: "omit" });
  const active = await f.source.edition();
  expect(active?.appPath).toMatch(/editions\/[0-9a-f-]{36}\/AppFlowy\.app$/);
  const state = JSON.parse(await NodeFSP.readFile(NodePath.join(f.root, "editions.json"), "utf8"));
  expect(Object.values(state.commits)).toEqual([APPFLOWY_SOURCE.commit]);
  expect((await f.source.status()).prepared).toBe(false);
  // A kept edition is reused: no second download.
  await f.source.install(new AbortController().signal, () => published++);
  expect(f.fetchRelease).toHaveBeenCalledOnce();
  expect(published).toBe(1);
});

it.each<[string, (good: Buffer) => [AppFlowyRelease, Buffer], { notarized?: boolean }?]>([
  ["a wrong size", (good) => [pin(good, good.length + 1), good]],
  ["a wrong digest", (good) => [{ ...pin(good), sha256: "0".repeat(64) }, good]],
  [
    "a file outside the app",
    () => {
      const bad = edition({ extra: "Other.app/run" });
      return [pin(bad), bad];
    },
  ],
  [
    "another bundle id",
    () => {
      const bad = edition({ bundle: "com.appflowy.appflowy.flutter" });
      return [pin(bad), bad];
    },
  ],
  [
    "another version",
    () => {
      const bad = edition({ version: "0.0.1" });
      return [pin(bad), bad];
    },
  ],
  [
    "another architecture",
    () => {
      const bad = edition({ archs: arch === "arm64" ? "x86_64" : "arm64" });
      return [pin(bad), bad];
    },
  ],
  [
    "another team",
    () => {
      const bad = edition({ team: "SOMEONEELS" });
      return [pin(bad), bad];
    },
  ],
  ["a build Gatekeeper rejects", (good) => [pin(good), good], { notarized: false }],
])("refuses %s and leaves no edition or partial files", async (_case, make, options) => {
  const good = edition();
  const [release, served] = make(good);
  const f = await fixture(release, [served], options);
  await expect(f.source.install(new AbortController().signal, () => {})).rejects.toThrow();
  expect(await f.source.edition()).toBeNull();
  expect(await NodeFSP.readdir(NodePath.join(f.root, "editions"))).toEqual([]);
  expect(f.commands).not.toContain("xcodebuild");
  expect(f.findGit).not.toHaveBeenCalled();
});

it("leaves nothing when Get is cancelled at publication, then installs on retry", async () => {
  const archive = edition();
  const f = await fixture(pin(archive), [archive, archive]);
  await expect(
    f.source.install(new AbortController().signal, () => {
      throw new Error("cancelled");
    }),
  ).rejects.toThrow("cancelled");
  expect(await f.source.edition()).toBeNull();
  expect(await NodeFSP.readdir(NodePath.join(f.root, "editions"))).toEqual([]);
  await f.source.install(new AbortController().signal, () => {});
  expect(await f.source.edition()).toBeTruthy();
});
