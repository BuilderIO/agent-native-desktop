import { sign as signApplication, type SignOptions } from "@electron/osx-sign";
import * as Effect from "effect/Effect";

export default async function sign(options: SignOptions): Promise<void> {
  const attempt = () => signApplication({ ...options, batchCodesignCalls: true });
  try {
    await attempt();
  } catch (error) {
    // Custom signers bypass electron-builder's retry. Keep timestamping mandatory on the retry.
    if (
      !(error instanceof Error) ||
      !error.message.startsWith("Command failed: codesign ") ||
      !/: (?:A timestamp was expected but was not found|The timestamp was not trusted)\.$/m.test(
        error.message,
      )
    ) {
      throw error;
    }
    await Effect.runPromise(Effect.sleep("5 seconds"));
    await attempt();
  }
}
