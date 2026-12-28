import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

/** The oldest macOS the packaged app declares. Every bundled helper must start on it. */
export const MINIMUM_MACOS = "13.0";

// Cutout uses a Vision request that does not exist before macOS 14.
const NEWER_HELPERS: Record<string, string> = { "agent-native-cutout": "14.0" };

const MACH_O_MAGIC = new Set(["cffaedfe", "cafebabe"]);

const newer = (version: string, limit: string) =>
  version.localeCompare(limit, "en", { numeric: true }) > 0;

/** Every minimum version in `vtool -show-build` output, one per architecture. */
export const minimumVersions = (output: string) =>
  Array.from(
    output.matchAll(
      /(?:^\s*minos|cmd LC_VERSION_MIN_MACOSX[^\n]*\n[^\n]*\n\s*version)\s+([\d.]+)/gm,
    ),
    (match) => match[1]!,
  );

export async function assertMinimumMacOS(
  directory: string,
  showBuild: (file: string) => string,
): Promise<void> {
  const failures: string[] = [];
  for (const entry of await NodeFSP.readdir(directory, { withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const file = NodePath.join(directory, entry.name);
    const handle = await NodeFSP.open(file);
    const { buffer } = await handle.read(Buffer.alloc(4), 0, 4, 0).finally(() => handle.close());
    if (!MACH_O_MAGIC.has(buffer.toString("hex"))) continue;
    const limit = NEWER_HELPERS[entry.name] ?? MINIMUM_MACOS;
    const versions = minimumVersions(showBuild(file));
    if (!versions.length) failures.push(`${entry.name} declares no minimum macOS`);
    for (const version of versions)
      if (newer(version, limit))
        failures.push(`${entry.name} needs macOS ${version}, above ${limit}`);
  }
  if (failures.length) throw new Error(failures.join("; "));
}
