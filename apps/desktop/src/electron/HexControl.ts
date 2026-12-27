// oxlint-disable effecttsgo/node-builtin-import -- Launch only the verified managed Hex binary.
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import { HEX_NATIVE_MANIFEST } from "../../../../agent-native/upstream/packages/mods/desktop/HexSupport.ts";

const exec = NodeUtil.promisify(NodeChildProcess.execFile);

type HexCommand = (args: string[]) => Promise<unknown>;

export async function hexCommand(appPath: string, profile: string): Promise<HexCommand> {
  const { env } = HEX_NATIVE_MANIFEST.buildLaunch(profile, {});
  const executable = NodePath.join(
    appPath,
    "Contents",
    "MacOS",
    HEX_NATIVE_MANIFEST.executableName,
  );
  // A changed profile must not redirect CLI discovery to a personal installation.
  for (const dir of [profile, NodePath.join(profile, "support")]) {
    if (!(await NodeFSP.lstat(dir)).isDirectory()) throw new Error("Invalid Hex profile.");
  }
  return async (args) => {
    const { stdout } = await exec(executable, [...args, "--json"], {
      env,
      timeout: 2000,
      maxBuffer: 128 * 1024,
    });
    return JSON.parse(stdout);
  };
}

export async function sameHexProcess(run: HexCommand, pid: number) {
  const reply = await run(["status"]);
  return (
    typeof reply === "object" &&
    reply !== null &&
    "pid" in reply &&
    reply.pid === pid &&
    "app_version" in reply &&
    reply.app_version === HEX_NATIVE_MANIFEST.version
  );
}

export async function setHexSounds(
  run: HexCommand,
  value: boolean,
  current: () => Promise<boolean>,
) {
  const read = async () => {
    const reply = await run(["settings", "get", "sound_effects"]);
    if (typeof reply !== "object" || reply === null || !("settings" in reply)) return null;
    const rows = reply.settings;
    if (!Array.isArray(rows) || rows.length !== 1) return null;
    const row: unknown = rows[0];
    if (typeof row !== "object" || !row || !("key" in row) || row.key !== "sound_effects")
      return null;
    return "value" in row && typeof row.value === "boolean" ? row.value : null;
  };
  const before = await read();
  if (before === null || !(await current())) return false;
  if (before === value) return true;
  await run(["settings", "set", "sound_effects", String(value)]);
  return (await read()) === value && (await current());
}
