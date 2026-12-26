import { sign as signApplication, type SignOptions } from "@electron/osx-sign";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- The signing callback matches the exact absolute executable path synchronously.
import * as NodePath from "node:path";
import * as Effect from "effect/Effect";

export default async function sign(options: SignOptions): Promise<void> {
  const helper = NodePath.resolve(options.app, "Contents/Resources/native/agent-native-cutout");
  const optionsForFile: NonNullable<SignOptions["optionsForFile"]> = (file, context) => {
    const original = options.optionsForFile?.(file, context) ?? {};
    if (NodePath.resolve(file) !== helper) return original;
    // This standalone executable communicates only through inherited pipes.
    return { ...original, hardenedRuntime: true, entitlements: ["com.apple.security.app-sandbox"] };
  };
  const attempt = () => signApplication({ ...options, optionsForFile, batchCodesignCalls: true });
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
