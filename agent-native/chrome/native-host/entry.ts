import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import { readVerifiedBootstrap } from "./install.ts";
import { runRelayBootstrap } from "./bootstrap.ts";

export async function launchInstalledRelay(configPath: string, suppliedOrigin?: string) {
  const config = await readVerifiedBootstrap(configPath, suppliedOrigin);
  return runRelayBootstrap({
    suppliedOrigin,
    verifiedExtensionId: config.extensionId,
    installation: config.installation,
    verifyHostOwnership: async (origin) => {
      await readVerifiedBootstrap(configPath, origin);
      return true;
    },
    selectVerifiedEndpoint: async () => ({
      port: config.endpoint.port,
      secret: Buffer.from(config.endpoint.secret, "hex"),
    }),
    input: process.stdin,
    output: process.stdout,
  });
}
if (
  process.argv[1] &&
  NodePath.resolve(process.argv[1]) === NodeURL.fileURLToPath(import.meta.url)
) {
  launchInstalledRelay(process.argv[2]!, process.argv[3]).then(
    () => {
      process.stdin.destroy();
      process.stdout.end();
      process.exitCode = 0;
    },
    () => {
      process.stdin.destroy();
      process.stdout.end();
      process.exitCode = 1;
    },
  );
}
