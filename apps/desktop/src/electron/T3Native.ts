// oxlint-disable effecttsgo/node-builtin-import -- macOS packaging runs in the desktop main process.
import { t3Guest } from "@agent-native/shell/t3Guest";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NodeCrypto from "node:crypto";
import { runBundleCommand as run } from "./T3BundleCommand.ts";
import { editionServer } from "./T3Server.ts";

import { titlebarControlsCss } from "./T3StandaloneMain.ts";
import { macCliBins } from "./T3MacAgents.ts";
import { standaloneUpdateScript } from "./T3SidebarUpdate.ts";

const sha = (data: Buffer) => NodeCrypto.createHash("sha256").update(data).digest("hex");
export const customStorageName = "agent-native-t3-custom";
export const nativeBuild = "3";
const release = {
  version: "0.1.16",
  hashes: {
    arm64: "872a5a8b8349c1dca75fa4fc1e03ec0ea113a4daa5bd78e504fcf135248d991a",
    x64: "89256366c6cae8ca07fd84f17a773eac8f588032f4ec536a09a6acc8423b8a96",
  },
} as const;
type Entry = { files?: Record<string, Entry>; offset?: string; size?: number; integrity?: object };

// Startup breadcrumbs for a window that stalls before it shows: one JSON line per event in the
// standalone root, with no URLs, paths or account data. Stops once the window loads the local
// server, or after 10 minutes; a failed write is ignored.
function startupTrace(root: string) {
  return `(() => {
  try {
    const fs = require("node:fs");
    const file = ${JSON.stringify(NodePath.join(root, "startup.ndjson"))};
    const start = Date.now();
    let lines = 0;
    let windows = 0;
    let stopped = false;
    const write = (event, fields) => {
      if (stopped || lines >= 1000) return;
      lines++;
      try {
        fs.appendFileSync(file, JSON.stringify({ t: Date.now() - start, event, ...fields }) + "\\n");
      } catch {}
    };
    const target = (url) => {
      try {
        const { protocol, hostname } = new URL(url);
        if (protocol === "http:" && (hostname === "127.0.0.1" || hostname === "localhost")) return "server";
        return ["t3code:", "file:", "about:", "data:"].includes(protocol) ? protocol.slice(0, -1) : "other";
      } catch {
        return "invalid";
      }
    };
    let expected = start + 1000;
    const heartbeat = setInterval(() => {
      const now = Date.now();
      write("heartbeat", { lag: now - expected, windows });
      expected = now + 1000;
    }, 1000);
    const timeout = setTimeout(() => stop("timeout"), 600000);
    heartbeat.unref?.();
    timeout.unref?.();
    function stop(reason) {
      write("stop", { reason });
      stopped = true;
      clearInterval(heartbeat);
      clearTimeout(timeout);
    }
    try {
      fs.writeFileSync(file, "");
    } catch {}
    write("boot", {});
    const { app } = require("electron");
    app.once("ready", () => write("ready", {}));
    app.on("browser-window-created", (_, win) => {
      const window = ++windows;
      const contents = win.webContents;
      write("browser-window-created", { window });
      contents.on("did-finish-load", () => {
        const loaded = target(contents.getURL());
        write("did-finish-load", { window, target: loaded });
        if (loaded === "server" && !stopped) stop("loaded");
      });
      contents.on("did-fail-load", (_event, code, _description, url, mainFrame) =>
        write("did-fail-load", { window, code: Number(code), mainFrame: !!mainFrame, target: target(url) }),
      );
      contents.on("render-process-gone", (_event, details) =>
        write("render-process-gone", { window, reason: String(details?.reason), exitCode: Number(details?.exitCode) }),
      );
      win.on("unresponsive", () => write("unresponsive", { window }));
    });
  } catch {}
})();`;
}

function isolatedBoot(root: string) {
  // Finder does not inherit the launcher's environment. Pin storage before
  // upstream boot resolves paths or requests its single-instance lock.
  return [
    "const qaRoot = " + JSON.stringify(root) + ";",
    "Object.assign(process.env, " +
      JSON.stringify({
        HOME: root,
        CFFIXED_USER_HOME: root,
        CODEX_HOME: NodePath.join(root, ".codex"),
        CLAUDE_CONFIG_DIR: NodePath.join(root, ".claude"),
        XDG_CONFIG_HOME: NodePath.join(root, ".config"),
        XDG_DATA_HOME: NodePath.join(root, ".local", "share"),
        XDG_CACHE_HOME: NodePath.join(root, ".cache"),
      }) +
      ");",
    'require("electron").app.setPath("home", qaRoot);',
    'require("electron").app.setPath("appData", qaRoot);',
    'require("electron").app.setPath("userData", qaRoot);',
    'require("electron").app.setPath("sessionData", qaRoot);',
    'require("electron").app.setPath("logs", qaRoot);',
  ];
}

