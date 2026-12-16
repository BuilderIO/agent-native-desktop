// @effect-diagnostics nodeBuiltinImport:off -- macOS packaging runs in the desktop main process.
import { t3Guest } from "@agent-native/shell/t3Guest";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NodeCrypto from "node:crypto";
import * as NodeChildProcess from "node:child_process";
import * as NodeUtil from "node:util";

import { standaloneUpdateScript } from "./T3SidebarUpdate.ts";

const run = NodeUtil.promisify(NodeChildProcess.execFile);
const sha = (data: Buffer) => NodeCrypto.createHash("sha256").update(data).digest("hex");
export const nativeBuild = "2";
const release = {
  version: "0.1.16",
  hash: "872a5a8b8349c1dca75fa4fc1e03ec0ea113a4daa5bd78e504fcf135248d991a",
};
type Entry = { files?: Record<string, Entry>; offset?: string; size?: number; integrity?: object };

// Keep upstream's desktop, preload, protocol handlers, native dependencies and server
// together. Only a kept edition can replace the packaged client. No mutable JS is
// loaded from the workspace at runtime.
export async function nativeArchive(
  input: Buffer,
  root: string,
  clientDir?: string,
  launcher?: string,
) {
  const start = 8 + input.readUInt32LE(4);
  const header: Entry = JSON.parse(input.subarray(16, 16 + input.readUInt32LE(12)).toString());
  const find = (name: string) => {
    let entry = header;
    for (const part of name.split("/")) {
      const next: Entry | undefined = entry.files?.[part];
      if (!next) throw new Error("Unexpected T3 package layout: " + name);
      entry = next;
    }
    return entry;
  };
  const read = (entry: Entry) => {
    if (!entry.offset || !entry.size) throw new Error("Missing packaged entry.");
    const offset = start + Number(entry.offset);
    return input.subarray(offset, offset + entry.size).toString();
  };
  const data = [input.subarray(start)];
  let offset = input.length - start;
  function append(bytes: Buffer): Entry {
    const blockSize = 4 * 1024 * 1024;
    const blocks: string[] = [];
    for (let i = 0; i < bytes.length || i === 0; i += blockSize)
      blocks.push(sha(bytes.subarray(i, i + blockSize)));
    const entry = {
      offset: String(offset),
      size: bytes.length,
      integrity: { algorithm: "SHA256", hash: sha(bytes), blocks, blockSize },
    };
    data.push(bytes);
    offset += bytes.length;
    return entry;
  }
  const desktop = find("apps/desktop/dist-electron").files!;
  const boot = read(find("apps/desktop/dist-electron/boot.cjs"));
  const main = read(find("apps/desktop/dist-electron/main.cjs"));
  const marker = 'current: "t3code-v2"';
  if (main.split(marker).length !== 2 || !boot.includes('require("./main.cjs")'))
    throw new Error("Check the native profile layout for this release.");
  // Electron session/cache storage and macOS Safe Storage Keychain service name must not collide with a separately installed T3.
  const pkg = JSON.parse(read(find("package.json"))) as Record<string, unknown>;
  pkg["name"] = "agent-native-t3-custom";
  header.files!["package.json"] = append(Buffer.from(JSON.stringify(pkg, null, 2) + "\n"));
  desktop["main.cjs"] = append(
    Buffer.from(main.replace(marker, 'current: "agent-native-t3-custom"')),
  );
  desktop["boot.cjs"] = append(
    Buffer.from(
      [
        "process.env.T3CODE_HOME = " + JSON.stringify(NodePath.join(root, "profile")) + ";",
        'process.env.T3CODE_DISABLE_AUTO_UPDATE = "true";',
        'process.env.T3CODE_TELEMETRY_ENABLED = "0";',
        ...(clientDir && launcher
          ? [
              `require("electron").app.on("browser-window-created", (_, win) => (${standaloneUpdateScript(launcher)})(win.webContents, "t3code://app"));`,
            ]
          : []),
        'require("electron").app.once("browser-window-created", (_, win) => {',
        '  win.webContents.once("did-finish-load", () => require("node:fs").writeFile(' +
          JSON.stringify(NodePath.join(root, "launched")) +
          ', "", () => {}));',
        "});",
        boot,
      ].join("\n"),
    ),
  );
  if (clientDir) {
    async function pack(dir: string): Promise<Entry> {
      const files: Record<string, Entry> = Object.create(null);
      for (const name of (await NodeFSP.readdir(dir)).sort()) {
        const file = NodePath.join(dir, name);
        const stat = await NodeFSP.lstat(file);
        if (stat.isDirectory()) files[name] = await pack(file);
        else if (stat.isFile()) files[name] = append(await NodeFSP.readFile(file));
        else throw new Error("Expected regular files in kept T3 client.");
      }
      return { files };
    }
    const replacement = await pack(clientDir);
    if (!replacement.files?.["index.html"]?.size) throw new Error("Missing T3 client index.");
    Object.assign(find("apps/server/dist").files!, { client: replacement });
  }
  const json = Buffer.from(JSON.stringify(header));
  const padded = (json.length + 3) & ~3;
  const prefix = Buffer.alloc(16 + padded);
  [4, padded + 8, padded + 4, json.length].forEach((value, i) =>
    prefix.writeUInt32LE(value, i * 4),
  );
  json.copy(prefix, 16);
  return { headerHash: sha(json), archive: Buffer.concat([prefix, ...data]) };
}

