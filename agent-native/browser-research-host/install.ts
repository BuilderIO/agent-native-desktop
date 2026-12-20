import {
  CHROMIUM_ALLOWED_ORIGIN,
  FIREFOX_EXTENSION_ID,
  NATIVE_HOST_NAME,
} from "../upstream/mods/browser-research/src/shared/identity.ts";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

const [browser, directory, cli] = process.argv.slice(2);
if (
  (browser !== "zen" && browser !== "brave") ||
  !directory ||
  !cli ||
  !NodePath.isAbsolute(directory) ||
  !NodePath.isAbsolute(cli)
) {
  throw new Error(
    "Expected zen or brave, absolute NativeMessagingHosts directory and absolute Claude Code executable.",
  );
}
await NodeFSP.access(cli, NodeFSP.constants.X_OK);
const name = NATIVE_HOST_NAME;
const host = NodeURL.fileURLToPath(new URL("./host.ts", import.meta.url));
const path = NodePath.join(directory, name);
const manifest = {
  name,
  description: "Ask Claude Code about reviewed selections",
  type: "stdio",
  path,
  ...(browser === "brave"
    ? { allowed_origins: [CHROMIUM_ALLOWED_ORIGIN] }
    : { allowed_extensions: [FIREFOX_EXTENSION_ID] }),
};
const command = [process.execPath, host, cli, browser]
  .map((arg) => "'" + arg.replaceAll("'", "'\\''") + "'")
  .join(" ");
await NodeFSP.mkdir(directory, { recursive: true, mode: 0o700 });
await NodeFSP.writeFile(path, "#!/bin/sh\nexec " + command + ' "$@"\n', {
  flag: "wx",
  mode: 0o700,
});
try {
  await NodeFSP.writeFile(path + ".json", JSON.stringify(manifest, null, 2), {
    flag: "wx",
    mode: 0o600,
  });
} catch (error) {
  await NodeFSP.unlink(path);
  throw error;
}
