// oxlint-disable effecttsgo/node-builtin-import -- osx-sign calls `ignore` synchronously.
import * as NodeFS from "node:fs";

import { sign as signApplication, type SignOptions } from "@electron/osx-sign";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- The signing callback matches the exact absolute executable path synchronously.
import * as NodePath from "node:path";
import * as Effect from "effect/Effect";

const DATA_DIRECTORIES = [
  "/Contents/Resources/server-compile-cache/",
  "/Contents/Resources/app.asar.unpacked/apps/server/dist/client/assets/",
];

// Thin and universal Mach-O magic numbers in either byte order.
const MACH_O_MAGICS = new Set([
  0xfeedface, 0xcefaedfe, 0xfeedfacf, 0xcffaedfe, 0xcafebabe, 0xbebafeca, 0xcafebabf, 0xbfbafeca,
]);

function isMachO(file: string): boolean {
  const descriptor = NodeFS.openSync(file, "r");
  try {
    const magic = Buffer.alloc(4);
    return (
      NodeFS.readSync(descriptor, magic, 0, 4, 0) === 4 && MACH_O_MAGICS.has(magic.readUInt32BE())
    );
  } finally {
    NodeFS.closeSync(descriptor);
  }
}

// osx-sign gives every binary-looking file its own timestamped signature. The app's signature
// already seals its resources, so hundreds of data files only cost about 35s per build.
function isSealedDataFile(file: string): boolean {
  return DATA_DIRECTORIES.some((directory) => file.includes(directory)) && !isMachO(file);
}

export default async function sign(options: SignOptions): Promise<void> {
  const helper = NodePath.resolve(options.app, "Contents/Resources/native/agent-native-cutout");
  const optionsForFile: NonNullable<SignOptions["optionsForFile"]> = (file, context) => {
    const original = options.optionsForFile?.(file, context) ?? {};
    if (NodePath.resolve(file) !== helper) return original;
    // This standalone executable communicates only through inherited pipes.
    return { ...original, hardenedRuntime: true, entitlements: ["com.apple.security.app-sandbox"] };
  };
  const { ignore } = options;
  const attempt = () =>
    signApplication({
      ...options,
      optionsForFile,
      batchCodesignCalls: true,
      ignore: (file) =>
        isSealedDataFile(file) ||
        (typeof ignore === "function"
          ? ignore(file)
          : [ignore ?? []].flat().some((pattern) => file.match(pattern) !== null)),
    });
  // Custom signers bypass electron-builder's retry. Keep timestamping mandatory on every attempt.
  for (const delay of ["5 seconds", "20 seconds"] as const) {
    try {
      await attempt();
      return;
    } catch (error) {
      if (
        !(error instanceof Error) ||
        !error.message.startsWith("Command failed: codesign ") ||
        !/: (?:A timestamp was expected but was not found|The timestamp was not trusted|The timestamp service is not available)\.$/m.test(
          error.message,
        )
      ) {
        throw error;
      }
      await Effect.runPromise(
        Effect.logWarning(`macOS signing timestamp failed. Retrying in ${delay}.`),
      );
      await Effect.runPromise(Effect.sleep(delay));
    }
  }
  await attempt();
}