// Keep upstream's desktop, preload, protocol handlers, native dependencies and server
// together. Only a kept edition can replace the packaged client. No mutable JS is
// loaded from the workspace at runtime.
export async function nativeArchive(
  input: Buffer,
  root: string,
  clientDir?: string,
  launcher?: string,
  isolatedId?: string,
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
  const edition = clientDir && NodePath.dirname(clientDir);
  const boot = read(find("apps/desktop/dist-electron/boot.cjs"));
  const main = read(find("apps/desktop/dist-electron/main.cjs"));
  const marker = 'current: "t3code-v2"';
  if (main.split(marker).length !== 2 || !boot.includes('require("./main.cjs")'))
    throw new Error("Check the native profile layout for this release.");
  // Electron session/cache storage and macOS Safe Storage Keychain service name must not collide with a separately installed T3.
  const pkg = JSON.parse(read(find("package.json"))) as Record<string, unknown>;
  const identity = isolatedId ?? customStorageName;
  pkg["name"] = identity;
  header.files!["package.json"] = append(Buffer.from(JSON.stringify(pkg, null, 2) + "\n"));
  desktop["main.cjs"] = append(
    Buffer.from(main.replace(marker, "current: " + JSON.stringify(identity))),
  );
  desktop["boot.cjs"] = append(
    Buffer.from(
      [
        ...(isolatedId
          ? isolatedBoot(root)
          : [
              `process.env.PATH = (${macCliBins.toString()})(require("node:os").userInfo().homedir, process.env.PATH).join(":");`,
            ]),
        startupTrace(root),
        "process.env.T3CODE_HOME = " + JSON.stringify(NodePath.join(root, "profile")) + ";",
        'process.env.T3CODE_DISABLE_AUTO_UPDATE = "true";',
        'process.env.T3CODE_TELEMETRY_ENABLED = "0";',
        `require("electron").app.on("browser-window-created", (_, { webContents }) => {
          webContents.on("dom-ready", () => {
            if (webContents.getURL().startsWith("t3code://app/"))
              void webContents.insertCSS(${JSON.stringify(titlebarControlsCss)}).catch(() => {});
          });
        });`,
        // A flag-only host launch would reopen the daily profile.
        ...(edition && launcher && !isolatedId
          ? [
              `require("electron").app.on("browser-window-created", (_, win) => (${standaloneUpdateScript(
                launcher,
                NodePath.resolve(edition, "../editions.json"),
                NodePath.resolve(edition, "../../t3-host/t3-updates.json"),
                NodePath.basename(edition),
                t3Guest.version,
              )})(win.webContents, "t3code://app"));`,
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
  const modded = await editionServer(clientDir);
  if (clientDir) {
    async function pack(dir: string): Promise<Entry> {
      const files: Record<string, Entry> = Object.create(null);
      for (const name of (await NodeFSP.readdir(dir)).sort()) {
        const file = NodePath.join(dir, name);
        const stat = await NodeFSP.lstat(file);
        if (stat.isDirectory()) files[name] = await pack(file);
        else if (stat.isFile()) files[name] = append(await NodeFSP.readFile(file));
        else throw new Error("Expected regular files in the kept T3 edition.");
      }
      return { files };
    }
    const replacement = await pack(clientDir);
    if (!replacement.files?.["index.html"]?.size) throw new Error("Missing T3 client index.");
    // The release's other server files and native packages stay. The edition's entry points replace
    // the stock ones, and its chunks have their own content-hashed names.
    if (modded) Object.assign(find("apps/server/dist").files!, (await pack(modded)).files);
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
  isolatedId?: string;
  root: string;
  launcher: string;
  cache: string;
  version: string;
  clientDir?: string | undefined;
}) {
  const { stage, root, cache, version, clientDir } = options;
  const arch = HostProcess.Architecture.defaultValue();
  const expectedHash = arch === "arm64" || arch === "x64" ? release.hashes[arch] : undefined;
  if (
    version !== release.version ||
    !expectedHash ||
    HostProcess.Platform.defaultValue() !== "darwin"
  )
    throw new Error("No verified native T3 build for this version and architecture.");
  const zip = NodePath.join(cache, `T3-Code-${version}-${arch}.zip`);
  await NodeFSP.mkdir(cache, { recursive: true });
  const verified = async (file: string) =>
    (await NodeFSP.lstat(file)).isFile() && sha(await NodeFSP.readFile(file)) === expectedHash;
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
    options.isolatedId,
  );
  const output = NodePath.join(stage, "output.bin");
  await NodeFSP.writeFile(output, result.archive);
  await NodeFSP.rename(output, archive);
  const info = JSON.parse(
    (await run("/usr/bin/plutil", ["-convert", "json", "-o", "-", plist])).stdout,
  );
  if (info.CFBundleShortVersionString !== version) throw new Error("Wrong T3 desktop version.");
  if (options.isolatedId) {
    delete info.CFBundleURLTypes;
    delete info.CFBundleDocumentTypes;
  }
  Object.assign(info, {
    CFBundleIdentifier: options.isolatedId ?? "com.agentnative.t3standalone",
    CFBundleName: "T3 (Custom)",
    CFBundleDisplayName: "T3 (Custom)",
    T3StandaloneBuild: version,
    T3NativeDesktop: nativeBuild,
    T3SidebarUpdate: !!clientDir && !options.isolatedId,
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
