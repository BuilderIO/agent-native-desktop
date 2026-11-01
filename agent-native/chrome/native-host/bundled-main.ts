import { readVerifiedBootstrap } from "./install.ts";
import { runRelayBootstrap } from "./bootstrap.ts";

void (async () => {
  const config = await readVerifiedBootstrap(process.argv[2]!, process.argv[3]);
  await runRelayBootstrap({
    suppliedOrigin: process.argv[3],
    verifiedExtensionId: config.extensionId,
    installation: config.installation,
    verifyHostOwnership: async (origin) => {
      await readVerifiedBootstrap(process.argv[2]!, origin);
      return true;
    },
    selectVerifiedEndpoint: async () => ({
      port: config.endpoint.port,
      secret: Buffer.from(config.endpoint.secret, "hex"),
    }),
    input: process.stdin,
    output: process.stdout,
  });
})().then(
  () => {
    process.stdin.destroy();
    process.stdout.end();
  },
  () => {
    process.stdin.destroy();
    process.stdout.end();
    process.exitCode = 1;
  },
);
