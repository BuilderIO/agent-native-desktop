// oxlint-disable effecttsgo/node-builtin-import -- Drives the real Electron runtime against temp directories.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeModule from "node:module";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import { afterEach, describe, expect, it } from "vite-plus/test";

const execFile = NodeUtil.promisify(NodeChildProcess.execFile);

const electronBinary = (() => {
  try {
    const path = NodeModule.createRequire(import.meta.url)("electron") as unknown;
    return typeof path === "string" && NodeFS.existsSync(path) ? path : null;
  } catch {
    return null;
  }
})();

// CI's Linux runner has the download but not the libraries Electron needs to start.
const electronRuns =
  !!electronBinary &&
  NodeChildProcess.spawnSync(electronBinary, ["-e", "0"], {
    env: { ELECTRON_RUN_AS_NODE: "1" },
  }).status === 0;

const cleanup: string[] = [];

afterEach(async () => {
  await Promise.all(
    cleanup.splice(0).map((dir) => NodeFSP.rm(dir, { recursive: true, force: true })),
  );
});

/** A minimal real asar archive: Chromium pickles holding the JSON header, then the file bytes. */
function tinyAsar() {
  const content = Buffer.from("hi\n");
  const json = Buffer.from(
    JSON.stringify({ files: { "a.txt": { size: content.length, offset: "0" } } }),
  );
  const padded = Buffer.alloc(Math.ceil(json.length / 4) * 4);
  json.copy(padded);
  const header = Buffer.alloc(8 + padded.length);
  header.writeUInt32LE(4 + padded.length, 0);
  header.writeUInt32LE(json.length, 4);
  padded.copy(header, 8);
  const size = Buffer.alloc(8);
  size.writeUInt32LE(4, 0);
  size.writeUInt32LE(header.length, 4);
  return Buffer.concat([size, header, content]);
}

const ASAR = ["DbGate.app", "Contents", "Resources", "app.asar"];

async function app(folder: string) {
  const file = NodePath.join(folder, ...ASAR);
  await NodeFSP.mkdir(NodePath.dirname(file), { recursive: true });
  await NodeFSP.writeFile(file, tinyAsar());
}

async function makeBase() {
  const world = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "local-web-electron-"));
  cleanup.push(world);
  const base = NodePath.join(world, "dbgate");
  await NodeFSP.mkdir(NodePath.join(base, "runtime"), { recursive: true });
  return { world, base, runtime: NodePath.join(base, "runtime") };
}

/** Runs a script in Electron as a plain Node, where the asar-aware fs is active. */
async function inElectron(world: string, script: string) {
  const module = JSON.stringify(new URL("./LocalWebRuntimeFiles.ts", import.meta.url).href);
  const { stdout } = await execFile(
    electronBinary!,
    [
      "--input-type=module",
      "-e",
      `import * as fs from "node:fs/promises";
       const files = await import(${module});
       ${script}`,
    ],
    { timeout: 60_000, env: { HOME: world, TMPDIR: world, ELECTRON_RUN_AS_NODE: "1" } },
  );
  return stdout.trim();
}

describe.skipIf(!electronRuns)("local web app runtimes in the real Electron runtime", () => {
  it("shows the problem: Electron's own fs cannot delete a Mac app holding an asar", async () => {
    const { world, runtime } = await makeBase();
    await app(NodePath.join(runtime, "7.4.0"));
    const result = await inElectron(
      world,
      `await fs.rm(${JSON.stringify(runtime)}, { recursive: true, force: true })
         .then(() => console.log("removed"), (error) => console.log(error.code));`,
    );
    expect(result).toBe("ENOTEMPTY");
  });

  it("uninstalls the app and what earlier failures left behind", async () => {
    const { world, base, runtime } = await makeBase();
    await app(NodePath.join(runtime, "7.4.0"));
    await app(NodePath.join(runtime, ".setup-earlier"));
    await app(NodePath.join(base, "runtime.removing-earlier"));
    await inElectron(world, `await files.removeLocalWebRuntime(${JSON.stringify(base)});`);
    expect(await NodeFSP.readdir(base)).toEqual([]);
  });

  it("sets up again over a half-removed app and leaves no stage", async () => {
    const { world, base, runtime } = await makeBase();
    const folder = NodePath.join(runtime, "7.4.0");
    await app(folder);
    await app(NodePath.join(runtime, ".setup-earlier"));
    const source = NodePath.join(world, "source.asar");
    await NodeFSP.writeFile(source, tinyAsar());
    const result = await inElectron(
      world,
      `const plain = process.getBuiltinModule("node:original-fs").promises;
       const fill = async (stage) => {
         await plain.mkdir(stage + "/DbGate.app/Contents/MacOS", { recursive: true });
         await plain.mkdir(stage + "/DbGate.app/Contents/Resources", { recursive: true });
         await plain.writeFile(stage + "/DbGate.app/Contents/MacOS/DbGate", "new");
         await plain.copyFile(${JSON.stringify(source)}, stage + "/${ASAR.join("/")}");
       };
       const runtime = ${JSON.stringify(runtime)};
       await files.clearLocalWebLeftovers(${JSON.stringify(base)});
       await files.withSetupStage(runtime, async (stage) => {
         await fill(stage);
         throw new Error("cancelled");
       }).catch((error) => console.log(error.message));
       await files.withSetupStage(runtime, async (stage) => {
         await fill(stage);
         await files.clearLocalWebLeftovers(${JSON.stringify(base)});
         await files.replaceRuntime(stage, ${JSON.stringify(folder)});
       });`,
    );
    expect(result).toBe("cancelled");
    expect(await NodeFSP.readdir(runtime)).toEqual(["7.4.0"]);
    expect(
      await NodeFSP.readFile(NodePath.join(folder, "DbGate.app/Contents/MacOS/DbGate"), "utf8"),
    ).toBe("new");
  });
});