export async function stageNativeT3(options: {
  stage: string;
  root: string;
  launcher: string;
  cache: string;
  version: string;
  clientDir?: string | undefined;
}) {
  const { stage, root, cache, version, clientDir } = options;
  if (
    version !== release.version ||
    HostProcess.Architecture.defaultValue() !== "arm64" ||
    HostProcess.Platform.defaultValue() !== "darwin"
  )
    throw new Error("No verified native T3 build for this version and architecture.");
  const zip = NodePath.join(cache, "T3-Code-" + version + "-arm64.zip");
  await NodeFSP.mkdir(cache, { recursive: true });
  const verified = async (file: string) =>
    (await NodeFSP.lstat(file)).isFile() && sha(await NodeFSP.readFile(file)) === release.hash;
  if (!(await verified(zip).catch(() => false))) {
    const download = NodePath.join(stage, "release.zip");
    await run("/usr/bin/curl", [
      "-fsSL",
      "--proto",
      "=https",
      "--max-time",
      "600",
      "-o",
      download,
      t3Guest.source + "/releases/download/v" + version + "/" + NodePath.basename(zip),
    ]);
    if (!(await verified(download))) throw new Error("T3 desktop download checksum mismatch.");
    await NodeFSP.rename(download, zip);
  }
  await run("/usr/bin/ditto", ["-xk", zip, stage]);
  const apps = (await NodeFSP.readdir(stage, { withFileTypes: true })).filter(
    (entry) => entry.isDirectory() && entry.name.endsWith(".app"),
  );
  if (apps.length !== 1) throw new Error("Expected one desktop app in the verified release.");
  const bundle = NodePath.join(stage, apps[0]!.name);
  await run("/usr/bin/codesign", ["--verify", "--strict", "--deep", bundle]);
  const contents = NodePath.join(bundle, "Contents");
  const plist = NodePath.join(contents, "Info.plist");
  const archive = NodePath.join(contents, "Resources", "app.asar");
  // Read with a neutral extension so Electron's fs treats the archive as a file.
  const raw = NodePath.join(stage, "source.bin");
  await NodeFSP.rename(archive, raw);
  const result = await nativeArchive(
    await NodeFSP.readFile(raw),
    root,
    clientDir,
    options.launcher,
  );
  const output = NodePath.join(stage, "output.bin");
  await NodeFSP.writeFile(output, result.archive);
  await NodeFSP.rename(output, archive);
  const info = JSON.parse(
    (await run("/usr/bin/plutil", ["-convert", "json", "-o", "-", plist])).stdout,
  );
  if (info.CFBundleShortVersionString !== version) throw new Error("Wrong T3 desktop version.");
  Object.assign(info, {
    CFBundleIdentifier: "com.agentnative.t3standalone",
    CFBundleName: "T3 (Custom)",
    CFBundleDisplayName: "T3 (Custom)",
    T3StandaloneBuild: version,
    T3NativeDesktop: nativeBuild,
    T3SidebarUpdate: !!clientDir,
    T3Edition: clientDir ? NodePath.basename(NodePath.dirname(clientDir)) : "stock",
    ElectronAsarIntegrity: {
      "Resources/app.asar": { algorithm: "SHA256", hash: result.headerHash },
    },
  });
  const json = NodePath.join(stage, "info.json");
  await NodeFSP.writeFile(json, JSON.stringify(info));
  await run("/usr/bin/plutil", ["-convert", "xml1", "-o", plist, json]);
  await NodeFSP.rename(
    NodePath.join(contents, "MacOS", info.CFBundleExecutable),
    NodePath.join(contents, "MacOS", "T3 (Custom)"),
  );
  await run("/usr/bin/plutil", ["-replace", "CFBundleExecutable", "-string", "T3 (Custom)", plist]);
  return bundle;
}
